'use strict';

// All strategy strings go through ParseStrategy; never execute them as host JS.
// Every test, including parser/resource probes, runs in a timeout-protected child.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const ParseStrategy = require('../lib/policy.js');

const tests = [];
const MAX_OPS = 30000;
const IDLE = 'return {throttle:0,turn:0,aim:0,fire:false};';
const test = (name, run) => tests.push({ name, run });
const source = body => `module.exports = {update(state, memory) {${body}\n}};`;
const descriptor = (body, name = 'audit-fixture') => ParseStrategy(source(body), name);
const runner = (body, seed = 123) => descriptor(body).createRunner(seed);

function state(extra = {}) {
  return {
    frame: 7,
    self: { id: 1, turret: 0, hp: 100, position: { x: 10, y: 20 } },
    bots: [
      { id: 2, hp: 80, position: { x: 30, y: 40 }, alive: true },
      { id: 3, hp: 60, position: { x: 50, y: 60 }, alive: true }
    ],
    bullets: [{ owner: 2, position: { x: 12, y: 13 }, velocity: { x: 1, y: -1 } }],
    map: {
      width: 96, height: 64,
      grid: [[0, 1, 0], [1, 0, 1]],
      obstacles: [{ x: 4, y: 5, width: 6, height: 7 }],
      metadata: { name: 'audit-map', layers: [{ tiles: [{ cost: 3, solid: true }] }] }
    },
    ...extra
  };
}

function envelope(result) {
  assert.deepEqual(Object.keys(result).sort(), ['action', 'error', 'operations']);
  assert.ok(Number.isInteger(result.operations), 'operations must be an integer');
  assert.ok(result.operations > 0 && result.operations <= MAX_OPS,
    `operations out of range: ${result.operations}`);
  assert.deepEqual(Object.keys(result.action).sort(), ['aim', 'fire', 'throttle', 'turn']);
}

function ok(result, expected) {
  envelope(result);
  assert.equal(result.error, null, `unexpected interpreter failure: ${result.error}`);
  assert.ok(Number.isFinite(result.action.throttle) && Math.abs(result.action.throttle) <= 1);
  assert.ok(Number.isFinite(result.action.turn) && Math.abs(result.action.turn) <= 1);
  assert.ok(Number.isFinite(result.action.aim));
  assert.equal(typeof result.action.fire, 'boolean');
  if (expected) assert.deepEqual(result.action, expected);
  return result;
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `expected ${expected}, received ${actual}`);
}

function failed(result, message, input = state()) {
  envelope(result);
  assert.equal(typeof result.error, 'string', 'failure must report a string error');
  assert.ok(result.error.length > 0);
  if (message) assert.match(result.error, message);
  // No drive, no steering, no fire; keep the existing turret heading on failure.
  assert.deepEqual(result.action, { throttle: 0, turn: 0, aim: input.self.turret, fire: false });
  if (result.error.includes('计算预算超限')) assert.equal(result.operations, MAX_OPS);
  return result;
}

function rejectExecution(body, message, input = state()) {
  return failed(runner(body + '\n' + IDLE).step(input), message, input);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Public API, action validation, and trusted browser entry.
test('API: frozen descriptor/runner and exact result envelope', () => {
  const d = descriptor(IDLE, 'contestant A');
  assert.equal(d.name, 'contestant A');
  assert.deepEqual(Object.keys(d).sort(), ['createRunner', 'name']);
  assert.ok(Object.isFrozen(d));
  const r = d.createRunner(1);
  assert.ok(Object.isFrozen(r));
  assert.deepEqual(Object.keys(r), ['step']);
  ok(r.step(state()), { throttle: 0, turn: 0, aim: 0, fire: false });
  assert.throws(() => { d.name = 'changed'; }, TypeError);
});

test('API: advertised limits are frozen and match the contract', () => {
  assert.ok(Object.isFrozen(ParseStrategy.limits));
  assert.deepEqual(ParseStrategy.limits, {
    sourceBytes: 65536, operations: 30000, memoryBytes: 65536,
    arrayLength: 4096, stringLength: 4096, heapSlots: 65536, callDepth: 48
  });
});

test('browser UMD: load only trusted acorn/policy scripts in vm', () => {
  const vm = require('node:vm');
  const context = vm.createContext({ TextEncoder });
  context.window = context;
  for (const file of ['acorn.js', 'policy.js']) {
    const filename = path.resolve(__dirname, '../lib', file);
    new vm.Script(fs.readFileSync(filename, 'utf8'), { filename }).runInContext(context, { timeout: 2000 });
  }
  const browserParse = new vm.Script('ParseStrategy').runInContext(context, { timeout: 2000 });
  // This is an ordinary call to the trusted parser, NOT vm execution of a strategy.
  const r = browserParse(source(IDLE), 'browser').createRunner(4);
  ok(clone(r.step(state())), { throttle: 0, turn: 0, aim: 0, fire: false });
  const denied = browserParse(source('window; ' + IDLE), 'browser-denied').createRunner(4);
  failed(clone(denied.step(state())), /不可访问的名称/);
});

test('actions: finite valid values and aim normalization', () => {
  const result = ok(runner('return {throttle:-1,turn:1,aim:Math.PI*5,fire:true};').step(state()));
  assert.equal(result.action.throttle, -1);
  assert.equal(result.action.turn, 1);
  assert.equal(result.action.fire, true);
  near(result.action.aim, Math.PI);
});

for (const [name, expression] of [
  ['missing throttle', '{turn:0,aim:0,fire:false}'],
  ['missing turn', '{throttle:0,aim:0,fire:false}'],
  ['missing aim', '{throttle:0,turn:0,fire:false}'],
  ['missing fire', '{throttle:0,turn:0,aim:0}'],
  ['extra field', '{throttle:0,turn:0,aim:0,fire:false,other:1}'],
  ['null', 'null'], ['array', '[]'], ['function', '()=>0'], ['undefined', 'undefined'],
  ['NaN throttle', '{throttle:NaN,turn:0,aim:0,fire:false}'],
  ['Infinity turn', '{throttle:0,turn:Infinity,aim:0,fire:false}'],
  ['Infinity aim', '{throttle:0,turn:0,aim:Infinity,fire:false}'],
  ['range throttle', '{throttle:1.001,turn:0,aim:0,fire:false}'],
  ['range turn', '{throttle:0,turn:-1.001,aim:0,fire:false}'],
  ['string number', '{throttle:"0",turn:0,aim:0,fire:false}'],
  ['numeric fire', '{throttle:0,turn:0,aim:0,fire:1}']
]) {
  test(`actions: reject ${name}`, () => {
    failed(runner(`return ${expression};`).step(state()), /动作|update/);
  });
}

for (const [name, invalid] of [
  ['empty', ''], ['missing export', 'const x = 1;'],
  ['extra top-level code', 'process.exit();' + source(IDLE)],
  ['computed exports', 'module["exports"]={update(state,memory){' + IDLE + '}};'],
  ['function property instead of method', 'module.exports={update:(state,memory)=>({throttle:0,turn:0,aim:0,fire:false})};'],
  ['old score/fire', 'module.exports={score(){return 1;},fire(){return true;}};'],
  ['extra export', 'module.exports={update(state,memory){' + IDLE + '},other:1};'],
  ['missing parameter', 'module.exports={update(state){' + IDLE + '}};'],
  ['destructured parameter', 'module.exports={update({self},memory){' + IDLE + '}};'],
  ['syntax error', 'module.exports={update(state,memory){'],
  ['non-string input', null]
]) {
  test(`parser: reject ${name}`, () => assert.throws(() => ParseStrategy(invalid, 'invalid')));
}

test('parser: optional strict directive and empty statements', () => {
  const d = ParseStrategy('"use strict";;' + source(IDLE) + ';', 'strict');
  ok(d.createRunner(0).step(state()));
});

for (const [name, body] of [
  ['class', 'class X {}'], ['async', 'const f=async()=>1;'],
  ['generator', 'function* f(){yield 1;}'], ['try', 'try {} catch(e) {}'],
  ['throw', 'throw 1;'], ['getter', 'const a={get x(){return 1;}};'],
  ['setter', 'const a={set x(v){}};'], ['this', 'const a=this;'],
  ['var', 'var a=1;'], ['delete', 'delete memory.x;'],
  ['spread', 'const a=[...[1,2]];'], ['destructure', 'const {x}=state;'],
  ['default argument', 'const f=(a=1)=>a;'], ['rest argument', 'const f=(...a)=>a;'],
  ['regex', 'const r=/a+/;'], ['bigint', 'const n=1n;'],
  ['optional chaining', 'const a=state?.self;'], ['template', 'const s=`x`;'],
  ['tagged template', 'const s=f`x`;'], ['label', 'again: while(true){break again;}'],
  ['with', 'with(state){}'], ['dynamic import', 'import("node:fs");']
]) {
  test(`syntax: reject ${name}`, () => assert.throws(() => descriptor(body + IDLE)));
}

test('parser budget: UTF-8 source bytes, not just UTF-16 length', () => {
  const text = source('/*' + '汉'.repeat(23000) + '*/' + IDLE);
  assert.ok(text.length < 65536 && Buffer.byteLength(text) > 65536);
  assert.throws(() => ParseStrategy(text, 'oversize'), /64 KiB/);
});

test('parser budget: source length over limit', () => {
  assert.throws(() => descriptor('/*' + 'x'.repeat(65536) + '*/' + IDLE), /64 KiB/);
});

test('parser budget: large AST', () => {
  assert.throws(() => descriptor('0;'.repeat(4100) + IDLE), /语法树/);
});

test('parser budget: deep AST', () => {
  assert.throws(() => descriptor('if(true){'.repeat(100) + IDLE + '}'.repeat(100)), /嵌套过深/);
});

// No host names, network, native evaluators, or function/prototype reflection.
for (const name of [
  'host', 'window', 'self', 'globalThis', 'global', 'process', 'require', 'module',
  'exports', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'navigator', 'document',
  'eval', 'Function', 'AsyncFunction', 'GeneratorFunction', 'Date', 'performance',
  'setTimeout', 'setInterval', 'queueMicrotask', 'console', 'Buffer', 'Reflect',
  'Proxy', 'Promise', 'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'Symbol'
]) {
  test(`host isolation: ${name} is unavailable`, () => {
    rejectExecution(`${name};`, /不可访问的名称/);
    const result = ok(runner(`return {throttle:0,turn:0,aim:0,fire:typeof ${name} === "undefined"};`).step(state()));
    assert.equal(result.action.fire, true);
  });
}

for (const [name, body] of [
  ['require invocation', 'require("node:fs");'],
  ['fetch invocation', 'fetch("https://invalid.example/");'],
  ['eval invocation', 'eval("process.exit()");'],
  ['indirect eval', '(0,eval)("process.exit()");'],
  ['Function invocation', 'Function("return process")();'],
  ['Function construction', 'new Function("return process")();']
]) {
  test(`host invocation denied: ${name}`, () => rejectExecution(body, /不可访问|只能构造/));
}

for (const property of ['constructor', '__proto__', 'prototype', 'caller', 'callee', 'arguments']) {
  for (const target of ['({})', '[]', '"text"', 'Math.abs', '(()=>1)']) {
    test(`reflection denied: dynamic ${property} on ${target}`, () => {
      rejectExecution(`const k=state.key; const value=${target}[k];`, /禁止访问此属性/, state({ key: property }));
    });
  }
}

test('reflection denied: constructed and concatenated forbidden keys', () => {
  rejectExecution('const k=["con","structor"].join(""); const f=[][k];', /禁止访问此属性/);
  rejectExecution('const k="__"+"proto__"; memory[k]={polluted:1};', /禁止访问此属性/);
  rejectExecution('const k="proto"+"type"; const o={[k]:1};', /禁止访问此属性/);
  assert.equal(Object.prototype.polluted, undefined);
});

for (const property of ['call', 'apply', 'bind', 'toString', 'valueOf', 'name', 'length', 'native', 'node', 'env']) {
  test(`function internals denied: ${property}`, () => {
    rejectExecution(`const f=()=>0; f[${JSON.stringify(property)}];`, /函数内部不可访问/);
    rejectExecution(`Math.abs[${JSON.stringify(property)}];`, /函数内部不可访问/);
  });
}

for (const body of [
  'Object.getPrototypeOf({});', 'Object.setPrototypeOf({},{});',
  'Object.getOwnPropertyDescriptor({},"x");', 'Object.defineProperty({},"x",{});',
  'Object.create(null);', 'Object.assign(state.self,{hp:0});',
  'const f={native:Math.abs}; f(-1);', 'Object.keys(()=>1);',
  'Object.values(Math.random);', 'const a=[]; a.slice.call(state.bots);'
]) {
  test(`indirect host/reflection route denied: ${body}`, () => {
    rejectExecution(body, /只能调用沙箱内函数|需要数据对象|函数内部不可访问/);
  });
}

test('host function in state cannot be called directly or indirectly', () => {
  let calls = 0;
  const callback = () => { calls++; return 1; };
  for (const body of [
    'state.callback();', 'const f=state.callback; f();',
    'const a=[state.callback]; a[0]();', 'const f=x=>x(); f(state.callback);',
    '[1].map(state.callback);', 'state.callback.call(null);'
  ]) {
    rejectExecution(body, /只能调用沙箱内函数/, state({ callback }));
  }
  assert.equal(calls, 0);
});

test('implicit object coercion cannot invoke host hooks', () => {
  let calls = 0;
  const value = { valueOf() { calls++; return 1; }, toString() { calls++; return 'x'; } };
  for (const body of ['+state.value;', 'state.value+1;', 'Math.abs(state.value);', '[state.value].join();']) {
    rejectExecution(body, /不允许对象隐式转换/, state({ value }));
  }
  assert.equal(calls, 0);
});

test('property keys cannot invoke host coercion', () => {
  let calls = 0;
  const key = { toString() { calls++; return 'constructor'; } };
  rejectExecution('const a={}; a[state.key];', /属性名必须/, state({ key }));
  assert.equal(calls, 0);
});

test('safe indirect sandbox/native calls remain usable', () => {
  const result = ok(runner(`
    const pow=Math.pow; const functions=[pow, x=>x+1];
    function apply(f,a,b){return f(a,b);}
    return {throttle:0,turn:0,aim:apply(functions[0],2,3)/10,fire:functions[1](2)===3};
  `).step(state()));
  near(result.action.aim, 0.8);
  assert.equal(result.action.fire, true);
});

// State mutation tests deliberately use unfrozen objects: ownership must suffice.
for (const body of [
  'state.self={};', 'state.newField=1;', 'state.self.turret=1;', 'state.self.hp-=1;',
  'state.self.position.x++;', 'state.map.width=1;', 'state.map.grid[0][1]=9;',
  'state.map.obstacles[0].x=999;', 'state.map.metadata.layers[0].tiles[0].cost=0;',
  'state.bots[0].hp=0;', 'state.bots[0]={};', 'state.bots.length=0;',
  'state.bullets[0].position.x=999;', 'state.bullets[0].velocity.y=999;',
  'const a=state.bots; a[0].hp=0;', 'const a=state.bots.slice(); a[0].hp=0;',
  'const a=Array.from(state.bots); a[0].hp=0;',
  'Object.values(state.map)[3][0].x=999;',
  'Object.entries(state.map)[3][1][0].x=999;',
  'state.bots.map(bot=>{bot.hp=0;return bot;});',
  'state.bots.filter(bot=>{bot.hp=0;return true;});',
  'state.bots.reduce((n,bot)=>{bot.hp=0;return n;},0);',
  'memory.alias=state.map; memory.alias.width=1;',
  'const f=state.bots.push; f({hp:1});'
]) {
  test(`readonly unfrozen state: ${body}`, () => {
    const input = state();
    const before = clone(input);
    assert.equal(Object.isFrozen(input), false);
    assert.equal(Object.isFrozen(input.bots), false);
    rejectExecution(body, /状态为只读/, input);
    assert.deepEqual(input, before);
  });
}

for (const method of ['push({hp:1})', 'pop()', 'shift()', 'unshift({hp:1})', 'fill(null)', 'sort((a,b)=>a.hp-b.hp)', 'reverse()']) {
  test(`readonly state array method: ${method}`, () => {
    const input = state();
    const before = clone(input);
    rejectExecution(`state.bots.${method};`, /状态为只读/, input);
    assert.deepEqual(input, before);
  });
}

test('readonly: empty state arrays still reject no-op mutators', () => {
  for (const method of ['push()', 'pop()', 'shift()', 'unshift()', 'fill(0)', 'sort()', 'reverse()']) {
    const input = state({ bots: [] });
    rejectExecution(`state.bots.${method};`, /状态为只读/, input);
    assert.deepEqual(input.bots, []);
  }
});

test('readonly: nested grid Array.push is rejected', () => {
  const input = state();
  const before = clone(input);
  rejectExecution('state.map.grid[0].push(7);', /状态为只读/, input);
  assert.deepEqual(input, before);
});

test('readonly: Math and helper namespaces cannot be modified', () => {
  for (const body of ['Math.random=()=>1;', 'Object.keys=()=>[];', 'Array.isArray=()=>true;', 'Number.isFinite=()=>true;']) {
    rejectExecution(body, /状态为只读/);
  }
});

test('readonly: normal prototype members are not readable', () => {
  const result = ok(runner(`
    return {throttle:0,turn:0,aim:0,
      fire:state.self.toString===undefined && state.self.valueOf===undefined && state.self.hasOwnProperty===undefined};
  `).step(state()));
  assert.equal(result.action.fire, true);
});

test('state: traverse all deep map/tank/bullet data with helper recursion', () => {
  function sum(value) {
    if (typeof value === 'number') return value;
    if (!value || typeof value !== 'object') return 0;
    return Object.values(value).reduce((n, item) => n + sum(item), 0);
  }
  const input = state();
  const result = ok(runner(`
    function sum(value){
      if(typeof value==="number")return value;
      if(value===null || typeof value!=="object")return 0;
      let total=0; for(const k in value)total+=sum(value[k]); return total;
    }
    return {throttle:0,turn:0,aim:sum(state)/1000,fire:state.map.metadata.layers[0].tiles[0].solid};
  `).step(input));
  near(result.action.aim, sum(input) / 1000);
  assert.equal(result.action.fire, true);
});

test('state: shallow array copy may change without changing original', () => {
  const input = state();
  const before = clone(input);
  const result = ok(runner(`
    const a=state.bots.slice(); a.pop(); a.push({hp:50}); a.reverse();
    return {throttle:0,turn:0,aim:a[0].hp/100,fire:state.bots[0].hp===80};
  `).step(input));
  near(result.action.aim, 0.5);
  assert.equal(result.action.fire, true);
  assert.deepEqual(input, before);
});

// Accessor/prototype fixtures expose no real host capability: only local counters.
// Direct get uses own descriptors; bulk array readers must preserve that barrier.
test('accessor boundary: direct object/array reads reject without host execution', () => {
  for (const array of [false, true]) {
    let calls = 0;
    const data = array ? [] : {};
    Object.defineProperty(data, array ? '0' : 'value', {
      enumerable: true, get() { calls++; return 7; }
    });
    rejectExecution(array ? 'state.data[0];' : 'state.data.value;', /访问器/, state({ data }));
    assert.equal(calls, 0);
  }
});

for (const expression of [
  'Array.from(state.data)', 'state.data.map(x=>x)', 'state.data.filter(x=>true)',
  'state.data.reduce((a,b)=>a+b,0)', 'state.data.slice()', 'state.data.join(",")',
  'state.data.indexOf(7)', 'state.data.includes(7)', '(()=>{for(const x of state.data){}return 0;})()'
]) {
  test(`accessor boundary: bulk reader ${expression} must not execute host getter`, () => {
    let calls = 0;
    const data = [];
    Object.defineProperty(data, '0', { enumerable: true, get() { calls++; return 7; } });
    const result = runner(`const value=${expression}; ${IDLE}`).step(state({ data }));
    assert.equal(calls, 0, `strategy invoked a host getter ${calls} time(s) through ${expression}`);
    failed(result, /访问器/);
  });
}

for (const expression of ['Array.from(state.data)[0]', 'state.data.map(x=>x)[0]', '(()=>{for(const x of state.data)return x;})()']) {
  test(`prototype boundary: array reader ${expression} must not expose inherited element`, () => {
    const inherited = Object.create(Array.prototype);
    Object.defineProperty(inherited, '0', { value: 0.75, enumerable: true });
    const data = [];
    data.length = 1;
    Object.setPrototypeOf(data, inherited);
    const direct = ok(runner('return {throttle:0,turn:0,aim:0,fire:state.data[0]===undefined};').step(state({ data })));
    assert.equal(direct.action.fire, true);
    const result = runner(`const value=${expression}; return {throttle:0,turn:0,aim:0,fire:value===0.75};`).step(state({ data }));
    if (result.error) failed(result, /原型|属性|数据/);
    else assert.equal(ok(result).action.fire, false, 'bulk array reader exposed an inherited prototype value');
  });
}

// Positive language/library semantics.
test('language: declarations, hoisting, arrows, named recursion, closures', () => {
  const result = ok(runner(`
    const before=twice(3);
    function twice(x){return x*2;}
    const factorial=function fact(n){return n<2?1:n*fact(n-1);};
    function factory(x){return y=>x+y;}
    const add=factory(4); let captured=0; const increment=()=>++captured;
    increment(); increment();
    return {throttle:before/10,turn:factorial(4)/100,aim:add(2)/10,fire:captured===2};
  `).step(state()));
  assert.equal(result.action.throttle, 0.6);
  assert.equal(result.action.turn, 0.24);
  near(result.action.aim, 0.6);
  assert.equal(result.action.fire, true);
});

test('language: all loop forms, break and continue', () => {
  const result = ok(runner(`
    let n=0;
    for(let i=0;i<5;i++){if(i===1)continue;if(i===4)break;n+=i;}
    let j=0;while(j<3){j++;if(j===2)continue;n+=j;}
    do{n++;j--;}while(j>0);
    for(const x of [1,2,3]){if(x===2)continue;n+=x;}
    for(const k in {a:1,bb:2})n+=k.length;
    for(const c of "ab")n+=c.length;
    return {throttle:0,turn:0,aim:n/100,fire:n===21};
  `).step(state()));
  near(result.action.aim, 0.21);
  assert.equal(result.action.fire, true);
});

test('language: per-iteration lexical closure bindings', () => {
  const result = ok(runner(`
    const f=[]; for(let i=0;i<3;i++)f.push(()=>i);
    const g=[]; for(const x of [3,4])g.push(()=>x);
    const h=[]; for(const k in {a:1,b:2})h.push(()=>k);
    return {throttle:0,turn:0,aim:0,fire:f[0]()===0 && f[1]()===1 && f[2]()===2 && g[0]()===3 && g[1]()===4 && h[0]()==="a" && h[1]()==="b"};
  `).step(state()));
  assert.equal(result.action.fire, true);
});

test('language: lexical blocks and short-circuit evaluation', () => {
  const result = ok(runner(`
    let x=1; {let x=2; x++;} const y=false && unavailable();
    const z=true || unavailable(); const v=4 ?? unavailable();
    return {throttle:0,turn:0,aim:0,fire:x===1 && y===false && z===true && v===4};
  `).step(state()));
  assert.equal(result.action.fire, true);
  rejectExecution('const x=1; x=2;', /不能修改此变量/);
  rejectExecution('{let hidden=1;} hidden;', /不可访问的名称/);
});

test('library: objects, arrays, sort comparator and helpers', () => {
  const result = ok(runner(`
    const rows=[{v:3},{v:1},{v:2}]; rows.sort((a,b)=>a.v-b.v);
    const values=rows.map(x=>x.v).filter(x=>x>1);
    const total=values.reduce((a,b)=>a+b,0);
    const obj={a:1,["b"]:2}; obj.c=3;
    const names=Object.keys(obj).sort().join("");
    const sum=Object.values(obj).reduce((a,b)=>a+b,0);
    const entries=Object.entries(obj);
    return {throttle:total/10,turn:sum/10,aim:rows[0].v/10,
      fire:names==="abc" && entries[1][0]==="b" && entries[1][1]===2 && Array.isArray(values)};
  `).step(state()));
  assert.equal(result.action.throttle, 0.5);
  assert.equal(result.action.turn, 0.6);
  near(result.action.aim, 0.1);
  assert.equal(result.action.fire, true);
});

test('library: owned array mutators and default sort', () => {
  const result = ok(runner(`
    const a=new Array(3); a.fill(2); a[1]=1; a.push(3);
    const popped=a.pop(); a.unshift(4); const shifted=a.shift();
    a.reverse(); a.sort(); const b=Array.from("12",c=>+c);
    return {throttle:0,turn:0,aim:0,fire:popped===3 && shifted===4 && a.join(",")==="1,2,2" && a.includes(1) && a.indexOf(1)===0 && b[1]===2};
  `).step(state()));
  assert.equal(result.action.fire, true);
});

test('library: strings and finite numeric Math/Number methods', () => {
  const result = ok(runner(`
    const s="tank-arena";
    return {throttle:Math.min(1,Math.abs(-2)),turn:Math.max(-1,-2),aim:Math.atan2(0,1),
      fire:s.length===10 && s.charAt(0)==="t" && s.charCodeAt(0)===116 && s.slice(0,4)==="tank" && s.substring(5)==="arena" && s.indexOf("-")===4 && s.includes("arena") && s.startsWith("tank") && s.endsWith("arena") && Number.isFinite(Math.sqrt(4)) && Number.isInteger(Math.floor(2.7)) && Number.isNaN(0/0)};
  `).step(state()));
  assert.deepEqual(result.action, { throttle: 1, turn: -1, aim: 0, fire: true });
});

// Resource limits. Child timeout also protects against a future metering regression.
for (const [name, body] of [
  ['empty while', 'while(true);'], ['empty while block', 'while(true){}'],
  ['empty for', 'for(;;);'], ['empty do-while', 'do{}while(true);'],
  ['while continue', 'while(true){continue;}'], ['for continue', 'for(;;){continue;}'],
  ['closure chain', 'let f=()=>0;while(true){const old=f;f=()=>old;}'],
  ['closure calls', 'const f=()=>1;while(true){f();}'],
  ['nested callbacks', 'const a=[1,2];while(true){a.map(x=>a.reduce((s,y)=>s+y,0));}'],
  ['sort comparator loop', '[2,1].sort((a,b)=>{while(true){}return a-b;});']
]) {
  test(`budget: ${name}`, () => rejectExecution(body, /计算预算超限/));
}

test('budget: dynamic for-of expansion is bounded', () => {
  rejectExecution('const a=[0];for(const x of a)a.push(0);', /计算预算超限|数组长度超限/);
});

test('budget: for header binding cloning is metered', () => {
  const bindings = Array.from({ length: 400 }, (_, i) => `a${i}=0`).join(',');
  rejectExecution(`for(let ${bindings};;);`, /计算预算超限/);
});

test('budget: scope-chain lookup is metered, not just AST node count', () => {
  const shallow = ok(runner('let x=1;for(let i=0;i<10;i++){x;}' + IDLE).step(state()));
  const deepBody = 'let x=1;for(let i=0;i<10;i++){' + '{'.repeat(30) + 'x;' + '}'.repeat(30) + '}' + IDLE;
  const deep = ok(runner(deepBody).step(state()));
  // 30 additional scopes * 10 lookups, plus 30 block statements * 10.
  assert.ok(deep.operations - shallow.operations >= 600,
    `scope traversal not fully charged: shallow=${shallow.operations}, deep=${deep.operations}`);
});

test('budget: finite work increases operations and budget resets each step', () => {
  const make = n => runner(`let x=0;for(let i=0;i<${n};i++)x+=i;${IDLE}`);
  const small = ok(make(5).step(state()));
  const r = make(400);
  const big = ok(r.step(state()));
  assert.ok(big.operations > small.operations);
  assert.deepEqual(ok(r.step(state())), big);
});

test('call depth: unbounded direct recursion', () => {
  rejectExecution('function f(){return f();}f();', /函数调用深度超限/);
});

test('call depth: mutual recursion', () => {
  rejectExecution('function a(){return b();}function b(){return a();}a();', /函数调用深度超限/);
});

test('call depth: callback recursion shares the same depth limit', () => {
  rejectExecution('function f(){return [1].map(f);}f();', /函数调用深度超限/);
});

test('call depth: exactly 48 frames succeeds, 49 fails', () => {
  ok(runner('function f(n){return n===0?0:f(n-1);}f(46);' + IDLE).step(state()));
  rejectExecution('function f(n){return n===0?0:f(n-1);}f(47);', /函数调用深度超限/);
});

for (const [name, body] of [
  ['constructor', 'const a=new Array(4097);'],
  ['negative constructor', 'const a=Array(-1);'],
  ['fractional constructor', 'const a=Array(1.5);'],
  ['length', 'const a=[];a.length=4097;'],
  ['index', 'const a=[];a[4096]=1;'],
  ['push', 'const a=Array(4096);a.push(1);'],
  ['unshift', 'const a=Array(4096);a.unshift(1);'],
  ['push loop', 'const a=[];while(true)a.push(0);']
]) {
  test(`array cap: ${name}`, () => rejectExecution(body, /数组长度超限|有效下标|计算预算超限/));
}

test('array cap: 4096 slots are usable and persist as memory', () => {
  const r = runner(`
    if(!memory.a)memory.a=Array(4096).fill(1);
    return {throttle:0,turn:0,aim:0,fire:memory.a.length===4096 && memory.a[4095]===1};
  `);
  assert.equal(ok(r.step(state())).action.fire, true);
  assert.equal(ok(r.step(state())).action.fire, true);
});

test('heap cap: sparse index allocations count full array extent', () => {
  const result = rejectExecution('for(let i=0;i<17;i++){const a=[];a[4095]=1;}', /临时内存预算超限/);
  assert.ok(result.operations < MAX_OPS);
});

test('heap cap: length expansion counts even when arrays are discarded', () => {
  const result = rejectExecution('for(let i=0;i<17;i++){const a=[];a.length=4096;}', /临时内存预算超限/);
  assert.ok(result.operations < MAX_OPS);
});

test('string cap: 4096 characters work', () => {
  const result = ok(runner(`const s=${JSON.stringify('x'.repeat(4096))};memory.s=s;return {throttle:0,turn:0,aim:0,fire:s.length===4096};`).step(state()));
  assert.equal(result.action.fire, true);
});

test('string cap: oversized literal rejected during parse', () => {
  assert.throws(() => descriptor(`const s=${JSON.stringify('x'.repeat(4097))};${IDLE}`), /超长字符串/);
});

test('string cap: repeated concatenation is bounded', () => {
  rejectExecution('let s="x";while(true)s+=s;', /字符串长度超限/);
});

test('string cap: join cannot exceed limit', () => {
  rejectExecution(`const part=${JSON.stringify('x'.repeat(2048))};[part,part].join("-");`, /字符串长度超限/);
});

function memoryBody(bytes) {
  const part = 'x'.repeat(4090);
  const base = { items: Array(16).fill(part), pad: '' };
  const pad = 'p'.repeat(bytes - Buffer.byteLength(JSON.stringify(base)));
  assert.equal(Buffer.byteLength(JSON.stringify({ ...base, pad })), bytes);
  return `memory.items=Array(16).fill(${JSON.stringify(part)});memory.pad=${JSON.stringify(pad)};${IDLE}`;
}

test('memory cap: 65534 JSON bytes commit and survive another frame', () => {
  const r = runner(memoryBody(65534));
  ok(r.step(state()));
  ok(r.step(state()));
});

test('memory cap boundary: exactly 65536 UTF-8 JSON bytes must fit', () => {
  const r = runner(memoryBody(65536));
  ok(r.step(state()));
  ok(r.step(state()));
});

test('memory cap: 65537 UTF-8 JSON bytes must fail', () => {
  failed(runner(memoryBody(65537)).step(state()), /64 KiB/);
});

test('memory cap: UTF-8 bytes, not character count', () => {
  rejectExecution(`memory.a=Array(12).fill(${JSON.stringify('汉'.repeat(2000))});`, /64 KiB/);
});

test('memory cap: JSON escape bytes count', () => {
  rejectExecution(`memory.a=Array(3).fill(${JSON.stringify('\u0000'.repeat(4096))});`, /64 KiB/);
});

for (const [name, body, error] of [
  ['object cycle', 'memory.self=memory;', /循环引用/],
  ['array cycle', 'const a=[];a.push(a);memory.a=a;', /循环引用/],
  ['mutual cycle', 'const a={};const b={a};a.b=b;memory.a=a;', /循环引用/],
  ['function', 'memory.f=()=>1;', /函数|非 JSON/],
  ['native token', 'memory.f=Math.random;', /函数|非 JSON/],
  ['undefined', 'memory.value=undefined;', /非 JSON/],
  ['NaN', 'memory.value=NaN;', /有限 JSON/],
  ['Infinity', 'memory.value=Infinity;', /有限 JSON/],
  ['deep nesting', 'let a=memory;for(let i=0;i<34;i++){a.next={};a=a.next;}', /记忆嵌套过深/],
  ['shared exponential DAG', 'let a={value:1};for(let i=0;i<18;i++)a={left:a,right:a};memory.a=a;', /计算预算超限|64 KiB|临时内存预算/]
]) {
  test(`memory validation: ${name}`, () => rejectExecution(body, error));
}

test('memory: valid shared references are not mistaken for cycles', () => {
  const r = runner(`
    if(!memory.a){const shared={n:7};memory.a=shared;memory.b=shared;}
    return {throttle:0,turn:0,aim:0,fire:memory.a.n===7 && memory.b.n===7};
  `);
  assert.equal(ok(r.step(state())).action.fire, true);
  assert.equal(ok(r.step(state())).action.fire, true);
});

// Explicit memory/RNG persistence, runner isolation, and atomic failed frames.
const transactionPrefix = `
  memory.count=(memory.count||0)+1;
  if(!memory.deep)memory.deep={values:[0],label:"clean"};
  memory.deep.values[0]++;
  const random=Math.random();
`;
const transactionReturn = `
  return {throttle:random,turn:memory.deep.values[0]/10,aim:memory.count/10,fire:memory.deep.label==="clean"};
`;

for (const [name, body, message] of [
  ['unknown name', 'unavailable();', /不可访问的名称/],
  ['invalid action', 'return {throttle:1,turn:0,aim:0};', /动作/],
  ['operation limit', 'while(true){}', /计算预算超限/],
  ['recursion limit', 'function f(){return f();}f();', /函数调用深度超限/],
  ['array limit', 'const a=[];a.length=4097;', /数组长度超限/],
  ['string limit', 'let s="x";while(s.length<=4096)s+=s;', /字符串长度超限/],
  ['heap limit', 'for(let i=0;i<17;i++){const a=[];a.length=4096;}', /临时内存预算超限/],
  ['memory size', `memory.blob=Array(17).fill(${JSON.stringify('x'.repeat(4096))});`, /64 KiB/],
  ['memory cycle', 'memory.cycle=memory;', /循环引用/],
  ['memory function', 'memory.callback=()=>1;', /函数|非 JSON/],
  ['memory depth', 'let p=memory;for(let i=0;i<34;i++){p.next={};p=p.next;}', /记忆嵌套过深/],
  ['readonly state', 'state.bots[0].hp=0;', /只读/]
]) {
  test(`transaction rollback: ${name} restores nested memory and RNG`, () => {
    const d = descriptor(transactionPrefix + `
      if(state.fail){
        memory.count=9;memory.deep.values[0]=9;memory.deep.label="dirty";
        Math.random();Math.random();
        ${body}
      }
    ` + transactionReturn);
    const subject = d.createRunner(0x12345678);
    const control = d.createRunner(0x12345678);
    assert.deepEqual(ok(subject.step(state())), ok(control.step(state())));
    const badState = state({ fail: true });
    const snapshot = clone(badState);
    const firstFailure = failed(subject.step(badState), message, badState);
    assert.deepEqual(failed(subject.step(badState), message, badState), firstFailure);
    assert.deepEqual(badState, snapshot);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(ok(subject.step(state())), ok(control.step(state())),
        `${name} changed committed memory, RNG, or subsequent operation counts`);
    }
  });
}

test('transaction: failure on first frame leaves empty memory and original seed', () => {
  const d = descriptor(`
    if(state.fail){memory.n=77;Math.random();unavailable();}
    memory.n=(memory.n||0)+1;
    return {throttle:Math.random(),turn:memory.n/10,aim:0,fire:true};
  `);
  const r = d.createRunner(99);
  failed(r.step(state({ fail: true })), /不可访问的名称/);
  assert.deepEqual(ok(r.step(state())), ok(d.createRunner(99).step(state())));
});

test('memory: committed state reference is a detached snapshot', () => {
  const r = runner(`
    if(!memory.position)memory.position=state.self.position;
    return {throttle:0,turn:0,aim:memory.position.x/100,fire:true};
  `);
  const firstState = state();
  near(ok(r.step(firstState)).action.aim, 0.1);
  firstState.self.position.x = 999;
  const nextState = state();
  nextState.self.position.x = 300;
  near(ok(r.step(nextState)).action.aim, 0.1);
});

test('memory: saved data becomes owned and mutable on following frames', () => {
  const r = runner(`
    if(!memory.position)memory.position=state.self.position;
    else memory.position.x++;
    return {throttle:0,turn:0,aim:memory.position.x/100,fire:true};
  `);
  const input = state();
  near(ok(r.step(input)).action.aim, 0.1);
  near(ok(r.step(input)).action.aim, 0.11);
  assert.equal(input.self.position.x, 10);
});

test('runner isolation: contestants and new rounds have separate memory/RNG', () => {
  const body = transactionPrefix + transactionReturn;
  const a = descriptor(body, 'A');
  const b = descriptor(body, 'B');
  const aRound1 = a.createRunner(42);
  const aRound2 = a.createRunner(42);
  const bRound1 = b.createRunner(42);
  const first = ok(aRound1.step(state()));
  const second = ok(aRound1.step(state()));
  assert.notDeepEqual(first.action, second.action);
  assert.deepEqual(ok(aRound2.step(state())), first);
  assert.deepEqual(ok(bRound1.step(state())), first);
  assert.deepEqual(ok(a.createRunner(42).step(state())), first);
  first.action.throttle = -1;
  first.action.turn = -1;
  assert.deepEqual(ok(aRound2.step(state())), second);
  assert.deepEqual(ok(bRound1.step(state())), second);
});

test('random: reproducible seeded sequence independent of host Math.random', () => {
  const body = 'return {throttle:Math.random(),turn:0,aim:0,fire:false};';
  const savedRandom = Math.random;
  Math.random = () => { throw new Error('host Math.random must not be used'); };
  try {
    for (const seed of [0, 1, 0xffffffff, 0x12345678]) {
      const left = runner(body, seed);
      const right = runner(body, seed);
      let value = seed >>> 0;
      for (let i = 0; i < 12; i++) {
        value = (Math.imul(1664525, value) + 1013904223) >>> 0;
        const actual = ok(left.step(state()));
        assert.equal(actual.action.throttle, value / 4294967296);
        assert.deepEqual(actual, ok(right.step(state())));
      }
    }
  } finally {
    Math.random = savedRandom;
  }
  assert.notEqual(ok(runner(body, 1).step(state())).action.throttle,
    ok(runner(body, 2).step(state())).action.throttle);
});

// One file doubles as supervisor and worker; no temporary files or game imports.
function main() {
  if (process.argv[2] === '--case') {
    const index = Number(process.argv[3]);
    const selected = tests[index];
    assert.ok(selected, `unknown case ${index}`);
    try {
      selected.run();
      process.stdout.write('PASS\n');
    } catch (error) {
      process.stderr.write(`${selected.name}\n${error.stack || error}\n`);
      process.exitCode = 1;
    }
    return;
  }

  const filterIndex = process.argv.indexOf('--filter');
  const filter = filterIndex === -1 ? '' : process.argv[filterIndex + 1];
  assert.equal(typeof filter, 'string', '--filter requires a case-name substring');
  const selected = tests.map((item, index) => ({ ...item, index })).filter(item => item.name.includes(filter));
  assert.ok(selected.length, `no tests match ${JSON.stringify(filter)}`);
  const policyPath = path.resolve(__dirname, '../lib/policy.js');
  const hash = () => createHash('sha256').update(fs.readFileSync(policyPath)).digest('hex');
  const startingHash = hash();
  process.stdout.write(`Policy: ${policyPath}\nSHA256: ${startingHash}\nNode: ${process.version}\n`);
  let passed = 0;
  let failures = 0;
  let timeouts = 0;
  const start = Date.now();
  for (const item of selected) {
    const child = spawnSync(process.execPath,
      ['--max-old-space-size=128', __filename, '--case', String(item.index)], {
        encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
        windowsHide: true, cwd: path.resolve(__dirname, '..')
      });
    if (!child.error && child.status === 0 && child.stdout.trim() === 'PASS') {
      passed++;
      process.stdout.write(`PASS ${item.name}\n`);
    } else {
      failures++;
      if (child.error && child.error.code === 'ETIMEDOUT') timeouts++;
      process.stdout.write(`FAIL ${item.name}\n`);
      process.stdout.write(child.stderr || child.stdout || String(child.error || `exit ${child.status}, signal ${child.signal}`));
      process.stdout.write('\n');
    }
  }
  const changed = hash() !== startingHash;
  if (changed) process.stdout.write('FAIL policy.js changed during this run; results do not identify one revision.\n');
  process.stdout.write(`\nRESULT: ${passed} passed, ${failures} failed, ${timeouts} timed out, ${selected.length} tests, ${Date.now() - start} ms\n`);
  process.exitCode = failures || changed ? 1 : 0;
}

main();
