'use strict';

module.exports = {
  update(state, memory) {
    function clamp(v, lo, hi) {
      return v < lo ? lo : v > hi ? hi : v;
    }
    function wrap(a) {
      return Math.atan2(Math.sin(a), Math.cos(a));
    }
    const self = state.self;
    const rules = state.rules;
    const width = state.width;
    const height = state.height;
    const cells = width * height;
    const map = state.map;
    const dt = state.dt;
    const fps = rules.fps;
    const speed = rules.speed;
    const turnSpeed = rules.turnSpeed;
    const hitRadius = rules.hitRadius;
    const bulletSpeed = rules.bulletSpeed;
    const radius = rules.radius;

    if (!self.alive) {
      return { throttle: 0, turn: 0, aim: self.turret, fire: false };
    }

    function cellAt(x, y) {
      return clamp(Math.floor(y), 0, height - 1) * width
        + clamp(Math.floor(x), 0, width - 1);
    }

    function rayWallDist(x, y, ux, uy, maxDist) {
      let i = Math.floor(x);
      let j = Math.floor(y);
      const sx = ux > 0 ? 1 : ux < 0 ? -1 : 0;
      const sy = uy > 0 ? 1 : uy < 0 ? -1 : 0;
      let tx = ux !== 0 ? ((ux > 0 ? i + 1 : i) - x) / ux : 1e9;
      let ty = uy !== 0 ? ((uy > 0 ? j + 1 : j) - y) / uy : 1e9;
      const dtx = ux !== 0 ? 1 / Math.abs(ux) : 1e9;
      const dty = uy !== 0 ? 1 / Math.abs(uy) : 1e9;
      let guard = 0;
      while (guard < 40) {
        guard++;
        if (tx <= ty) {
          if (tx > maxDist) return maxDist;
          const xi = i + (ux > 0 ? 1 : 0);
          if (xi < 0 || xi > width || j < 0 || j >= height) return tx;
          if (map.v[j][xi]) return tx;
          i += sx;
          tx += dtx;
        } else {
          if (ty > maxDist) return maxDist;
          const yj = j + (uy > 0 ? 1 : 0);
          if (yj < 0 || yj > height || i < 0 || i >= width) return ty;
          if (map.h[yj][i]) return ty;
          j += sy;
          ty += dty;
        }
      }
      return maxDist;
    }

    function wallFreeSim(x, y) {
      if (x < radius || y < radius || x >= width - radius || y >= height - radius) return false;
      const left = Math.floor(x - radius);
      const right = Math.floor(x + radius);
      const top = Math.floor(y - radius);
      const bottom = Math.floor(y + radius);
      if (left !== right && (map.v[top][right] || map.v[bottom][right])) return false;
      if (top !== bottom && (map.h[bottom][left] || map.h[bottom][right])) return false;
      return true;
    }

    const cell = cellAt(self.x, self.y);

    if (!memory.visits || memory.visits.length !== cells) {
      memory.visits = Array(cells);
      for (let i = 0; i < cells; i++) memory.visits[i] = 0;
      memory.target = cell;
      memory.lastCell = -1;
      memory.previousCell = -1;
      memory.blocked = -1;
      memory.lastX = self.x;
      memory.lastY = self.y;
      memory.lastThrottle = 0;
      memory.stuck = 0;
      memory.goalAge = 0;
      memory.reverse = 0;
    }
    if (cell !== memory.lastCell) {
      memory.previousCell = memory.lastCell;
      memory.lastCell = cell;
      memory.visits[cell] = (memory.visits[cell] || 0) + 1;
    }

    let aliveCount = 1;
    let nearest = null;
    let nearestD2 = 1e9;
    let enemyMaxKos = 0;
    for (let i = 0; i < state.bots.length; i++) {
      const b = state.bots[i];
      if (!b.alive || b.id === self.id) continue;
      aliveCount++;
      if (b.kos > enemyMaxKos) enemyMaxKos = b.kos;
      const dx = b.x - self.x;
      const dy = b.y - self.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < nearestD2) {
        nearestD2 = d2;
        nearest = b;
      }
    }
    if (nearest === null) {
      return { throttle: 0, turn: 0, aim: self.turret, fire: false };
    }
    const timeLeft = rules.limitSeconds - state.time;
    const mapId = state.mapId;
    let exploreWeight = 1.5;
    let edgeWeight = 0.5;
    let centerWeight = 0.08;
    let spacingWeight = 0.5;
    let desiredRange = 5;
    let degreeWeight = 0.12;
    if (mapId === 'open') {
      exploreWeight = 1.55;
      edgeWeight = 0;
      centerWeight = 0;
      spacingWeight = 0.55;
      desiredRange = 5;
    } else if (mapId === 'random') {
      exploreWeight = 2.2;
      edgeWeight = 0.4;
      centerWeight = 0.06;
      spacingWeight = 0.35;
      desiredRange = 4.5;
      degreeWeight = 0.14;
    } else {
      exploreWeight = 1.5;
      edgeWeight = 0.55;
      centerWeight = 0.08;
      spacingWeight = 0.5;
      desiredRange = 5;
    }
    if (aliveCount === 2) {
      if (self.kos > nearest.kos) {
        desiredRange = 6.5;
        spacingWeight = 0.55;
      } else {
        desiredRange = 3;
        spacingWeight = 0.32;
      }
    } else if (timeLeft < 18) {
      if (self.kos > enemyMaxKos) {
        desiredRange = 6.5;
        spacingWeight = 0.55;
      } else {
        desiredRange = 3.5;
        spacingWeight = 0.3;
        edgeWeight = edgeWeight * 0.6;
      }
    }

    const links = map.links[cell];
    if (links.indexOf(memory.target) < 0) {
      memory.target = cell;
      memory.goalAge = 0;
    }

    const moved = Math.hypot(self.x - memory.lastX, self.y - memory.lastY);
    if (memory.lastThrottle > 0.15 && moved < 0.012) {
      memory.stuck = memory.stuck + 1;
    } else {
      memory.stuck = 0;
    }
    memory.lastX = self.x;
    memory.lastY = self.y;

    let targetX = memory.target % width + 0.5;
    let targetY = Math.floor(memory.target / width) + 0.5;
    let remaining = Math.hypot(targetX - self.x, targetY - self.y);
    if (memory.reverse === 0) {
      if (remaining > 0.12) memory.goalAge = memory.goalAge + 1;
      else memory.goalAge = 0;
      if (memory.stuck >= 8 || memory.goalAge > 60) {
        memory.blocked = memory.target;
        memory.target = cell;
        memory.reverse = 7;
        memory.stuck = 0;
        memory.goalAge = 0;
      }
    }

    if (memory.reverse === 0 && remaining < 0.12) {
      let enemyCell = cellAt(nearest.x, nearest.y);
      let best = -1e9;
      let next = cell;
      for (let i = 0; i < links.length; i++) {
        const candidate = links[i];
        const x = candidate % width;
        const y = Math.floor(candidate / width);
        const center = Math.abs(x + 0.5 - width / 2)
          + Math.abs(y + 0.5 - height / 2);
        const edge = Math.min(x, width - 1 - x, y, height - 1 - y);
        let merit = exploreWeight / (1 + memory.visits[candidate])
          - edgeWeight * edge
          - centerWeight * center
          - spacingWeight * Math.abs(map.distances[candidate][enemyCell] - desiredRange)
          + degreeWeight * map.links[candidate].length;
        if (candidate === memory.previousCell) merit = merit - 0.45;
        if (candidate === memory.blocked) merit = merit - 2;
        merit = merit + Math.random() * 0.08;
        if (merit > best) {
          best = merit;
          next = candidate;
        }
      }
      memory.target = next;
      memory.blocked = -1;
      memory.goalAge = 0;
    }

    targetX = memory.target % width + 0.5;
    targetY = Math.floor(memory.target / width) + 0.5;
    remaining = Math.hypot(targetX - self.x, targetY - self.y);
    const desiredHeading = Math.atan2(targetY - self.y, targetX - self.x);
    const headingError = wrap(desiredHeading - self.angle);
    let turn = clamp(headingError / (turnSpeed * dt), -1, 1);
    let throttle = Math.min(0.85, remaining / (speed * dt))
      * Math.max(0, 1 - Math.abs(headingError) / 0.65);
    if (remaining < 0.03) {
      turn = 0;
      throttle = 0;
    }
    if (memory.reverse > 0) {
      memory.reverse = memory.reverse - 1;
      turn = 0;
      throttle = -0.45;
    }

    // Safe steering: keep the current route unless a nearby bullet is on a
    // collision course; then pick a short swerve that avoids it.
    const desiredTurn = turn;
    const desiredThrottle = throttle;
    const nbX = [];
    const nbY = [];
    const nbVX = [];
    const nbVY = [];
    const nbLife = [];
    const nbD2 = [];
    const nbLimit = 4;
    const bulletScan = state.bullets.length > 48 ? 48 : state.bullets.length;
    for (let i = 0; i < bulletScan; i++) {
      const b = state.bullets[i];
      const dx = b.x - self.x;
      const dy = b.y - self.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > 6.25) continue;
      if (nbX.length < nbLimit) {
        nbX.push(b.x);
        nbY.push(b.y);
        nbVX.push(b.vx);
        nbVY.push(b.vy);
        nbLife.push(b.life);
        nbD2.push(d2);
      } else {
        let far = 0;
        for (let j = 1; j < nbLimit; j++) {
          if (nbD2[j] > nbD2[far]) far = j;
        }
        if (d2 < nbD2[far]) {
          nbX[far] = b.x;
          nbY[far] = b.y;
          nbVX[far] = b.vx;
          nbVY[far] = b.vy;
          nbLife[far] = b.life;
          nbD2[far] = d2;
        }
      }
    }
    if (nbX.length > 0) {
      const horizon = 0.38;
      const afterAction = horizon - 0.05;
      const hit2 = (hitRadius + 0.025) * (hitRadius + 0.025);
      const safe2 = 0.36;
      const trigger2 = 0.49;
      const startDist = remaining;
      const many = state.bots.length > 8;
      const candTurn = many ? [desiredTurn, 1, -1] : [desiredTurn, 1, -1, 0];
      const candThrottle = many ? [desiredThrottle, 1, 1] : [desiredThrottle, 1, 1, -1];
      const startCos = Math.cos(self.angle);
      const startSin = Math.sin(self.angle);
      let bestCost = 1e18;
      let chosenTurn = desiredTurn;
      let chosenThrottle = desiredThrottle;
      let desiredSafe = false;
      for (let ci = 0; ci < candTurn.length; ci++) {
        const cTurn = candTurn[ci];
        const cThrottle = candThrottle[ci];
        let x = self.x;
        let y = self.y;
        let ca = startCos;
        let sa = startSin;
        const delta = cTurn * turnSpeed / fps;
        const cd = cTurn === 0 ? 1 : Math.cos(delta);
        const sd = cTurn === 0 ? 0 : Math.sin(delta);
        const stepV = cThrottle * speed / fps;
        for (let f = 0; f < 3; f++) {
          const nca = ca * cd - sa * sd;
          sa = sa * cd + ca * sd;
          ca = nca;
          const nx = x + ca * stepV;
          const ny = y + sa * stepV;
          if (wallFreeSim(nx, y)) x = nx;
          if (wallFreeSim(x, ny)) y = ny;
        }
        const vx2 = cThrottle * speed * ca;
        const vy2 = cThrottle * speed * sa;
        let cost = 0;
        let collision = false;
        let minD2 = 1e18;
        for (let k = 0; k < nbX.length; k++) {
          const rx = nbX[k] + nbVX[k] * 0.05 - x;
          const ry = nbY[k] + nbVY[k] * 0.05 - y;
          const rvx = nbVX[k] - vx2;
          const rvy = nbVY[k] - vy2;
          const vv = rvx * rvx + rvy * rvy;
          let tstar = 0;
          if (vv > 0.000001) {
            tstar = -(rx * rvx + ry * rvy) / vv;
            if (tstar < 0) tstar = 0;
            else if (tstar > afterAction) tstar = afterAction;
          }
          const maxByLife = nbLife[k] - 0.05;
          if (tstar > maxByLife) tstar = maxByLife > 0 ? maxByLife : 0;
          const px = rx + rvx * tstar;
          const py = ry + rvy * tstar;
          const d2 = px * px + py * py;
          if (d2 < minD2) minD2 = d2;
          if (d2 < hit2) {
            collision = true;
            cost = cost + 1000000;
          } else if (d2 < safe2) {
            cost = cost + (safe2 - d2) * 50;
          }
        }
        const endDist = Math.hypot(targetX - x, targetY - y);
        cost = cost + (endDist - startDist) * 2;
        cost = cost + 0.03 * Math.abs(cTurn - desiredTurn)
          + 0.03 * Math.abs(cThrottle - desiredThrottle);
        if (cost < bestCost) {
          bestCost = cost;
          chosenTurn = cTurn;
          chosenThrottle = cThrottle;
        }
        if (ci === 0 && !collision && minD2 > trigger2) {
          desiredSafe = true;
          break;
        }
      }
      if (!desiredSafe) {
        turn = chosenTurn;
        throttle = chosenThrottle;
      }
    }

    let aim = self.turret;
    let fire = false;
    let enemy = nearest;
    if (enemy !== null) {
      let t = Math.hypot(enemy.x - self.x, enemy.y - self.y) / bulletSpeed;
      let px = enemy.x;
      let py = enemy.y;
      for (let k = 0; k < 3; k++) {
        px = enemy.x + enemy.vx * (t + 1 / fps);
        py = enemy.y + enemy.vy * (t + 1 / fps);
        t = Math.hypot(px - self.x, py - self.y) / bulletSpeed;
      }
      const ddx = px - self.x;
      const ddy = py - self.y;
      const dist = Math.hypot(ddx, ddy);
      aim = Math.atan2(ddy, ddx);
      if (self.cooldown <= 0 && Math.abs(wrap(aim - self.turret)) <= 0.18) {
        const wallDist = rayWallDist(self.x, self.y, Math.cos(aim), Math.sin(aim), dist);
        if (wallDist >= dist - hitRadius - 0.03) fire = true;
      }
    }

    memory.lastThrottle = throttle;
    return {
      throttle: clamp(throttle, -1, 1),
      turn: clamp(turn, -1, 1),
      aim: aim,
      fire: fire
    };
  }
};
