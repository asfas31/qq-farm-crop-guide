#!/usr/bin/env node
/**
 * 按官方实现（qq-farm-bot core/src/services/analytics.ts）复刻作物收益表。
 * 用法：node tools/derive-official.mjs
 *
 * 官方公式（逐行对应 analytics.ts:getPlantRankings）：
 *   排除 seed_id <= 0、seed_id === 29999（活动白萝卜种子）、grow_phases 为空
 *   baseGrowTime = grow_phases 各阶段秒数之和（正则 /:(\d+)$/）
 *   seasons = plant.seasons || 1 ; isTwoSeason = seasons === 2
 *   growTime  = isTwoSeason ? baseGrowTime * 1.5 : baseGrowTime
 *   harvestExp= isTwoSeason ? plant.exp * 2 : plant.exp
 *   reduceSec = 第一阶段秒数（普肥减少的时长）, 两季 ×2
 *   fertilizedGrowTime = growTime - reduceSec
 *   expPerHour         = harvestExp / growTime * 3600
 *   normalFertilizerExpPerHour = harvestExp / fertilizedGrowTime * 3600
 *   fruitPrice = getFruitPrice(fruitId) = ItemInfo[fruitId].sells 的第一段价格
 *   seedPrice  = getSeedPrice(seedId)   = ItemInfo[seedId].sells 的第一段价格
 *   income     = fruit.count × fruitPrice × (isTwoSeason ? 2 : 1)
 *   netProfit  = income - seedPrice
 *   profitPerHour = netProfit / growTime * 3600
 *   normalFertilizerProfitPerHour = netProfit / fertilizedGrowTime * 3600
 *   等级 = ItemInfo[seedId].level（Plant.land_level_need 恒为 1，不可用）
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = n => JSON.parse(readFileSync(resolve(ROOT, 'gamedata-raw', n), 'utf8'));
const plants = read('Plant.json');
const items = read('ItemInfo.json');

const itemById = new Map(items.map(i => [Now(i.id), i]));
function Now(v) { return Number(v); }

const EXCLUDED_RADISH_SEED_ID = 29999;

/** "1001:2;1002:3" → [{currency:1001,price:2}, ...]（对应 parseSells） */
function parseSells(sells) {
  if (!sells) return [];
  const out = [];
  for (const seg of String(sells).split(';')) {
    const t = seg.trim();
    if (!t) continue;
    const parts = t.split(':');
    if (parts.length < 2) continue;
    const currency = Number.parseInt(parts[0], 10);
    const price = Number.parseInt(parts[1], 10);
    if (Number.isFinite(currency) && Number.isFinite(price)) out.push({ currency, price });
  }
  return out;
}
function priceOf(itemId) {
  const item = itemById.get(Number(itemId) || 0);
  if (!item) return 0;
  const list = parseSells(item.sells);
  if (list.length) return list[0].price;
  const cond = parseSells(item.cond_sells);
  return cond.length ? cond[0].price : 0;
}
/** 对应 parseGrowTime：匹配 /:(\d+)$/ 累加 */
function parseGrowTime(growPhases) {
  if (!growPhases) return 0;
  let total = 0;
  for (const phase of String(growPhases).split(';').filter(Boolean)) {
    const m = phase.match(/:(\d+)$/);
    if (m) total += Number.parseInt(m[1], 10);
  }
  return total;
}
/** 对应 parseNormalFertilizerReduceSec：第一阶段秒数 */
function firstPhaseSec(growPhases) {
  if (!growPhases) return 0;
  const phases = String(growPhases).split(';').filter(Boolean);
  if (!phases.length) return 0;
  const m = phases[0].match(/:(\d+)$/);
  return m ? Number.parseInt(m[1], 10) || 0 : 0;
}
function formatTime(seconds) {
  if (seconds < 60) return `${seconds}秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  const h = Math.floor(seconds / 3600);
  const mm = Math.floor((seconds % 3600) / 60);
  return mm > 0 ? `${h}时${mm}分` : `${h}时`;
}

const normalPlants = plants.filter(p =>
  Number(p.seed_id) !== EXCLUDED_RADISH_SEED_ID && Number(p.seed_id) > 0 && p.grow_phases);

const results = [];
for (const plant of normalPlants) {
  const baseGrowTime = parseGrowTime(plant.grow_phases);
  if (baseGrowTime <= 0) continue;
  const seasons = Number(plant.seasons) || 1;
  const isTwoSeason = seasons === 2;
  const growTime = isTwoSeason ? baseGrowTime * 1.5 : baseGrowTime;

  const harvestExpBase = Number.parseInt(plant.exp) || 0;
  const harvestExp = isTwoSeason ? harvestExpBase * 2 : harvestExpBase;
  const expPerHour = (harvestExp / growTime) * 3600;

  const reduceSecBase = firstPhaseSec(plant.grow_phases);
  const reduceSecApplied = isTwoSeason ? reduceSecBase * 2 : reduceSecBase;
  const fertilizedGrowTime = growTime - reduceSecApplied;
  const safeFertilized = fertilizedGrowTime > 0 ? fertilizedGrowTime : 1;
  const normalFertilizerExpPerHour = (harvestExp / safeFertilized) * 3600;

  const fruitId = Number(plant.fruit?.id) || 0;
  const fruitCount = Number(plant.fruit?.count) || 0;
  const fruitPrice = priceOf(fruitId);
  const seedPrice = priceOf(Number(plant.seed_id) || 0);

  const income = fruitCount * fruitPrice * (isTwoSeason ? 2 : 1);
  const netProfit = income - seedPrice;
  const goldPerHour = (income / growTime) * 3600;
  const profitPerHour = (netProfit / growTime) * 3600;
  const normalFertilizerProfitPerHour = (netProfit / safeFertilized) * 3600;

  const seedItem = itemById.get(Number(plant.seed_id) || 0);
  const cfgLevel = seedItem ? Number(seedItem.level) : Number(plant.land_level_need);
  const level = Number.isFinite(cfgLevel) && cfgLevel > 0 ? cfgLevel : null;

  results.push({
    id: plant.id,
    seedId: plant.seed_id,
    name: plant.name,
    seasons,
    level,
    growTime,
    growTimeStr: formatTime(growTime),
    reduceSec: reduceSecBase,
    reduceSecApplied,
    expPerHour: round2(expPerHour),
    normalFertilizerExpPerHour: round2(normalFertilizerExpPerHour),
    goldPerHour: round2(goldPerHour),
    profitPerHour: round2(profitPerHour),
    normalFertilizerProfitPerHour: round2(normalFertilizerProfitPerHour),
    income,
    netProfit,
    fruitId,
    fruitCount,
    fruitPrice,
    seedPrice,
  });
}

function round2(v) { return Math.round(v * 100) / 100; }

/* 按官方默认排序（analytics 里按 exp 或 profit 排，这里按 profitPerHour 降序） */
const byProfit = [...results].sort((a, b) => b.profitPerHour - a.profitPerHour);
byProfit.forEach((r, i) => { r.rankByProfit = i + 1; });

writeFileSync(resolve(ROOT, 'gamedata-raw', 'official-crops.json'), JSON.stringify(results, null, 1), 'utf8');

console.log(`按官方公式推导：${results.length} 条（Plant.json 共 ${plants.length} 条）`);
console.log('\n利润/时 前 15：');
console.log('名次 名称               等级   时长      经验/时   种子价    果价  单次利润   利润/时');
for (const r of byProfit.slice(0, 15)) {
  console.log(
    String(r.rankByProfit).padStart(3),
    (r.name || '').padEnd(16),
    String(r.level ?? '—').padStart(4),
    r.growTimeStr.padStart(9),
    String(r.expPerHour).padStart(8),
    String(r.seedPrice).padStart(7),
    String(r.fruitPrice).padStart(6),
    String(r.netProfit).padStart(9),
    String(r.profitPerHour).padStart(9),
  );
}

/* ===== 与 CSV 对照 ===== */
const m = readFileSync(resolve(ROOT, 'assets/data.js'), 'utf8').match(/window\.CROPS = (\[[\s\S]*?\]);/);
const csv = m ? JSON.parse(m[1]) : [];

console.log('\n══════ 与人工 CSV 对照 ══════');
const offByName = new Map();
for (const r of results) {
  if (!offByName.has(r.name)) offByName.set(r.name, []);
  offByName.get(r.name).push(r);
}

let expHit = 0, expTot = 0, profitHit = 0, profitTot = 0, fertHit = 0, fertTot = 0;
const misses = [];
for (const c of csv) {
  const arr = offByName.get(c.name);
  if (!arr) continue;
  // 同名多条时取最接近 CSV 经验值的（真实使用时按 seed_id 唯一）
  const r = arr.reduce((best, cur) =>
    Math.abs(cur.expPerHour - c.exp) < Math.abs(best.expPerHour - c.exp) ? cur : best, arr[0]);
  if (c.exp != null) {
    expTot++;
    if (Math.abs(r.expPerHour - c.exp) / Math.max(1, c.exp) < 0.02) expHit++;
  }
  if (c.profit != null) {
    profitTot++;
    const d = Math.abs(r.profitPerHour - c.profit) / Math.max(1, Math.abs(c.profit));
    if (d < 0.02) profitHit++;
    else misses.push({ name: c.name, csv: c.profit, got: r.profitPerHour, diff: +(d * 100).toFixed(1) });
  }
  if (c.fprofit != null) {
    fertTot++;
    if (Math.abs(r.normalFertilizerProfitPerHour - c.fprofit) / Math.max(1, Math.abs(c.fprofit)) < 0.02) fertHit++;
  }
}
console.log(`经验/时   一致 ${expHit}/${expTot}`);
console.log(`利润/时   一致 ${profitHit}/${profitTot}`);
console.log(`普肥利润/时 一致 ${fertHit}/${fertTot}`);
if (misses.length) {
  console.log('\n利润不一致最大 12 条：');
  misses.sort((a, b) => b.diff - a.diff);
  for (const x of misses.slice(0, 12)) console.log(`  ${x.name.padEnd(12)} CSV=${String(x.csv).padStart(10)}  推导=${String(x.got).padStart(10)}  差 ${x.diff}%`);
}
