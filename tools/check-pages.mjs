#!/usr/bin/env node
/**
 * 验证 GitHub Pages 部署是否生效。
 * 用法：node tools/check-pages.mjs [pagesUrl]
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const PAGES_URL = process.argv[2] || 'https://asfas31.github.io/qq-farm-crop-guide/';
const PORT = 9400;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-pages`, '--window-size=1440,1000', 'about:blank'],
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

await send('Page.enable');
await send('Runtime.enable');
// 收集资源加载失败
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__errs = []; window.__failed = [];
    addEventListener('error', e => {
      const t = e.target;
      if (t && (t.tagName === 'IMG' || t.tagName === 'SCRIPT' || t.tagName === 'LINK'))
        window.__failed.push(t.tagName + ': ' + (t.src || t.href));
      else window.__errs.push(String(e.message || e.error));
    }, true);
    addEventListener('unhandledrejection', e => window.__errs.push('promise: ' + String(e.reason)));`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

const ev = async expr => {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || 'JS 异常');
  return result.value;
};

console.log('打开:', PAGES_URL);
await send('Page.navigate', { url: PAGES_URL });
await sleep(5000);

const state = await ev(`({
  url: location.href,
  title: document.title,
  cropsLoaded: Array.isArray(window.CROPS) ? window.CROPS.length : '未加载',
  levels: window.CROP_LEVELS ? Object.keys(window.CROP_LEVELS.levels).length : '未加载',
  tableRows: document.querySelectorAll('#tbody tr').length,
  statCards: document.querySelectorAll('#stat-cards .stat').length,
  recoCards: document.querySelectorAll('#reco .reco-card').length,
  calcOptions: document.querySelectorAll('#calc-crop option').length,
  scatterGroups: (document.querySelector('#scatter')?._agg || []).length,
  accent: getComputedStyle(document.documentElement).getPropertyValue('--ui-primary').trim(),
  errs: window.__errs || [],
  failed: (window.__failed || []).slice(0, 10),
})`);
console.log(JSON.stringify(state, null, 2));

const is404 = /Site not found/i.test(state.title);
const ok = !is404 && state.cropsLoaded === 234 && state.tableRows === 40 && state.recoCards === 4;

if (is404) {
  console.log('\n❌ Pages 仍未生效（Site not found）。可能还在构建中，或分支/目录选错。');
} else if (!ok) {
  console.log('\n⚠️ 页面打开但渲染不完整，检查上面 errs / failed。');
} else {
  console.log('\n✅ Pages 生效，页面完整可用。');
  // 顺手截一张图存证
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync('D:/dsh-gzq/crop-leaderboard/shots', { recursive: true });
  writeFileSync('D:/dsh-gzq/crop-leaderboard/shots/pages-live.png', Buffer.from(data, 'base64'));
  console.log('   截图: shots/pages-live.png');
}

ws.close(); child.kill();
process.exit(ok ? 0 : 1);
