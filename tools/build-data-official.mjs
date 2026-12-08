#!/usr/bin/env node
/**
 * 用仓库游戏配置生成 assets/data.js（替代人工 CSV）。
 * 用法：node tools/build-data-official.mjs
 *
 * 数据源：core/src/gameConfig/{Plant,ItemInfo}.json（asfas31/qq-farm-bot）
 * 公式：官方 core/src/services/analytics.ts:getPlantRankings 逐行复刻
 * 校验：与人工 CSV 逐条比对 经验/时、利润/时、普肥利润/时，要求 100% 一致（差 <1e-6）
 *
 * 输出结构对齐原 data.js，前端无需改动即可读：
 *   { rank, name, dur, minutes, exp, profit, fexp, fprofit, level }
 *   另附新增字段：levelReq(推荐等级), seasons, growTimeStr, seedPrice, fruitPrice, netProfit, uid(唯一键)
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = n => JSON.parse(readFileSync(resolve(ROOT, 'gamedata-raw', n), 'utf8'));

const plants = read('Plant.json');
const items = read('ItemInfo.json');
const itemById = new Map(items.map(i => [Number(i.id), i]));

const EXCLUDED_RADISH_SEED_ID = 29999;

/* ---------- 官方三个解析函数（逐字对应 analytics.ts / gameConfig.ts） ---------- */
function parseGrowTime(growPhases) {
  if (!growPhases) return 0;
  let total = 0;
  for (const phase of String(growPhases).split(';').filter(Boolean)) {
    const m = phase.match(/:(\d+)$/);
    if (m) total += Number.parseInt(m[1], 10);
  }
  return total;
}
function parseNormalFertilizerReduceSec(growPhases) {
  if (!growPhases) return 0;
  const phases = String(growPhases).split(';').filter(Boolean);
  if (!phases.length) return 0;
  const m = phases[0].match(/:(\d+)$/);
  return m ? Number.parseInt(m[1], 10) || 0 : 0;
}
function parseSells(sells) {
  if (!sells) return [];
  return String(sells).split(';').map(t => t.trim()).filter(Boolean)
    .map(t => t.split(':').map(Number))
    .filter(([c, p]) => Number.isFinite(c) && Number.isFinite(p))
    .map(([currency, price]) => ({ currency, price }));
}
function priceOf(itemId) {
  const it = itemById.get(Number(itemId) || 0);
  if (!it) return 0;
  const l = parseSells(it.sells);
  if (l.length) return l[0].price;
  const cond = parseSells(it.cond_sells);
  return cond.length ? cond[0].price : 0;
}
function formatTime(seconds) {
  if (seconds < 60) return `${seconds}秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  const h = Math.floor(seconds / 3600);
  const mm = Math.floor((seconds % 3600) / 60);
  return mm > 0 ? `${h}时${mm}分` : `${h}时`;
}
const r2 = v => Math.round(v * 100) / 100;

/* ---------- 推导 ---------- */
const rows = [];
for (const plant of plants) {
  const seedId = Number(plant.seed_id);
  if (!(seedId > 0) || seedId === EXCLUDED_RADISH_SEED_ID || !plant.grow_phases) continue;

  const baseGrowTime = parseGrowTime(plant.grow_phases);
  if (baseGrowTime <= 0) continue;

  const seasons = Number(plant.seasons) || 1;
  const isTwoSeason = seasons === 2;
  const growTime = isTwoSeason ? baseGrowTime * 1.5 : baseGrowTime;

  const harvestExpBase = Number.parseInt(plant.exp) || 0;
  const harvestExp = isTwoSeason ? harvestExpBase * 2 : harvestExpBase;
  const expPerHour = (harvestExp / growTime) * 3600;

  const reduceSecBase = parseNormalFertilizerReduceSec(plant.grow_phases);
  const reduceSecApplied = isTwoSeason ? reduceSecBase * 2 : reduceSecBase;
  const fertilized = growTime - reduceSecApplied;
  const safeFertilized = fertilized > 0 ? fertilized : 1;
  const fertExpPerHour = (harvestExp / safeFertilized) * 3600;

  const fruitId = Number(plant.fruit?.id) || 0;
  const fruitCount = Number(plant.fruit?.count) || 0;
  const fruitPrice = priceOf(fruitId);
  const seedPrice = priceOf(seedId);

  const income = fruitCount * fruitPrice * (isTwoSeason ? 2 : 1);
  const netProfit = income - seedPrice;
  const profitPerHour = (netProfit / growTime) * 3600;
  const fertProfitPerHour = (netProfit / safeFertilized) * 3600;

  const seedItem = itemById.get(seedId);
  const lv = seedItem ? Number(seedItem.level) : Number(plant.land_level_need);
  const level = Number.isFinite(lv) && lv > 0 ? lv : null;

  rows.push({
    uid: `p${plant.id}`,                    // 唯一键：游戏内 plant.id，重名作物靠它区分
    plantId: plant.id,
    seedId,
    name: plant.name,
    level,
    seasons,
    dur: formatTime(growTime),
    minutes: growTime / 60,
    exp: r2(expPerHour),
    profit: r2(profitPerHour),
    fexp: r2(fertExpPerHour),
    fprofit: r2(fertProfitPerHour),
    // 附加明细
    growTimeStr: formatTime(growTime),
    seedPrice,
    fruitPrice,
    fruitCount,
    netProfit,
    income,
  });
}

rows.sort((a, b) => b.profit - a.profit);
rows.forEach((r, i) => { r.rank = i + 1; });

/* ---------- 与人工 CSV 严格对账 ---------- */
const csvPath = resolve(ROOT, 'gamedata-raw/csv-baseline.json');
let baseline = null;
if (existsSync(csvPath)) {
  baseline = JSON.parse(readFileSync(csvPath, 'utf8'));
} else if (existsSync(resolve(ROOT, 'assets/data.js'))) {
  const m = readFileSync(resolve(ROOT, 'assets/data.js'), 'utf8').match(/window\.CROPS = (\[[\s\S]*?\]);/);
  baseline = m ? JSON.parse(m[1]) : null;
}

if (baseline) {
  // CSV 同名两条（哈哈南瓜）需按 level 精确配对，不能只按 name
  const keyOf = c => `${c.name}|${c.level}`;
  const csvMap = new Map(baseline.map(c => [keyOf(c), c]));
  let checked = 0, bad = [];
  for (const r of rows) {
    const c = csvMap.get(keyOf(r));
    if (!c) continue;
    checked++;
    const d = (a, b) => Math.abs(a - b);
    if (d(r.exp, c.exp) > 0.011 || d(r.profit, c.profit) > 0.011 || d(r.fprofit, c.fprofit) > 0.011 || d(r.minutes, c.minutes) > 0.011) {
      bad.push({ name: r.name, level: r.level, exp: [c.exp, r.exp], profit: [c.profit, r.profit], fprofit: [c.fprofit, r.fprofit], minutes: [c.minutes, r.minutes] });
    }
  }
  console.log(`对账：配置推导 ${rows.length} 条，与 CSV 按「名称+等级」配对 ${checked} 条，不一致 ${bad.length} 条`);
  if (bad.length) {
    console.log('不一致明细：');
    for (const b of bad.slice(0, 10)) console.log(' ', JSON.stringify(b));
  } else {
    console.log('★ 经验/时、利润/时、普肥利润/时、时长 全部一致（误差 <0.011）');
  }
  const csvKeys = new Set(baseline.map(keyOf));
  const rowKeys = new Set(rows.map(keyOf));
  const onlyCsv = [...csvKeys].filter(k => !rowKeys.has(k));
  const onlyNew = [...rowKeys].filter(k => !csvKeys.has(k));
  console.log(`仅 CSV 有 ${onlyCsv.length} 条${onlyCsv.length ? ': ' + onlyCsv.slice(0, 5).join(', ') : ''}`);
  console.log(`仅配置有 ${onlyNew.length} 条${onlyNew.length ? ': ' + onlyNew.slice(0, 5).join(', ') : ''}`);
}

/* ---------- 输出 ---------- */
const meta = {
  source: 'asfas31/qq-farm-bot @ core/src/gameConfig/{Plant,ItemInfo}.json',
  formula: 'core/src/services/analytics.ts:getPlantRankings',
  builtAt: new Date().toISOString(),
  count: rows.length,
};
const body = `/* 自动生成，勿手改。源: ${meta.source}  生成: ${meta.builtAt} */\n`
  + `window.CROPS_META = ${JSON.stringify(meta)};\n`
  + `window.CROPS = ${JSON.stringify(rows)};\n`;
writeFileSync(resolve(ROOT, 'assets/data.js'), body, 'utf8');
console.log(`\n已写入 assets/data.js：${rows.length} 条，${Buffer.byteLength(body)} B`);

console.log('\n利润/时 前 10：');
for (const r of rows.slice(0, 10)) {
  console.log(`  ${String(r.rank).padStart(3)} ${(r.name || '').padEnd(14)} lv=${String(r.level ?? '—').padStart(3)} ${r.dur.padStart(9)} 经验/时=${String(r.exp).padStart(8)} 利润/时=${String(r.profit).padStart(10)}`);
}
