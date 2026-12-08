#!/usr/bin/env node
/**
 * 生成「等级 → 可种作物」推荐索引。
 * 用法：node tools/build-levels.mjs
 *
 * 依据官方 planting.ts 的判定：seed.requiredLevel <= playerLevel 即可种植。
 * 推荐策略对齐官方 planting.ts 里的策略枚举：
 *   max_exp          最大经验/时   （官方默认）
 *   max_fert_exp     最大普肥经验/时
 *   max_profit       最大净利润/时
 *   max_fert_profit  最大普肥净利润/时
 *   level            最高等级作物
 *
 * 输出 assets/levels.js：{ maxLevel, levels: { [lv]: { best: {...四种策略}, pool: 可种数量 } } }
 * 只为实际出现的等级生成，体积可控。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(ROOT, 'assets/data.js'), 'utf8');
const m = src.match(/window\.CROPS = (\[[\s\S]*?\]);/);
if (!m) { console.error('assets/data.js 里没找到 window.CROPS'); process.exit(2); }
const crops = JSON.parse(m[1]);

const withLevel = crops.filter(c => Number.isFinite(c.level));
console.log(`作物 ${crops.length} 条，其中带等级 ${withLevel.length} 条`);
const levels = [...new Set(withLevel.map(c => c.level))].sort((a, b) => a - b);
console.log(`等级范围 ${levels[0]} ~ ${levels[levels.length - 1]}，共 ${levels.length} 个不同等级`);

/** 单条作物的推荐摘要（体积小，前端只展示关键指标） */
const brief = c => ({
  uid: c.uid,
  rank: c.rank,
  exp: c.exp,
  profit: c.profit,
  fexp: c.fexp,
  fprofit: c.fprofit,
  minutes: c.minutes,
  level: c.level,
  dur: c.dur,
});

const pick = (pool, key) => pool.slice().sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity))[0];

const out = { maxLevel: levels[levels.length - 1], minLevel: levels[0], levels: {} };
// 关键：要给 1~满级**每一个**等级都建条目，不能只给「有作物正好是这个等级」的档建。
// 作物等级是离散的（101/103/105…、173 之后跳 175/178/181），
// 若只按存在值建索引，玩家输入 111 这种空号等级就查不到任何推荐。
for (let lv = out.minLevel; lv <= out.maxLevel; lv++) {
  const pool = withLevel.filter(c => c.level <= lv);
  if (!pool.length) continue;   // 连 1 级作物都没有的情况（实际不会发生）
  out.levels[lv] = {
    pool: pool.length,
    max_exp: brief(pick(pool, 'exp')),
    max_fert_exp: brief(pick(pool, 'fexp')),
    max_profit: brief(pick(pool, 'profit')),
    max_fert_profit: brief(pick(pool, 'fprofit')),
    level: brief(pick(pool, 'level')),
  };
}

const built = Object.keys(out.levels).length;
const expected = out.maxLevel - out.minLevel + 1;
console.log(`已为 ${built}/${expected} 个等级生成推荐` + (built === expected ? '（无缺口）' : `，缺口 ${expected - built} 个`));

const js = `/* 自动生成，勿手改。等级→推荐索引，策略对齐 qq-farm-bot planting.ts */
window.CROP_LEVELS = ${JSON.stringify(out)};
`;
writeFileSync(resolve(ROOT, 'assets/levels.js'), js, 'utf8');
console.log(`已写入 assets/levels.js（${levels.length} 个等级，${Buffer.byteLength(js)} B）`);

/* 抽样验证 */
console.log('\n抽样：');
for (const lv of [1, 10, 30, 50, 100, 150, 200, 220]) {
  const r = out.levels[lv];
  if (!r) { console.log(`  Lv${lv}: 无数据`); continue; }
  console.log(`  Lv${String(lv).padStart(3)}  可种 ${String(r.pool).padStart(3)} 种 | 经验王: ${r.max_exp.uid}`);
  const e = crops.find(c => c.uid === r.max_exp.uid);
  const p = crops.find(c => c.uid === r.max_profit.uid);
  console.log(`          经验/时 最高 → ${e.name} (${e.exp})   利润/时 最高 → ${p.name} (${p.profit})`);
}
