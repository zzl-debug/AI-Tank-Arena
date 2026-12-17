'use strict';

const ParseDemoStrategy = typeof module !== 'undefined' && module.exports
  ? require('../lib/policy.js')
  : ParseStrategy;

function DemoStrategySource(preference) {
  return `module.exports = {
  update(state, memory) {
    const preference = ${JSON.stringify(preference)};
    const self = state.self;
    const width = state.width;
    const height = state.height;
    const rules = state.rules;

    function clamp(value, low, high) {
      return Math.max(low, Math.min(high, value));
    }

    function angleError(angle) {
      return Math.atan2(Math.sin(angle), Math.cos(angle));
    }

    function cellAt(x, y) {
      return clamp(Math.floor(y), 0, height - 1) * width
        + clamp(Math.floor(x), 0, width - 1);
    }

    function clearSight(x0, y0, x1, y1) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      if (Math.abs(dx) > 0.0001) {
        for (let x = 1; x < width; x++) {
          const t = (x - x0) / dx;
          if (t > 0 && t < 1) {
            const y = y0 + t * dy;
            const row0 = clamp(Math.floor(y - 0.02), 0, height - 1);
            const row1 = clamp(Math.floor(y + 0.02), 0, height - 1);
            if (state.map.v[row0][x] || state.map.v[row1][x]) return false;
          }
        }
      }
      if (Math.abs(dy) > 0.0001) {
        for (let y = 1; y < height; y++) {
          const t = (y - y0) / dy;
          if (t > 0 && t < 1) {
            const x = x0 + t * dx;
            const col0 = clamp(Math.floor(x - 0.02), 0, width - 1);
            const col1 = clamp(Math.floor(x + 0.02), 0, width - 1);
            if (state.map.h[y][col0] || state.map.h[y][col1]) return false;
          }
        }
      }
      return true;
    }

    if (!self.alive) {
      return { throttle: 0, turn: 0, aim: self.turret, fire: false };
    }

    const cell = cellAt(self.x, self.y);
    const links = state.map.links[cell];
    let enemy = null;
    let enemyDistance = 1000000;
    for (let i = 0; i < state.bots.length; i++) {
      const bot = state.bots[i];
      if (bot.id === self.id || !bot.alive) continue;
      const distance = Math.hypot(bot.x - self.x, bot.y - self.y);
      if (distance < enemyDistance) {
        enemy = bot;
        enemyDistance = distance;
      }
    }

    if (!memory.visits || memory.visits.length !== width * height) {
      memory.visits = [];
      for (let i = 0; i < width * height; i++) memory.visits.push(0);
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
      memory.visits[cell] = Math.min(1000, memory.visits[cell] + 1);
    }

    if (memory.target !== cell && links.indexOf(memory.target) < 0) {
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

      // 连续约 0.4 秒未移动，或一个路点超过 3 秒：短暂直线倒车后重新居中。
      if (memory.stuck >= 8 || memory.goalAge > 60) {
        memory.blocked = memory.target;
        memory.target = cell;
        memory.reverse = 7;
        memory.stuck = 0;
        memory.goalAge = 0;
      }
    }

    // 到达中心附近才换路点，跨格后仍保持同一个目标，避免贴着墙角急转。
    if (memory.reverse === 0 && remaining < 0.12) {
      let best = -1000000;
      let next = cell;
      let enemyCell = -1;
      if (enemy) enemyCell = cellAt(enemy.x, enemy.y);
      for (let i = 0; i < links.length; i++) {
        const candidate = links[i];
        const x = candidate % width;
        const y = Math.floor(candidate / width);
        const center = Math.abs(x + 0.5 - width / 2)
          + Math.abs(y + 0.5 - height / 2);
        const edge = Math.min(x, width - 1 - x, y, height - 1 - y);
        let merit = preference.explore / (1 + memory.visits[candidate])
          - preference.center * center - preference.edge * edge
          + 0.12 * state.map.links[candidate].length;
        if (enemyCell >= 0 && preference.spacing > 0) {
          const distance = state.map.distances[candidate][enemyCell];
          merit = merit - preference.spacing * Math.abs(distance - preference.range);
        }
        if (candidate === memory.previousCell) merit = merit - 0.45;
        if (candidate === memory.blocked) merit = merit - 2;
        // ParseStrategy 提供按选手、按局播种的确定性随机数，仅用于打破平分。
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
    const headingError = angleError(desiredHeading - self.angle);
    // 按动作保持时长控制转角；大角度先原地转向，接近中心时减速，防止越过路点。
    let turn = clamp(headingError / (rules.turnSpeed * state.dt), -1, 1);
    let throttle = Math.min(0.85, remaining / (rules.speed * state.dt))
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
    memory.lastThrottle = throttle;

    // 炮塔独立于车身：自主瞄准最近活敌，只有当前炮塔已对准且墙体视线畅通才开火。
    let aim = self.turret;
    let fire = false;
    if (enemy) {
      aim = Math.atan2(enemy.y - self.y, enemy.x - self.x);
      const tolerance = Math.min(0.12, rules.hitRadius * 0.8 / Math.max(1, enemyDistance));
      if (self.cooldown <= 0 && Math.abs(angleError(aim - self.turret)) < tolerance) {
        fire = clearSight(self.x, self.y, enemy.x, enemy.y);
      }
    }
    return { throttle: throttle, turn: turn, aim: aim, fire: fire };
  }
};`;
}

function CreateDemoStrategy(name, style, detail, preference) {
  const descriptor = ParseDemoStrategy(DemoStrategySource(preference), name);
  return { ...descriptor, style, detail };
}

const Strategies = [
  CreateDemoStrategy('Sonus', '应变型', '兼顾探索与接近对手，沿路点驾驶并瞄准最近可见敌人。',
    { explore: 2.1, center: 0.08, edge: 0, spacing: 0.25, range: 3 }),
  CreateDemoStrategy('Pixel', '探索型', '探索陌生区域，在前方开阔时发射。',
    { explore: 3, center: 0, edge: 0, spacing: 0, range: 3 }),
  CreateDemoStrategy('Echo', '控场型', '优先向中心探索，对准且视线畅通时开火。',
    { explore: 1.8, center: 0.45, edge: 0, spacing: 0, range: 3 }),
  CreateDemoStrategy('Blaze', '巡边型', '偏爱外围路点，对准且视线畅通时开火。',
    { explore: 2.2, center: 0, edge: 0.65, spacing: 0, range: 3 }),
  CreateDemoStrategy('Mango', '避让型', '探索时尽量保持较远间距，瞄准最近可见敌人。',
    { explore: 1.5, center: 0, edge: 0, spacing: 0.55, range: 5 })
];

if (typeof module !== 'undefined') module.exports = Strategies;
