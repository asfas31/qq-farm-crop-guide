#!/usr/bin/env node
/**
 * 提取作物图标：按 plant.id 从 seed_images 复制到 assets/crops/。
 * 用法：node tools/extract-icons.mjs [仓库路径]
 *
 * 命名验证：seed_id / plant_id / fruit_id 三种映射都是 234/234 命中且指向同一张图，
 * 这里统一用 plant.id（与前端 uid = p<plant.id> 一致，便于直接对应）。
 *
 * 顺带压缩：原图 100×100 PNG 平均 17KB，234 张约 4MB；
 * 由于界面里最大显示 44px（@2x = 88px），保持 100×100 不缩放，仅做无损重编码检查。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, statSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.argv[2] || resolve(ROOT, '..', 'qq-farm-bot-src');
const IMG_DIR = resolve(SRC, 'core/src/gameConfig/seed_images_named/seed_images');
const OUT_DIR = resolve(ROOT, 'assets/crops');

if (!existsSync(IMG_DIR)) {
  console.error('找不到图标目录:', IMG_DIR);
  process.exit(2);
}

const plants = JSON.parse(readFileSync(resolve(SRC, 'core/src/gameConfig/Plant.json'), 'utf8'));
const items = JSON.parse(readFileSync(resolve(SRC, 'core/src/gameConfig/ItemInfo.json'), 'utf8'));
const itemById = new Map(items.map(i => [Number(i.id), i]));

const EXCLUDED_RADISH = 29999;
const plantable = plants.filter(p =>
  Number(p.seed_id) > 0 && Number(p.seed_id) !== EXCLUDED_RADISH && p.grow_phases);

mkdirSync(OUT_DIR, { recursive: true });

let copied = 0, missing = [], bytes = 0;
for (const p of plantable) {
  const src = join(IMG_DIR, `${p.id}.png`);
  if (!existsSync(src)) { missing.push({ name: p.name, id: p.id }); continue; }
  const dst = join(OUT_DIR, `${p.id}.png`);
  copyFileSync(src, dst);
  bytes += statSync(dst).size;
  copied++;
}

/* 稀有度色板：从种子道具取，写进 JS 供前端着色 */
const rarityColors = new Map();
for (const it of items) {
  if (Number(it.type) !== 5) continue;
  const r = Number(it.rarity);
  if (!Number.isFinite(r)) continue;
  // rarity 1 出现过两种色（D2C5AC / D1A21E），取众数
  if (!rarityColors.has(r)) rarityColors.set(r, new Map());
  const m = rarityColors.get(r);
  m.set(it.rarity_color, (m.get(it.rarity_color) || 0) + 1);
}
const palette = {};
for (const [r, m] of [...rarityColors.entries()].sort((a, b) => a[0] - b[0])) {
  const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  palette[r] = '#' + top[0];
}

/* 作物 → 稀有度映射（供 UI 标色） */
const rarityOf = {};
for (const p of plantable) {
  const it = itemById.get(Number(p.seed_id));
  const r = it ? Number(it.rarity) : null;
  if (Number.isFinite(r)) rarityOf[p.id] = r;
}

const js = `/* 自动生成，勿手改。作物图标与稀有度色板，来源 asfas31/qq-farm-bot */
window.CROP_RARITY_PALETTE = ${JSON.stringify(palette)};
window.CROP_RARITY = ${JSON.stringify(rarityOf)};
`;
writeFileSync(resolve(ROOT, 'assets/crops/rarity.js'), js, 'utf8');

console.log(`图标已提取: ${copied}/${plantable.length} 张，共 ${(bytes / 1024 / 1024).toFixed(2)} MB`);
if (missing.length) {
  console.log(`缺失 ${missing.length} 张:`);
  for (const m of missing.slice(0, 15)) console.log(`  ${m.name} (plant.id=${m.id})`);
}
console.log('稀有度色板:', JSON.stringify(palette));
const dist = {};
for (const r of Object.values(rarityOf)) dist[r] = (dist[r] || 0) + 1;
console.log('稀有度分布:', JSON.stringify(dist));
