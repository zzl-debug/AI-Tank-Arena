'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const {W,H,FPS} = Arena;
  const rosterKey='tankArena.roster';
  const winsKey=list=>'tankArena.wins.'+JSON.stringify(list.map(p=>[p.name,p.strategy]));
  let players=Arena.players;
  try {
    const saved=localStorage.getItem(rosterKey);
    const entries=saved ? JSON.parse(saved) : Arena.defaults.map(p=>({...p}));
    const legacy=entries.find(p=>p.strategy===0 && p.name==='Qoder');
    const oldKey=legacy ? winsKey(entries) : !saved ? winsKey(entries.map(p=>p.strategy===0?{...p,name:'Qoder'}:p)) : null;
    if(legacy) {
      const used=new Set(entries.map(p=>p.name.toLowerCase()));
      legacy.name='Sonus';
      for(let n=2;used.has(legacy.name.toLowerCase());n++) legacy.name=`Sonus-${n}`;
    }
    players=Arena.roster(entries);
    const previous=oldKey && localStorage.getItem(oldKey);
    if(previous && !localStorage.getItem(winsKey(players))) localStorage.setItem(winsKey(players),previous);
    if(legacy) localStorage.setItem(rosterKey,JSON.stringify(entries));
  } catch {}
  const board=$('board'), ctx=board.getContext('2d');
  const pad=n=>String(n).padStart(2,'0');
  const clock=t=>`${pad(Math.floor(t/FPS/60))}:${pad(Math.floor(t/FPS)%60)}`;
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  let game=Arena.create(1147,players), round=1, mode='ready', rate=1, camera=true;
  let zoom=1, cx=W/2, cy=H/2, loopAt=0, balance=0, last=0, elapsed=-1;
  let audio=null, sound=false, resume=false, eventCount=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let scoreKey,scores,outs,credited=false,faultCount=0;
  let choices=[...Arena.players];
  const mapSelect=$('mapSelect');
  Arena.maps.forEach(m=>mapSelect.add(new Option(m.name+` · ${m.minPlayers===m.maxPlayers?m.maxPlayers:m.minPlayers+'–'+m.maxPlayers} 人`,m.id)));
  function loadScores() {
    scoreKey=players.some(p=>p.strategy>=Arena.players.length)?null:winsKey(players)+(game.mapId==='random'?'':'.map.'+game.mapId);
    scores=players.map(()=>0);outs=players.map(()=>0);
    if(!scoreKey) return;
    try {
      const saved=JSON.parse(localStorage.getItem(scoreKey));
      if(Array.isArray(saved) && saved.length===players.length && saved.every(n=>Number.isSafeInteger(n)&&n>=0)) scores=saved;
      const savedOuts=JSON.parse(localStorage.getItem(scoreKey+'.outs'));
      if(Array.isArray(savedOuts) && savedOuts.length===players.length && savedOuts.every(n=>Number.isSafeInteger(n)&&n>=0)) outs=savedOuts;
    } catch {}
  }
  loadScores();
  function save() {
    if(!scoreKey) return;
    try {
      localStorage.setItem(scoreKey,JSON.stringify(scores));
      localStorage.setItem(scoreKey+'.outs',JSON.stringify(outs));
    } catch { log('浏览器未允许保存，战绩仅在本页有效'); }
  }
  const sprite=[
    '................',
    '..############..',
    '.#ddlddlddlddl#.',
    '.#llldlldlldll#.',
    '..#dddddddddd#..',
    '..#ccllllllcc#..',
    '..#c#llllll#c#..',
    '..#c#lwwccc#c#..',
    '..#c#lccccc#c#..',
    '..#c#ccccdd#c#..',
    '..#dc######cd#..',
    '..#dddddddddd#..',
    '.#llldlldlldll#.',
    '.#ddlddlddlddl#.',
    '..############..',
    '................'
  ];
  function paintSprite(c,player,size,angle,turret=angle) {
    const palette={'#':'#21253d',c:player.color,l:player.color,d:player.ink,w:'#ffffff'};
    c.save();c.rotate(angle);c.scale(size/16,size/16);
    sprite.forEach((line,y)=>[...line].forEach((tile,x)=>{
      if(tile==='.') return;
      c.fillStyle=palette[tile];c.fillRect(x-8,y-8,1.13,1.13);
      if(tile==='l') {c.fillStyle='#ffffff54';c.fillRect(x-8,y-8,1.1,1.1);}
    }));
    c.rotate(turret-angle);
    c.fillStyle='#21253d';c.fillRect(1,-1.8,8,3.6);
    c.fillStyle=player.color;c.fillRect(1,-.8,7,1.6);
    c.fillStyle='#21253d';c.beginPath();c.arc(0,0,3.8,0,Math.PI*2);c.fill();
    c.fillStyle=player.color;c.beginPath();c.arc(0,0,2.8,0,Math.PI*2);c.fill();
    c.fillStyle='#ffffffaa';c.fillRect(-1.8,-1.8,2,1.2);
    c.restore();
  }
  function avatar(canvas,id) {
    const c=canvas.getContext('2d');
    const p=players[id];
    c.translate(48,48);
    if (canvas.id!=='logo') {c.fillStyle=p.color+'21';c.fillRect(-48,-48,96,96);}
    paintSprite(c,p,canvas.id==='logo'?88:70,canvas.id==='logo'?-.24:0);
  }
  avatar($('logo'),1);
  const nameTag=id=>{
    const b=document.createElement('b');b.textContent=players[id].name;b.style.color=players[id].ink;return b;
  };
  let rows;
  function buildRows() {
    $('profiles').replaceChildren();$('roster').replaceChildren();
    rows=players.map((player,id)=>{
      const p=document.createElement('p');p.append(nameTag(id),player.detail);$('profiles').append(p);
      const row=document.createElement('div');row.className='player';
      row.innerHTML='<div><canvas width="96" height="96"></canvas><div><b></b><small></small></div></div><span></span><strong></strong>';
      row.querySelector('b').textContent=player.name;
      row.title=player.name+' · '+player.style;
      avatar(row.querySelector('canvas'),id);
      return row;
    });
  }
  buildRows();
  function roster() {
    $('alive').textContent=`存活 ${game.bots.filter(b=>b.alive).length} / ${players.length}`;
    const ranking=[...game.bots].sort((a,b)=>scores[b.id]-scores[a.id] || b.kos-a.kos || a.id-b.id);
    for(const bot of ranking) {
      const id=bot.id, row=rows[id];
      row.classList.toggle('out',!bot.alive);
      row.querySelector('small').textContent=`${bot.disabled?'策略停用':bot.alive?players[id].style:'已出局'} · 本局 ${bot.kos} 淘汰`;
      row.title=`${players[id].name} · ${bot.shots} 发 · 最近决策 ${bot.decisionOps} / ${ParseStrategy.limits.operations} 操作${bot.lastError?' · '+bot.lastError:''}`;
      row.querySelector('span').textContent=outs[id]+(credited?0:bot.kos);
      row.querySelector('strong').textContent=scores[id];
      $('roster').append(row);
    }
  }
  function log(...items) {
    const p=document.createElement('p'), time=document.createElement('time'), msg=document.createElement('span');
    time.textContent=clock(game.tick);msg.append(...items);p.append(time,msg);$('log').prepend(p);
  }
  function tone(freq,length=.08,delay=0) {
    if (!sound) return;
    const osc=audio.createOscillator(), gain=audio.createGain(), start=audio.currentTime+delay;
    osc.type='triangle';osc.frequency.value=freq;osc.connect(gain);gain.connect(audio.destination);
    gain.gain.setValueAtTime(.13,start);gain.gain.exponentialRampToValueAtTime(.001,start+length);
    osc.start(start);osc.stop(start+length);
  }
  let drag=null;
  function pointerPosition(pointer=drag) {
    const rect=board.getBoundingClientRect();
    const px=(pointer.clientX-rect.left)*board.width/rect.width;
    const py=(pointer.clientY-rect.top)*board.height/rect.height;
    return {id:pointer.id,x:cx+(px-board.width/2)*W/(board.width-10)/zoom,
      y:cy+(py-board.height/2)*H/(board.height-10)/zoom};
  }
  board.onpointerdown=e=>{
    if(drag || e.button!==0 || mode==='done') return;
    const point=pointerPosition(e);
    const distance=b=>Math.hypot(b.x-point.x,b.y-point.y);
    const bot=game.bots.filter(b=>b.alive).sort((a,b)=>distance(a)-distance(b))[0];
    if(!bot || distance(bot)>.55) return;
    if(mode!=='running') toggle();
    board.setPointerCapture(e.pointerId);
    drag={id:bot.id,pointerId:e.pointerId,clientX:e.clientX,clientY:e.clientY};
  };
  board.onpointermove=e=>{
    if(drag?.pointerId===e.pointerId) { drag.clientX=e.clientX;drag.clientY=e.clientY; }
  };
  board.onlostpointercapture=board.onpointerup=board.onpointercancel=e=>{
    if(drag?.pointerId===e.pointerId) drag=null;
  };
  window.addEventListener('blur',()=>{drag=null;});
  function setMode(next) {
    drag=null;
    mode=next;balance=0;last=performance.now();
    const [status,action,icon]={ready:['准备就绪','开始对战','play'],running:['对战中','暂停','pause'],paused:['已暂停','继续对战','play'],done:['已结束','下一局','play']}[mode];
    $('state').textContent=status;$('state').classList.toggle('live',mode==='running');
    $('again').textContent='下一局';
    $('toggle').querySelector('span').textContent=action;
    $('toggle').querySelector('use').setAttribute('href','#'+icon);
    $('result').hidden=mode!=='done';
  }
  function updateClock() {
    const tenths=Math.floor(game.tick*10/FPS);
    if (tenths===elapsed) return;
    elapsed=tenths;$('timer').textContent=clock(game.tick)+'.'+tenths%10;
  }
  function reset(play) {
    eventCount=0;faultCount=0;credited=false;zoom=1;cx=W/2;cy=H/2;loopAt=0;
    $('log').replaceChildren();$('round').textContent=`第 ${pad(round)} 局`;
    const layout=Arena.maps.find(m=>m.id===game.mapId);
    $('mapName').textContent=layout?`${layout.name} · 轮位 ${game.rotation+1}/${layout.spawns.length}`:'地图 #'+game.seed;
    $('mapName').title='逻辑种子 #'+game.seed;
    roster();setMode('ready');updateClock();draw(0);
    updateMapPicker();
    updateChangeButton();
    log(`${layout?layout.name:'地图已生成'}，${players.length} 名 AI 就绪`);
    if(play) toggle();
  }
  function updateMapPicker() {
    const layout=Arena.maps.find(m=>m.id===mapSelect.value);
    const preview=layout?Arena.create(1147,Arena.players.slice(0,layout.minPlayers),{mapId:layout.id}):game.mapId==='random'?game:Arena.create(2211);
    const {h,v}=preview.map;
    const walls=h.slice(1,-1).flat().filter(Boolean).length+v.flatMap(line=>line.slice(1,-1)).filter(Boolean).length;
    const valid=!layout || players.length>=layout.minPlayers && players.length<=layout.maxPlayers;
    const range=layout && (layout.minPlayers===layout.maxPlayers?String(layout.maxPlayers):`${layout.minPlayers}–${layout.maxPlayers}`);
    $('mapHint').textContent=layout?layout.description:'保留随机迷宫；选择固定地图可预览布局，应用后重新开局。';
    $('mapFacts').textContent=layout?`内墙 ${walls} 段 · ${layout.spawns.length} 个出生点 · 支持 ${range} 人 · 当前 ${players.length} 人`:`11 × 7 · 内墙 ${walls} 段 · 支持 2–77 人`;
    $('applyMap').disabled=!valid;
    $('mapRoster').hidden=valid;
    $('mapRoster').textContent=`调整为 ${range} 人名单`;
    const canvas=$('mapPreview'), c=canvas.getContext('2d');
    canvas.setAttribute('aria-label',(layout?.name || '随机迷宫')+'地图预览');
    c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,canvas.width,canvas.height);
    c.setTransform((canvas.width-10)/W,0,0,(canvas.height-10)/H,5,5);
    c.strokeStyle='#9399b5';c.lineWidth=.09;c.lineCap='round';c.beginPath();
    for(let y=0;y<=H;y++) for(let x=0;x<W;x++) if(h[y][x]) {c.moveTo(x,y);c.lineTo(x+1,y);}
    for(let y=0;y<H;y++) for(let x=0;x<=W;x++) if(v[y][x]) {c.moveTo(x,y);c.lineTo(x,y+1);}
    c.stroke();
    if(layout) for(const b of layout.spawns) {
      c.fillStyle='#644ae8';c.beginPath();c.arc(b.x,b.y,.17,0,2*Math.PI);c.fill();
    }
  }
  function updateChangeButton() {
    const standard=game.mapId!=='random';
    $('change').querySelector('span').textContent=standard?'重开本局':'换地图';
    $('change').title=standard?'保留地图、种子和出生座位重新开始':'放弃本局并生成新地图';
  }
  mapSelect.onchange=()=>{
    if(mode==='running') setMode('paused');
    updateMapPicker();
  };
  $('applyMap').onclick=()=>{
    try {game=Arena.create(game.seed,players,{mapId:mapSelect.value});}
    catch(e) {log(e.message);return;}
    round=1;loadScores();reset(false);
  };
  $('mapRoster').onclick=()=>$('setup').click();
  function nextRound(play) {
    if(game.over) round++;
    const layout=Arena.maps.find(m=>m.id===game.mapId);
    const rotation=layout?(game.rotation+1)%layout.spawns.length:0;
    const newSeed=rotation?game.seed:1000+(game.seed-1000+1+Math.floor(Math.random()*8999))%9000;
    game=Arena.create(newSeed,players,{mapId:game.mapId,rotation});reset(play);
  }
  function toggle() {
    if(mode==='done') return nextRound(true);
    if(mode==='ready') { log('对战开始');tone(530);tone(790,.12,.09); }
    setMode(mode==='running'?'paused':'running');
  }
  function finish() {
    const id=game.winner;
    setMode('done');loopAt=performance.now()+4000;
    const text=id===null?'本局平局':players[id].name+' 获胜';
    if(!credited) {
      if(id!==null) scores[id]++;
      game.bots.forEach(b=>outs[b.id]+=b.kos);
      credited=true;save();
    }
    $('outcome').textContent=text;$('outcome').style.color=id===null?'':players[id].ink;
    $('summary').textContent=`${game.tick===Arena.LIMIT?'时间到 · ':''}${clock(game.tick)}${id===null?'':` · 淘汰 ${game.bots[id].kos} 名选手`}`;
    log(text);roster();[523,659,784].forEach((f,i)=>tone(f,.2,.12*i));
  }
  function resize() {
    const dpr=Math.min(3,devicePixelRatio||1);
    board.width=Math.round(board.clientWidth*dpr);board.height=Math.round(board.clientHeight*dpr);
    draw(0);
  }
  function draw(dt) {
    const alive=game.bots.filter(b=>b.alive);
    let z=1,tx=W/2,ty=H/2;
    if (camera && alive.length===2 && !reduced.matches) {
      const [a,b]=alive;
      z=Math.min(1.95,W/(Math.abs(a.x-b.x)+2.7),H/(Math.abs(a.y-b.y)+2.6));
      z=Math.max(1,z);tx=(a.x+b.x)/2;ty=(a.y+b.y)/2;
    }
    const ease=camera ? 1-Math.exp(-dt*4) : 1;
    zoom+=(z-zoom)*ease;
    cx=clamp(cx+(tx-cx)*ease,W/(2*zoom),W-W/(2*zoom));
    cy=clamp(cy+(ty-cy)*ease,H/(2*zoom),H-H/(2*zoom));
    const sx=(board.width-10)/W,sy=(board.height-10)/H;
    ctx.setTransform(sx*zoom,0,0,sy*zoom,board.width/2-cx*sx*zoom,board.height/2-cy*sy*zoom);
    ctx.fillStyle='#f6f7fc';ctx.fillRect(-1,-1,W+2,H+2);
    ctx.fillStyle='#d9ddea';
    for(let x=.125;x<W;x+=.25) for(let y=.125;y<H;y+=.25) ctx.fillRect(x-.012,y-.012,.024,.024);
    ctx.lineCap='round';ctx.lineJoin='round';
    ctx.beginPath();ctx.rect(0,0,W,H);
    const {h,v}=game.map;
    for(let y=1;y<H;y++) for(let x=0;x<W;x++) if(h[y][x]) {ctx.moveTo(x,y);ctx.lineTo(x+1,y);}
    for(let y=0;y<H;y++) for(let x=1;x<W;x++) if(v[y][x]) {ctx.moveTo(x,y);ctx.lineTo(x,y+1);}
    ctx.save();ctx.translate(0,.035);ctx.strokeStyle='#c3c7db';ctx.lineWidth=.094;ctx.stroke();ctx.restore();
    ctx.strokeStyle='#30354b';ctx.lineWidth=.082;ctx.stroke();
    for(const b of alive) {
      ctx.strokeStyle=players[b.id].color+'4d';ctx.lineWidth=.084;
      ctx.beginPath();for(const pt of b.trail) ctx.lineTo(pt.x,pt.y);ctx.stroke();
    }
    for(const d of game.bullets) {
      const p=players[d.owner];
      ctx.strokeStyle=p.color+'85';ctx.lineWidth=.06;ctx.beginPath();
      for (const [x,y] of d.trail) ctx.lineTo(x,y);
      ctx.lineTo(d.x,d.y);ctx.stroke();
      ctx.save();ctx.translate(d.x,d.y);ctx.rotate(Math.atan2(d.vy,d.vx));
      ctx.fillStyle=p.color;ctx.strokeStyle='#23263b';ctx.lineWidth=.025;
      ctx.beginPath();ctx.roundRect(-.092,-.056,.184,.112,[.02,.055,.055,.02]);ctx.fill();ctx.stroke();
      ctx.fillStyle='white';ctx.fillRect(.012,-.032,.036,.026);ctx.restore();
    }
    for (const e of game.events) {
      const progress=(game.tick-e.tick)/30;
      if(progress>=1) continue;
      ctx.save();ctx.globalAlpha=1-progress;ctx.fillStyle=players[e.out].color;
      for(let i=0;i<12;i++) {
        const r=(.14+progress*.46)*(1+i%2*.3),a=Math.PI*i/6;
        ctx.fillRect(e.x+Math.cos(a)*r-.04,e.y+Math.sin(a)*r-.04,.08,.08);
      }
      ctx.restore();
    }
    for(const b of alive) {
      const p=players[b.id];ctx.save();ctx.translate(b.x,b.y);
      ctx.fillStyle='#22254221';ctx.beginPath();ctx.ellipse(0,.09,.26,.18,0,0,Math.PI*2);ctx.fill();
      if(drag?.id===b.id) {
        ctx.strokeStyle=p.ink;ctx.lineWidth=.033;ctx.beginPath();ctx.arc(0,0,.32,0,Math.PI*2);ctx.stroke();
        const target=pointerPosition();
        ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(target.x-b.x,target.y-b.y);ctx.stroke();
      }
      paintSprite(ctx,p,.495,b.angle,b.turret);
      const age=game.tick-b.lastShot;
      if (age<7 && !reduced.matches) {
        ctx.rotate(b.turret);ctx.translate(.29,0);ctx.globalAlpha=1-age/7;
        ctx.fillStyle='#ffaf22';ctx.beginPath();
        for (let i=0;i<12;i++) {
          const r=i%2?.063:.145;
          ctx.lineTo(Math.cos(i*Math.PI/6)*r,Math.sin(i*Math.PI/6)*r);
        }
        ctx.fill();ctx.fillStyle='#fff8c2';ctx.fillRect(-.048,-.048,.096,.096);
      }
      ctx.restore();
      ctx.save();ctx.translate(b.x,b.y);ctx.scale(.01,.01);
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='bold 19px Segoe UI, sans-serif';
      ctx.strokeStyle='#ffffff';ctx.lineWidth=4;ctx.fillStyle=p.ink;
      const labelY=b.y<.46 ? 35 : -33;
      const labelX=clamp(b.x,.54,W-.54)*100-b.x*100;
      ctx.strokeText(p.name,labelX,labelY,104);ctx.fillText(p.name,labelX,labelY,104);ctx.restore();
    }
  }
  function frame(now) {
    const delta=clamp((now-last)/1000,0,.12);last=now;
    if(mode==='running' && !document.hidden) {
      balance=Math.min(balance+delta*rate*FPS,FPS*rate/2);
      const deadline=performance.now()+12;
      while(balance>=1 && !game.over && performance.now()<deadline) {
        Arena.step(game,drag ? pointerPosition() : null);
        balance--;
        if(drag && !game.bots[drag.id].alive) drag=null;
        while(faultCount<game.faults.length) {
          const f=game.faults[faultCount++];
          log(nameTag(f.id),`：${f.message}${f.disabled?'；本局策略已停用':'；本次动作取消'}`);
          roster();
        }
        if (game.bots.some(b=>b.lastShot===game.tick-1)) {
          tone(370,.055);
          roster();
        }
        while(eventCount<game.events.length) {
          const e=game.events[eventCount++];
          if (e.by===e.out) log(nameTag(e.out),' 被自己的子弹淘汰');
          else log(nameTag(e.by),' 淘汰了 ',nameTag(e.out));
          tone(180,.19);roster();
        }
      }
      if(game.over) finish();
      updateClock();draw(delta);
    } else if(mode==='done' && $('loop').checked && !$('rules').open && !$('settings').open && !document.hidden && now>loopAt) nextRound(true);
    requestAnimationFrame(frame);
  }
  const entries=$('entries');
  function updateList() {
    const count=entries.childElementCount;
    $('size').textContent=`${count} / ${W*H} 名选手`;
    $('addPlayer').disabled=count>=W*H;
    $('error').textContent='';
    [...entries.children].forEach((row,i)=>{
      row.querySelector('input').setAttribute('aria-label',`选手 ${i+1} 名称`);
      row.querySelector('select').setAttribute('aria-label',`选手 ${i+1} 算法`);
      const remove=row.querySelector('button');
      remove.disabled=count<=2;
      remove.setAttribute('aria-label',`移除选手 ${i+1}`);
    });
  }
  function addEntry({name,strategy}) {
    const row=document.createElement('div');row.className='lineup';
    row.innerHTML='<input maxlength="24" autocomplete="off" placeholder="选手名称"><select></select><button class="icon" title="移除"><svg><use href="#close"/></svg></button>';
    const input=row.querySelector('input'),select=row.querySelector('select');
    input.value=name;
    choices.forEach((s,i)=>select.add(new Option(`${s.name} · ${s.style}`,i)));
    select.value=String(strategy);
    row.querySelector('button').onclick=()=>{row.remove();updateList();};
    entries.append(row);
    return input;
  }
  function populate(list) {
    entries.replaceChildren();list.forEach(addEntry);updateList();
  }
  const readList=()=>[...entries.children].map(row=>({name:row.querySelector('input').value.trim(),strategy:Number(row.querySelector('select').value)}));
  const upload=$('strategyFiles');
  upload.onchange=async()=>{
    const files=[...upload.files];upload.value='';
    if(!files.length) return;
    const list=readList(),pool=[...choices];
    if(list.length+files.length>W*H) { $('error').textContent=`最多添加 ${W*H} 名选手`;return; }
    const used=new Set(list.map(p=>p.name.normalize('NFKC').toLowerCase()));
    $('settings').inert=true;
    let current;
    try {
      for(const file of files) {
        current=file.name;
        if(!/\.js$/i.test(current) || file.size>ParseStrategy.limits.sourceBytes) throw new Error('请选择不超过 64 KiB 的 .js 文件');
        const base=[...current.slice(0,-3).trim()].slice(0,24).join('') || 'AI';
        let name=base;
        for(let n=2;used.has(name.normalize('NFKC').toLowerCase());n++) {
          const suffix='-'+n;
          name=[...base].slice(0,24-suffix.length).join('')+suffix;
        }
        const source=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
        const strategy=ParseStrategy(source,name);
        used.add(name.normalize('NFKC').toLowerCase());
        list.push({name,strategy:pool.length});
        pool.push({...strategy,style:'导入策略',detail:`本地导入 · ${current}`});
      }
      choices=pool;populate(list);entries.scrollTop=entries.scrollHeight;
    } catch(error) { $('error').textContent=`${current}：${error.message}`; }
    finally { $('settings').inert=false; }
  };
  $('setup').onclick=()=>{
    resume=mode==='running';if(resume) setMode('paused');
    choices=[...Arena.players];
    const custom=new Map();
    const list=players.map(p=>{
      if(p.strategy<Arena.players.length) return p;
      if(!custom.has(p.strategy)) {custom.set(p.strategy,choices.length);choices.push(p);}
      return {name:p.name,strategy:custom.get(p.strategy)};
    });
    populate(list);$('settings').showModal();entries.scrollTop=0;
  };
  $('cancelSetup').onclick=()=>$('settings').close();
  $('settings').oncancel=e=>{if($('settings').inert) e.preventDefault();};
  $('settings').onclose=()=>{if(resume) setMode('running');};
  $('defaults').onclick=()=>populate(Arena.defaults);
  $('addPlayer').onclick=()=>{
    const used=new Set([...entries.querySelectorAll('input')].map(e=>e.value.trim()));
    let n=entries.childElementCount+1;
    while(used.has(`选手${n}`)) n++;
    const input=addEntry({name:`选手${n}`,strategy:(n-1)%Arena.players.length});
    updateList();input.focus();input.select();
  };
  $('apply').onclick=()=>{
    const list=readList();
    try {
      const lineup=Arena.roster(list,choices);
      const layout=Arena.maps.find(m=>m.id===game.mapId);
      if(layout && (lineup.length<layout.minPlayers || lineup.length>layout.maxPlayers)) throw new Error(`当前地图支持 ${layout.minPlayers===layout.maxPlayers?layout.maxPlayers:layout.minPlayers+'–'+layout.maxPlayers} 人；如需其他人数，请先切回随机迷宫。`);
      const next=Arena.create(game.seed,lineup,{mapId:game.mapId});
      players=lineup;game=next;
    } catch(error) { $('error').textContent=error.message;return; }
    const play=resume;resume=false;$('settings').close();
    round=1;loadScores();buildRows();reset(play);
    if(!scoreKey) return;
    try { localStorage.setItem(rosterKey,JSON.stringify(list)); }
    catch { log('浏览器未允许保存，名单仅在本页有效'); }
  };
  $('toggle').onclick=toggle;$('again').onclick=toggle;
  $('change').onclick=()=>{
    if(game.mapId==='random') return nextRound(mode==='running');
    const play=mode==='running';
    game=Arena.create(game.seed,players,{mapId:game.mapId,rotation:game.rotation});reset(play);
  };
  $('loop').onchange=()=>{loopAt=performance.now()+4000;};
  for (const btn of $('speeds').children) btn.onclick=()=>{
    rate=Number(btn.dataset.rate);
    for(const other of $('speeds').children) other.setAttribute('aria-pressed',String(other===btn));
  };
  $('cameraMode').onclick=()=>{
    camera=!camera;$('cameraMode').setAttribute('aria-pressed',String(camera));
    $('cameraMode').querySelector('span').textContent=camera?'自动运镜':'全景视角';draw(1);
  };
  function icon(id,key,label) {
    $(id).querySelector('use').setAttribute('href','#'+key);$(id).title=label;$(id).setAttribute('aria-label',label);
  }
  $('audio').onclick=async()=>{
    try {
      audio??=new AudioContext();await audio.resume();sound=!sound;
      icon('audio',sound?'sound':'mute',sound?'关闭音效':'开启音效');tone(660,.12);
    } catch { log('当前浏览器不支持音效'); }
  };
  $('screen').onclick=async()=>{
    try { if(document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch {log('当前浏览器不支持全屏');}
  };
  document.onfullscreenchange=()=>icon('screen',document.fullscreenElement?'exit':'full',document.fullscreenElement?'退出全屏':'全屏');
  $('help').onclick=()=>{
    resume=mode==='running';if(resume) setMode('paused');$('rules').showModal();
  };
  $('dismiss').onclick=$('ok').onclick=()=>$('rules').close();
  $('rules').onclose=()=>{
    $('reset').textContent='清空累计战绩';
    if(resume) setMode('running');
  };
  $('reset').onclick=()=>{
    if($('reset').textContent!=='确认清空？') { $('reset').textContent='确认清空？';return; }
    scores.fill(0);outs.fill(0);save();roster();$('reset').textContent='已清空';
  };
  document.addEventListener('keydown',e=>{
    if(e.code!=='Space' || $('rules').open || $('settings').open || e.target.matches('input,button,select') || e.repeat) return;
    e.preventDefault();toggle();
  });
  reset(false);new ResizeObserver(resize).observe(board);requestAnimationFrame(frame);
})();
