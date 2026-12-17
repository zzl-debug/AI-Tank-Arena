'use strict';

const Arena = (() => {
  const W = 11, H = 7, FPS = 60, LIMIT = FPS * 60, RADIUS = .26;
  // Speeds are per second and durations are seconds; tick and LIMIT count frames.
  const SPEED = 3, TURN_SPEED = .36 * FPS, TURRET_SPEED = .2 * FPS;
  const BULLET_SPEED = 4.2, BULLET_LIFE = 6, COOLDOWN = .8, DECISION_EVERY = 3;
  const HIT_RADIUS = .232, SHOT_OFFSET = .25;
  const col = i => i % W, row = i => Math.floor(i / W);
  const parser = typeof module !== 'undefined' ? require('../lib/policy.js') : ParseStrategy;
  const strategies = typeof module !== 'undefined' ? require('./strategies.js') : Strategies;
  const games = new WeakMap();
  const rules = Object.freeze({fps:FPS,decisionHz:FPS/DECISION_EVERY,speed:SPEED,
    turnSpeed:TURN_SPEED,turretSpeed:TURRET_SPEED,radius:RADIUS,hitRadius:HIT_RADIUS,
    bulletSpeed:BULLET_SPEED,bulletLife:BULLET_LIFE,fireCooldown:COOLDOWN,
    shotOffset:SHOT_OFFSET,limitSeconds:LIMIT/FPS,
    operations:parser.limits.operations,memoryBytes:parser.limits.memoryBytes});
  const colors = [['#23c989','#06764d'],['#a779ff','#7841ca'],['#439aff','#1864cc'],['#ff646c','#ce3345'],['#ffb02e','#ab5b00']];
  const defaults=strategies.map((s,strategy)=>({name:s.name,strategy}));
  function checkSize(entries) {
    if(!Array.isArray(entries) || entries.length<2 || entries.length>W*H) throw new Error(`选手数量应为 2 至 ${W*H} 名`);
  }
  function checkName(name,names) {
    if(typeof name!=='string' || !name.trim() || [...name.trim()].length>24) throw new Error('名字需要 1 至 24 个字符');
    name=name.trim();
    const key=name.normalize('NFKC').toLowerCase();
    if(names.has(key)) throw new Error(`选手名字重复：${name}`);
    names.add(key);
    return name;
  }
  function roster(entries,choices=strategies) {
    checkSize(entries);
    const names=new Set();
    return entries.map((entry,id)=>{
      const name=checkName(entry?.name,names), strategy=entry?.strategy;
      if(!Number.isInteger(strategy) || !parser.isStrategy(choices[strategy])) throw new Error('请选择有效的沙箱策略');
      const shade=light=>[0,2,4].reduce((hex,k)=>{
        const channel=light+Math.round(65*Math.cos(id*2.39996+k*Math.PI/3));
        return hex+channel.toString(16).padStart(2,'0');
      },'#');
      const [color,ink]=colors[id] || [shade(155),shade(72)];
      return {...choices[strategy],name,color,ink,strategy};
    });
  }
  const players=roster(defaults);
  const maps=[
    {id:'plaza',name:'中央广场',description:'中央大面积留空，四侧短墙提供掩护。',h:[[2,2],[3,2]],v:[[2,2]]},
    {id:'crossroads',name:'十字通道',description:'中央宽通道连接四区，两侧长线适合远距离交火。',h:[[1,3],[2,3],[3,3]],v:[[4,1]]},
    {id:'bastions',name:'四翼掩体',description:'四组对称折角掩体，兼顾绕行、掩护和反弹射击。',h:[[2,2],[3,2]],v:[[4,1],[4,2],[2,3]]}
  ];
  const standardSpawns=[12,20,64,56].map(cell=>({x:col(cell)+.5,y:row(cell)+.5}));
  maps.forEach(m=>Object.assign(m,{minPlayers:4,maxPlayers:4,spawns:standardSpawns}));
  maps.push({id:'open',name:'无障碍竞技场',description:'零内墙，六个出生点沿中心圆周等角分布，支持 2–6 人。',h:[],v:[],minPlayers:2,maxPlayers:6,
    spawns:Array.from({length:6},(_,i)=>({x:W/2+2.5*Math.cos(-Math.PI/2+i*Math.PI/3),y:H/2+2.5*Math.sin(-Math.PI/2+i*Math.PI/3)}))});

  function random(seed) {
    let x = seed | 0;
    return () => {
      x = (Math.imul(1664525, x) + 1013904223) >>> 0;
      return x / 4294967296;
    };
  }

  function maze(seed,layout) {
    const rng = random(seed);
    const h = Array.from({length:H+1}, (_,y) => Array(W).fill(y === 0 || y === H));
    const v = Array.from({length:H}, () => Array.from({length:W+1}, (_,x) => x === 0 || x === W));
    if(layout) {
      for(const [x,y] of layout.h) for(const xx of [x,W-1-x]) for(const yy of [y,H-y]) h[yy][xx]=true;
      for(const [x,y] of layout.v) for(const xx of [x,W-x]) for(const yy of [y,H-1-y]) v[yy][xx]=true;
    } else if (seed === 1147) {
      [[1,9],[2,3],[1,7,9,10],[2,4,5,8],[1,4,7,8],[2]].forEach((xs,y) => xs.forEach(x => h[y+1][x] = true));
      [[6],[1,4,5,7,8,10],[1,4,6,8,9],[3],[3],[1,5,6],[]].forEach((xs,y) => xs.forEach(x => v[y][x] = true));
    }
    function neighbors(i) {
      const x = col(i), y = row(i), next = [];
      if (!v[y][x]) next.push(i-1);
      if (!v[y][x+1]) next.push(i+1);
      if (!h[y][x]) next.push(i-W);
      if (!h[y+1][x]) next.push(i+W);
      return next;
    }
    function bfs(start) {
      const d = Array(W*H).fill(Infinity), q = [start];
      d[start] = 0;
      for (const i of q) for (const j of neighbors(i)) {
        if (d[j] !== Infinity) continue;
        d[j] = d[i] + 1;
        q.push(j);
      }
      return d;
    }
    if (!layout && seed !== 1147) {
      const edges = [];
      for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
        if (x) edges.push([v[y],x]);
        if (y) edges.push([h[y],x]);
      }
      let count = 0;
      while (count < 36 && edges.length) {
        const [line,k] = edges.splice(Math.floor(rng()*edges.length),1)[0];
        line[k] = true;
        if (bfs(0).includes(Infinity)) line[k] = false;
        else count++;
      }
    }
    const cells = Array.from({length:W*H}, (_,i) => i);
    return {h, v, links:cells.map(neighbors), distances:cells.map(bfs)};
  }

  function create(seed = 1147, entrants = players, {mapId='random',rotation=0} = {}) {
    checkSize(entrants);
    const names=new Set();
    entrants=entrants.map(player=>{
      const name=checkName(player?.name,names);
      if(!parser.isStrategy(player)) throw new Error('选手必须使用已解析的沙箱策略');
      return {...player,name};
    });
    const layout=maps.find(m=>m.id===mapId);
    if(mapId!=='random' && !layout) throw new Error('未知地图');
    if(layout && (entrants.length<layout.minPlayers || entrants.length>layout.maxPlayers)) throw new Error(layout.minPlayers===layout.maxPlayers?`此地图需要恰好 ${layout.maxPlayers} 名选手`:`此地图支持 ${layout.minPlayers} 至 ${layout.maxPlayers} 名选手`);
    const seats=layout?.spawns.length || 1;
    if(!Number.isInteger(rotation) || rotation<0 || rotation>=seats) throw new Error(`出生轮换应为 0 至 ${seats-1}`);
    const rng = random(seed), map = maze(seed,layout);
    const positions=layout?entrants.map((_,i)=>layout.spawns[(Math.floor(i*seats/entrants.length)+rotation)%seats]):null;
    const slots = positions?positions.map(p=>Math.floor(p.y)*W+Math.floor(p.x)):[13,41,65,7,33].slice(0,entrants.length);
    const space=map.links.map((_,i)=>Math.min(...slots.map(j=>map.distances[i][j])));
    while(slots.length<entrants.length) {
      const next=space.indexOf(Math.max(...space));
      slots.push(next);
      for(let i=0;i<space.length;i++) space[i]=Math.min(space[i],map.distances[next][i]);
    }
    if (!layout && seed !== 1147) {
      for (let i=slots.length-1;i>0;i--) {
        const j = Math.floor(rng()*(i+1));
        [slots[i],slots[j]] = [slots[j],slots[i]];
      }
    }
    const bots = entrants.map((player,id) => {
      const cell = slots[id];
      const {x,y}=positions?.[id] || {x:col(cell)+.5,y:row(cell)+.5};
      const heading=Math.atan2(H/2-y,W/2-x);
      return {id, cell, x,y,angle:heading,turret:heading,
        vx:0,vy:0,trail:[],lastShot:-FPS,shots:0,alive:true,kos:0,
        decisionOps:0,errors:0,lastError:null,disabled:false};
    });
    const g={seed,mapId,rotation,map,bots,players:entrants,bullets:[],events:[],faults:[],tick:0,over:false,winner:null};
    const controllers=bots.map(b=>{
      const controller={runner:null,action:neutral(b),failures:0,initialError:null};
      try {
        const runnerSeed=(Math.imul((seed|0)^b.id,1664525)+1013904223)>>>0;
        const runner=entrants[b.id].createRunner(runnerSeed);
        if(!runner || typeof runner.step!=='function') throw new Error('沙箱运行器必须提供 step(state)');
        controller.runner=runner;
      } catch(error) {
        controller.initialError=errorMessage(error);
      }
      return controller;
    });
    const publicMap=deepFreeze({h:map.h.map(a=>a.slice()),v:map.v.map(a=>a.slice()),
      links:map.links.map(a=>a.slice()),distances:map.distances.map(a=>a.slice())});
    games.set(g,{controllers,publicMap,nextBulletId:0});
    return g;
  }

  function deepFreeze(value) {
    if(value && typeof value==='object' && !Object.isFrozen(value)) {
      for(const child of Object.values(value)) deepFreeze(child);
      Object.freeze(value);
    }
    return value;
  }

  function snapshot(g) {
    const data=games.get(g);
    if(!data) throw new Error('无效对局');
    const bots=g.bots.map(b=>({id:b.id,name:g.players[b.id].name,x:b.x,y:b.y,
      angle:b.angle,turret:b.turret,vx:b.vx,vy:b.vy,alive:b.alive,kos:b.kos,shots:b.shots,
      cooldown:Math.max(0,COOLDOWN-(g.tick-b.lastShot)/FPS)}));
    const bullets=g.bullets.map(d=>({id:d.id,x:d.x,y:d.y,vx:d.vx*FPS,vy:d.vy*FPS,
      owner:d.owner,life:d.life/FPS,bounced:d.bounced}));
    const events=g.events.map(e=>({tick:e.tick,by:e.by,out:e.out,x:e.x,y:e.y}));
    return deepFreeze({version:2,tick:g.tick,time:g.tick/FPS,dt:DECISION_EVERY/FPS,
      width:W,height:H,seed:g.seed,mapId:g.mapId,rotation:g.rotation,self:null,
      bots,bullets,map:data.publicMap,events,rules});
  }

  function withSelf(state,id) {
    if(!Number.isInteger(id) || !state.bots[id]) throw new Error('选手不存在');
    return Object.freeze({...state,self:state.bots[id]});
  }

  function observe(g,id) {
    return withSelf(snapshot(g),id);
  }

  const angle=value=>Math.atan2(Math.sin(value),Math.cos(value));
  function turn(current,desired,limit) {
    const delta=angle(desired-current);
    return angle(current+Math.max(-limit,Math.min(limit,delta)));
  }

  function neutral(b) {
    return {throttle:0,turn:0,aim:b.turret,fire:false};
  }

  function errorMessage(error) {
    return typeof error==='string' ? error || '策略运行失败' :
      error && typeof error.message==='string' ? error.message || '策略运行失败' : '策略运行失败';
  }

  function fault(g,b,controller,message) {
    controller.action=neutral(b);
    controller.failures++;
    b.errors++;
    b.lastError=message;
    b.disabled=controller.failures>=3;
    g.faults.push({tick:g.tick,id:b.id,message,disabled:b.disabled});
  }

  function checkedAction(action) {
    if(!action || typeof action!=='object' || Array.isArray(action) ||
      !Number.isFinite(action.throttle) || Math.abs(action.throttle)>1 ||
      !Number.isFinite(action.turn) || Math.abs(action.turn)>1 ||
      !Number.isFinite(action.aim) || typeof action.fire!=='boolean') {
      throw new Error('策略动作必须包含有效的 throttle、turn、aim 和 fire');
    }
    return {throttle:action.throttle,turn:action.turn,aim:angle(action.aim),fire:action.fire};
  }

  function decide(g,alive) {
    const data=games.get(g), state=snapshot(g);
    // Build every view before any runner is invoked: all decisions see the same frame.
    const states=alive.map(b=>withSelf(state,b.id));
    for(let i=0;i<alive.length;i++) {
      const b=alive[i], controller=data.controllers[b.id];
      if(b.disabled) continue;
      b.decisionOps=0;
      try {
        if(controller.initialError!==null) throw new Error(controller.initialError);
        const result=controller.runner.step(states[i]);
        if(!result || typeof result!=='object' || Array.isArray(result)) throw new Error('沙箱返回了无效结果');
        const {operations,error}=result;
        if(!Number.isSafeInteger(operations) || operations<0) throw new Error('沙箱返回了无效操作计数');
        b.decisionOps=operations;
        if(error!==null && typeof error!=='string') throw new Error('沙箱返回了无效错误信息');
        if(error!==null) throw new Error(error || '策略运行失败');
        if(operations>rules.operations) throw new Error('策略超出单次操作预算');
        controller.action=checkedAction(result.action);
        controller.failures=0;
        b.lastError=null;
      } catch(error) {
        fault(g,b,controller,errorMessage(error));
      }
    }
  }

  function free(g,b,x,y) {
    if(x<RADIUS || y<RADIUS || x>=W-RADIUS || y>=H-RADIUS) return false;
    const left=Math.floor(x-RADIUS), right=Math.floor(x+RADIUS);
    const top=Math.floor(y-RADIUS), bottom=Math.floor(y+RADIUS);
    if(left!==right && (g.map.v[top][right] || g.map.v[bottom][right])) return false;
    if(top!==bottom && (g.map.h[bottom][left] || g.map.h[bottom][right])) return false;
    return !g.bots.some(a=>a!==b && a.alive && (a.x-x)**2+(a.y-y)**2<.25);
  }

  function move(g,b,action,control) {
    let throttle=action.throttle;
    const manual=control?.id===b.id && Number.isFinite(control.x) && Number.isFinite(control.y);
    if(manual) {
      const dx=control.x-b.x,dy=control.y-b.y,distance=Math.hypot(dx,dy);
      throttle=0;
      if(distance>=.12) {
        b.angle=turn(b.angle,Math.atan2(dy,dx),TURN_SPEED/FPS);
        throttle=Math.min(1,distance/(SPEED/FPS))*Math.max(0,(dx*Math.cos(b.angle)+dy*Math.sin(b.angle))/distance);
      }
    } else {
      b.angle=angle(b.angle+action.turn*TURN_SPEED/FPS);
    }
    if (throttle!==0 && g.tick%DECISION_EVERY===0) {
      b.trail.push({x:b.x,y:b.y});
      if (b.trail.length>9) b.trail.shift();
    }
    const oldX=b.x,oldY=b.y,speed=throttle*SPEED/FPS;
    const x=b.x+Math.cos(b.angle)*speed, y=b.y+Math.sin(b.angle)*speed;
    if(free(g,b,x,b.y)) b.x=x;
    if(free(g,b,b.x,y)) b.y=y;
    b.vx=(b.x-oldX)*FPS;
    b.vy=(b.y-oldY)*FPS;
    b.cell=Math.floor(b.y)*W+Math.floor(b.x);
  }

  function wall(map,x,y,dx,dy,limit) {
    let i=Math.floor(x), j=Math.floor(y);
    const sx=Math.sign(dx), sy=Math.sign(dy);
    let tx=dx ? (i+(dx>0)-x)/dx : Infinity;
    let ty=dy ? (j+(dy>0)-y)/dy : Infinity;
    while(Math.min(tx,ty)<=limit) {
      if(tx<=ty) {
        if(map.v[j][i+(dx>0)]) return {distance:tx,vertical:true};
        i+=sx;tx+=1/Math.abs(dx);
      } else {
        if(map.h[j+(dy>0)][i]) return {distance:ty,vertical:false};
        j+=sy;ty+=1/Math.abs(dy);
      }
    }
    return null;
  }

  function tryFire(g,b,action) {
    b.turret=turn(b.turret,action.aim,TURRET_SPEED/FPS);
    if(!action.fire || g.tick-b.lastShot<COOLDOWN*FPS) return;
    b.lastShot=g.tick;
    b.shots++;
    const dx=Math.cos(b.turret),dy=Math.sin(b.turret),speed=BULLET_SPEED/FPS;
    const id=games.get(g).nextBulletId++;
    g.bullets.push({id,x:b.x+dx*SHOT_OFFSET,y:b.y+dy*SHOT_OFFSET,vx:dx*speed,vy:dy*speed,
      owner:b.id,life:FPS*BULLET_LIFE,trail:[],bounced:false});
  }

  function bounce(d,map) {
    d.trail.push([d.x,d.y]);
    if (d.trail.length>5) d.trail.shift();
    let remaining=1;
    for(let n=0;n<3 && remaining>0;n++) {
      const hit=wall(map,d.x,d.y,d.vx,d.vy,remaining);
      const t=hit ? Math.max(0,hit.distance-1e-7) : remaining;
      d.x+=d.vx*t;d.y+=d.vy*t;
      if(!hit) break;
      remaining-=hit.distance;
      d.bounced=true;
      if(hit.vertical) d.vx*=-1;
      else d.vy*=-1;
    }
    d.life--;
  }

  function step(g,control) {
    if (g.over) return;
    const alive=g.bots.filter(b=>b.alive), data=games.get(g);
    if(g.tick%DECISION_EVERY===0) decide(g,alive);
    for(const b of g.bots) {b.vx=0;b.vy=0;}
    for (const b of alive) move(g,b,data.controllers[b.id].action,control);
    for (const b of alive) tryFire(g,b,data.controllers[b.id].action);
    for (const dot of g.bullets) {
      bounce(dot,g.map);
      for (const b of alive) {
        if (!b.alive || Math.hypot(b.x-dot.x,b.y-dot.y)>HIT_RADIUS) continue;
        b.alive=false;
        if (b.id!==dot.owner) g.bots[dot.owner].kos++;
        g.events.push({tick:g.tick+1,by:dot.owner,out:b.id,x:b.x,y:b.y});
        dot.life=0;
        break;
      }
    }
    g.bullets=g.bullets.filter(d=>d.life>0);
    g.tick++;
    const remaining=alive.filter(b=>b.alive);
    if (remaining.length<=1 || g.tick===LIMIT) {
      g.over=true;
      const ranked=remaining.sort((a,b)=>b.kos-a.kos);
      if (ranked.length && (ranked.length===1 || ranked[0].kos>ranked[1].kos)) g.winner=ranked[0].id;
    }
  }
  return {FPS,LIMIT,W,H,RADIUS,SPEED,TURN_SPEED,TURRET_SPEED,BULLET_SPEED,BULLET_LIFE,
    COOLDOWN,DECISION_EVERY,maps,players,defaults,roster,create,step,observe};
})();
if (typeof module !== 'undefined') module.exports = Arena;
