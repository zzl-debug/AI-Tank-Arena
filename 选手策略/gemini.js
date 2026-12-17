"use strict";

module.exports = {
  update(state, memory) {
    const self = state.self;
    if (!self.alive) {
      return { throttle: 0, turn: 0, aim: self.turret, fire: false };
    }

    const W = state.width;
    const H = state.height;
    const map = state.map;
    const mapH = map.h;
    const mapV = map.v;
    const links = map.links;
    const dists = map.distances;
    const bots = state.bots;
    const bullets = state.bullets;
    const rules = state.rules;

    const RAD = rules.radius;
    const SHOT_OFF = rules.shotOffset;
    const SPEED = rules.speed;
    const V_PF = SPEED / 60;
    const W_PF = rules.turnSpeed / 60;
    const TW_PF = rules.turretSpeed / 60;
    const BV = rules.bulletSpeed;
    const DT = state.dt;
    const MAX_TURN_DEC = W_PF * 3;
    const PI = Math.PI;
    const isOpenMap = state.mapId === "open";
    const nBots = bots.length;
    const crowdMode = nBots > 16;

    const sx = self.x;
    const sy = self.y;
    const sang = self.angle;
    const stur = self.turret;
    const myId = self.id;
    const timeLeft = rules.limitSeconds - state.time;

    function clamp(v, lo, hi) {
      return v < lo ? lo : (v > hi ? hi : v);
    }

    function wrap(a) {
      return Math.atan2(Math.sin(a), Math.cos(a));
    }

    function cellAt(x, y) {
      let cx = x | 0;
      let cy = y | 0;
      if (cx < 0) cx = 0;
      else if (cx >= W) cx = W - 1;
      if (cy < 0) cy = 0;
      else if (cy >= H) cy = H - 1;
      return cy * W + cx;
    }

    function isFreeWall(x, y) {
      if (x < RAD || y < RAD || x >= W - RAD || y >= H - RAD) return false;
      if (isOpenMap) return true;
      const l = (x - RAD) | 0;
      const r = (x + RAD) | 0;
      const t = (y - RAD) | 0;
      const b = (y + RAD) | 0;
      if (l !== r && (mapV[t][r] || mapV[b][r])) return false;
      if (t !== b && (mapH[b][l] || mapH[b][r])) return false;
      return true;
    }

    function rayWall(x, y, ux, uy, limit) {
      if (isOpenMap) {
        const tx = ux > 1e-9 ? (W - x) / ux : (ux < -1e-9 ? -x / ux : 1e9);
        const ty = uy > 1e-9 ? (H - y) / uy : (uy < -1e-9 ? -y / uy : 1e9);
        const dm = tx < ty ? tx : ty;
        if (dm <= limit) return { d: dm, v: tx <= ty };
        return null;
      }
      let ci = x | 0;
      let cj = y | 0;
      if (ci < 0 || ci >= W || cj < 0 || cj >= H) return null;
      const ox = ux > 0 ? 1 : 0;
      const oy = uy > 0 ? 1 : 0;
      const stepX = ux > 0 ? 1 : (ux < 0 ? -1 : 0);
      const stepY = uy > 0 ? 1 : (uy < 0 ? -1 : 0);
      const invX = ux !== 0 ? 1 / Math.abs(ux) : 1e9;
      const invY = uy !== 0 ? 1 / Math.abs(uy) : 1e9;
      let tx = ux !== 0 ? (ci + ox - x) / ux : 1e9;
      let ty = uy !== 0 ? (cj + oy - y) / uy : 1e9;
      while (tx <= limit || ty <= limit) {
        if (tx <= ty) {
          if (mapV[cj][ci + ox]) return { d: tx, v: true };
          ci += stepX;
          tx += invX;
          if (ci < 0 || ci >= W) return null;
        } else {
          if (mapH[cj + oy][ci]) return { d: ty, v: false };
          cj += stepY;
          ty += invY;
          if (cj < 0 || cj >= H) return null;
        }
      }
      return null;
    }

    function clearSight(x0, y0, x1, y1) {
      if (isOpenMap) return true;
      if ((x0 | 0) === (x1 | 0) && (y0 | 0) === (y1 | 0)) return true;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 1e-6) return true;
      return rayWall(x0, y0, dx / dist, dy / dist, dist) === null;
    }

    function clearCorridor(x0, y0, x1, y1) {
      if (isOpenMap) return isFreeWall(x1, y1);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 0.05) return isFreeWall(x1, y1);
      const steps = Math.min(4, Math.max(2, Math.ceil(dist / 0.55)));
      let s = 1;
      while (s <= steps) {
        const u = s / steps;
        if (!isFreeWall(x0 + dx * u, y0 + dy * u)) return false;
        s++;
      }
      return true;
    }

    if (memory.init !== 1) {
      memory.init = 1;
      memory.ls = 1;
      memory.st = 0;
      memory.lx = sx;
      memory.ly = sy;
      memory.lt = 0;
      memory.bl = -1;
      memory.blT = -10;
      memory.gc = -1;
      memory.sd = 1;
    }

    const myCell = cellAt(sx, sy);
    const movedDx = sx - memory.lx;
    const movedDy = sy - memory.ly;
    if (Math.abs(memory.lt) > 0.25 && movedDx * movedDx + movedDy * movedDy < 0.000225) {
      memory.st = memory.st + 1;
    } else {
      memory.st = 0;
    }
    memory.lx = sx;
    memory.ly = sy;
    if (state.time > memory.blT) memory.bl = -1;

    // 1. Ultra-lean single pass over bots (crowdMode uses minimal work for 77-bot budget).
    const closeObstacles = [];
    let aliveCount = 1;
    let maxOtherAliveKos = 0;
    let koLeader = null;
    let e0 = null; let e0d2 = 1e9;
    let e1 = null; let e1d2 = 1e9;
    let e2 = null; let e2d2 = 1e9;
    let e3 = null; let e3d2 = 1e9;

    let i = 0;
    let b = null;
    let dx = 0;
    let dy = 0;
    let d2 = 0;
    if (crowdMode) {
      const checkEndgame = timeLeft < 26;
      while (i < nBots) {
        b = bots[i];
        i++;
        if (b.alive && b.id !== myId) {
          aliveCount++;
          if (checkEndgame && b.kos > maxOtherAliveKos) {
            maxOtherAliveKos = b.kos;
            koLeader = b;
          }
          dx = b.x - sx;
          dy = b.y - sy;
          d2 = dx * dx + dy * dy;
          if (d2 < e0d2) {
            e0 = b; e0d2 = d2;
          }
          if (d2 < 1.5) closeObstacles.push(b);
        }
      }
    } else {
      while (i < nBots) {
        b = bots[i];
        i++;
        if (b.alive && b.id !== myId) {
          aliveCount++;
          if (b.kos > maxOtherAliveKos) {
            maxOtherAliveKos = b.kos;
            koLeader = b;
          }
          dx = b.x - sx;
          dy = b.y - sy;
          d2 = dx * dx + dy * dy;
          if (d2 < 1.8) closeObstacles.push(b);
          if (d2 < e0d2) {
            e3 = e2; e3d2 = e2d2;
            e2 = e1; e2d2 = e1d2;
            e1 = e0; e1d2 = e0d2;
            e0 = b; e0d2 = d2;
          } else if (d2 < e1d2) {
            e3 = e2; e3d2 = e2d2;
            e2 = e1; e2d2 = e1d2;
            e1 = b; e1d2 = d2;
          } else if (d2 < e2d2) {
            e3 = e2; e3d2 = e2d2;
            e2 = b; e2d2 = d2;
          } else if (d2 < e3d2) {
            e3 = b; e3d2 = d2;
          }
        }
      }
    }

    const nearEnemies = [];
    if (e0) nearEnemies.push({ b: e0, d2: e0d2, d: Math.sqrt(e0d2), cell: cellAt(e0.x, e0.y) });
    if (e1) nearEnemies.push({ b: e1, d2: e1d2, d: Math.sqrt(e1d2), cell: cellAt(e1.x, e1.y) });
    if (e2) nearEnemies.push({ b: e2, d2: e2d2, d: Math.sqrt(e2d2), cell: cellAt(e2.x, e2.y) });
    if (e3) nearEnemies.push({ b: e3, d2: e3d2, d: Math.sqrt(e3d2), cell: cellAt(e3.x, e3.y) });

    const nearestEnemy = e0;
    const nearestDist = nearEnemies.length > 0 ? nearEnemies[0].d : 99;
    const myDists = dists[myCell];

    let target = nearestEnemy;
    let bestTScore = -1e9;
    if (!crowdMode) {
      i = 0;
      while (i < nearEnemies.length) {
        const ne = nearEnemies[i];
        i++;
        b = ne.b;
        const gd = myDists[ne.cell];
        let sc = -gd * 1.45 - ne.d * 0.55;
        if (b.cooldown > 0.28) sc += 0.9;
        if (ne.d < 5.5 && clearSight(sx, sy, b.x, b.y)) sc += 1.4;
        if (timeLeft < 25 && self.kos <= maxOtherAliveKos && b.kos === maxOtherAliveKos) {
          sc += 4.5;
        }
        if (sc > bestTScore) {
          bestTScore = sc;
          target = b;
        }
      }
      if (timeLeft < 24 && self.kos <= maxOtherAliveKos && koLeader) {
        const kd = Math.sqrt((koLeader.x - sx) * (koLeader.x - sx) + (koLeader.y - sy) * (koLeader.y - sy));
        const kgd = myDists[cellAt(koLeader.x, koLeader.y)];
        if (-kgd * 1.45 - kd * 0.55 + 4.5 > bestTScore) {
          target = koLeader;
        }
      }
    }

    const hasObs = closeObstacles.length > 0;
    function isFreeFull(x, y, frameIdx) {
      if (!isFreeWall(x, y)) return false;
      if (!hasObs) return true;
      let k = 0;
      const nC = closeObstacles.length;
      const tf = frameIdx / 60;
      while (k < nC) {
        const ce = closeObstacles[k];
        k++;
        const ex = ce.x + ce.vx * tf - x;
        const ey = ce.y + ce.vy * tf - y;
        if (ex * ex + ey * ey < 0.25) return false;
      }
      return true;
    }

    // 2. Pre-screen top K <= 3 (or 2 in crowdMode) threatening bullets in O(bullets.length).
    let b0 = null; let bs0 = 999;
    let b1 = null; let bs1 = 999;
    let b2 = null; let bs2 = 999;
    const nBul = bullets.length;
    i = 0;
    while (i < nBul) {
      b = bullets[i];
      i++;
      dx = sx - b.x;
      dy = sy - b.y;
      d2 = dx * dx + dy * dy;
      if (d2 > 25) continue;
      const proj = dx * b.vx + dy * b.vy;
      if (b.owner === myId && !b.bounced && proj <= 0 && d2 > 0.08) continue;
      const d = Math.sqrt(d2);
      const sc = proj > 0 ? Math.max(0, d - 0.5) / 1.45 : d + (d < 2.0 ? 0.25 : 1.7);
      if (sc < bs0) {
        b2 = b1; bs2 = bs1; b1 = b0; bs1 = bs0; b0 = b; bs0 = sc;
      } else if (sc < bs1) {
        b2 = b1; bs2 = bs1; b1 = b; bs1 = sc;
      } else if (!crowdMode && sc < bs2) {
        b2 = b; bs2 = sc;
      }
    }

    const topBul = [];
    if (b0) topBul.push(b0);
    if (b1) topBul.push(b1);
    if (b2) topBul.push(b2);

    // Trace top bullet trajectories (horizon 0.60s, max 2 bounces).
    const segs = [];
    const T_HORIZ = 0.60;
    i = 0;
    while (i < topBul.length) {
      b = topBul[i];
      i++;
      let bx = b.x;
      let by = b.y;
      const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (spd < 0.1) continue;
      let ux = b.vx / spd;
      let uy = b.vy / spd;
      let tCur = 0;
      const tEnd = b.life < T_HORIZ ? b.life : T_HORIZ;
      let bounces = 0;
      while (tCur < tEnd - 1e-4 && bounces < 2) {
        const remDist = (tEnd - tCur) * spd;
        const hit = rayWall(bx, by, ux, uy, remDist);
        if (!hit) {
          segs.push({ x0: bx, y0: by, vx: ux * spd, vy: uy * spd, t0: tCur, t1: tEnd, w: 1.0 });
          break;
        }
        const dtHit = hit.d / spd;
        const tNext = tCur + dtHit;
        if (dtHit > 1e-4) {
          segs.push({ x0: bx, y0: by, vx: ux * spd, vy: uy * spd, t0: tCur, t1: tNext, w: 1.0 });
        }
        const stepD = hit.d > 1e-7 ? hit.d - 1e-7 : 0;
        bx += ux * stepD;
        by += uy * stepD;
        if (hit.v) ux = -ux;
        else uy = -uy;
        tCur = tNext;
        bounces++;
      }
    }

    // Add 1 phantom threat ONLY if no real bullets and nearest enemy is loaded & aimed at us.
    if (!crowdMode && segs.length === 0 && nearEnemies.length > 0) {
      const ne = nearEnemies[0];
      const eb = ne.b;
      if (ne.d < 4.2 && eb.cooldown <= 0.08) {
        const aimToMe = Math.atan2(sy - eb.y, sx - eb.x);
        const turErr = Math.abs(wrap(aimToMe - eb.turret));
        if (turErr < 0.30 && clearSight(eb.x, eb.y, sx, sy)) {
          const t0 = eb.cooldown > 0.02 ? eb.cooldown : 0.02;
          const uax = Math.cos(eb.turret);
          const uay = Math.sin(eb.turret);
          const mx = eb.x + uax * SHOT_OFF;
          const my = eb.y + uay * SHOT_OFF;
          if (mx > 0 && mx < W && my > 0 && my < H) {
            segs.push({
              x0: mx - uax * BV * t0,
              y0: my - uay * BV * t0,
              vx: uax * BV,
              vy: uay * BV,
              t0: t0,
              t1: Math.min(0.55, t0 + ne.d / BV + 0.12),
              w: 0.30
            });
          }
        }
      }
    }

    // 3. Strategic Posture.
    let aggro = 0.0;
    if (aliveCount === 2) aggro = 0.45;
    else if (aliveCount === 3) aggro = 0.18;
    else aggro = -0.05;

    if (aliveCount >= 2 && timeLeft < 24) {
      if (self.kos > maxOtherAliveKos) aggro = -0.85;
      else aggro = Math.min(1.8, 0.65 + (24 - timeLeft) / 14);
    }

    // 4. Tactical Navigation Goal.
    let wx = sx;
    let wy = sy;
    let goalSpeed = 1.0;

    if (target) {
      const tCell = cellAt(target.x, target.y);
      let idealDist = isOpenMap
        ? (aliveCount >= 4 ? 4.1 : (aliveCount === 3 ? 3.6 : 3.0))
        : (aliveCount >= 4 ? 3.4 : 2.8);
      if (aggro < 0) idealDist += 1.9;
      else if (aggro > 0) idealDist = Math.max(1.6, idealDist - 0.85 * aggro);

      const directOpen = isOpenMap || (!crowdMode && myDists[tCell] <= 2 && nearestDist > 1.2 && links[myCell].length >= 3 && clearCorridor(sx, sy, target.x, target.y));
      if (directOpen) {
        const toTx = target.x - sx;
        const toTy = target.y - sy;
        const td = Math.sqrt(toTx * toTx + toTy * toTy) || 1;
        const rx = toTx / td;
        const ry = toTy / td;
        const radial = clamp((td - idealDist) * 0.65, -1.1, 1.1);

        const txA = -ry;
        const tyA = rx;
        function posComfort(px, py) {
          let c = 0;
          const m = Math.min(px, W - px, py, H - py);
          if (m < 0.85) c -= (0.85 - m) * 4.5;
          if (aliveCount >= 4) {
            const dcx = px - W * 0.5;
            const dcy = py - H * 0.5;
            const dc2 = dcx * dcx + dcy * dcy;
            if (dc2 < 3.24) c -= (1.8 - Math.sqrt(dc2)) * 1.6;
          }
          let k = 0;
          while (k < nearEnemies.length) {
            const eb = nearEnemies[k].b;
            k++;
            const ex = px - eb.x;
            const ey = py - eb.y;
            const ed2 = ex * ex + ey * ey;
            if (ed2 < 4.41) c -= (2.1 - Math.sqrt(ed2)) * 2.2;
          }
          return c;
        }

        const cA = posComfort(sx + txA * 1.1, sy + tyA * 1.1) + (memory.sd > 0 ? 0.15 : 0);
        const cB = posComfort(sx - txA * 1.1, sy - tyA * 1.1) + (memory.sd < 0 ? 0.15 : 0);
        const side = cA >= cB ? 1 : -1;
        memory.sd = side;

        const tangW = aggro < 0 ? 0.75 : 0.85;
        let vx = rx * radial + txA * side * tangW;
        let vy = ry * radial + tyA * side * tangW;

        if (sx < 0.9) vx += (0.9 - sx) * 2.0;
        if (sx > W - 0.9) vx -= (sx - (W - 0.9)) * 2.0;
        if (sy < 0.9) vy += (0.9 - sy) * 2.0;
        if (sy > H - 0.9) vy -= (sy - (H - 0.9)) * 2.0;

        if (aliveCount >= 4) {
          const cx = sx - W * 0.5;
          const cy = sy - H * 0.5;
          const dc = Math.sqrt(cx * cx + cy * cy);
          if (dc < 1.9 && dc > 0.05) {
            vx += (cx / dc) * (1.9 - dc) * 0.9;
            vy += (cy / dc) * (1.9 - dc) * 0.9;
          }
        }

        let j = 0;
        while (j < nearEnemies.length) {
          const ne = nearEnemies[j];
          j++;
          if (ne.d < 2.0 && ne.d > 0.05) {
            const push = (2.0 - ne.d) * (aggro > 0.8 ? 0.5 : 1.4);
            vx += ((sx - ne.b.x) / ne.d) * push;
            vy += ((sy - ne.b.y) / ne.d) * push;
          }
        }

        const vLen = Math.sqrt(vx * vx + vy * vy) || 1;
        wx = sx + (vx / vLen) * 1.5;
        wy = sy + (vy / vLen) * 1.5;
      } else {
        const myLinks = links[myCell];
        const candCells = [myCell];
        i = 0;
        while (i < myLinks.length) {
          candCells.push(myLinks[i]);
          i++;
        }

        const targetGrid = Math.round(idealDist);
        const needCoverCheck = !crowdMode && nearestEnemy && nearestDist < 2.8 && segs.length < 2 && self.cooldown > 0.30 && aggro <= 0.5;
        const myInLos = needCoverCheck ? clearSight(sx, sy, nearestEnemy.x, nearestEnemy.y) : false;
        let coverChecks = 0;
        let bestCell = myCell;
        let bestCellScore = -1e9;
        i = 0;
        while (i < candCells.length) {
          const c = candCells[i];
          i++;
          const cx = (c % W) + 0.5;
          const cy = ((c / W) | 0) + 0.5;
          let sc = 0;
          const gd = dists[c][tCell];

          if (aggro < 0) {
            let minEd = 99;
            let k = 0;
            while (k < nearEnemies.length) {
              const de = dists[c][nearEnemies[k].cell];
              if (de < minEd) minEd = de;
              k++;
            }
            sc += minEd * 1.7;
          } else {
            sc -= Math.abs(gd - targetGrid) * (1.1 + aggro * 0.6);
            if (gd < myDists[tCell] && myDists[tCell] > targetGrid) sc += 0.65;
          }

          const deg = links[c].length;
          sc += deg * 0.5;
          if (deg === 1) sc -= 1.8;

          let k = 0;
          while (k < nearEnemies.length) {
            const eb = nearEnemies[k].b;
            k++;
            const ex = cx - eb.x;
            const ey = cy - eb.y;
            const ed2 = ex * ex + ey * ey;
            if (ed2 < 1.8) sc -= (1.8 - ed2) * 1.3;
          }

          if (myInLos && c !== myCell && coverChecks < 2) {
            coverChecks++;
            if (!clearSight(cx, cy, nearestEnemy.x, nearestEnemy.y)) sc += 1.15;
          }

          if (c === memory.gc) sc += 0.35;
          if (c === memory.bl) sc -= 3.5;

          if (sc > bestCellScore) {
            bestCellScore = sc;
            bestCell = c;
          }
        }

        if (memory.st >= 4 && bestCell !== myCell) {
          memory.bl = bestCell;
          memory.blT = state.time + 1.0;
          memory.st = 0;
          let alt = myCell;
          let altBest = -1e9;
          i = 0;
          while (i < myLinks.length) {
            const nc = myLinks[i];
            i++;
            if (nc === bestCell) continue;
            const sc = links[nc].length * 0.5 - dists[nc][tCell] * 0.3;
            if (sc > altBest) {
              altBest = sc;
              alt = nc;
            }
          }
          bestCell = alt;
        }
        memory.gc = bestCell;

        if (bestCell === myCell) {
          const toTx = target.x - sx;
          const toTy = target.y - sy;
          const td = Math.sqrt(toTx * toTx + toTy * toTy) || 1;
          const px = -toTy / td;
          const py = toTx / td;
          const cx0 = (myCell % W) + 0.5;
          const cy0 = ((myCell / W) | 0) + 0.5;
          const p1x = cx0 + px * 0.22;
          const p1y = cy0 + py * 0.22;
          const p2x = cx0 - px * 0.22;
          const p2y = cy0 - py * 0.22;
          if (isFreeWall(p1x, p1y) && (!isFreeWall(p2x, p2y) || memory.sd > 0)) {
            wx = p1x;
            wy = p1y;
          } else if (isFreeWall(p2x, p2y)) {
            wx = p2x;
            wy = p2y;
            memory.sd = -1;
          } else {
            wx = cx0;
            wy = cy0;
          }
          if ((wx - sx) * (wx - sx) + (wy - sy) * (wy - sy) < 0.0064) {
            memory.sd = -memory.sd;
          }
          goalSpeed = 0.65;
        } else {
          const c0x = myCell % W;
          const c0y = (myCell / W) | 0;
          const c1x = bestCell % W;
          const c1y = (bestCell / W) | 0;
          wx = c1x + 0.5;
          wy = c1y + 0.5;

          const l1 = links[bestCell];
          let c2 = -1;
          let minD2 = dists[bestCell][tCell];
          i = 0;
          while (i < l1.length) {
            const n2 = l1[i];
            i++;
            if (n2 !== myCell && dists[n2][tCell] < minD2) {
              minD2 = dists[n2][tCell];
              c2 = n2;
            }
          }
          if (c2 >= 0) {
            const c2x = c2 % W;
            const c2y = (c2 / W) | 0;
            const c2wx = c2x + 0.5;
            const c2wy = c2y + 0.5;
            if (!crowdMode && Math.abs(c2x - c0x) <= 1 && Math.abs(c2y - c0y) <= 1 && clearCorridor(sx, sy, c2wx, c2wy)) {
              wx = c2wx;
              wy = c2wy;
            } else {
              const dx1 = c1x - c0x;
              const dy1 = c1y - c0y;
              const dx2 = c2x - c1x;
              const dy2 = c2y - c1y;
              if (dx1 * dx2 + dy1 * dy2 === 0) {
                const chamX = c1x + 0.5 + (dx2 - dx1) * 0.16;
                const chamY = c1y + 0.5 + (dy2 - dy1) * 0.16;
                if (isFreeWall(chamX, chamY)) {
                  wx = chamX;
                  wy = chamY;
                }
              }
            }
          }
        }
      }
    }

    // 5. Fast Single-Interval Candidate Control Evaluation.
    const goalDx = wx - sx;
    const goalDy = wy - sy;
    const goalDist = Math.sqrt(goalDx * goalDx + goalDy * goalDy);
    const goalAngle = goalDist > 1e-4 ? Math.atan2(goalDy, goalDx) : sang;

    const cands = [];
    function addCand(thr, trn) {
      thr = clamp(thr, -1, 1);
      trn = clamp(trn, -1, 1);
      let k = 0;
      while (k < cands.length) {
        if (Math.abs(cands[k].thr - thr) < 0.18 && Math.abs(cands[k].trn - trn) < 0.18) return;
        k++;
      }
      cands.push({ thr: thr, trn: trn });
    }

    function addDirCand(dir, spdScale) {
      const eFwd = wrap(dir - sang);
      const eRev = wrap(dir + PI - sang);
      const bias = memory.ls >= 0 ? -0.10 : 0.10;
      let sign = 1;
      let err = eFwd;
      if (Math.abs(eRev) < Math.abs(eFwd) + bias) {
        sign = -1;
        err = eRev;
      }
      const trn = clamp(err / MAX_TURN_DEC, -1, 1);
      let thrScale = spdScale;
      const absErr = Math.abs(err);
      if (absErr > 0.85) {
        thrScale = thrScale * clamp(1 - (absErr - 0.85) * 0.8, 0.35, 1);
      }
      addCand(sign * thrScale, trn);
    }

    // AABB-cull segments against 0.28s reachable box [sx +- 1.5, sy +- 1.5] (max 2 segments!).
    const actSegs = [];
    const maxAct = 2;
    i = 0;
    while (i < segs.length && actSegs.length < maxAct) {
      const sg = segs[i];
      i++;
      if (sg.t0 >= 0.28) continue;
      const tEndA = sg.t1 < 0.28 ? sg.t1 : 0.28;
      const dtA = tEndA - sg.t0;
      const exA = sg.x0 + sg.vx * dtA;
      const eyA = sg.y0 + sg.vy * dtA;
      const minX = sg.x0 < exA ? sg.x0 : exA;
      const maxX = sg.x0 > exA ? sg.x0 : exA;
      const minY = sg.y0 < eyA ? sg.y0 : eyA;
      const maxY = sg.y0 > eyA ? sg.y0 : eyA;
      if (maxX < sx - 1.55 || minX > sx + 1.55 || maxY < sy - 1.55 || minY > sy + 1.55) continue;
      actSegs.push(sg);
    }
    const nAct = actSegs.length;
    const hasAct = nAct > 0;
    const gCos = Math.cos(goalAngle);
    const gSin = Math.sin(goalAngle);

    function evalCand(thr, trn) {
      const dAng = trn * W_PF;
      const midAng = sang + dAng * 2.0;
      const endAng = sang + dAng * 3.0;
      const step3 = thr * V_PF * 3.0;
      const nx = sx + Math.cos(midAng) * step3;
      const ny = sy + Math.sin(midAng) * step3;
      let x3 = sx;
      let y3 = sy;
      if (isFreeFull(nx, sy, 3)) x3 = nx;
      if (isFreeFull(x3, ny, 3)) y3 = ny;
      const disp2 = (x3 - sx) * (x3 - sx) + (y3 - sy) * (y3 - sy);
      const blocked = Math.abs(thr) > 0.3 && disp2 < 0.002;

      let x = x3;
      let y = y3;
      let danger = 0;
      if (hasAct) {
        const dirX = Math.cos(endAng) * thr * SPEED * 0.22;
        const dirY = Math.sin(endAng) * thr * SPEED * 0.22;
        const rx = x + dirX;
        const ry = y + dirY;
        if (isFreeWall(rx, y)) x = rx;
        if (isFreeWall(x, ry)) y = ry;
        const tvx = (x - sx) / 0.27;
        const tvy = (y - sy) / 0.27;

        let k = 0;
        while (k < nAct) {
          const sg = actSegs[k];
          k++;
          const lo = sg.t0 > 0 ? sg.t0 : 0;
          const hi = sg.t1 < 0.27 ? sg.t1 : 0.27;
          if (hi <= lo) continue;
          const rx0 = (sx + tvx * lo) - (sg.x0 + sg.vx * (lo - sg.t0));
          const ry0 = (sy + tvy * lo) - (sg.y0 + sg.vy * (lo - sg.t0));
          const rvx = tvx - sg.vx;
          const rvy = tvy - sg.vy;
          const rv2 = rvx * rvx + rvy * rvy;
          const dur = hi - lo;
          let u = rv2 > 1e-8 ? -(rx0 * rvx + ry0 * rvy) / rv2 : 0;
          if (u < 0) u = 0;
          else if (u > dur) u = dur;
          const dxS = rx0 + rvx * u;
          const dyS = ry0 + rvy * u;
          const d2S = dxS * dxS + dyS * dyS;
          const tHit = lo + u;
          if (d2S < 0.075) danger += (sg.w * 40000) / (0.05 + tHit);
          else if (d2S < 0.175) danger += (sg.w * 1500 * (0.175 - d2S)) / (0.08 + tHit);
          else if (d2S < 0.45) danger += (sg.w * 18 * (0.45 - d2S)) / (0.18 + tHit);
        }
      }

      const prog3 = (x3 - sx) * gCos + (y3 - sy) * gSin;
      const progEnd = (x - sx) * gCos + (y - sy) * gSin;
      let score = -danger + prog3 * 14 + (hasAct ? progEnd * 4.5 : 0);
      if (blocked) score -= 9.5;
      const wallM = Math.min(x3, W - x3, y3, H - y3);
      if (wallM < 0.34) score -= (0.34 - wallM) * 4.0;
      if (thr !== 0 && ((thr > 0 && memory.ls > 0) || (thr < 0 && memory.ls < 0))) {
        score += 0.12;
      }
      return { score: score, danger: danger, blocked: blocked };
    }

    addDirCand(goalAngle, goalDist < 0.15 ? 0.45 : goalSpeed);
    let bestThr = cands[0].thr;
    let bestTurn = cands[0].trn;
    const primaryRes = evalCand(bestThr, bestTurn);
    let bestCandScore = primaryRes.score;

    if (primaryRes.danger > 18 || primaryRes.blocked) {
      if (hasAct) {
        const bang0 = Math.atan2(actSegs[0].vy, actSegs[0].vx);
        addDirCand(bang0 + PI * 0.5, 1.0);
        addDirCand(bang0 - PI * 0.5, 1.0);
      }
      if (!crowdMode) {
        addDirCand(goalAngle + 0.9, 1.0);
        addDirCand(goalAngle - 0.9, 1.0);
      }
      addDirCand(goalAngle + PI, 1.0);
      addCand(0, 0);

      const maxCands = crowdMode ? 4 : 5;
      let ci = 1;
      while (ci < cands.length && ci < maxCands) {
        const c = cands[ci];
        ci++;
        const res = evalCand(c.thr, c.trn);
        if (res.score > bestCandScore) {
          bestCandScore = res.score;
          bestThr = c.thr;
          bestTurn = c.trn;
        }
      }
    }

    if (bestThr > 0.05) memory.ls = 1;
    else if (bestThr < -0.05) memory.ls = -1;
    memory.lt = bestThr;

    // 6. Exact Self Positions on Frames 0, 1, 2 for Pinpoint Firing & Safety.
    const selfPosX = [];
    const selfPosY = [];
    {
      let x = sx;
      let y = sy;
      let ang = sang;
      let f = 1;
      while (f <= 3) {
        ang = wrap(ang + bestTurn * W_PF);
        const stepSpd = bestThr * V_PF;
        const nx = x + Math.cos(ang) * stepSpd;
        const ny = y + Math.sin(ang) * stepSpd;
        if (isFreeFull(nx, y, f)) x = nx;
        if (isFreeFull(x, ny, f)) y = ny;
        selfPosX.push(x);
        selfPosY.push(y);
        f++;
      }
    }

    const fireDelayFrames = Math.max(0, Math.ceil(self.cooldown * 60 - 1e-7));
    const canFireWindow = fireDelayFrames <= 2;
    const fIdx = canFireWindow ? fireDelayFrames : 2;
    const fx = selfPosX[fIdx];
    const fy = selfPosY[fIdx];
    const maxTurDelta = (fIdx + 1) * TW_PF;

    function predictEnemy(e, dtSec) {
      if (isOpenMap) {
        return {
          x: clamp(e.x + e.vx * dtSec, RAD, W - RAD - 1e-4),
          y: clamp(e.y + e.vy * dtSec, RAD, H - RAD - 1e-4)
        };
      }
      let ex = e.x;
      let ey = e.y;
      const nx = ex + e.vx * dtSec;
      const ny = ey + e.vy * dtSec;
      if (isFreeWall(nx, ey)) ex = nx;
      if (isFreeWall(ex, ny)) ey = ny;
      return { x: ex, y: ey };
    }

    function evalShotFast(shootX, shootY, ang, maxBounces, maxTime, pts) {
      const ux0 = Math.cos(ang);
      const uy0 = Math.sin(ang);
      let bx = shootX + ux0 * SHOT_OFF;
      let by = shootY + uy0 * SHOT_OFF;
      if (bx < 0 || bx >= W || by < 0 || by >= H) return { safe: false, hit: false, t: 99 };
      let ux = ux0;
      let uy = uy0;
      let tCur = 0;
      let bnc = 0;
      const selfVx = (selfPosX[2] - sx) / DT;
      const selfVy = (selfPosY[2] - sy) / DT;

      while (tCur < maxTime - 1e-4 && bnc <= maxBounces) {
        const rem = (maxTime - tCur) * BV;
        const hit = rayWall(bx, by, ux, uy, rem);
        const segLen = hit ? hit.d : rem;
        const segT = segLen / BV;

        if (bnc > 0 || tCur > 0.05) {
          let minSelf2 = 99;
          const tEndSelf = Math.min(tCur + segT, 0.55);
          if (tEndSelf > tCur) {
            const durS = tEndSelf - tCur;
            const rx = bx - (shootX + selfVx * tCur);
            const ry = by - (shootY + selfVy * tCur);
            const rvx = ux * BV - selfVx;
            const rvy = uy * BV - selfVy;
            const rv2 = rvx * rvx + rvy * rvy;
            const u = clamp(rv2 > 1e-8 ? -(rx * rvx + ry * rvy) / rv2 : 0, 0, durS);
            const exS = rx + rvx * u;
            const eyS = ry + rvy * u;
            minSelf2 = exS * exS + eyS * eyS;
          }
          if (tCur < 1.15) {
            const rx0 = bx - shootX;
            const ry0 = by - shootY;
            const u0 = clamp(-(rx0 * ux + ry0 * uy) / BV, 0, segT);
            if (tCur + u0 < 1.15) {
              const ex0 = rx0 + ux * BV * u0;
              const ey0 = ry0 + uy * BV * u0;
              const d20 = ex0 * ex0 + ey0 * ey0;
              if (d20 < minSelf2) minSelf2 = d20;
            }
          }
          if (minSelf2 < (tCur < 0.7 ? 0.176 : 0.115)) return { safe: false, hit: false, t: 99 };
        } else if (hit && hit.d < 0.25) {
          return { safe: false, hit: false, t: 99 };
        }

        if (segLen > 1e-4 && pts.length > 0) {
          const tol2 = bnc === 0 ? 0.038 : 0.027;
          let pi = 0;
          let bestHitT = 99;
          while (pi < pts.length) {
            const pt = pts[pi];
            pi++;
            const rpx = bx - pt.x;
            const rpy = by - pt.y;
            const uP = clamp(-(rpx * ux + rpy * uy) / BV, 0, segT);
            const exE = rpx + ux * BV * uP;
            const eyE = rpy + uy * BV * uP;
            if (exE * exE + eyE * eyE <= tol2 && tCur + uP < bestHitT) {
              bestHitT = tCur + uP;
            }
          }
          if (bestHitT < 90) return { safe: true, hit: true, t: bestHitT };
        }

        if (!hit) break;
        const stepD = hit.d > 1e-7 ? hit.d - 1e-7 : 0;
        bx += ux * stepD;
        by += uy * stepD;
        if (hit.v) ux = -ux;
        else uy = -uy;
        tCur += segT;
        bnc++;
      }
      return { safe: true, hit: false, t: 99 };
    }

    let bestAim = stur;
    let shouldFire = false;
    let bestShotPriority = -1e9;

    const shootTargets = [];
    if (target) shootTargets.push({ b: target, d: Math.hypot(target.x - fx, target.y - fy) });
    if (!crowdMode && nearEnemies.length > 0) {
      i = 0;
      while (i < nearEnemies.length && shootTargets.length < 2) {
        const ne = nearEnemies[i];
        i++;
        if (!target || ne.b.id !== target.id) shootTargets.push({ b: ne.b, d: ne.d });
      }
    }

    // 6A. Direct Lead Aiming & Fast Safe Fire.
    const predPts = [];
    i = 0;
    while (i < shootTargets.length) {
      const st = shootTargets[i];
      i++;
      const e = st.b;
      let tFly = Math.max(0, (st.d - SHOT_OFF) / BV);
      const damp1 = tFly > 0.45 ? clamp(1 - (tFly - 0.45) * 0.25, 0.68, 1) : 1;
      let pe = predictEnemy(e, (fIdx / 60 + tFly) * damp1);
      if (!crowdMode) {
        tFly = Math.max(0, (Math.hypot(pe.x - fx, pe.y - fy) - SHOT_OFF) / BV);
        const damp2 = tFly > 0.45 ? clamp(1 - (tFly - 0.45) * 0.25, 0.68, 1) : 1;
        pe = predictEnemy(e, (fIdx / 60 + tFly) * damp2);
      }
      predPts.push(pe);

      const leadAim = Math.atan2(pe.y - fy, pe.x - fx);
      const aimErr = Math.abs(wrap(leadAim - stur));
      const directClear = clearSight(fx, fy, pe.x, pe.y);

      if (directClear) {
        const prio = 20 - st.d * 1.5 - aimErr * 1.2 + (target && e.id === target.id ? 1.5 : 0);
        if (prio > bestShotPriority && !shouldFire) {
          bestShotPriority = prio;
          bestAim = leadAim;
        }
        if (canFireWindow && aimErr <= maxTurDelta + 1e-5) {
          const ux = Math.cos(leadAim);
          const uy = Math.sin(leadAim);
          const mx = fx + ux * SHOT_OFF;
          const my = fy + uy * SHOT_OFF;
          const dPe = Math.hypot(pe.x - fx, pe.y - fy);
          let safeDirect = mx >= 0 && mx < W && my >= 0 && my < H;
          if (safeDirect) {
            const wallCheck = rayWall(mx, my, ux, uy, dPe + 0.6);
            if (wallCheck && wallCheck.d < dPe - 0.22) {
              safeDirect = false;
            } else if (!crowdMode && wallCheck && wallCheck.d < 1.15) {
              const res = evalShotFast(fx, fy, leadAim, 1, 1.1, [pe]);
              safeDirect = res.safe;
            }
          }
          if (safeDirect && (isOpenMap ? st.d < 6.5 : st.d < 6.2)) {
            if (aggro >= 0 || tFly < 0.95) {
              bestAim = leadAim;
              shouldFire = true;
              break;
            }
          }
        }
      } else {
        const prio = 5 - st.d - aimErr * 0.5;
        if (prio > bestShotPriority && !shouldFire) {
          bestShotPriority = prio;
          bestAim = Math.atan2(e.y - fy, e.x - fx);
        }
      }
    }

    // 6B. Bank-Shot Search (lean: max 2 wall checks when canFireWindow and direct blocked).
    if (!shouldFire && !isOpenMap && !crowdMode && shootTargets.length > 0 && canFireWindow) {
      const bt = shootTargets[0];
      if (bt.d <= 4.5) {
        const minX = Math.max(0, Math.floor(Math.min(fx, bt.b.x)) - 1);
        const maxX = Math.min(W, Math.ceil(Math.max(fx, bt.b.x)) + 1);
        const minY = Math.max(0, Math.floor(Math.min(fy, bt.b.y)) - 1);
        const maxY = Math.min(H, Math.ceil(Math.max(fy, bt.b.y)) + 1);
        let bestBankT = 1.3;
        let bestBankAim = bestAim;
        let foundBank = false;
        let bankTests = 0;

        const estT = (bt.d + 0.85) / BV + fIdx / 60;
        const bpe = predictEnemy(bt.b, estT * 0.85);
        const bankPts = [bpe];

        let yL = minY;
        while (yL <= maxY && bankTests < 2) {
          const my = 2 * yL - bpe.y;
          const dyM = my - fy;
          if (Math.abs(dyM) > 0.25) {
            const tLine = (yL - fy) / dyM;
            if (tLine > 0.05 && tLine < 0.95) {
              const hitX = Math.floor(fx + (bpe.x - fx) * tLine);
              if (hitX >= 0 && hitX < W && mapH[yL][hitX]) {
                const cand = Math.atan2(dyM, bpe.x - fx);
                if (Math.abs(wrap(cand - stur)) <= maxTurDelta + 1e-5) {
                  bankTests++;
                  const res = evalShotFast(fx, fy, cand, 1, 1.25, bankPts);
                  if (res.safe && res.hit && res.t < bestBankT) {
                    bestBankT = res.t;
                    bestBankAim = cand;
                    foundBank = true;
                  }
                }
              }
            }
          }
          yL++;
        }

        let xL = minX;
        while (xL <= maxX && bankTests < 2) {
          const mx = 2 * xL - bpe.x;
          const dxM = mx - fx;
          if (Math.abs(dxM) > 0.25) {
            const tLine = (xL - fx) / dxM;
            if (tLine > 0.05 && tLine < 0.95) {
              const hitY = Math.floor(fy + (bpe.y - fy) * tLine);
              if (hitY >= 0 && hitY < H && mapV[hitY][xL]) {
                const cand = Math.atan2(bpe.y - fy, dxM);
                if (Math.abs(wrap(cand - stur)) <= maxTurDelta + 1e-5) {
                  bankTests++;
                  const res = evalShotFast(fx, fy, cand, 1, 1.25, bankPts);
                  if (res.safe && res.hit && res.t < bestBankT) {
                    bestBankT = res.t;
                    bestBankAim = cand;
                    foundBank = true;
                  }
                }
              }
            }
          }
          xL++;
        }

        if (foundBank) {
          bestAim = bestBankAim;
          shouldFire = true;
        }
      }
    }

    // 6C. Opportunistic Fire ONLY when barrel already points near target.
    if (!shouldFire && canFireWindow && !crowdMode && predPts.length > 0 && bestShotPriority < 10) {
      if (Math.abs(wrap(bestAim - stur)) < maxTurDelta + 0.1) {
        const actualTur = wrap(stur + clamp(wrap(bestAim - stur), -maxTurDelta, maxTurDelta));
        const resOpp = evalShotFast(fx, fy, actualTur, 0, 0.85, predPts);
        if (resOpp.safe && resOpp.hit) shouldFire = true;
      }
    }

    if (!shouldFire && bestShotPriority < 10 && goalDist > 0.2) {
      bestAim = goalAngle;
    }

    return {
      throttle: clamp(bestThr, -1, 1),
      turn: clamp(bestTurn, -1, 1),
      aim: wrap(bestAim),
      fire: shouldFire
    };
  }
};
