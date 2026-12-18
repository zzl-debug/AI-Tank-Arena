'use strict';

const ParseStrategy = (() => {
  const acorn=typeof module!=='undefined'?require('./acorn.js'):window.acorn;
  const limits=Object.freeze({sourceBytes:65536,operations:30000,memoryBytes:65536,arrayLength:4096,stringLength:4096,heapSlots:65536,callDepth:48});
  const forbidden=new Set(['__proto__','prototype','constructor','caller','callee','arguments']);
  const supported=new Set(['FunctionExpression','ArrowFunctionExpression','FunctionDeclaration','BlockStatement','EmptyStatement','ExpressionStatement','VariableDeclaration','VariableDeclarator','Identifier','Literal','ReturnStatement','IfStatement','WhileStatement','DoWhileStatement','ForStatement','ForOfStatement','ForInStatement','BreakStatement','ContinueStatement','ArrayExpression','ObjectExpression','Property','MemberExpression','CallExpression','NewExpression','UnaryExpression','BinaryExpression','LogicalExpression','ConditionalExpression','AssignmentExpression','UpdateExpression','SequenceExpression']);
  const binary=new Map([
    ['+',(a,b)=>a+b],['-',(a,b)=>a-b],['*',(a,b)=>a*b],['/',(a,b)=>a/b],['%',(a,b)=>a%b],['**',(a,b)=>a**b],
    ['<',(a,b)=>a<b],['<=',(a,b)=>a<=b],['>',(a,b)=>a>b],['>=',(a,b)=>a>=b],['===',(a,b)=>a===b],['!==',(a,b)=>a!==b],
    ['&',(a,b)=>a&b],['|',(a,b)=>a|b],['^',(a,b)=>a^b],['<<',(a,b)=>a<<b],['>>',(a,b)=>a>>b],['>>>',(a,b)=>a>>>b]
  ]);
  const assignments=new Set(['=','+=','-=','*=','/=','%=','**=','&=','|=','^=','<<=','>>=','>>>=']);
  const encoder=new TextEncoder(),factories=new WeakSet();
  const fault=message=>{throw new Error(message);};
  function key(value) {
    if(typeof value!=='string' && typeof value!=='number') fault('属性名必须是字符串或数字');
    const k=String(value);
    if(k.length>128 || forbidden.has(k)) fault('禁止访问此属性：'+k.slice(0,40));
    return k;
  }
  function audit(root) {
    const stack=[[root,0]];
    let count=0;
    while(stack.length) {
      const [node,depth]=stack.pop();
      if(++count>8000 || depth>96) fault('策略语法树过大或嵌套过深');
      if(!supported.has(node.type)) fault(`第 ${node.loc.start.line} 行：不支持 ${node.type}`);
      if(node.async || node.generator || node.optional || node.await || node.label) fault('不支持异步、生成器、可选链或标签');
      if(node.type==='Literal' && (node.regex || node.bigint || typeof node.value==='string' && node.value.length>limits.stringLength)) fault('不支持正则、大整数或超长字符串');
      if(node.type==='VariableDeclaration' && !['let','const'].includes(node.kind)) fault('局部变量请使用 let 或 const');
      if(node.type==='VariableDeclarator' && node.id.type!=='Identifier') fault('变量声明不支持解构');
      if(node.type.includes('Function') && node.params.some(p=>p.type!=='Identifier')) fault('函数参数必须是简单名称');
      if(node.type==='Property' && (node.kind!=='init' || node.key.type==='PrivateIdentifier')) fault('不支持 getter/setter');
      if(node.type==='BinaryExpression' && !binary.has(node.operator)) fault('不支持运算符 '+node.operator);
      if(node.type==='AssignmentExpression' && !assignments.has(node.operator)) fault('不支持赋值运算符 '+node.operator);
      if(node.type==='UnaryExpression' && !['!','+','-','~','typeof','void'].includes(node.operator)) fault('不支持一元运算符 '+node.operator);
      for(const [field,value] of Object.entries(node)) {
        if(field==='loc') continue;
        if(Array.isArray(value)) {for(const child of value) if(child?.type) stack.push([child,depth+1]);}
        else if(value?.type) stack.push([value,depth+1]);
      }
    }
  }
  class Scope {
    constructor(parent=null,meter=parent?.meter) {this.parent=parent;this.bindings=new Map();this.meter=meter;}
    declare(name,value,constant=false) {
      this.meter(true);
      if(this.bindings.has(name)) fault('重复声明：'+name);
      this.bindings.set(name,{value,constant});
    }
    find(name) {
      for(let env=this;env;env=env.parent) {this.meter();if(env.bindings.has(name)) return env.bindings.get(name);}
      return null;
    }
    get(name,optional=false) {
      const slot=this.find(name);
      if(!slot && !optional) fault('不可访问的名称：'+name);
      return slot?.value;
    }
    set(name,value) {
      const slot=this.find(name);
      if(!slot || slot.constant) fault('不能修改此变量：'+name);
      slot.value=value;return value;
    }
    iteration() {
      const env=new Scope(this.parent,this.meter);
      for(const [name,slot] of this.bindings) env.declare(name,slot.value,slot.constant);
      return env;
    }
  }
  function execute(fn,state,saved,initialRandom) {
    let operations=0,heap=0,depth=0,random=initialRandom;
    const owned=new WeakSet(),callables=new WeakMap();
    function spend(n=1) {
      operations+=n;
      if(operations>limits.operations) fault('计算预算超限（30000 操作）');
    }
    function claim(n=1) {
      heap+=n;
      if(heap>limits.heapSlots) fault('临时内存预算超限');
    }
    function text(s) {
      if(s.length>limits.stringLength) fault('字符串长度超限');
      spend(Math.ceil(s.length/16));claim(Math.ceil(s.length/16));return s;
    }
    function primitive(v) {
      if(v!==null && (typeof v==='object' || typeof v==='function')) fault('不允许对象隐式转换');
      if(typeof v==='string')spend(Math.ceil(v.length/16));
      return v;
    }
    function array(items=[]) {
      if(items.length>limits.arrayLength) fault('数组长度超限');
      claim(items.length+1);const a=Array.from(items);owned.add(a);return a;
    }
    function record() {claim();const obj=Object.create(null);owned.add(obj);return obj;}
    function callable(info) {claim();const value=Object.freeze(Object.create(null));callables.set(value,info);return value;}
    const native=f=>callable({native:f});
    function mutable(obj) {
      if(!obj || !owned.has(obj) || callables.has(obj)) fault('状态为只读，不能修改');
    }
    function set(obj,k,value) {
      spend();k=key(k);mutable(obj);
      if(Array.isArray(obj)) {
        if(k==='length') {
          if(!Number.isInteger(value) || value<0 || value>limits.arrayLength) fault('数组长度超限');
          claim(Math.max(0,value-obj.length));obj.length=value;return value;
        }
        if(!/^(0|[1-9]\d*)$/.test(k) || Number(k)>=limits.arrayLength) fault('数组只能使用有效下标');
        claim(Math.max(0,Number(k)+1-obj.length));
      } else if(!Object.hasOwn(obj,k)) {claim();}
      obj[k]=value;return value;
    }
    function keys(obj) {
      if(!obj || typeof obj!=='object' || callables.has(obj)) fault('需要数据对象');
      const list=Object.keys(obj);spend(list.length);return list;
    }
    function own(obj,k) {
      const descriptor=Object.getOwnPropertyDescriptor(obj,k);
      if(descriptor && !Object.hasOwn(descriptor,'value')) fault('不能访问访问器');
      return descriptor;
    }
    function get(obj,k) {
      spend();k=key(k);
      if(obj===null || obj===undefined) fault('不能读取空值属性');
      if(callables.has(obj)) fault('函数内部不可访问');
      if(typeof obj==='string') {
        if(k==='length') return obj.length;
        if(/^(0|[1-9]\d*)$/.test(k)) return obj[Number(k)];
        const methods={
          charAt:i=>obj.charAt(Number(primitive(i))),charCodeAt:i=>obj.charCodeAt(Number(primitive(i))),
          slice:(a,b)=>text(obj.slice(Number(primitive(a)),b===undefined?undefined:Number(primitive(b)))),
          substring:(a,b)=>text(obj.substring(Number(primitive(a)),b===undefined?undefined:Number(primitive(b)))),
          indexOf:(s,i)=>{spend(obj.length);return obj.indexOf(String(primitive(s)),Number(primitive(i))||0);},
          includes:s=>{spend(obj.length);return obj.includes(String(primitive(s)));},
          startsWith:s=>obj.startsWith(String(primitive(s))),endsWith:s=>obj.endsWith(String(primitive(s)))
        };
        if(Object.hasOwn(methods,k)) return native(methods[k]);
        return undefined;
      }
      if(typeof obj!=='object') return undefined;
      const descriptor=own(obj,k);
      if(descriptor) return descriptor.value;
      if(Array.isArray(obj)) {
        const methods={
          push:(...values)=>{mutable(obj);for(const v of values) set(obj,obj.length,v);return obj.length;},
          pop:()=>{mutable(obj);spend();return Array.prototype.pop.call(obj);},
          shift:()=>{mutable(obj);spend(obj.length);return Array.prototype.shift.call(obj);},
          unshift:(...values)=>{mutable(obj);spend(obj.length+values.length);if(obj.length+values.length>limits.arrayLength) fault('数组长度超限');claim(values.length);return Array.prototype.unshift.apply(obj,values);},
          slice:(a,b)=>{const values=[];claim(obj.length);for(let i=0;i<obj.length;i++)values.push(get(obj,i));return array(values.slice(Number(primitive(a))||0,b===undefined?undefined:Number(primitive(b))));},
          fill:(value,a,b)=>{mutable(obj);spend(obj.length);Array.prototype.fill.call(obj,value,Number(primitive(a))||0,b===undefined?obj.length:Number(primitive(b)));return obj;},
          indexOf:value=>{for(let i=0;i<obj.length;i++){spend();const d=own(obj,String(i));if(d && d.value===value)return i;}return -1;},
          includes:value=>{for(let i=0;i<obj.length;i++){const item=get(obj,i);if(item===value || Number.isNaN(item) && Number.isNaN(value))return true;}return false;},
          map:callback=>{const out=array();for(let i=0,n=obj.length;i<n;i++){spend();set(out,i,invoke(callback,[get(obj,i),i,obj]));}return out;},
          filter:callback=>{const out=array();for(let i=0,n=obj.length;i<n;i++){spend();const value=get(obj,i);if(invoke(callback,[value,i,obj]))set(out,out.length,value);}return out;},
          reduce:(callback,...rest)=>{if(!obj.length && !rest.length)fault('空数组缺少初值');let value=rest.length?rest[0]:get(obj,0);for(let i=rest.length?0:1,n=obj.length;i<n;i++){spend();value=invoke(callback,[value,get(obj,i),i,obj]);}return value;},
          sort:callback=>{mutable(obj);for(let i=1;i<obj.length;i++){const value=obj[i];let j=i-1;while(j>=0){spend();const compare=callback===undefined?(operation('>',String(primitive(obj[j])),String(primitive(value)))?1:-1):Number(primitive(invoke(callback,[obj[j],value])));if(!(compare>0))break;set(obj,j+1,obj[j]);j--;}set(obj,j+1,value);}return obj;},
          reverse:()=>{mutable(obj);spend(obj.length);Array.prototype.reverse.call(obj);return obj;},
          join:separator=>{const sep=separator===undefined?',':String(primitive(separator));let out='';for(let i=0;i<obj.length;i++){spend();const value=get(obj,i);out=text(out+(i?sep:'')+(value===null || value===undefined?'':String(primitive(value))));}return out;}
        };
        if(Object.hasOwn(methods,k)) return native(methods[k]);
      }
      return undefined;
    }
    function copy(value) {
      let bytes=0;
      const visiting=new Set();
      function walk(v,d) {
        spend();
        if(d>32) fault('记忆嵌套过深');
        if(v===null || typeof v==='boolean' || typeof v==='number') {
          if(typeof v==='number' && !Number.isFinite(v)) fault('记忆必须是有限 JSON 数据');
          bytes+=JSON.stringify(v).length;return v;
        }
        if(typeof v==='string') {text(v);bytes+=encoder.encode(JSON.stringify(v)).length;return v;}
        if(!v || typeof v!=='object' || callables.has(v) || visiting.has(v)) fault('记忆不能含函数、循环引用或非 JSON 数据');
        visiting.add(v);
        const isArray=Array.isArray(v),out=isArray?array():record();
        const list=isArray?Array.from({length:v.length},(_,i)=>String(i)):keys(v);
        if(list.length>limits.arrayLength) fault('记忆容器过大');
        bytes+=2+Math.max(0,list.length-1);
        for(const k of list) {
          key(k);if(!isArray)bytes+=encoder.encode(JSON.stringify(k)).length+1;
          const value=own(v,k)?.value;
          set(out,k,walk(value,d+1));
          if(bytes>limits.memoryBytes) fault('跨帧记忆超过 64 KiB');
        }
        visiting.delete(v);return out;
      }
      const out=walk(value,0);
      if(bytes>limits.memoryBytes) fault('跨帧记忆超过 64 KiB');
      return out;
    }
    const global=new Scope(null,allocate=>{spend();if(allocate)claim();});
    const math=Object.create(null);
    for(const name of ['abs','min','max','floor','ceil','round','trunc','sqrt','cbrt','sign','sin','cos','tan','asin','acos','atan','atan2','hypot','pow','exp','log','log2','log10']) {
      math[name]=native((...args)=>{spend(args.length);return Math[name](...args.map(v=>Number(primitive(v))));});
    }
    for(const name of ['PI','E','SQRT2','LN2','LN10']) math[name]=Math[name];
    math.random=native(()=>{random=(Math.imul(1664525,random)+1013904223)>>>0;return random/4294967296;});
    global.declare('Math',math,true);
    const makeArray=native((...args)=>{
      if(args.length===1 && typeof args[0]==='number') {
        const n=args[0];if(!Number.isInteger(n) || n<0 || n>limits.arrayLength)fault('数组长度超限');
        spend(n);return array(Array(n).fill(null));
      }
      return array(args);
    });
    const arrayObject=Object.create(null);
    arrayObject.isArray=native(v=>Array.isArray(v));
    arrayObject.from=native((input,callback)=>{
      if(!Array.isArray(input) && typeof input!=='string')fault('Array.from 仅支持数组或字符串');
      const out=array();for(let i=0;i<input.length;i++){spend();const value=get(input,i);set(out,i,callback===undefined?value:invoke(callback,[value,i]));}return out;
    });
    const object=Object.create(null);
    object.keys=native(obj=>array(keys(obj)));
    object.values=native(obj=>array(keys(obj).map(k=>get(obj,k))));
    object.entries=native(obj=>array(keys(obj).map(k=>array([k,get(obj,k)]))));
    global.declare('Object',object,true);
    global.declare('Array',arrayObject,true);
    const number=Object.create(null);
    number.isFinite=native(v=>Number.isFinite(v));number.isInteger=native(v=>Number.isInteger(v));number.isNaN=native(v=>Number.isNaN(v));
    global.declare('Number',number,true);
    global.declare('Infinity',Infinity,true);global.declare('NaN',NaN,true);global.declare('undefined',undefined,true);
    function operation(op,a,b) {
      spend(1+Math.ceil((typeof a==='string'?a.length:0)/16)+Math.ceil((typeof b==='string'?b.length:0)/16));
      if(op==='===' || op==='!==') return binary.get(op)(a,b);
      primitive(a);primitive(b);
      if(op==='+' && (typeof a==='string' || typeof b==='string')) {
        const left=String(a),right=String(b);
        if(left.length+right.length>limits.stringLength) fault('字符串长度超限');
        return text(left+right);
      }
      return binary.get(op)(a,b);
    }
    function reference(node,env) {
      if(node.type==='Identifier') return {read:()=>env.get(node.name),write:v=>env.set(node.name,v)};
      if(node.type!=='MemberExpression') fault('无效的赋值目标');
      const obj=evaluate(node.object,env),k=node.computed?evaluate(node.property,env):node.property.name;
      return {read:()=>get(obj,k),write:v=>set(obj,k,v)};
    }
    function makeFunction(node,env) {return callable({node,env});}
    function invoke(value,args) {
      spend();
      if(++depth>limits.callDepth)fault('函数调用深度超限');
      try {
        const info=callables.get(value);
        if(!info) fault('只能调用沙箱内函数');
        if(info.native) return info.native(...args);
        const env=new Scope(info.env);
        if(info.node.type==='FunctionExpression' && info.node.id)env.declare(info.node.id.name,value,true);
        info.node.params.forEach((p,i)=>env.declare(p.name,args[i]));
        if(info.node.body.type!=='BlockStatement')return evaluate(info.node.body,env);
        const result=statement(info.node.body,env);
        if(result && result.type!=='return')fault('break/continue 必须位于循环中');
        return result?.value;
      } finally {depth--;}
    }
    function evaluate(node,env) {
      spend();
      switch(node.type) {
        case 'Literal':return node.value;
        case 'Identifier':return env.get(node.name);
        case 'ArrayExpression':{const out=array();for(const item of node.elements)set(out,out.length,item?evaluate(item,env):null);return out;}
        case 'ObjectExpression':{const out=record();for(const p of node.properties)set(out,p.computed?evaluate(p.key,env):p.key.name??p.key.value,evaluate(p.value,env));return out;}
        case 'FunctionExpression':case 'ArrowFunctionExpression':return makeFunction(node,env);
        case 'MemberExpression':return get(evaluate(node.object,env),node.computed?evaluate(node.property,env):node.property.name);
        case 'CallExpression':case 'NewExpression':{
          const isArray=node.callee.type==='Identifier' && node.callee.name==='Array' && env.get('Array')===arrayObject;
          if(node.type==='NewExpression' && !isArray)fault('只能构造 Array');
          const target=isArray?makeArray:evaluate(node.callee,env);
          return invoke(target,node.arguments.map(arg=>evaluate(arg,env)));
        }
        case 'BinaryExpression':return operation(node.operator,evaluate(node.left,env),evaluate(node.right,env));
        case 'LogicalExpression':{const left=evaluate(node.left,env);return node.operator==='&&'?(left?evaluate(node.right,env):left):node.operator==='||'?(left?left:evaluate(node.right,env)):(left??evaluate(node.right,env));}
        case 'UnaryExpression':{
          if(node.operator==='typeof' && node.argument.type==='Identifier') {const v=env.get(node.argument.name,true);return callables.has(v)?'function':typeof v;}
          const value=evaluate(node.argument,env);
          switch(node.operator) {case '!':return !value;case 'void':return undefined;case 'typeof':return callables.has(value)?'function':typeof value;case '+':return +primitive(value);case '-':return -primitive(value);case '~':return ~primitive(value);}
          break;
        }
        case 'ConditionalExpression':return evaluate(evaluate(node.test,env)?node.consequent:node.alternate,env);
        case 'AssignmentExpression':{const ref=reference(node.left,env);if(node.operator==='=')return ref.write(evaluate(node.right,env));const old=ref.read(),value=evaluate(node.right,env);return ref.write(operation(node.operator.slice(0,-1),old,value));}
        case 'UpdateExpression':{const ref=reference(node.argument,env),old=Number(primitive(ref.read())),value=old+(node.operator==='++'?1:-1);ref.write(value);return node.prefix?value:old;}
        case 'SequenceExpression':{let result;for(const part of node.expressions)result=evaluate(part,env);return result;}
      }
      fault('不支持的表达式：'+node.type);
    }
    function block(nodes,parent) {
      const env=new Scope(parent);
      for(const node of nodes) if(node.type==='FunctionDeclaration')env.declare(node.id.name,makeFunction(node,env));
      for(const node of nodes) {const result=statement(node,env);if(result)return result;}
      return null;
    }
    function statement(node,env) {
      spend();
      switch(node.type) {
        case 'EmptyStatement':case 'FunctionDeclaration':return null;
        case 'BlockStatement':return block(node.body,env);
        case 'ExpressionStatement':evaluate(node.expression,env);return null;
        case 'VariableDeclaration':for(const d of node.declarations)env.declare(d.id.name,d.init?evaluate(d.init,env):undefined,node.kind==='const');return null;
        case 'ReturnStatement':return {type:'return',value:node.argument?evaluate(node.argument,env):undefined};
        case 'BreakStatement':return {type:'break'};
        case 'ContinueStatement':return {type:'continue'};
        case 'IfStatement':return evaluate(node.test,env)?statement(node.consequent,env):node.alternate?statement(node.alternate,env):null;
        case 'WhileStatement':case 'DoWhileStatement':{
          let first=true;
          while(node.type==='DoWhileStatement' && first || evaluate(node.test,env)) {
            spend();first=false;const result=statement(node.body,env);
            if(result?.type==='return')return result;
            if(result?.type==='break')break;
          }
          return null;
        }
        case 'ForStatement':{
          let loop=new Scope(env);
          if(node.init){if(node.init.type==='VariableDeclaration')statement(node.init,loop);else evaluate(node.init,loop);}
          while(!node.test || evaluate(node.test,loop)) {
            spend();const result=statement(node.body,loop);
            if(result?.type==='return')return result;
            if(result?.type==='break')break;
            loop=loop.iteration();if(node.update)evaluate(node.update,loop);
          }
          return null;
        }
        case 'ForOfStatement':case 'ForInStatement':{
          const input=evaluate(node.right,env);
          if(node.type==='ForOfStatement' && !Array.isArray(input) && typeof input!=='string')fault('for-of 只支持数组或字符串');
          const list=node.type==='ForInStatement'?keys(input):input;
          for(let i=0;i<list.length;i++) {
            spend();const loop=new Scope(env),value=get(list,i);
            if(node.left.type==='VariableDeclaration')loop.declare(node.left.declarations[0].id.name,value,node.left.kind==='const');
            else reference(node.left,env).write(value);
            const result=statement(node.body,loop);
            if(result?.type==='return')return result;
            if(result?.type==='break')break;
          }
          return null;
        }
      }
      fault('不支持的语句：'+node.type);
    }
    try {
      const memory=copy(saved);
      const result=invoke(makeFunction(fn,global),[state,memory]);
      if(!result || typeof result!=='object' || Array.isArray(result) || callables.has(result)) fault('update 必须返回动作对象');
      const names=keys(result);
      if(names.length!==4 || names.some(k=>!['throttle','turn','aim','fire'].includes(k)))fault('动作必须且只能包含 throttle、turn、aim、fire');
      const action={throttle:get(result,'throttle'),turn:get(result,'turn'),aim:get(result,'aim'),fire:get(result,'fire')};
      if(!Number.isFinite(action.throttle) || Math.abs(action.throttle)>1 || !Number.isFinite(action.turn) || Math.abs(action.turn)>1 || !Number.isFinite(action.aim) || typeof action.fire!=='boolean')fault('动作值无效：油门/转向范围 -1..1，aim 为有限弧度，fire 为布尔值');
      action.aim=Math.atan2(Math.sin(action.aim),Math.cos(action.aim));
      const next=copy(memory);
      return {action,memory:next,random,operations,error:null};
    } catch(error) {
      return {action:{throttle:0,turn:0,aim:state.self.turret,fire:false},operations:Math.min(operations,limits.operations),error:error.message || '策略执行失败'};
    }
  }
  function policy(source,name) {
    if(typeof source!=='string' || source.length>limits.sourceBytes || encoder.encode(source).length>limits.sourceBytes) fault('策略文件不能超过 64 KiB');
    let tree;
    try {tree=acorn.parse(source,{ecmaVersion:2022,locations:true});}
    catch(error) {fault('策略语法错误：'+error.message);}
    const statements=tree.body.filter(n=>n.type!=='EmptyStatement');
    if(statements[0]?.directive==='use strict')statements.shift();
    const assign=statements[0]?.expression;
    if(statements.length!==1 || assign?.type!=='AssignmentExpression' || assign.operator!=='=' || assign.left.type!=='MemberExpression' || assign.left.computed || assign.left.object.name!=='module' || assign.left.property.name!=='exports' || assign.right.type!=='ObjectExpression')fault('请使用 module.exports = { update(state, memory) { ... } };');
    const properties=assign.right.properties,method=properties[0];
    if(properties.length!==1 || method.type!=='Property' || !method.method || method.computed || method.key.name!=='update' || method.kind!=='init')fault('旧 score/fire 接口已移除；必须只提供 update(state, memory) 方法');
    const fn=method.value;
    if(fn.params.length!==2 || fn.params.some(p=>p.type!=='Identifier'))fault('update 需要 state 和 memory 两个参数');
    audit(fn);
    const createRunner=seed=>{
      let memory=Object.create(null),random=seed>>>0;
      return Object.freeze({step(state) {
        const result=execute(fn,state,memory,random);
        if(!result.error){memory=result.memory;random=result.random;}
        return {action:result.action,operations:result.operations,error:result.error};
      }});
    };
    factories.add(createRunner);
    return Object.freeze({name,createRunner});
  }
  policy.isStrategy=value=>!!value && factories.has(value.createRunner);
  policy.limits=limits;
  return policy;
})();

if(typeof module!=='undefined')module.exports=ParseStrategy;
