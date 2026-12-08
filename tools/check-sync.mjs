#!/usr/bin/env node
/**
 * 核对本地文件与 GitHub Pages 线上文件是否字节一致。
 * 用法：node tools/check-sync.mjs [baseUrl]
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.argv[2] || 'https://asfas31.github.io/qq-farm-crop-guide/').replace(/\/?$/, '/');

const FILES = [
  'index.html',
  'assets/app.js',
  'assets/style.css',
  'assets/data.js',
  'assets/levels.js',
  'assets/crops/rarity.js',
];

const sha = buf => createHash('sha256').update(buf).digest('hex').slice(0, 12);

let same = 0, diff = 0, fail = 0;
console.log('文件'.padEnd(26), '本地'.padEnd(9), '线上'.padEnd(9), '结果');
console.log('-'.repeat(60));

for (const rel of FILES) {
  let localBuf;
  try { localBuf = readFileSync(resolve(ROOT, rel)); }
  catch { console.log(rel.padEnd(26), '本地缺失'); fail++; continue; }

  let remoteBuf;
  try {
    const r = await fetch(BASE + rel, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    remoteBuf = Buffer.from(await r.arrayBuffer());
  } catch (e) {
    console.log(rel.padEnd(26), sha(localBuf).padEnd(9), '—'.padEnd(9), '❌ ' + e.message);
    fail++;
    continue;
  }

  // 线上可能被 gzip 解压差异影响，这里比解压后的文本
  const a = localBuf.toString('utf8').replace(/\r\n/g, '\n');
  const b = remoteBuf.toString('utf8').replace(/\r\n/g, '\n');
  const ok = sha(Buffer.from(a)) === sha(Buffer.from(b));
  if (ok) { same++; console.log(rel.padEnd(26), sha(Buffer.from(a)).padEnd(9), sha(Buffer.from(b)).padEnd(9), '✅ 一致'); }
  else {
    diff++;
    console.log(rel.padEnd(26), sha(Buffer.from(a)).padEnd(9), sha(Buffer.from(b)).padEnd(9),
      `❌ 不一致（本地 ${a.length} 字符 / 线上 ${b.length}）`);
  }
}

console.log('-'.repeat(60));
console.log(`一致 ${same} · 不一致 ${diff} · 失败 ${fail}`);
process.exit(diff + fail ? 1 : 0);
