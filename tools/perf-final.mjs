#!/usr/bin/env node
/**
 * 确认最终生效的 backdrop-filter 元素数量与帧率。
 * 用法：node tools/perf-final.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = (process.argv[2] || 'http://127.0.0.1:8123/') + '?noanim=0';
const PORT = 9423;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-pf`, '--window-size=1440,900', 'about:blank'],
  { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function wsUrl() {
  for (let i = 0; i < 80; i++) {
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
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
await send('Page.navigate', { url: URL_ });
await sleep(3000);

const bf = await ev(`(() => {
  const all = [...document.querySelectorAll('*')];
  const live = all.filter(el => {
    const v = getComputedStyle(el).backdropFilter;
    return v && v !== 'none';
  });
  return { count: live.length,
    list: live.map(el => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]) };
})()`);
console.log('实际生效的 backdrop-filter 元素:', bf.count, bf.list.length ? '→ ' + bf.list.join(', ') : '');

async function fps(label, actionExpr, ms = 1800) {
  await ev(`(() => { window.__f = []; let last = performance.now(); window.__on = true;
    const tick = now => { if (!window.__on) return; window.__f.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })()`);
  if (actionExpr) await ev(actionExpr);
  await sleep(ms);
  const r = await ev(`(() => { window.__on = false;
    const f = (window.__f||[]).slice(2).sort((a,b)=>a-b);
    if (!f.length) return { fps: 0 };
    const avg = f.reduce((s,v)=>s+v,0)/f.length;
    return { fps: Math.round(1000/avg), p95: Math.round(f[Math.floor(f.length*.95)]),
             over33: f.filter(v=>v>33).length, n: f.length }; })()`);
  const flag = r.fps >= 55 ? '✅' : r.fps >= 40 ? '⚠️' : '❌';
  console.log(`${flag} ${label.padEnd(18)} fps=${String(r.fps).padStart(3)}  p95=${String(r.p95).padStart(5)}ms  >33ms=${r.over33}/${r.n}`);
  return r;
}

console.log('\n══════ 优化后帧率 ══════');
const a = await fps('静置', null, 2000);
const b = await fps('悬停表格行', `(() => { const tr = document.querySelectorAll('#tbody tr')[3];
  const r = tr.getBoundingClientRect();
  tr.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.x+40, clientY: r.y+10 })); })()`, 1600);
const c = await fps('连续滚动', `(async () => { const t0 = performance.now();
  const step = () => { if (performance.now() - t0 > 1700) return;
    window.scrollBy(0, 26); if (window.scrollY > 700) window.scrollTo(0, 0);
    requestAnimationFrame(step); }; step(); })()`, 1900);
const d = await fps('切换主题', `(() => { const btn = document.querySelector('#theme-btn');
  const r = btn.getBoundingClientRect();
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x+16, clientY: r.y+16 })); })()`, 1400);

ws.close(); child.kill();
console.log(`\n综合：静置 ${a.fps} / 悬停 ${b.fps} / 滚动 ${c.fps} / 主题 ${d.fps}`);
process.exit(0);
