#!/usr/bin/env node
/**
 * 从 GitHub 拉取游戏配置（Plant.json / Goods.json / Land.json 等）。
 * 用法：node tools/fetch-gamedata.mjs [输出目录]
 * 说明：raw.githubusercontent.com 直连；失败时回退 ghproxy 镜像。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'gamedata-raw');
const BASE = 'https://raw.githubusercontent.com/asfas31/qq-farm-bot/main/core/src/gameConfig';
const MIRRORS = [
  u => u,
  u => u.replace('https://raw.githubusercontent.com', 'https://ghproxy.net/https://raw.githubusercontent.com'),
  u => u.replace('https://raw.githubusercontent.com', 'https://gh-proxy.com/https://raw.githubusercontent.com'),
];

const FILES = ['Plant.json', 'Goods.json', 'Land.json', 'LandLevel.json', 'LandLevelNeed.json', 'RoleLevel.json', 'ItemInfo.json', 'Illustrated.json', 'BuffCfg.json'];

mkdirSync(OUT, { recursive: true });

async function grab(name) {
  const target = `${BASE}/${name}`;
  let lastErr;
  for (const mk of MIRRORS) {
    const url = mk(target);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      // 粗校验：必须是合法 JSON
      JSON.parse(buf.toString('utf8'));
      writeFileSync(join(OUT, name), buf);
      return { name, bytes: buf.length, via: url.includes('ghproxy') || url.includes('gh-proxy') ? 'mirror' : 'direct' };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`${name} 全部失败: ${lastErr?.message}`);
}

for (const f of FILES) {
  try {
    const r = await grab(f);
    console.log(`OK   ${r.name.padEnd(20)} ${String(r.bytes).padStart(9)} B  (${r.via})`);
  } catch (e) {
    console.log(`FAIL ${f.padEnd(20)} ${e.message}`);
  }
}
console.log('\n输出目录:', OUT);
