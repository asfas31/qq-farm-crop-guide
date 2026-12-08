#!/usr/bin/env node
/**
 * 针对滚动与主题切换做第二轮 A/B。
 * 用法：node tools/perf-ab2.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = (process.argv[2] || 'http://127.0.0.1:8123/') + '?noanim=0';
const PORT = 9422;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-ab2`, '--window-size=1440,900', 'about:blank'],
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

async function setCss(cssText) {
  await ev(`(() => { const o = document.getElementById('__ab'); if (o) o.remove(); })()`);
  if (cssText) {
    await ev(`(() => {
      const s = document.createElement('style'); s.id = '__ab';
      s.textContent = ${JSON.stringify(cssText)};
      document.head.appendChild(s);
    })()`);
  }
  await sleep(350);
}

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
    return { fps: Math.round(1000/avg), p95: Math.round(f[Math.floor(f.length*.95)]), n: f.length }; })()`);
  const flag = r.fps >= 55 ? '✅' : r.fps >= 40 ? '⚠️' : '❌';
  console.log(`${flag} ${label.padEnd(34)} fps=${String(r.fps).padStart(3)}  p95=${String(r.p95).padStart(5)}ms`);
  return r;
}

const SCROLL = `(async () => {
  const t0 = performance.now();
  const step = () => {
    if (performance.now() - t0 > 1700) return;
    window.scrollBy(0, 26);
    if (window.scrollY > 700) window.scrollTo(0, 0);
    requestAnimationFrame(step);
  };
  step();
})()`;

console.log('══════ 滚动 ══════');
await setCss('');
await fps('基线', SCROLL);
await setCss(`.grid tbody tr:hover { will-change: auto !important; }`);
await fps('去掉 hover will-change', SCROLL);
await setCss(`.topbar, .levelbar { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: var(--ui-surface-solid) !important; }`);
await fps('关顶栏/等级条毛玻璃', SCROLL);
await setCss(`body::before { animation: none !important; }`);
await fps('关背景呼吸', SCROLL);
await setCss(`body { background-image: none !important; } body::before { display: none !important; }`);
await fps('完全去掉背景渐变+光晕', SCROLL);
await setCss(`.grid tbody tr:hover .crop-ico img { animation: none !important; }`);
await fps('关图标摆动动画', SCROLL);

console.log('\n══════ 主题切换 ══════');
const THEME = `(() => { const b = document.querySelector('#theme-btn'); const r = b.getBoundingClientRect();
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x+16, clientY: r.y+16 })); })()`;
await setCss('');
await fps('基线（View Transition 扩散）', THEME, 1400);
// 关掉 View Transition：把 startViewTransition 临时置空
await ev(`(() => { window.__vt = document.startViewTransition; document.startViewTransition = undefined; })()`);
await fps('关 View Transition（退化淡入）', THEME, 1400);
await ev(`(() => { document.startViewTransition = window.__vt; })()`);

ws.close(); child.kill();
process.exit(0);
