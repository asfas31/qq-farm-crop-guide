#!/usr/bin/env node
/**
 * 等级推荐全覆盖验证：在真实浏览器里从 1 逐级设到 220，断言每一级都有 4 张推荐卡。
 * 用法：先 node tools/serve.mjs 8123，再 node tools/verify-levels.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = process.argv[2] || 'http://127.0.0.1:8123/';
const PORT = 9380;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-lvfull`, '--window-size=1440,1000', 'about:blank'],
  { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = l.find(t => t.type === 'page');
      if (p?.webSocketDebuggerUrl) return p.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
  }
  throw new Error('CDP 未就绪');
}
const ws = new WebSocket(await wsUrl());
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map();
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve: r, reject } = pending.get(m.id); pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : r(m.result);
  }
});
const send = (m, p = {}) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { resolve: res, reject: rej });
  ws.send(JSON.stringify({ id, method: m, params: p }));
});
const ev = async expr => {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || 'JS 异常');
  return result.value;
};

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ });
await sleep(1000);
await ev(`try { localStorage.removeItem('crop-level'); } catch {}`);
await send('Page.navigate', { url: URL_ });
await sleep(2500);

// 一次跑完所有等级，全在页面内同步做完，避免 220 次往返
const res = await ev(`(() => {
  const num = document.querySelector('#my-level');
  const fails = [];
  const samples = {};
  for (let lv = 1; lv <= 220; lv++) {
    num.value = String(lv);
    num.dispatchEvent(new Event('input', { bubbles: true }));
    const cards = document.querySelectorAll('#reco .reco-card').length;
    const names = [...document.querySelectorAll('#reco .reco-name')].map(e => e.textContent.trim());
    const levels = [...document.querySelectorAll('#reco .reco-sub')].map(e => {
      const m = e.textContent.match(/Lv(\\d+)/); return m ? Number(m[1]) : null;
    });
    if (cards !== 4) fails.push({ lv, cards, names });
    // 推荐作物等级必须 <= 玩家等级
    else if (levels.some(x => x == null || x > lv)) fails.push({ lv, cards, levels, reason: '等级越界' });
    if ([1, 35, 100, 105, 110, 111, 150, 173, 174, 200, 219, 220].includes(lv)) {
      samples[lv] = { names: [...new Set(names)], levels: [...new Set(levels)] };
    }
  }
  // 还原满级
  num.value = '220'; num.dispatchEvent(new Event('input', { bubbles: true }));
  return { fails, samples, total: 220 };
})()`);

console.log(`逐级验证 1~${res.total}：`);
const bad = res.fails;
console.log(`  无推荐或推荐越界的等级：${bad.length} 个`);
if (bad.length) {
  for (const b of bad.slice(0, 15)) console.log(`    Lv${b.lv}: ${b.reason || b.cards + ' 张卡'} ${JSON.stringify(b.names || b.levels)}`);
}

console.log('\n抽样（用户报的 110 附近重点看）：');
for (const [lv, s] of Object.entries(res.samples)) {
  console.log(`  Lv${String(lv).padStart(3)}: ${s.names.join(' / ')}  (作物等级 ${s.levels.join(',')})`);
}

const ok = bad.length === 0;
console.log(`\n${ok ? 'PASS' : 'FAIL'}  1~220 每一级都有 4 张推荐卡且等级不越界`);
ws.close(); child.kill();
process.exit(ok ? 0 : 1);
