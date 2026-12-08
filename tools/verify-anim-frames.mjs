#!/usr/bin/env node
/**
 * 抓动效中间帧，确认视觉过程自然（不是一下就跳到位）。
 * 用法：node tools/verify-anim-frames.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const URL_ = 'http://127.0.0.1:8123/';
const OUT = 'D:/dsh-gzq/crop-leaderboard/shots';
mkdirSync(OUT, { recursive: true });
const PORT = 9411;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-animf`, '--window-size=1440,900', 'about:blank'],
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
const shot = async name => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}/${name}`, Buffer.from(data, 'base64'));
  console.log('  ', name);
};

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

// 用动画减速 8 倍来看清过程（CDP 的 animation playback rate）
console.log('抓入场中间帧：');
await send('Page.navigate', { url: URL_ + '?noanim=0' });
await sleep(300);
await send('Animation.enable').catch(() => {});
await send('Animation.setPlaybackRate', { playbackRate: 0.12 }).catch(() => {});
await sleep(1500);
await shot('frame-enter.png');

// 恢复速度，截主题扩散中间帧
await send('Animation.setPlaybackRate', { playbackRate: 1 }).catch(() => {});
await sleep(500);
console.log('抓主题扩散中间帧：');
await send('Runtime.evaluate', {
  expression: `(() => {
    const btn = document.querySelector('#theme-btn');
    const r = btn.getBoundingClientRect();
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.x + 16, clientY: r.y + 16 }));
  })()`,
});
await sleep(180);
await shot('frame-theme-mid.png');
await sleep(900);
await shot('frame-theme-end.png');

ws.close(); child.kill();
process.exit(0);
