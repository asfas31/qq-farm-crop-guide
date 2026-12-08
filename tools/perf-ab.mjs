#!/usr/bin/env node
/**
 * 逐项验证「哪个样式在吃帧」：用 CDP 注入覆盖样式，对比 fps 变化。
 * 用法：node tools/perf-ab.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = (process.argv[2] || 'http://127.0.0.1:8123/') + '?noanim=0';
const PORT = 9421;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-ab`, '--window-size=1440,900', 'about:blank'],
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

/** 注入一段 CSS 覆盖，测 1.6s 的平均帧间隔 */
async function measure(label, cssText) {
  // 先删旧覆盖
  await ev(`(() => { const o = document.getElementById('__ab'); if (o) o.remove(); })()`);
  if (cssText) {
    await ev(`(() => {
      const s = document.createElement('style');
      s.id = '__ab';
      s.textContent = ${JSON.stringify(cssText)};
      document.head.appendChild(s);
    })()`);
  }
  await sleep(400);

  const r = await ev(`new Promise(res => {
    const fs = [];
    let last = performance.now();
    let on = true;
    const tick = now => { if (!on) return; fs.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    setTimeout(() => {
      on = false;
      const f = fs.slice(2).sort((a,b) => a-b);
      if (!f.length) return res({ fps: 0 });
      const avg = f.reduce((s,v)=>s+v,0)/f.length;
      res({ fps: Math.round(1000/avg), p95: Math.round(f[Math.floor(f.length*.95)]), n: f.length });
    }, 1600);
  })`);
  const flag = r.fps >= 55 ? '✅' : r.fps >= 40 ? '⚠️' : '❌';
  console.log(`${flag} ${label.padEnd(30)} fps=${String(r.fps).padStart(3)}  p95=${String(r.p95).padStart(5)}ms`);
  return r;
}

console.log('══════ A/B 测试：逐项关掉可疑样式 ══════');
const base = await measure('基线（原样）', '');

await measure('关 backdrop-filter', `
  .topbar, .levelbar, .reco-card, .card, .scatter-tip, .toast {
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
  }`);

await measure('关背景呼吸动画', `
  body::before { animation: none !important; }`);

await measure('关 background-attachment:fixed', `
  body { background-attachment: scroll !important; }`);

await measure('backdrop+呼吸+attachment 全关', `
  .topbar, .levelbar, .reco-card, .card, .scatter-tip, .toast {
    -webkit-backdrop-filter: none !important; backdrop-filter: none !important;
  }
  body::before { animation: none !important; }
  body { background-attachment: scroll !important; }`);

await measure('再加：去掉 color-mix 与渐变背景', `
  .topbar, .levelbar, .reco-card, .card, .scatter-tip, .toast {
    -webkit-backdrop-filter: none !important; backdrop-filter: none !important;
  }
  body::before { animation: none !important; }
  body { background-attachment: scroll !important; background-image: none !important; }
  .card, .stat, .reco-card, .levelbar, .topbar { background: var(--ui-surface-solid) !important; }`);

ws.close(); child.kill();
process.exit(0);
