module.exports = {
  update(state, memory) {
    const self = state.self;
    const rules = state.rules;
    const map = state.map;
    const width = state.width;
    const height = state.height;
    const dt = state.dt;
    const bullets = state.bullets;

    function clamp(value, low, high) {
      return Math.max(low, Math.min(high, value));
    }

    function wrapAngle(value) {
      return Math.atan2(Math.sin(value), Math.cos(value));
    }

    function cellAt(x, y) {
      const cx = clamp(Math.floor(x), 0, width - 1);
      const cy = clamp(Math.floor(y), 0, height - 1);
      return cy * width + cx;
    }

    function wallDistance(x, y, dx, dy, limit) {
      let i = Math.floor(x);
      let j = Math.floor(y);
      const sx = dx > 0 ? 1 : (dx < 0 ? -1 : 0);
      const sy = dy > 0 ? 1 : (dy < 0 ? -1 : 0);
      let tx = Infinity;
      let ty = Infinity;

      if (dx !== 0) {
        if (dx > 0) tx = (i + 1 - x) / dx;
        else tx = (x - i) / (-dx);
      }
      if (dy !== 0) {
        if (dy > 0) ty = (j + 1 - y) / dy;
        else ty = (y - j) / (-dy);
      }

      let guard = 0;
      while (Math.min(tx, ty) <= limit && guard < 40) {
        guard++;
        if (tx <= ty) {
          const wallX = i + (sx > 0 ? 1 : 0);
          if (j >= 0 && j < height && wallX >= 0 && wallX <= width && map.v[j][wallX]) return tx;
          i += sx;
          tx += 1 / Math.abs(dx);
        } else {
          const wallY = j + (sy > 0 ? 1 : 0);
          if (i >= 0 && i < width && wallY >= 0 && wallY <= height && map.h[wallY][i]) return ty;
          j += sy;
          ty += 1 / Math.abs(dy);
        }
      }
      return limit + 1;
    }

    function pointFree(x, y) {
      const radius = rules.radius;
      if (x < radius || y < radius || x > width - radius || y > height - radius) return false;
      const left = Math.floor(x - radius);
      const right = Math.floor(x + radius);
      const top = Math.floor(y - radius);
      const bottom = Math.floor(y + radius);
      if (left !== right && (map.v[top][right] || map.v[bottom][right])) return false;
      if (top !== bottom && (map.h[bottom][left] || map.h[bottom][right])) return false;
      return true;
    }

    function hasSight(x0, y0, x1, y1) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance < 0.05) return true;
      const ux = dx / distance;
      const uy = dy / distance;
      const wall = wallDistance(x0, y0, ux, uy, distance);
      return wall >= distance - 0.08;
    }

    if (!self.alive) {
      return { throttle: 0, turn: 0, aim: self.turret, fire: false };
    }

    if (memory.ready !== 1) {
      memory.ready = 1;
      memory.targetId = -1;
      memory.nextCell = -1;
      memory.stuck = 0;
      memory.reverse = 0;
      memory.strafeDir = 1;
      memory.throttle = 0;
      memory.lastX = self.x;
      memory.lastY = self.y;
    }

    if (bullets.length > 24) {
      let dodgeX = 0;
      let dodgeY = 0;
      const scanCount = Math.min(bullets.length, 100);
      for (let scan = 0; scan < scanCount; scan++) {
        const index = bullets.length <= 100
          ? scan
          : Math.floor(scan * bullets.length / 100);
        const bullet = bullets[index];
        const rx = self.x - bullet.x;
        const ry = self.y - bullet.y;
        if (rx > 2.6 || rx < -2.6 || ry > 2.6 || ry < -2.6) continue;
        const distance = Math.sqrt(rx * rx + ry * ry) + 0.01;
        const approaching = rx * bullet.vx + ry * bullet.vy < 0 ? 1.45 : 0.7;
        dodgeX += rx / distance * approaching;
        dodgeY += ry / distance * approaching;
      }

      let dodgeAngle = self.angle;
      if (dodgeX * dodgeX + dodgeY * dodgeY > 0.02) {
        dodgeAngle = Math.atan2(dodgeY, dodgeX);
      }

      const checks = [0, 0.8, -0.8, Math.PI];
      for (let i = 0; i < checks.length; i++) {
        const angle = dodgeAngle + checks[i];
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        if (wallDistance(self.x, self.y, ca, sa, 0.9) > rules.radius + 0.08 &&
            pointFree(self.x + ca * 0.16, self.y + sa * 0.16)) {
          dodgeAngle = angle;
          break;
        }
      }

      const error = wrapAngle(dodgeAngle - self.angle);
      let emergencyTurn = clamp(error / (rules.turnSpeed * dt), -1, 1);
      let emergencyThrottle = Math.abs(error) > 1.2 ? 0.3 : 0.82;
      const aheadWall = wallDistance(
        self.x, self.y, Math.cos(self.angle), Math.sin(self.angle), 0.6
      );
      if (aheadWall < 0.34) emergencyThrottle = 0;
      memory.throttle = emergencyThrottle;
      return {
        throttle: emergencyThrottle,
        turn: emergencyTurn,
        aim: self.turret,
        fire: false
      };
    }

    const bots = state.bots;
    let enemy = null;
    let bestScore = 1e18;
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      if (!bot.alive || bot.id === self.id) continue;
      const dx = bot.x - self.x;
      const dy = bot.y - self.y;
      let score = dx * dx + dy * dy;
      if (bot.id === memory.targetId) score -= 2.25;
      if (score < bestScore) {
        bestScore = score;
        enemy = bot;
      }
    }
    memory.targetId = enemy ? enemy.id : -1;

    let forceX = 0;
    let forceY = 0;
    let threat = 0;
    let nearbyBullets = 0;

    for (let i = 0; i < bullets.length; i++) {
      const bullet = bullets[i];
      const rx = self.x - bullet.x;
      const ry = self.y - bullet.y;
      if (rx > 3.4 || rx < -3.4 || ry > 3.4 || ry < -3.4) continue;

      nearbyBullets++;
      if (nearbyBullets > 24) {
        threat += 0.15;
        continue;
      }

      const vx = bullet.vx;
      const vy = bullet.vy;
      const speed2 = vx * vx + vy * vy;
      let time = 0;
      if (speed2 > 0.04) {
        time = -(rx * vx + ry * vy) / speed2;
        if (time < 0) time = 0;
        else if (time > 0.85) time = 0.85;
      }

      const closeX = rx + vx * time;
      const closeY = ry + vy * time;
      const miss2 = closeX * closeX + closeY * closeY;
      if (miss2 < 0.7225) {
        const miss = Math.sqrt(miss2);
        const urgency = (1 - miss / 0.85) * (1.15 - 0.45 * time);
        let nx = 1;
        let ny = 0;

        if (miss > 0.012) {
          nx = closeX / miss;
          ny = closeY / miss;
        } else {
          const bulletSpeed = Math.sqrt(speed2);
          if (bulletSpeed > 0.1) {
            nx = -vy / bulletSpeed;
            ny = vx / bulletSpeed;
            const side = rx * vy - ry * vx;
            if (side < 0) {
              nx = -nx;
              ny = -ny;
            }
          }
        }

        forceX += nx * urgency;
        forceY += ny * urgency;
        threat += urgency;
      }
    }

    const cell = cellAt(self.x, self.y);
    const exits = map.links[cell].length;
    const actualSpeed = Math.sqrt(self.vx * self.vx + self.vy * self.vy);
    if (memory.throttle > 0.35 && actualSpeed < 0.35) memory.stuck++;
    else if (memory.stuck > 0) memory.stuck--;

    if (memory.stuck >= 5) {
      memory.stuck = 0;
      memory.reverse = 8;
      memory.strafeDir = -memory.strafeDir;
      memory.nextCell = -1;
    }

    let moveX = 0;
    let moveY = 0;

    if (enemy) {
      const dx = enemy.x - self.x;
      const dy = enemy.y - self.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const ux = dx / (distance + 0.0001);
      const uy = dy / (distance + 0.0001);
      const visible = hasSight(self.x, self.y, enemy.x, enemy.y);

      if (threat > 0.45) {
        moveX = forceX;
        moveY = forceY;
      } else if (visible && distance < 7.5) {
        const idealRange = state.time > 45 ? 2.35 : 3.05;
        let radial = 0;
        if (distance > idealRange + 0.55) radial = 1;
        else if (distance < idealRange - 0.55) radial = -1;

        const strafeScale = state.time > 45
          ? (exits >= 3 ? 0.7 : 0.35)
          : (exits >= 3 ? 1 : 0.28);
        const tangentX = -uy * memory.strafeDir;
        const tangentY = ux * memory.strafeDir;
        moveX = ux * radial * 0.9 + tangentX * strafeScale;
        moveY = uy * radial * 0.9 + tangentY * strafeScale;

        if (distance < 0.95) {
          moveX -= ux * 1.4;
          moveY -= uy * 1.4;
        }
      } else {
        const enemyCell = cellAt(enemy.x, enemy.y);
        const links = map.links[cell];
        let nextCell = -1;
        let bestDistance = 1e18;

        for (let i = 0; i < links.length; i++) {
          const candidate = links[i];
          const routeDistance = map.distances[enemyCell][candidate];
          if (routeDistance < bestDistance) {
            bestDistance = routeDistance;
            nextCell = candidate;
          }
        }

        if (nextCell < 0) nextCell = cell;
        memory.nextCell = nextCell;

        const targetX = (nextCell % width) + 0.5;
        const targetY = Math.floor(nextCell / width) + 0.5;
        moveX = targetX - self.x;
        moveY = targetY - self.y;
      }

      if (threat > 0.2) {
        moveX += forceX * 1.35;
        moveY += forceY * 1.35;
      }
    }

    let reversing = false;
    if (memory.reverse > 0) {
      memory.reverse--;
      reversing = true;
    }

    let chosenAngle = self.angle;
    if (!reversing) {
      const moveLength = Math.sqrt(moveX * moveX + moveY * moveY);
      let baseAngle = self.angle;
      if (moveLength > 0.02) baseAngle = Math.atan2(moveY, moveX);

      const offsets = [0, 0.45, -0.45, 0.95, -0.95, 1.55, -1.55, Math.PI];
      let bestMoveScore = -1e18;

      for (let i = 0; i < offsets.length; i++) {
        const angle = baseAngle + offsets[i];
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const wall = wallDistance(self.x, self.y, ca, sa, 1.2);

        if (wall < rules.radius + 0.08) continue;
        if (!pointFree(self.x + ca * 0.18, self.y + sa * 0.18)) continue;

        const score = Math.cos(offsets[i]) * 1.1
          + Math.min(wall, 1.2) * 0.22
          - Math.abs(offsets[i]) * 0.05;

        if (score > bestMoveScore) {
          bestMoveScore = score;
          chosenAngle = angle;
        }
      }

      if (bestMoveScore < -1e17) {
        chosenAngle = baseAngle + Math.PI;
        memory.reverse = 6;
      }
    }

    const headingError = wrapAngle(chosenAngle - self.angle);
    let turn = clamp(headingError / (rules.turnSpeed * dt), -1, 1);
    let throttle = 0.95;

    if (Math.abs(headingError) > 1.2) throttle = 0.3;
    else if (Math.abs(headingError) > 0.6) throttle = 0.6;

    const bodyWall = wallDistance(
      self.x, self.y, Math.cos(self.angle), Math.sin(self.angle), 0.7
    );
    if (bodyWall < 0.36) throttle = 0;

    if (reversing) {
      throttle = -0.6;
      turn = 0;
    }

    let aim = self.turret;
    let fire = false;

    if (enemy) {
      const dx = enemy.x - self.x;
      const dy = enemy.y - self.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      let leadTime = distance / rules.bulletSpeed;
      let predictedX = enemy.x;
      let predictedY = enemy.y;

      for (let i = 0; i < 3; i++) {
        predictedX = enemy.x + enemy.vx * leadTime;
        predictedY = enemy.y + enemy.vy * leadTime;
        const pdx = predictedX - self.x;
        const pdy = predictedY - self.y;
        leadTime = Math.sqrt(pdx * pdx + pdy * pdy) / rules.bulletSpeed;
      }

      let aimX = predictedX;
      let aimY = predictedY;
      let shotSight = hasSight(self.x, self.y, predictedX, predictedY);
      let shotLead = leadTime;

      if (!shotSight && distance < 4.5) {
        const currentSight = hasSight(self.x, self.y, enemy.x, enemy.y);
        if (currentSight) {
          aimX = enemy.x;
          aimY = enemy.y;
          shotSight = true;
          shotLead = distance / rules.bulletSpeed;
        }
      }

      aim = Math.atan2(aimY - self.y, aimX - self.x);
      const aimError = Math.abs(wrapAngle(aim - self.turret));
      const tolerance = Math.max(0.014, 0.22 / Math.max(1, distance));
      const fireRange = exits >= 3 ? 8.2 : 6.0;

      if (
        shotSight &&
        distance < fireRange &&
        shotLead < 1.0 &&
        aimError < tolerance &&
        self.cooldown <= dt + 0.012
      ) {
        fire = true;
      }
    }

    memory.throttle = throttle;
    memory.lastX = self.x;
    memory.lastY = self.y;

    return { throttle: throttle, turn: turn, aim: aim, fire: fire };
  }
};
