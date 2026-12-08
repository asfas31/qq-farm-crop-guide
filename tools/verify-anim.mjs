#!/usr/bin/env node
/**
 * 动效验收：动画开启状态下逐帧截图，确认动效真的在跑且不卡。
 * 用法：node tools/verify-anim.mjs [url]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const URL_ = process.argv[2] || 'http://127.0.0.1:8123/';
const OUT = 'D:/dsh-gzq/crop-leaderboard/shots';
mkdirSync(OUT, { recursive: true });
const PORT = 9410;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-anim`, '--window-size=1440,1000', 'about:blank'],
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
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
// 无头 Chrome 默认 prefers-reduced-motion: reduce，这里显式设为 no-preference，否则动效会被自动关闭
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
await send('Page.navigate', { url: URL_ });
await sleep(600);
await ev(`try { localStorage.removeItem('crop-level'); localStorage.removeItem('crop-theme'); localStorage.removeItem('crop-noanim'); } catch {}`);

// 监听动画事件，确认 CSS 动画真的跑了
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__anims = [];
    addEventListener('animationstart', e => window.__anims.push(e.animationName), true);
    window.__longTasks = 0;
    try { new PerformanceObserver(l => { window.__longTasks += l.getEntries().length; })
      .observe({ entryTypes: ['longtask'] }); } catch {}`,
});
await send('Page.navigate', { url: URL_ + '?noanim=0' });
await sleep(2600);

const anims = await ev(`({
  noanim: document.documentElement.hasAttribute('data-noanim'),
  seen: (window.__anims || []).slice(0, 20),
  seenCount: (window.__anims || []).length,
  longTasks: window.__longTasks || 0,
})`);
console.log('动画开关:', anims.noanim ? '已关闭' : '开启');
console.log('捕获到的 CSS 动画:', anims.seenCount, '次 →', [...new Set(anims.seen)].join(', '));
console.log('长任务（>50ms）:', anims.longTasks, '个');

// 数字补间验：改等级后立刻读，值应处于中间态
const tween = await ev(`(() => {
  const n = document.querySelector('#my-level');
  const cur = document.querySelector('#stat-cards .stat .v');
  n.value = '40'; n.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(r => {
    requestAnimationFrame(() => {
      const mid = cur ? cur.textContent : null;
      setTimeout(() => r({ mid, finalText: document.querySelector('#stat-cards .stat .v')?.textContent }), 800);
    });
  });
})()`);
console.log('数字补间：中间值', tween.mid, '→ 终值', tween.finalText);

// 圆扩散主题切换
const vt = await ev(`(() => {
  const btn = document.querySelector('#theme-btn');
  const before = document.documentElement.dataset.theme;
  const r = btn.getBoundingClientRect();
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x + 16, clientY: r.y + 16 }));
  return new Promise(res => setTimeout(() => res({
    before, after: document.documentElement.dataset.theme,
    supportsVT: typeof document.startViewTransition === 'function',
  }), 900));
})()`);
console.log('主题切换:', vt.before, '→', vt.after, '| View Transition 支持:', vt.supportsVT);

// 恢复亮色并截图
await ev(`(() => { if (document.documentElement.dataset.theme === 'dark') document.querySelector('#theme-btn').click(); })()`);
await sleep(700);
const { data } = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(`${OUT}/anim-light.png`, Buffer.from(data, 'base64'));
console.log('\n截图: shots/anim-light.png');

/* ===== 帧率回归 =====
 * 曾经的问题：12 个 backdrop-filter 层 + 会动的背景 → 全场景 11~16fps。
 * 这里守住三条底线，避免优化被后续改动悄悄吃掉。
 */
console.log('\n══════ 帧率回归 ══════');
const bf = await ev(`(() => {
  const all = [...document.querySelectorAll('*')];
  return all.filter(el => {
    const v = getComputedStyle(el).backdropFilter;
    return v && v !== 'none';
  }).length;
})()`);
const fpsOf = async (label, action, ms = 1500) => {
  await ev(`(() => { window.__pf = []; let l = performance.now(); window.__pon = true;
    const t = n => { if (!window.__pon) return; window.__pf.push(n - l); l = n; requestAnimationFrame(t); };
    requestAnimationFrame(t); })()`);
  if (action) await ev(action);
  await sleep(ms);
  const r = await ev(`(() => { window.__pon = false;
    const f = (window.__pf||[]).slice(2).sort((a,b)=>a-b);
    if (!f.length) return { fps: 0 };
    const avg = f.reduce((s,v)=>s+v,0)/f.length;
    return { fps: Math.round(1000/avg), p95: Math.round(f[Math.floor(f.length*.95)]) }; })()`);
  console.log(`  ${label.padEnd(10)} fps=${String(r.fps).padStart(3)}  p95=${r.p95}ms`);
  return r;
};
const pIdle = await fpsOf('静置');
const pScroll = await fpsOf('滚动', `(async () => { const t0 = performance.now();
  const s = () => { if (performance.now() - t0 > 1400) return;
    window.scrollBy(0, 26); if (window.scrollY > 700) window.scrollTo(0, 0);
    requestAnimationFrame(s); }; s(); })()`, 1700);

// 无 GPU 的无头环境也能到 55fps 才算合格
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
check('实际毛玻璃层 ≤ 2 个', bf <= 2, `实际 ${bf} 个`);
check('静置 ≥ 55fps', pIdle.fps >= 55, `${pIdle.fps}fps / p95 ${pIdle.p95}ms`);
check('滚动 ≥ 55fps', pScroll.fps >= 55, `${pScroll.fps}fps / p95 ${pScroll.p95}ms`);

const animOk = !anims.noanim && anims.seenCount > 0 && vt.after !== vt.before && tween.finalText === '234';
const fpsOk = results.every(r => r.ok);
const ok = animOk && fpsOk;

console.log('');
if (animOk) console.log('✅ 动效正常：CSS 动画在跑、主题切换生效、数字补间收尾正确');
else console.log('⚠️ 动效有项未达预期');
if (!fpsOk) console.log('⚠️ 帧率未达标：' + results.filter(r => !r.ok).map(r => r.name).join(' | '));
else console.log('✅ 帧率达标');

ws.close(); child.kill();
process.exit(ok ? 0 : 1);
