'use strict';
const assert = require('node:assert/strict');
const policy = require('../lib/policy.js');
const A = require('../src/game.js');
const {create,step,players,W,H,LIMIT} = A;
const count = Number(process.argv[2] || 100);
const start = Number(process.argv[3] || 1147);
assert(Number.isInteger(start) && start>=1000 && start<=9999, '起始地图编号应为 1000–9999 的整数');
assert(Number.isInteger(count) && count>0 && count<=9000, '模拟局数应为 1–9000 的整数');
assert(players.length>=2 && players.every(p=>policy.isStrategy(p)));
assert.equal(new Set(players.map(p=>p.name)).size,players.length);

const epsilon=1e-8;
const neutralBody='return {throttle:0,turn:0,aim:state.self.turret,fire:false};';
const neutralPolicy=policy(`module.exports={update(state,memory){${neutralBody}}}`,'Neutral');
const wrap=value=>Math.atan2(Math.sin(value),Math.cos(value));
function near(actual,expected,message='数值应相等') {
  assert(Number.isFinite(actual) && Math.abs(actual-expected)<epsilon,`${message}: ${actual} / ${expected}`);
}
function sharedRoster(n,descriptor=neutralPolicy) {
  return A.roster(Array.from({length:n},(_,i)=>({name:`${descriptor.name}-${i}`,strategy:0})),[descriptor]);
}
function testGame(body=neutralBody,other=neutralBody) {
  const choices=[body,other].map((source,i)=>policy(`module.exports={update(state,memory){${source}}}`,`Test-${i}`));
  return create(1147,A.roster(choices.map((p,strategy)=>({name:p.name,strategy})),choices));
}
function place(bot,x,y,angle=0,turret=angle) {
  Object.assign(bot,{x,y,cell:Math.floor(y)*W+Math.floor(x),angle,turret,vx:0,vy:0});
}
function advance(g,frames,control) {
  for(let i=0;i<frames;i++) step(g,control);
}
function pose(bot) {
  return {x:bot.x,y:bot.y,angle:bot.angle,turret:bot.turret,shots:bot.shots};
}
function stopped(bot,before,message) {
  near(bot.x,before.x,message);near(bot.y,before.y,message);
  near(wrap(bot.angle-before.angle),0,message);near(wrap(bot.turret-before.turret),0,message);
  assert.equal(bot.shots,before.shots,message);
  near(bot.vx,0,message);near(bot.vy,0,message);
}

// 每个物理帧检查边界、墙体/坦克碰撞、速度、射击间隔和普通示例的预算健康。
function runMatch(g) {
  assert(!g.map.distances[0].includes(Infinity));
  while(!g.over) {
    const before=g.bots.map(b=>({...pose(b),alive:b.alive,lastShot:b.lastShot}));
    step(g);
    assert(g.tick<=LIMIT);
    assert.equal(g.faults.length,0,'内置示例或中立策略不应发生决策错误');
    for(const b of g.bots) {
      const old=before[b.id];
      assert(b.x>=A.RADIUS-epsilon && b.x<=W-A.RADIUS+epsilon && b.y>=A.RADIUS-epsilon && b.y<=H-A.RADIUS+epsilon);
      assert.equal(b.cell,Math.floor(b.y)*W+Math.floor(b.x));
      const left=Math.floor(b.x-A.RADIUS+epsilon),right=Math.floor(b.x+A.RADIUS-epsilon);
      const top=Math.floor(b.y-A.RADIUS+epsilon),bottom=Math.floor(b.y+A.RADIUS-epsilon);
      if(left!==right) assert(!g.map.v[top][right] && !g.map.v[bottom][right],'坦克不能穿过竖墙');
      if(top!==bottom) assert(!g.map.h[bottom][left] && !g.map.h[bottom][right],'坦克不能穿过横墙');
      if(b.alive) for(const a of g.bots) if(a.alive && a.id<b.id) assert(Math.hypot(a.x-b.x,a.y-b.y)>=.5-epsilon);
      assert(Math.hypot(b.x-old.x,b.y-old.y)<=A.SPEED/A.FPS+epsilon);
      near(b.vx,(b.x-old.x)*A.FPS);near(b.vy,(b.y-old.y)*A.FPS);
      assert(Math.abs(wrap(b.angle-old.angle))<=A.TURN_SPEED/A.FPS+epsilon);
      assert(Math.abs(wrap(b.turret-old.turret))<=A.TURRET_SPEED/A.FPS+epsilon);
      if(!old.alive) stopped(b,pose(old),'已淘汰坦克不能继续行动');
      assert(b.shots===old.shots || b.shots===old.shots+1);
      if(b.shots>old.shots) {
        assert.equal(b.lastShot,g.tick-1,'lastShot 是发射开始帧，不是 step 后的 tick');
        assert(b.lastShot-old.lastShot>=A.COOLDOWN*A.FPS);
      }
      assert.equal(b.errors,0);assert.equal(b.disabled,false);
      assert(Number.isSafeInteger(b.decisionOps) && b.decisionOps>=0 && b.decisionOps<=30000);
    }
    for(const d of g.bullets) {
      assert(d.x>=0 && d.x<W && d.y>=0 && d.y<H);
      near(Math.hypot(d.vx,d.vy),A.BULLET_SPEED/A.FPS);
      assert(Number.isInteger(d.life) && d.life>0 && d.life<=A.BULLET_LIFE*A.FPS);
    }
  }
  const alive=g.bots.filter(b=>b.alive);
  assert(alive.length<=1 || g.tick===LIMIT);
  assert.equal(g.events.length,g.bots.length-alive.length);
  for(const b of g.bots) assert.equal(b.kos,g.events.filter(e=>e.by===b.id && e.out!==b.id).length);
  assert.equal(new Set(g.events.map(e=>e.out)).size,g.events.length);
  for(const event of g.events) {
    assert(Number.isInteger(event.tick) && event.tick>0 && event.tick<=g.tick);
    assert(g.bots[event.by] && g.bots[event.out] && !g.bots[event.out].alive);
  }
  const ranked=alive.slice().sort((a,b)=>b.kos-a.kos);
  const winner=ranked.length && (ranked.length===1 || ranked[0].kos>ranked[1].kos) ? ranked[0].id : null;
  assert.equal(g.winner,winner);
  const finalState=A.observe(g,0);
  step(g,{id:0,x:W/2,y:H/2});
  assert.deepEqual(A.observe(g,0),finalState,'结束后 step 不应再改变对局');
  return g;
}
function match(seed,entrants=players,options) {
  return runMatch(create(seed,entrants,options));
}

// 只接受解析后的 descriptor；不直接执行策略方法或构造原生 runner。
assert.throws(()=>A.roster([{name:'One',strategy:0}]),/数量/);
assert.throws(()=>A.roster([{name:'One',strategy:0},{name:'one ',strategy:1}]),/重复/);
assert.throws(()=>A.roster([{name:'A1',strategy:0},{name:'ａ1',strategy:1}]),/重复/);
assert.throws(()=>A.roster([{name:'A'.repeat(25),strategy:0},{name:'B',strategy:1}]),/24/);
assert.throws(()=>A.roster([{name:' ',strategy:0},{name:'B',strategy:1}]),/名字/);
assert.throws(()=>sharedRoster(W*H+1),/数量/);
assert.throws(()=>A.roster([{name:'A',strategy:0},{name:'B',strategy:1}],[neutralPolicy]),/策略/);
assert.throws(()=>create(1147,[{name:'A'},{name:'B'}]),/策略/);
const descriptors=['First','Second'].map(name=>policy(`module.exports={update(state,memory){${neutralBody}}}`,name));
const imported=A.roster([{name:'Model-1.2-Example',strategy:0},{name:'B',strategy:1}],descriptors);
assert(imported.every(p=>policy.isStrategy(p)));
const parsed=create(3011,descriptors);
advance(parsed,4);
assert(parsed.bots.every(b=>b.errors===0 && b.shots===0));
assert.throws(()=>create(3011,[descriptors[0],descriptors[0]]),/重复/);

// observe 完整、只读、没有运行器/记忆/源码；所有速度和时长使用格/秒与秒。
{
  const g=testGame();
  g.tick=90;
  Object.assign(g.bots[0],{vx:3,vy:-1.5,lastShot:60,kos:1,shots:2});
  g.bots[1].alive=false;
  g.bullets.push({id:7,x:4.5,y:3.5,vx:A.BULLET_SPEED/A.FPS,vy:0,owner:0,life:180,bounced:true,trail:[]});
  g.events.push({tick:30,by:0,out:1,x:g.bots[1].x,y:g.bots[1].y});
  const state=A.observe(g,0);
  assert.deepEqual(Object.keys(state).sort(),['version','tick','time','dt','width','height','seed','mapId','rotation','self','bots','bullets','map','events','rules'].sort());
  assert.equal(state.version,2);assert.equal(state.tick,90);near(state.time,1.5);near(state.dt,.05);
  assert.equal(state.width,W);assert.equal(state.height,H);assert.equal(state.seed,1147);
  assert.equal(state.mapId,'random');assert.equal(state.rotation,0);
  assert.equal(state.self,state.bots[0]);assert.equal(state.bots.length,g.bots.length);
  for(const [i,b] of state.bots.entries()) {
    assert.deepEqual(Object.keys(b).sort(),['id','name','x','y','angle','turret','vx','vy','alive','kos','shots','cooldown'].sort());
    for(const key of ['id','x','y','angle','turret','vx','vy','alive','kos','shots']) assert.equal(b[key],g.bots[i][key]);
    assert.equal(b.name,g.players[i].name);
  }
  near(state.self.vx,3);near(state.self.vy,-1.5);near(state.self.cooldown,.3);
  assert.deepEqual(Object.keys(state.bullets[0]).sort(),['id','x','y','vx','vy','owner','life','bounced'].sort());
  near(state.bullets[0].vx,A.BULLET_SPEED);near(state.bullets[0].vy,0);near(state.bullets[0].life,3);
  assert.equal(state.bullets[0].id,7);assert.equal(state.bullets[0].owner,0);assert.equal(state.bullets[0].bounced,true);
  assert.deepEqual(state.events,g.events);assert.deepEqual(state.map,g.map);
  assert.notEqual(state.map.h,g.map.h);assert.notEqual(state.bots[0],g.bots[0]);
  assert.deepEqual(state.rules,{fps:A.FPS,decisionHz:20,speed:A.SPEED,turnSpeed:A.TURN_SPEED,
    turretSpeed:A.TURRET_SPEED,radius:A.RADIUS,hitRadius:.232,bulletSpeed:A.BULLET_SPEED,
    bulletLife:6,fireCooldown:.8,shotOffset:.25,limitSeconds:60,operations:30000,memoryBytes:64*1024});
  const seen=new Set(),privateKeys=new Set(['runner','createRunner','controllers','memory','source','code']);
  function frozenData(value) {
    assert.notEqual(typeof value,'function','观察只能包含数据');
    if(!value || typeof value!=='object' || seen.has(value)) return;
    seen.add(value);assert(Object.isFrozen(value),'观察的每一层都必须冻结');
    for(const [key,child] of Object.entries(value)) {
      assert(!privateKeys.has(key),`观察泄漏私有字段 ${key}`);
      frozenData(child);
    }
  }
  frozenData(state);
  assert.throws(()=>{state.self.x=0;},TypeError);
  assert.throws(()=>{state.map.distances[0][0]=1;},TypeError);
  const oldX=state.self.x,oldBulletX=state.bullets[0].x;
  g.bots[0].x+=.1;g.bullets[0].x+=.1;g.events[0].tick=31;
  assert.equal(state.self.x,oldX);assert.equal(state.bullets[0].x,oldBulletX);assert.equal(state.events[0].tick,30);
  assert.equal(A.observe(g,1).self.id,1);
  for(const id of [-1,.5,g.bots.length]) assert.throws(()=>A.observe(g,id),/选手/);
}

// 全中立完整局不会自动驾驶、转身、瞄准或开火。
{
  const g=create(1147,sharedRoster(2)),before=g.bots.map(pose);
  runMatch(g);
  assert.equal(g.tick,LIMIT);assert.equal(g.winner,null);
  g.bots.forEach((b,i)=>stopped(b,before[i],'中立动作不应触发任何自主行为'));
  assert.equal(g.bullets.length,0);assert.equal(g.events.length,0);
}
for(const throttle of [-1,-.5,.5,1]) {
  const g=testGame(`return {throttle:${throttle},turn:0,aim:state.self.turret,fire:false};`);
  const b=g.bots[0];place(b,2.5,1.5,0,-.7);
  for(let frame=1;frame<=3;frame++) {
    step(g);
    near(b.x,2.5+frame*throttle*A.SPEED/A.FPS);near(b.y,1.5);
    near(b.vx,throttle*A.SPEED);near(b.vy,0);near(b.angle,0);near(b.turret,-.7);
    assert.equal(b.errors,0);
  }
}
for(const test of [
  {turn:1,aim:-.7,body:0,turret:-.7,frames:6},
  {turn:0,aim:Math.PI/2,body:-.7,turret:0,frames:10},
  {turn:-.5,aim:-Math.PI/2,body:0,turret:0,frames:9},
  {turn:1,aim:-Math.PI+.05,body:Math.PI-.1,turret:Math.PI-.05,frames:2}
]) {
  const g=testGame(`return {throttle:0,turn:${test.turn},aim:${test.aim},fire:false};`),b=g.bots[0];
  place(b,2.5,1.5,test.body,test.turret);
  let body=test.body,turret=test.turret;
  for(let i=0;i<test.frames;i++) {
    body=wrap(body+test.turn*A.TURN_SPEED/A.FPS);
    const delta=wrap(test.aim-turret),limit=A.TURRET_SPEED/A.FPS;
    turret=wrap(turret+Math.max(-limit,Math.min(limit,delta)));
    step(g);
    near(wrap(b.angle-body),0,'turn 只控制车身并按车身限速');
    near(wrap(b.turret-turret),0,'aim 独立控制炮塔并按炮塔限速');
    near(b.x,2.5);near(b.y,1.5);assert.equal(b.errors,0);
  }
}

// memory 计数使额外调用可见；油门、转向、瞄准、开火在两个决策之间保持。
{
  const g=testGame(`memory.calls=(memory.calls || 0)+1;
    const direction=memory.calls%2===1 ? 1 : -1;
    return {throttle:direction,turn:direction*.25,aim:direction,fire:memory.calls===1};`);
  const b=g.bots[0];place(b,2.5,1.5);b.lastShot=-(A.COOLDOWN*A.FPS-2);
  let x=b.x,y=b.y,body=0,turret=0;
  for(let frame=0;frame<9;frame++) {
    const direction=Math.floor(frame/3)%2===0 ? 1 : -1;
    body=wrap(body+direction*.25*A.TURN_SPEED/A.FPS);
    turret+=Math.max(-A.TURRET_SPEED/A.FPS,Math.min(A.TURRET_SPEED/A.FPS,direction-turret));
    x+=direction*Math.cos(body)*A.SPEED/A.FPS;y+=direction*Math.sin(body)*A.SPEED/A.FPS;
    step(g);
    near(b.x,x,'每 3 帧仅决策一次');near(b.y,y);near(b.angle,body);near(b.turret,turret);
    assert.equal(b.shots,frame<2 ? 0 : 1,'保持 fire 后可在非决策帧结束冷却并开火');
    if(frame>=2) assert.equal(b.lastShot,2);
    assert.equal(b.errors,0);assert(b.decisionOps>0 && b.decisionOps<=30000);
  }
}

// 所有选手在 tick 0/3/6 看到同一个物理帧，包含上帧速度，而非前一选手已移动后的数据。
{
  const positions=[[4.5,2.5],[6.5,2.5],[6.5,4.5],[4.5,4.5]];
  const velocities=[[3,0],[0,3],[-3,0],[0,-3]];
  const descriptor=policy(`module.exports={update(state,memory){
    const positions=${JSON.stringify(positions)},velocities=${JSON.stringify(velocities)};
    let correct=state.self===state.bots[state.self.id] && state.bots.length===4 &&
      state.time===state.tick/60 && state.dt===.05 && state.width===11 && state.height===7 &&
      state.mapId==='plaza' && state.rotation===0 && state.seed===1147 &&
      state.rules.operations===30000 && state.rules.memoryBytes===65536 &&
      state.map.links.length===77 && state.map.distances.length===77;
    for(let i=0;i<state.bots.length;i++) {
      const b=state.bots[i],v=velocities[i],p=positions[i];
      correct=correct && Math.abs(b.x-p[0]-v[0]*state.time)<.00000001 &&
        Math.abs(b.y-p[1]-v[1]*state.time)<.00000001 &&
        Math.abs(b.vx-(state.tick===0 ? 0 : v[0]))<.00000001 &&
        Math.abs(b.vy-(state.tick===0 ? 0 : v[1]))<.00000001;
    }
    return {throttle:correct ? 1 : NaN,turn:0,aim:state.self.turret,fire:false};
  }}`,'SameFrame');
  const g=create(1147,sharedRoster(4,descriptor),{mapId:'plaza'});
  g.bots.forEach((b,i)=>place(b,...positions[i],Math.atan2(velocities[i][1],velocities[i][0])));
  for(let frame=1;frame<=7;frame++) {
    step(g);
    for(const b of g.bots) {
      assert.equal(b.errors,0,`选手 ${b.id} 未看到统一的同帧状态`);
      near(b.x,positions[b.id][0]+velocities[b.id][0]*frame/A.FPS);
      near(b.y,positions[b.id][1]+velocities[b.id][1]*frame/A.FPS);
    }
  }
}

// 首发发生在 tick=0；炮口和弹速使用本帧实际炮塔角度，而非尚未转到的 aim。
{
  const g=testGame('return {throttle:0,turn:0,aim:Math.PI/2,fire:true};'),b=g.bots[0];
  place(b,2.5,1.5,-1,0);
  assert.equal(A.COOLDOWN,.8);assert.equal(A.BULLET_LIFE,6);
  step(g);
  assert.equal(g.tick,1);assert.equal(b.lastShot,0);assert.equal(b.shots,1);assert.equal(g.bullets.length,1);
  const bullet=g.bullets[0],actual=A.TURRET_SPEED/A.FPS;
  near(b.turret,actual);near(b.angle,-1);
  near(bullet.vx,Math.cos(actual)*A.BULLET_SPEED/A.FPS);
  near(bullet.vy,Math.sin(actual)*A.BULLET_SPEED/A.FPS);
  near(bullet.x-bullet.vx,b.x+.25*Math.cos(actual));
  near(bullet.y-bullet.vy,b.y+.25*Math.sin(actual));
  assert.equal(bullet.owner,b.id);assert.equal(bullet.bounced,false);
  assert.equal(bullet.life,A.BULLET_LIFE*A.FPS-1);
  near(A.observe(g,0).self.cooldown,.8-1/A.FPS);
  // 移除飞行中的弹丸，只隔离检查冷却，不让反弹淘汰射手干扰计时。
  while(g.tick<A.COOLDOWN*A.FPS) {
    g.bullets.length=0;step(g);assert.equal(b.shots,1);
  }
  near(A.observe(g,0).self.cooldown,0);
  step(g);
  assert.equal(b.shots,2);assert.equal(b.lastShot,48);assert.equal(g.tick,49);
  assert.equal(g.bullets.length,1);assert.notEqual(g.bullets[0].id,bullet.id);
}
{
  const g=testGame('return {throttle:0,turn:0,aim:0,fire:state.tick===0};'),b=g.bots[0];
  place(b,.5,.5);step(g);
  const bullet=g.bullets[0];assert(bullet);
  place(b,2.5,1.5); // 让射手离开弹道，单独验证 6 秒寿命及反弹后不续命。
  while(g.tick<A.BULLET_LIFE*A.FPS-1) {
    step(g);
    assert.equal(g.bullets.length,1);assert.equal(g.bullets[0],bullet);
    assert.equal(bullet.life,A.BULLET_LIFE*A.FPS-g.tick);
    near(Math.hypot(bullet.vx,bullet.vy),A.BULLET_SPEED/A.FPS);
  }
  assert(bullet.bounced);near(A.observe(g,0).bullets[0].life,1/A.FPS);
  step(g);
  assert.equal(g.tick,360);assert.equal(g.bullets.length,0);assert.equal(b.shots,1);
  assert(g.bots.every(bot=>bot.alive));
}
{
  const g=testGame('return {throttle:0,turn:0,aim:Math.PI,fire:state.tick===0};'),b=g.bots[0];
  place(b,.5,.5,0,Math.PI);step(g);
  const bullet=g.bullets[0];assert(bullet);
  while(!g.over && g.tick<20) step(g);
  assert(bullet.bounced && !b.alive,'真实炮弹反弹后可以自伤');
  assert.equal(g.events.length,1);assert.equal(g.events[0].by,0);assert.equal(g.events[0].out,0);
  assert(g.bots.every(bot=>bot.kos===0),'自伤不能给任何人计 KO');
  assert.equal(g.winner,1);
}
for(const mutual of [false,true]) {
  const attack='return {throttle:0,turn:0,aim:state.self.turret,fire:state.tick===0};';
  const g=testGame(attack,mutual ? attack : neutralBody);
  place(g.bots[0],.5,.5);place(g.bots[1],1.5,.5,Math.PI);
  runMatch(g);
  assert(g.tick<30);assert.equal(g.bots[0].kos,1);assert.equal(g.bots[1].alive,false);
  assert.equal(g.winner,mutual ? null : 0);
  assert.equal(g.bots[1].kos,mutual ? 1 : 0);
  assert.equal(g.bots.filter(b=>b.alive).length,mutual ? 0 : 1);
}

// 这里只测引擎对沙箱失败的处理，不重复解释器的内部安全/逃逸测试。
for(const [failure,body,message] of [
  ['runtime','const missing=null; return missing.action;',/空值|属性/],
  ['action','return {throttle:2,turn:0,aim:0,fire:false};',/动作/],
  ['budget','while(true) {}',/预算|30000/]
]) {
  const g=testGame(`if(state.tick===0) return {throttle:1,turn:.25,aim:1,fire:true}; ${body}`,
    'return {throttle:-.25,turn:0,aim:state.self.turret,fire:false};');
  const b=g.bots[0];place(b,2.5,1.5);place(g.bots[1],8.5,3.5);
  advance(g,3);
  assert.equal(b.errors,0);assert(b.x>2.5 && b.shots===1);
  const before=pose(b);
  for(let failures=1;failures<=3;failures++) {
    const tick=g.tick,otherX=g.bots[1].x;
    g.bullets.length=0;b.lastShot=-A.FPS;
    assert.doesNotThrow(()=>step(g),`${failure} 不应让整局崩溃`);
    stopped(b,before,`${failure} 失败的当前物理帧必须立即中立`);
    assert.equal(b.errors,failures);assert.equal(b.disabled,failures===3);
    assert.equal(g.faults.length,failures);
    const fault=g.faults[failures-1];
    assert.equal(fault.tick,tick);assert.equal(fault.id,0);assert.equal(fault.disabled,failures===3);
    assert.match(fault.message,message);assert.equal(b.lastError,fault.message);
    assert(b.decisionOps>0 && b.decisionOps<=30000);
    if(failure==='budget') assert.equal(b.decisionOps,30000);
    assert(g.bots[1].x<otherX && g.bots[1].errors===0 && !g.over,'失败不应阻止其他选手行动');
    advance(g,2);stopped(b,before,'非决策帧也应保持中立');
  }
  advance(g,9);
  stopped(b,before,'禁用后不再执行或恢复旧动作');
  assert.equal(b.errors,3);assert.equal(g.faults.length,3);assert.equal(b.disabled,true);
}
{
  const g=testGame(`if(state.tick===6 || state.tick===15) return {throttle:1,turn:0,aim:state.self.turret,fire:false};
    return {throttle:2,turn:0,aim:0,fire:false};`),b=g.bots[0];
  place(b,2.5,1.5);
  const failureTicks=[0,3,9,12,18,21,24];
  for(let tick=0;tick<27;tick++) {
    step(g);
    assert.equal(b.errors,failureTicks.filter(t=>t<=tick).length);
    assert.equal(b.disabled,tick>=24,'两次失败后的成功必须清零连续失败数');
    if(tick===6 || tick===15) {assert.equal(b.lastError,null);near(b.vx,A.SPEED);}
    if(failureTicks.includes(tick)) {assert.equal(typeof b.lastError,'string');near(b.vx,0);}
  }
  assert.deepEqual(g.faults.map(f=>f.tick),failureTicks);
  assert.deepEqual(g.faults.map(f=>f.disabled),[false,false,false,false,false,false,true]);
  advance(g,6);assert.equal(b.errors,7);assert.equal(g.faults.length,7);
}

// 同一算法的多个名字拥有独立 memory；新局、并行局都不继承其他局的记忆。
{
  const descriptor=policy(`module.exports={update(state,memory){
    if(memory.owner===undefined) memory.owner=state.self.id;
    memory.calls=(memory.calls || 0)+1;
    return {throttle:memory.owner===state.self.id ? memory.calls/10 : NaN,turn:0,aim:0,fire:false};
  }}`,'Memory');
  const entrants=sharedRoster(4,descriptor);
  function fresh() {
    const g=create(2211,entrants,{mapId:'plaza'});
    g.bots.forEach(b=>{b.angle=0;b.turret=0;});
    return g;
  }
  function memoryStep(g,calls) {
    step(g);
    for(const b of g.bots) {assert.equal(b.errors,0);near(b.vx,A.SPEED*calls/10,'记忆按选手和对局隔离');}
  }
  const first=fresh();
  for(let frame=0;frame<6;frame++) memoryStep(first,Math.floor(frame/3)+1);
  const second=fresh();
  memoryStep(first,3);memoryStep(second,1);
  memoryStep(first,3);memoryStep(second,1);
  memoryStep(first,3);memoryStep(second,1);
  memoryStep(first,4);memoryStep(second,2);
  memoryStep(fresh(),1);
}
{
  const g=testGame(),b=g.bots[0],direction=Math.PI/9;
  place(b,2.5,1.5,0,-1);
  const pointer={id:0,x:b.x+Math.cos(direction),y:b.y+Math.sin(direction)};
  for(let frame=1;frame<=5;frame++) {
    step(g,pointer);
    near(b.angle,direction);near(b.turret,-1,'手动驾驶不应代替策略瞄准');
    near(b.x,2.5+frame*Math.cos(direction)*A.SPEED/A.FPS);
    near(b.y,1.5+frame*Math.sin(direction)*A.SPEED/A.FPS);
  }
  const before=pose(b);step(g,{id:0,x:b.x,y:b.y});stopped(b,before,'拖动到当前位置应停止');
}

// 超时只排名仍存活选手的本局 kos；历史累计字段不能影响胜者。
{
  const entrants=sharedRoster(3).map((p,i)=>({...p,kos:i===2 ? 999 : 0,totalKos:i===2 ? 999 : 0,wins:i===2 ? 999 : 0}));
  const tie=create(1147,entrants);assert(tie.bots.every(b=>b.kos===0));
  tie.tick=LIMIT-1;step(tie);assert(tie.over && tie.winner===null);
  const timeout=create(1147,entrants);timeout.bots[1].kos=2;timeout.tick=LIMIT-1;step(timeout);
  assert.equal(timeout.winner,1);
  const topTie=create(1147,entrants);topTie.bots[0].kos=2;topTie.bots[1].kos=2;topTie.tick=LIMIT-1;step(topTie);
  assert.equal(topTie.winner,null);
  const eliminated=create(1147,entrants);
  eliminated.bots[0].alive=false;eliminated.bots[0].kos=99;eliminated.bots[1].kos=1;
  eliminated.tick=LIMIT-1;step(eliminated);assert.equal(eliminated.winner,1);
  const fresh=create(1147,timeout.players);assert(fresh.bots.every(b=>b.kos===0));
  fresh.tick=LIMIT-1;step(fresh);assert.equal(fresh.winner,null);
}

// 所有合法人数都有不同出生格；普通完整局仅运行内置示例。
for(let n=2;n<=W*H;n++) {
  const entries=Array.from({length:n},(_,i)=>({name:`AI-${i}`,strategy:i%players.length}));
  const g=create(1147,A.roster(entries));
  assert.equal(g.bots.length,n);assert.equal(new Set(g.bots.map(b=>b.cell)).size,n);
  if([2,3,6,12,77].includes(n)) runMatch(g);
}
const four=players.slice(0,4),spawnCells=[12,20,64,56];
assert.throws(()=>create(1,four,{mapId:'unknown'}),/未知/);
assert.throws(()=>create(1,players,{mapId:'plaza'}),/4/);
assert.throws(()=>create(1,four.slice(0,3),{mapId:'plaza'}),/4/);
for(const rotation of [-1,.5,4]) assert.throws(()=>create(1,four,{mapId:'plaza',rotation}),/轮换/);
const standardMaps=['plaza','crossroads','bastions'].map(id=>A.maps.find(layout=>layout.id===id));
assert(standardMaps.every(Boolean),'三张标准地图必须保留');
for(const [index,layout] of standardMaps.entries()) {
  const base=create(2211,four,{mapId:layout.id});
  const {h,v,links,distances}=base.map;
  const walls=h.slice(1,-1).flat().filter(Boolean).length+v.flatMap(r=>r.slice(1,-1)).filter(Boolean).length;
  assert.equal(walls,[12,16,18][index]);
  assert(links.every(l=>l.length>=2),'标准图不应有死路');
  assert(distances.every(d=>!d.includes(Infinity)),'标准图应完全连通');
  for(let y=0;y<=H;y++) for(let x=0;x<W;x++) {
    assert.equal(h[y][x],h[H-y][W-1-x]);
    assert.equal(h[y][x],h[y][W-1-x]);
    assert.equal(h[y][x],h[H-y][x]);
  }
  for(let y=0;y<H;y++) for(let x=0;x<=W;x++) {
    assert.equal(v[y][x],v[H-1-y][W-x]);
    assert.equal(v[y][x],v[y][W-x]);
    assert.equal(v[y][x],v[H-1-y][x]);
  }
  const distancesFrom=cell=>spawnCells.map(other=>distances[cell][other]).sort((a,b)=>a-b);
  for(const cell of spawnCells) {
    assert.equal(distances[cell][38],6);assert.equal(links[cell].length,4);
    assert.deepEqual(distancesFrom(cell),distancesFrom(spawnCells[0]));
  }
  const seats=Array.from({length:4},()=>new Set());
  for(let rotation=0;rotation<4;rotation++) for(const seed of [1147,2211,8120]) {
    const g=create(seed,four,{mapId:layout.id,rotation});
    assert.deepEqual(g.map,base.map,'标准图布局不受种子和出生轮换影响');
    assert.deepEqual(g.bots.map(b=>b.cell),spawnCells.map((_,i)=>spawnCells[(i+rotation)%4]));
    g.bots.forEach(b=>seats[b.id].add(b.cell));
    const view=A.observe(g,0);assert.equal(view.mapId,layout.id);assert.equal(view.rotation,rotation);
  }
  assert(seats.every(s=>s.size===4));
  const one=match(2211,four,{mapId:layout.id}),two=match(2211,four,{mapId:layout.id});
  assert.deepEqual(one.events,two.events);assert.deepEqual(one.bots,two.bots);
  assert.deepEqual(one.bullets,two.bullets);assert.equal(one.winner,two.winner);assert.equal(one.tick,two.tick);
}

const openLayout=A.maps.find(layout=>layout.id==='open');
assert(openLayout && openLayout.minPlayers===2 && openLayout.maxPlayers===6);
assert.equal(openLayout.spawns.length,6);
const openBase=create(2211,sharedRoster(6),{mapId:'open'});
for(let y=0;y<=H;y++) for(let x=0;x<W;x++) assert.equal(openBase.map.h[y][x],y===0 || y===H);
for(let y=0;y<H;y++) for(let x=0;x<=W;x++) assert.equal(openBase.map.v[y][x],x===0 || x===W);
assert(openBase.map.distances.every(d=>!d.includes(Infinity)));
for(let i=0;i<6;i++) {
  const a=openLayout.spawns[i],b=openLayout.spawns[(i+1)%6];
  near(Math.hypot(a.x-W/2,a.y-H/2),2.5);
  near(Math.hypot(b.x-a.x,b.y-a.y),2.5,'六点相邻弦长相等');
  near(a.x+openLayout.spawns[(i+3)%6].x,W);
  near(a.y+openLayout.spawns[(i+3)%6].y,H);
}
for(let n=2;n<=6;n++) {
  const seen=Array.from({length:n},()=>new Set());
  for(let rotation=0;rotation<6;rotation++) {
    const g=create(1147,sharedRoster(n),{mapId:'open',rotation});
    assert.deepEqual(g.map,openBase.map);
    for(const b of g.bots) {
      const seat=(Math.floor(b.id*6/n)+rotation)%6,p=openLayout.spawns[seat];
      near(b.x,p.x);near(b.y,p.y);
      near(wrap(b.angle-Math.atan2(H/2-p.y,W/2-p.x)),0);
      near(b.turret,b.angle);seen[b.id].add(seat);
    }
    assert.equal(new Set(g.bots.map(b=>b.cell)).size,n);
  }
  assert(seen.every(s=>s.size===6));
  const entrants=A.roster(Array.from({length:n},(_,i)=>({name:`Open-${i}`,strategy:i%players.length})));
  runMatch(create(2211,entrants,{mapId:'open'}));
}
assert.throws(()=>create(2211,sharedRoster(7),{mapId:'open'}),/2.*6/);
for(const rotation of [-1,.5,6]) assert.throws(()=>create(2211,sharedRoster(6),{mapId:'open',rotation}),/轮换/);

const results=players.map(p=>({name:p.name,wins:0,outs:0}));
let draws=0,ticks=0;
for(let i=0;i<count;i++) {
  const g=match(1000+(start-1000+i)%9000);
  if(i===0) {
    const replay=match(g.seed);
    assert.deepEqual(g.map,replay.map);assert.deepEqual(g.events,replay.events,'同一随机地图的策略应可复现');
    assert.deepEqual(g.bots,replay.bots);assert.deepEqual(g.bullets,replay.bullets);
    assert.equal(g.winner,replay.winner);assert.equal(g.tick,replay.tick);
  }
  ticks+=g.tick;
  if(g.winner===null) draws++;else results[g.winner].wins++;
  g.bots.forEach(b=>results[b.id].outs+=b.kos);
}
assert.equal(results.reduce((n,r)=>n+r.wins,0)+draws,count);
console.table(results);
console.log(`${count} 局随机地图及引擎/标准地图回归通过，平局 ${draws}，平均 ${(ticks/A.FPS/count).toFixed(1)} 秒。`);
