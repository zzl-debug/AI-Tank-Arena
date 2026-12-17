module.exports = {
  update(state, memory) {
    const abs = Math.abs, min = Math.min, max = Math.max;
    const floor = Math.floor, sqrt = Math.sqrt;
    const sin = Math.sin, cos = Math.cos, atan2 = Math.atan2;
    const pi = Math.PI, me = state.self, rules = state.rules;
    const sx = me.x, sy = me.y, width = state.width, height = state.height;
    const walls = state.map, speed = rules.speed, dt = state.dt;
    const turnRate = rules.turnSpeed * dt, shotSpeed = rules.bulletSpeed;
    let fuel = 22000;

    function clamp(value, low, high) {
      return min(high, max(low, value));
    }
    function angle(value) {
      return atan2(sin(value), cos(value));
    }
    function cell(x, y) {
      return floor(y) * width + floor(x);
    }
    function space(x, y) {
      fuel -= 280;
      const r = rules.radius + 0.012;
      if (x < r || y < r || x >= width - r || y >= height - r) return false;
      const left = floor(x - r), right = floor(x + r);
      const top = floor(y - r), bottom = floor(y + r);
      if (left !== right && (walls.v[top][right] || walls.v[bottom][right])) return false;
      if (top !== bottom && (walls.h[bottom][left] || walls.h[bottom][right])) return false;
      return true;
    }
    function ray(x, y, vx, vy, limit) {
      fuel -= 300;
      let col = floor(x), row = floor(y);
      if (col < 0 || row < 0 || col >= width || row >= height) return [0, 3];
      const right = vx > 0 ? 1 : 0, down = vy > 0 ? 1 : 0;
      const stepX = right ? 1 : -1, stepY = down ? 1 : -1;
      let tx = vx === 0 ? 1000000 : (col + right - x) / vx;
      let ty = vy === 0 ? 1000000 : (row + down - y) / vy;
      const dx = vx === 0 ? 1000000 : 1 / abs(vx);
      const dy = vy === 0 ? 1000000 : 1 / abs(vy);
      let steps = 0;
      while (min(tx, ty) <= limit && steps < 24) {
        if (fuel < 260) return [-1, 0];
        fuel -= 260;
        steps++;
        if (tx <= ty) {
          if (walls.v[row][col + right]) return [max(0, tx), 1];
          col += stepX;
          tx += dx;
        } else {
          if (walls.h[row + down][col]) return [max(0, ty), 2];
          row += stepY;
          ty += dy;
        }
      }
      if (steps === 24) return [-1, 0];
      return [limit, 0];
    }
    function targetCost(bot, here) {
      fuel -= 280;
      const dx = bot.x - sx, dy = bot.y - sy;
      const path = walls.distances[here][cell(bot.x, bot.y)];
      return sqrt(dx * dx + dy * dy) + path * 0.32
        - (bot.id === memory.target ? 0.35 : 0)
        - (state.time > 48 ? min(bot.kos, 5) * 0.2 : 0);
    }
    function intercept(x, y, vx, vy, ox, oy) {
      fuel -= 400;
      const rx = x - ox, ry = y - oy, offset = rules.shotOffset;
      const a = shotSpeed * shotSpeed - vx * vx - vy * vy;
      const b = offset * shotSpeed - rx * vx - ry * vy;
      const c = rx * rx + ry * ry - offset * offset;
      const time = clamp((-b + sqrt(max(0, b * b + a * c))) / a, 0, 2);
      return [x + vx * time, y + vy * time, time];
    }

    const here = cell(sx, sy);
    if (memory.side === undefined) {
      memory.side = Math.random() < 0.5 ? -1 : 1;
      memory.switchAt = state.time + 2;
      memory.visits = Array(width * height).fill(0);
      memory.lastCell = -1;
      memory.waypoint = -1;
      memory.stuck = 0;
      memory.escapeUntil = 0;
      memory.bulletCursor = 0;
      memory.enemyCursor = 0;
      memory.bank = 0;
      memory.target = -1;
    }
    if (memory.lastCell !== here) {
      memory.visits[here] = min(40, memory.visits[here] + 1);
      memory.lastCell = here;
    }
    if (memory.lastX !== undefined) {
      const dx = sx - memory.lastX, dy = sy - memory.lastY;
      memory.stuck = abs(memory.throttle) > 0.45 && dx * dx + dy * dy < 0.000225
        ? memory.stuck + 1 : max(0, memory.stuck - 1);
    }
    if (memory.stuck >= 5) {
      memory.stuck = 0;
      memory.side = -memory.side;
      memory.waypoint = here;
      memory.escapeUntil = state.tick + rules.fps * 0.3;
      memory.visits[here] = min(40, memory.visits[here] + 5);
    } else if (state.time >= memory.switchAt) {
      memory.side = -memory.side;
      memory.switchAt = state.time + 1.4 + Math.random() * 1.6;
    }

    let first = null, second = null, third = null;
    let firstCost = 1000000, secondCost = 1000000, thirdCost = 1000000;
    const bullets = state.bullets, count = bullets.length;
    const fresh = min(8, count), old = count - fresh;
    const start = old > 0 ? memory.bulletCursor % old : 0;
    let scanned = 0;
    for (let i = 0; i < min(count, 32) && fuel >= 15200; i++) {
      fuel -= 340;
      scanned++;
      const index = i < fresh ? count - 1 - i : (start + i - fresh) % old;
      const bullet = bullets[index];
      const dx = bullet.x - sx, dy = bullet.y - sy;
      let cost = dx * dx + dy * dy;
      if (cost > 12.25) continue;
      const closing = dx * (bullet.vx - me.vx) + dy * (bullet.vy - me.vy);
      if (closing > 0) cost = cost * 3 + 0.6;
      if (cost < firstCost) {
        third = second;
        thirdCost = secondCost;
        second = first;
        secondCost = firstCost;
        first = bullet;
        firstCost = cost;
      } else if (cost < secondCost) {
        third = second;
        thirdCost = secondCost;
        second = bullet;
        secondCost = cost;
      } else if (cost < thirdCost) {
        third = bullet;
        thirdCost = cost;
      }
    }
    memory.bulletCursor = old > 0 ? (start + max(0, scanned - fresh)) % old : 0;

    const bots = state.bots, total = bots.length;
    let enemy = memory.target >= 0 ? bots[memory.target] : null;
    if (enemy && !enemy.alive) enemy = null;
    let bestTarget = enemy ? targetCost(enemy, here) : 1000000;
    let leading = total <= 12 && me.kos > 0;
    const enemyStart = memory.enemyCursor % total, enemyCount = min(total, 12);
    for (let i = 0; i < enemyCount; i++) {
      fuel -= 80;
      const bot = bots[(enemyStart + i) % total];
      if (!bot.alive || bot.id === me.id) continue;
      if (bot.kos >= me.kos) leading = false;
      const cost = targetCost(bot, here);
      if (cost < bestTarget) {
        bestTarget = cost;
        enemy = bot;
      }
    }
    memory.enemyCursor = (enemyStart + enemyCount) % total;
    if (!enemy) {
      memory.throttle = 0;
      memory.lastX = sx;
      memory.lastY = sy;
      return {throttle: 0, turn: 0, aim: me.turret, fire: false};
    }
    if (memory.target !== enemy.id) memory.bank = 0;
    memory.target = enemy.id;

    const segments = [], threats = [first, second, third];
    for (let i = 0; i < 3; i++) {
      fuel -= 100;
      const bullet = threats[i];
      if (!bullet || fuel < 8000) continue;
      let x = bullet.x, y = bullet.y, vx = bullet.vx, vy = bullet.vy, elapsed = 0;
      const horizon = min(0.42, bullet.life);
      for (let bounce = 0; bounce < 2 && elapsed < horizon; bounce++) {
        fuel -= 220;
        const hit = ray(x, y, vx, vy, horizon - elapsed);
        if (hit[0] < 0 || hit[1] === 3) break;
        const duration = hit[0];
        segments.push([x, y, vx, vy, elapsed, elapsed + duration]);
        if (hit[1] === 0) break;
        x += vx * max(0, duration - 0.000001);
        y += vy * max(0, duration - 0.000001);
        elapsed += duration;
        if (hit[1] === 1) vx = -vx;
        else vy = -vy;
      }
    }

    const ex = enemy.x - sx, ey = enemy.y - sy;
    const distance = sqrt(ex * ex + ey * ey);
    let visible = false;
    if (fuel > 5200 + segments.length * 360 + (abs(ex) + abs(ey) + 2) * 260) {
      const sight = ray(sx, sy, ex, ey, 1);
      visible = sight[0] >= 0 && sight[1] === 0;
    }
    const retreat = leading && state.time > 42;
    const desiredRange = retreat ? 3.8 : state.time > 50 ? 1.7
      : enemy.cooldown > 0.35 && me.cooldown < 0.15 ? 2.1 : 2.8;
    let preferred = me.angle, goalX = sx, goalY = sy, travel = 1;
    if (visible) {
      const radial = clamp((distance - desiredRange) * 1.3, -1, 1);
      const orbit = memory.side * (distance > 4 ? 0.4 : 0.9);
      preferred = atan2(ey * radial + ex * orbit, ex * radial - ey * orbit);
      memory.waypoint = -1;
    } else {
      let waypoint = memory.waypoint;
      if (waypoint < 0 || walls.distances[here][waypoint] > 1) waypoint = here;
      goalX = waypoint % width + 0.5;
      goalY = floor(waypoint / width) + 0.5;
      let dx = goalX - sx, dy = goalY - sy;
      if (dx * dx + dy * dy < 0.0361) {
        const links = walls.links[here], enemyCell = cell(enemy.x, enemy.y);
        let bestPath = 1000000;
        for (let i = 0; i < links.length; i++) {
          fuel -= 180;
          const next = links[i];
          const cost = walls.distances[next][enemyCell] * (retreat ? -2 : 4)
            + memory.visits[next] * 0.12;
          if (cost < bestPath) {
            bestPath = cost;
            waypoint = next;
          }
        }
        goalX = waypoint % width + 0.5;
        goalY = floor(waypoint / width) + 0.5;
        dx = goalX - sx;
        dy = goalY - sy;
      }
      memory.waypoint = waypoint;
      preferred = atan2(dy, dx);
      travel = min(1, sqrt(dx * dx + dy * dy) / (speed * 0.32));
    }
    if (state.tick < memory.escapeUntil) {
      preferred = me.angle + pi + memory.side * 0.7;
      travel = 1;
    }

    const lateral = first ? atan2(first.vy, first.vx) + pi / 2 : preferred + 1.1;
    const headings = [preferred, lateral, lateral + pi, preferred + pi,
      preferred, preferred + 0.65, preferred - 0.65];
    let chosenThrottle = 0, chosenTurn = 0, bestScore = 1000000, danger = true;
    const candidateCount = segments.length > 0 ? headings.length : 3;
    const fireReserve = me.cooldown < dt * 2 ? 4800 : 1600;
    for (let choice = 0; choice < candidateCount; choice++) {
      const reserve = choice > 0 && !danger ? fireReserve : 0;
      if (fuel < 2100 + segments.length * 360 + reserve) break;
      fuel -= 760;
      let error = angle(headings[choice] - me.angle), sign = 1;
      if (abs(error) > pi / 2) {
        sign = -1;
        error = angle(error + pi);
      }
      const turn = choice === 4 ? 0 : clamp(error / turnRate, -1, 1);
      const throttle = choice === 4 ? 0 : sign * (choice === 0 ? travel : 1);
      const mid = me.angle + turn * turnRate * 2 / 3;
      const end = me.angle + turn * turnRate;
      const vx = cos(end) * throttle * speed, vy = sin(end) * throttle * speed;
      let px = sx, py = sy;
      const nx = px + cos(mid) * throttle * speed * dt + vx * (0.16 - dt);
      const ny = py + sin(mid) * throttle * speed * dt + vy * (0.16 - dt);
      if (space(nx, py)) px = nx;
      if (space(px, ny)) py = ny;
      if (space(px + vx * 0.16, py)) px += vx * 0.16;
      if (space(px, py + vy * 0.16)) py += vy * 0.16;
      const ux = (px - sx) / 0.32, uy = (py - sy) / 0.32;
      let score = -2.3 * (ux * cos(preferred) + uy * sin(preferred)) / speed
        + abs(turn) * 0.08;
      if (!visible && state.tick >= memory.escapeUntil) {
        const gx = px - goalX, gy = py - goalY;
        score = 2 * (gx * gx + gy * gy) + abs(turn) * 0.08;
      }
      const tx = px - enemy.x, ty = py - enemy.y;
      if (tx * tx + ty * ty < 0.36) score += 20;
      if (abs(throttle) > 0.5 && ux * ux + uy * uy < 0.1) score += 3;
      let collision = false;
      for (let i = 0; i < segments.length; i++) {
        fuel -= 360;
        const segment = segments[i], begin = segment[4];
        const rx = segment[0] - sx - ux * begin, ry = segment[1] - sy - uy * begin;
        const dx = segment[2] - ux, dy = segment[3] - uy;
        const time = clamp(-(rx * dx + ry * dy) / (dx * dx + dy * dy + 0.00001),
          0, segment[5] - begin);
        const bx = rx + dx * time, by = ry + dy * time;
        const miss = bx * bx + by * by, arrival = begin + time;
        const radius = rules.hitRadius + 0.045 + arrival * 0.2;
        if (miss < radius * radius) {
          collision = true;
          score += (160 + 600 * (radius * radius - miss)) / (0.12 + arrival);
        } else if (miss < 0.8) {
          score += 0.22 / ((miss + 0.03) * (arrival + 0.2));
        }
      }
      if (score < bestScore) {
        bestScore = score;
        chosenThrottle = throttle;
        chosenTurn = turn;
        danger = collision;
      }
    }

    const aimTime = min(1.5, max(0, distance - rules.shotOffset) / shotSpeed);
    let aim = atan2(ey + enemy.vy * aimTime, ex + enemy.vx * aimTime), fire = false;
    if (fuel > 4200 && !danger) {
      fuel -= 700;
      const frameAngle = me.angle + chosenTurn * rules.turnSpeed / rules.fps;
      const move = chosenThrottle * speed / rules.fps;
      let ox = sx, oy = sy;
      if (space(sx + cos(frameAngle) * move, sy)) ox = sx + cos(frameAngle) * move;
      if (space(ox, sy + sin(frameAngle) * move)) oy = sy + sin(frameAngle) * move;
      const delay = max(1 / rules.fps, me.cooldown);
      let vx = enemy.vx, vy = enemy.vy;
      let predicted = intercept(enemy.x + vx * delay, enemy.y + vy * delay, vx, vy, ox, oy);
      let tx = predicted[0], ty = predicted[1];
      if (vx * vx + vy * vy > 0.01 && fuel > 2500) {
        const hit = ray(enemy.x, enemy.y, vx, vy, predicted[2] + delay);
        if (hit[0] >= 0 && hit[1] > 0) {
          const normal = hit[1] === 1 ? abs(vx) : abs(vy);
          const time = max(0, hit[0] - (rules.radius + 0.015) / max(normal, 0.001));
          tx = enemy.x + vx * time;
          ty = enemy.y + vy * time;
          vx = 0;
          vy = 0;
        }
      }
      tx = clamp(tx, rules.radius, width - rules.radius);
      ty = clamp(ty, rules.radius, height - rules.radius);
      let dx = tx - ox, dy = ty - oy;
      let length = sqrt(dx * dx + dy * dy), valid = false;
      if (length > 0.55 && fuel > 1400) {
        const hit = ray(ox, oy, dx / length, dy / length, length + 0.04);
        valid = hit[0] >= 0 && hit[1] === 0;
      }
      if (!valid && fuel > 4200 && !retreat) {
        fuel -= 800;
        const bank = memory.bank;
        const vertical = bank === 0 || bank === 1 || bank === 4 || bank === 5;
        let plane = 0;
        if (bank === 1) plane = width;
        else if (bank === 3) plane = height;
        else if (bank === 4) plane = floor(sx);
        else if (bank === 5) plane = floor(sx) + 1;
        else if (bank === 6) plane = floor(sy);
        else if (bank === 7) plane = floor(sy) + 1;
        const imageX = vertical ? 2 * plane - tx : tx;
        const imageY = vertical ? ty : 2 * plane - ty;
        const reflectedVx = vertical ? -vx : vx, reflectedVy = vertical ? vy : -vy;
        const directTime = max(0, (length - rules.shotOffset) / shotSpeed);
        predicted = intercept(imageX - reflectedVx * directTime,
          imageY - reflectedVy * directTime, reflectedVx, reflectedVy, ox, oy);
        dx = predicted[0] - ox;
        dy = predicted[1] - oy;
        length = sqrt(dx * dx + dy * dy);
        const ux = dx / max(length, 0.001), uy = dy / max(length, 0.001);
        const normal = vertical ? ux : uy;
        const reach = abs(normal) > 0.00001 ? (plane - (vertical ? ox : oy)) / normal : -1;
        if (reach > 0.7 && reach < length - 0.3 && length < 8) {
          const hit = ray(ox, oy, ux, uy, reach + 0.01);
          if (hit[0] >= 0 && abs(hit[0] - reach) < 0.02 && hit[1] === (vertical ? 1 : 2)) {
            const bx = ox + ux * reach, by = oy + uy * reach;
            const rx = vertical ? -ux : ux, ry = vertical ? uy : -uy;
            const back = clamp((sx - bx) * rx + (sy - by) * ry, 0, length - reach);
            const selfX = bx + rx * back - sx, selfY = by + ry * back - sy;
            if (selfX * selfX + selfY * selfY > 0.36 && fuel > 1000) {
              const next = ray(bx + rx * 0.00001, by + ry * 0.00001,
                rx, ry, length - reach + 0.04);
              valid = next[0] >= 0 && next[1] === 0;
            }
          }
        }
        if (!valid) memory.bank = (bank + 1) % 8;
      }
      aim = atan2(dy, dx);
      fire = valid && me.cooldown < dt
        && abs(angle(aim - me.turret)) <= rules.turretSpeed / rules.fps * 0.95;
    }
    memory.lastX = sx;
    memory.lastY = sy;
    memory.throttle = chosenThrottle;
    return {throttle: chosenThrottle, turn: chosenTurn, aim: aim, fire: fire};
  }
};
