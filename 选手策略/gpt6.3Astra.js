module.exports = {
  update(state, memory) {
    const me = state.self, X = me.x, Y = me.y, t = state.time;
    const map = state.map, H = map.h, V = map.v, W = state.width, B = state.height;
    const abs = Math.abs, min = Math.min, max = Math.max, floor = Math.floor;
    const sin = Math.sin, cos = Math.cos, atan = Math.atan2, hypot = Math.hypot;
    const pi = Math.PI, open = state.mapId === "open";
    const cell = floor(Y) * W + floor(X), graph = map.distances[cell];
    const bots = state.bots, shots = state.bullets, count = bots.length;
    const crowd = count - state.events.length > 14;
    const left = state.rules.limitSeconds - t;
    const last = memory.lock;
    let enemy = null, best = 1e6, top = -1, alive = 0;
    function wrap(a) {
      return atan(sin(a), cos(a));
    }

    // Keep the target through small changes in range. A wall can make the
    // closest tank much harder to reach than another one in the same lane.
    // Fixed reserve covers geometry setup, path choice, fire control and
    // memory copying. Variable work is charged against the remainder.
    let budget = 21400;
    for (const b of bots) {
      budget -= 38;
      if (!b.alive || b.id === me.id) continue;
      alive++;
      if (b.kos > top) top = b.kos;
      const dx = b.x - X, dy = b.y - Y;
      const d2 = dx * dx + dy * dy;
      if (crowd) {
        if (d2 < best) { best = d2; enemy = b; }
        budget -= 128;
        continue;
      }
      budget -= 232;
      const steps = graph[(b.x | 0) + W * (b.y | 0)];
      const cost = d2 + (open ? 0 : 0.57 * steps * steps) -
        (b.id === last ? 0.36 : 0) - (left < 9 ? 0.45 * b.kos : 0);
      if (cost < best) {
        best = cost;
        enemy = b;
      }
    }
    if (!enemy) return {throttle: 0, turn: 0, aim: me.turret, fire: false};
    const ex = enemy.x, ey = enemy.y, dx = ex - X, dy = ey - Y;
    const dist = max(0.001, hypot(dx, dy)), ux = dx / dist, uy = dy / dist;
    const ec = floor(ey) * W + floor(ex), steps = graph[ec];
    const cd = me.cooldown, opp = enemy.cooldown;
    const protect = me.kos > top && (alive === 1 || left < 18);
    const hurry = !protect && left < 6;
    const old = enemy.id === last;
    const evx = enemy.vx, evy = enemy.vy;
    const vx = old ? 0.58 * evx + 0.42 * memory.vx : evx;
    const vy = old ? 0.58 * evy + 0.42 * memory.vy : evy;
    const steady = old && hypot(vx - evx, vy - evy) < 0.65;
    const turning = old ? max(-0.22, min(0.22, (memory.vx * evy - memory.vy * evx) / 14)) : 0;
    memory.vx = vx;
    memory.vy = vy;
    memory.lock = enemy.id;

    // Time-parameterized grid traversal. For each reflection, flip both
    // the velocity and the time-zero intercept of that coordinate.
    const segments = [];
    let hitVertical = false, hitLine = -1;
    function ray(x, y, a, b, end, collect) {
      let i = floor(x), j = floor(y), sx = a > 0 ? 1 : -1, sy = b > 0 ? 1 : -1;
      const tx = a ? abs(1 / a) : 1e6, ty = b ? abs(1 / b) : 1e6;
      let u = a ? (i + (a > 0) - x) / a : 1e6;
      let v = b ? (j + (b > 0) - y) / b : 1e6;
      let start = 0;
      while (u <= end || v <= end) {
        budget -= 125;
        const vertical = u <= v;
        const edge = vertical ? i + (sx > 0) : j + (sy > 0);
        const hit = vertical ? V[j][edge] : H[edge][i];
        const at = vertical ? u : v;
        if (hit) {
          if (!collect) {
            hitVertical = vertical;
            hitLine = edge;
            return at;
          }
          budget -= 152;
          segments.push([x - X, y - Y, a, b, start, at]);
          start = at;
          if (vertical) {
            x = 2 * edge - x;
            a = -a;
            sx = -sx;
          } else {
            y = 2 * edge - y;
            b = -b;
            sy = -sy;
          }
        } else if (vertical) i += sx;
        else j += sy;
        if (vertical) u += tx;
        else v += ty;
      }
      if (collect) segments.push([x - X, y - Y, a, b, start, end]);
      return end + 1;
    }

    // Select approaching shots first. Limit the observation window when a
    // very large match saturates the arena. The window advances every step.
    const n = shots.length;
    const cap = min(n, 72);
    const offset = n > 0 ? (memory.scan || 0) % n : 0;
    let one = null, two = null, three = null, k1 = 100, k2 = 100, k3 = 100;
    for (let q = 0; q < cap; q++) {
      if (budget < 8450) { memory.scan = offset + q; break; }
      budget -= 115;
      const s = shots[(offset + q) % n];
      const x = s.x - X, y = s.y - Y;
      const r = x * x + y * y;
      if (r > 5.4) continue;
      budget -= 151;
      const dot = x * s.vx + y * s.vy;
      const k = r + (dot > 0 ? 1.65 : 0.19 * (r - dot * dot / 17.64));
      if (k >= k3) continue;
      if (k < k1) {
        three = two; k3 = k2; two = one; k2 = k1; one = s; k1 = k;
      } else if (k < k2) {
        three = two; k3 = k2; two = s; k2 = k;
      } else {
        three = s; k3 = k;
      }
    }
    if (cap < n && budget >= 8450) memory.scan = offset + cap;
    if (one) ray(one.x, one.y, one.vx, one.vy, min(one.life, 0.36), true);
    if (two && budget > 9500) ray(two.x, two.y, two.vx, two.vy, min(two.life, 0.32), true);
    if (three && budget > 13500 && k3 < 3.3)
      ray(three.x, three.y, three.vx, three.vy, min(three.life, 0.27), true);

    // Penalize staying in a firing lane when the opponent is loaded.
    const visible = open || (steps < 17 && ray(X, Y, dx, dy, 1, false) > 1);
    const bearing = atan(-dy, -dx);
    const threat = abs(wrap(enemy.turret - bearing));
    const danger = visible && opp < 0.22 && dist < 2.85 && threat < 1.65;
    // A loaded opponent already facing us can shoot before the next
    // observation. Treat the current firing line as a short tentative leg.
    if (danger && opp < 0.049 && dist < 1.72 && threat < 0.31 &&
        budget > 11200 && k2 > 1.15) {
      const a = 4.2 * cos(enemy.turret), b = 4.2 * sin(enemy.turret);
      segments.push([dx + a * 0.05952, dy + b * 0.05952, a, b, 0.01667, 0.235]);
    }
    const advantage = opp > cd + 0.18 || (threat > 1.7 && cd < 0.08);
    const attack = !protect && (hurry || (cd < 0.38 && advantage));
    let side = memory.side || (Math.random() < 0.5 ? -1 : 1);
    let dirX = -uy * side, dirY = ux * side;
    const keep = protect ? 4.2 : (attack ? 0.45 : (alive > 1 ? 3.05 : 1.28));
    const pressure = min(1.8, max(-1.9, (dist - keep) * 1.3));
    let gx = dirX + pressure * ux, gy = dirY + pressure * uy;
    if (attack && opp > 0.18 && dist < 2.5) {
      gx = ux * 1.65 + dirX * 0.31;
      gy = uy * 1.65 + dirY * 0.31;
    }
    const bank = !visible && !protect && dist < 3.2 && cd < 0.24 &&
      budget > 13500 && k1 > 1.4 && hypot(vx, vy) < 1.35;
    if (bank) budget -= 1950;
    if (!visible && steps > 0) {
      let score = -1e6, goal = cell;
      const links = map.links;
      for (const c of links[cell]) {
        const delta = map.distances[c][ec];
        const value = (protect ? 2 : -2) * delta + 0.23 * links[c].length +
          (c === memory.goal ? 0.55 : 0) - (c === memory.prev ? 0.45 : 0);
        if (value > score) { goal = c; score = value; }
      }
      memory.goal = goal;
      gx = goal % W + 0.5 - X;
      gy = floor(goal / W) + 0.5 - Y;
      // Re-center before rounding the end of a wall.
      if (abs(goal - cell) === 1 && abs(gy) > 0.235) gx *= 0.28;
      if (abs(goal - cell) === W && abs(gx) > 0.235) gy *= 0.28;
    } else {
      const bx = X + dirX * 0.8, by = Y + dirY * 0.8;
      if (!attack && (bx < 0.33 || bx > W - 0.33 || by < 0.33 || by > B - 0.33 ||
          (t >= (memory.flip || 0) && !danger))) {
        side = -side;
        gx -= 2 * dirX; gy -= 2 * dirY;
        memory.flip = t + 0.45 + Math.random() * 0.6;
      }
      if (danger && dist < 1.08 && !hurry) { gx -= ux * 1.5; gy -= uy * 1.5; }
    }
    memory.side = side;
    if (memory.cell !== cell) {
      memory.prev = memory.cell ?? -1;
      memory.cell = cell;
    }
    const scale = max(0.01, hypot(gx, gy));
    gx /= scale; gy /= scale;

    // Tank-wall test at the edge of the expanded square, including corners.
    function free(x, y) {
      if (x < 0.26 || y < 0.26 || x >= W - 0.26 || y >= B - 0.26) return false;
      if (open) return true;
      const l = (x - 0.26) | 0, r = (x + 0.26) | 0;
      const u = (y - 0.26) | 0, d = (y + 0.26) | 0;
      return (l === r || !(V[u][r] || V[d][r])) &&
        (u === d || !(H[d][l] || H[d][r]));
    }

    // Use the mean velocity of the three-frame arc for each escape.
    // Linear closest approach is evaluated separately on every bounce leg.
    const angle = me.angle;
    let desired = wrap(atan(gy, gx) - angle), drive = 1;
    if (abs(desired) > pi / 2) {
      drive = -1;
      desired -= desired > 0 ? pi : -pi;
    }
    const steer = min(1, max(-1, desired / 1.08));
    const alt = steer >= 0 ? -1 : 1;
    const moves = [[drive, steer], [-drive, steer], [drive, alt], [-drive, alt],
      [drive, -alt], [-drive, -alt], [0, steer], [1, 0], [-1, 0],
      [1, 0.5], [-1, 0.5], [1, -0.5], [-1, -0.5]];
    const legs = segments.length;
    const limit = min(!one && !danger ? 9 : moves.length,
      max(2, floor((budget - 1500) / (1100 + 228 * legs))));
    let choice = -1e9, throttle = 0, turn = steer, ox = X, oy = Y;
    for (let i = 0; i < limit; i++) {
      const m = moves[i], power = m[0], w = m[1] * 0.36;
      const head = angle + 2 * w;
      const speed = power * (1 + 2 * cos(w));
      let a = cos(head) * speed, b = sin(head) * speed;
      let score = gx * a + gy * b;
      if (power && !free(X + a * 0.084, Y + b * 0.084)) {
        if (!free(X + a * 0.074, Y)) a = 0;
        if (!free(X, Y + b * 0.074)) b = 0;
        score = gx * a + gy * b - 2.25;
      } else if (power && !free(X + a * 0.19, Y + b * 0.19)) score -= 1.05;
      const radial = a * ux + b * uy;
      if (dist < 1.3 && radial > 0 && !attack) score -= 2.2 * radial;
      if (danger) score += 0.9 * abs(a * uy - b * ux);
      if (dist < 0.83 && radial > 0.1 && dist - 0.12 * radial < 0.5) {
        a -= radial * ux;
        b -= radial * uy;
        score -= attack ? 0.3 : 2;
      }
      if (i === 0) score += 0.55;
      for (const seg of segments) {
        const x = seg[0], y = seg[1], da = seg[2] - a, db = seg[3] - b;
        const at = min(seg[5], max(seg[4], -(x * da + y * db) / (da * da + db * db)));
        const u = x + at * da, v = y + at * db, miss = u * u + v * v;
        if (miss < 0.255) {
          score -= (0.255 - miss) * (55 - 95 * at);
          if (miss < 0.065) score -= (160 - 290 * at) * (1.14 - miss * 4);
        }
      }
      if (score > choice) {
        choice = score;
        throttle = power; turn = m[1];
        ox = X + power * 0.05 * cos(angle + w);
        oy = Y + power * 0.05 * sin(angle + w);
      }
    }

    budget -= limit * (1100 + 228 * legs);
    if (!free(ox, Y)) ox = X;
    if (!free(ox, oy)) oy = Y;
    if ((ox - ex) ** 2 + (oy - ey) ** 2 < 0.25) { ox = X; oy = Y; }

    // At the first collision check the projectile has travelled 0.25 + 0.07.
    // Solve |r + v*t| = 0.32 + 4.2*t for t measured from that check.
    const motion = steady ? 1 : 0.72;
    let ax = motion * evx, ay = motion * evy;
    let rx = ex - ox + ax / 60, ry = ey - oy + ay / 60;
    function lead(x, y, a, b) {
      const q = 17.64 - a * a - b * b;
      const h = x * a + y * b - 1.344;
      return max(0, (h + Math.sqrt(max(0, h * h + q * (x * x + y * y - 0.1024)))) / q);
    }
    const eta = lead(rx, ry, ax, ay);
    let ahead = min(eta, steady ? 0.52 : 0.26);
    if (!free(ex + ax * ahead, ey + ay * ahead)) {
      if (!free(ex + ax * ahead, ey)) ax = 0;
      if (!free(ex, ey + ay * ahead)) ay = 0;
      ahead = min(ahead, lead(rx, ry, ax, ay));
    }
    const bend = steady && ahead < 0.5 ? turning * ahead * 4.2 : 0;
    const sx = rx + (ax - bend * ay) * ahead, sy = ry + (ay + bend * ax) * ahead;
    let aim = atan(sy, sx);
    let fire = false;
    if (bank && budget > 0) {
      // One-bounce shot. Mirror the destination about a nearby parallel
      // lane wall. The first contact on each half must be that same wall.
      const vertical = abs(sy) > abs(sx);
      const p = vertical ? ox : oy, q = p + (vertical ? sx : sy);
      const lo = floor(min(p, q)), hi = floor(max(p, q)) + 1;
      const line = ((floor(t * 2) % 2) === 0) ? lo : hi;
      const mirror = 2 * line - p - q;
      const a = vertical ? mirror : sx, b = vertical ? sy : mirror;
      const length = hypot(a, b);
      if (length < 4.1 && min(abs(p - line), abs(q - line)) > 0.27 &&
          abs(vertical ? b : a) > 0.85 && free(ox + sx, oy + sy)) {
        const first = ray(ox, oy, a, b, 1, false);
        if (first < 1 && hitVertical === vertical && hitLine === line) {
          const second = ray(ox + sx, oy + sy, vertical ? a : -a, vertical ? -b : b, 1, false);
          if (second < 1 && hitVertical === vertical && hitLine === line &&
              abs(first + second - 1) < 0.0001) {
            aim = atan(b, a);
            fire = cd < 0.049 && abs(wrap(aim - me.turret)) <= 0.2 &&
              length - 0.32 < left * 4.2;
          }
        }
      }
    } else if (cd < 0.049 && (visible || dist < 2.5)) {
      const len = max(0.01, hypot(sx, sy));
      const delta = wrap(aim - me.turret);
      const error = abs(delta) - 0.2;
      // Do not spend a ready round at long range if a point-blank
      // interception can be made during the opponent's cooldown.
      const hold = attack && opp > 0.36 && dist > 0.96 && dist < 2.25 && !hurry;
      const ready = error * len < (dist < 1 ? 0.14 : 0.055);
      const actual = me.turret + min(0.2, max(-0.2, delta));
      const clear = ready && (open || (budget > 0 && len < 7.5 &&
        ray(ox, oy, cos(actual), sin(actual), len, false) > len));
      fire = clear && !hold && (dist < 2.6 || !protect) && eta < left + 0.04;
    }
    return {throttle: throttle, turn: turn, aim: aim, fire: fire};
  }
};
