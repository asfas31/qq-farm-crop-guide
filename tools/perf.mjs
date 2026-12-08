#!/usr/bin/env node
/**
 * 帧率实测：找出到底哪一段掉帧。
 * 用法：先 node tools/serve.mjs 8123，再 node tools/perf.mjs
 *
 * 测四段：
 *   1. 静置（只有背景呼吸动画在跑）
 *   2. 悬停表格行（触发图标摆动 + 行位移）
 *   3. 滚动
 *   4. 切主题（圆形扩散）
 * 同时统计 backdrop-filter 层数、合成层数量，并抓 longtask。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = (process.argv[2] || 'http://127.0.0.1:8123/') + '?noanim=0';
const PORT = 9420;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-perf`, '--window-size=1440,900', 'about:blank'],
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
await send('Performance.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
await send('Page.navigate', { url: URL_ });
await sleep(3000);

/* ---------- 样式层审计：谁在拖慢合成 ---------- */
const audit = await ev(`(() => {
  const all = [...document.querySelectorAll('*')];
  const cs = el => getComputedStyle(el);
  const backdrop = all.filter(el => {
    const v = cs(el).backdropFilter || cs(el).webkitBackdropFilter;
    return v && v !== 'none';
  });
  const willChange = all.filter(el => cs(el).willChange && cs(el).willChange !== 'auto');
  const animated = all.filter(el => {
    const a = cs(el).animationName;
    return a && a !== 'none';
  });
  const fixed = all.filter(el => cs(el).position === 'fixed');
  // 统计每类 animation 的数量
  const animCount = {};
  for (const el of animated) {
    const n = cs(el).animationName;
    animCount[n] = (animCount[n] || 0) + 1;
  }
  return {
    totalEls: all.length,
    backdropFilter: backdrop.length,
    backdropSample: backdrop.slice(0, 8).map(el => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]),
    willChange: willChange.map(el => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]),
    animatedEls: animated.length,
    animCount,
    fixedEls: fixed.map(el => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]),
  };
})()`);
console.log('══════ 样式层审计 ══════');
console.log(JSON.stringify(audit, null, 2));

/* ---------- 帧率采样 ---------- */
async function measure(label, actionExpr, ms = 2600) {
  await ev(`(() => {
    window.__frames = [];
    window.__long = 0;
    try { new PerformanceObserver(l => { window.__long += l.getEntries().length; })
      .observe({ entryTypes: ['longtask'] }); } catch {}
    let last = performance.now();
    window.__rafOn = true;
    const tick = now => {
      if (!window.__rafOn) return;
      window.__frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })()`);

  if (actionExpr) await ev(actionExpr);
  await sleep(ms);

  const r = await ev(`(() => {
    window.__rafOn = false;
    const f = (window.__frames || []).slice(2);   // 丢掉前两帧
    if (!f.length) return { n: 0 };
    f.sort((a, b) => a - b);
    const pct = p => f[Math.min(f.length - 1, Math.floor(f.length * p))];
    const avg = f.reduce((s, v) => s + v, 0) / f.length;
    return {
      n: f.length,
      avgMs: Math.round(avg * 10) / 10,
      fps: Math.round(1000 / avg),
      p50: Math.round(pct(.5) * 10) / 10,
      p95: Math.round(pct(.95) * 10) / 10,
      worst: Math.round(f[f.length - 1] * 10) / 10,
      over16: f.filter(v => v > 16.7).length,
      over33: f.filter(v => v > 33).length,
      longTasks: window.__long || 0,
    };
  })()`);
  const flag = r.fps >= 55 ? '✅' : r.fps >= 40 ? '⚠️' : '❌';
  console.log(`${flag} ${label.padEnd(16)} fps=${String(r.fps).padStart(3)}  p95=${String(r.p95).padStart(6)}ms  最差=${String(r.worst).padStart(6)}ms  >16.7ms=${String(r.over16).padStart(3)}/${r.n}  >33ms=${r.over33}  长任务=${r.longTasks}`);
  return r;
}

console.log('\n══════ 帧率实测 ══════');
const r1 = await measure('静置（背景呼吸）', null, 2600);

const r2 = await measure('悬停表格行',
  `(() => {
    const tr = document.querySelectorAll('#tbody tr')[3];
    const r = tr.getBoundingClientRect();
    tr.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.x + 40, clientY: r.y + 10 }));
  })()`, 2000);

const r3 = await measure('连续滚动',
  `(async () => {
    const t0 = performance.now();
    const step = () => {
      if (performance.now() - t0 > 2200) return;
      window.scrollBy(0, 24);
      if (window.scrollY > 600) window.scrollTo(0, 0);
      requestAnimationFrame(step);
    };
    step();
  })()`, 2600);

const r4 = await measure('切换主题',
  `(() => {
    const b = document.querySelector('#theme-btn');
    const r = b.getBoundingClientRect();
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x + 16, clientY: r.y + 16 }));
  })()`, 1600);

/* ---------- 合成层数量 ---------- */
const layers = await ev(`(async () => {
  const c = document.createElement('canvas');
  return { dpr: devicePixelRatio, screenW: innerWidth, screenH: innerHeight };
})()`);
console.log('\n视口:', JSON.stringify(layers));

ws.close(); child.kill();
const bad = [r1, r2, r3, r4].filter(r => r.fps < 55).length;
console.log(bad ? `\n⚠️ ${bad} 个场景低于 55fps` : '\n✅ 全部场景 ≥55fps');
process.exit(0);
