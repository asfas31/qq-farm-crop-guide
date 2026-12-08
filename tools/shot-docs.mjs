#!/usr/bin/env node
/**
 * 生成仓库用的项目截图。
 * 用法：先 node tools/serve.mjs 8123，再 node tools/shot-docs.mjs
 * 输出到 docs/images/，供 README 引用。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'docs/images');
mkdirSync(OUT, { recursive: true });

const URL_ = process.argv[2] || 'http://127.0.0.1:8123/';
const PORT = 9395;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-docs`, '--window-size=1600,1000', 'about:blank'],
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
// 文档截图用 1440 宽 + 2x 缩放：清晰度足够，单张控制在 200KB 内
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await send('Page.navigate', { url: URL_ });
await sleep(1000);
// 清掉持久化状态，保证截图可复现
await ev(`try { localStorage.removeItem('crop-level'); localStorage.removeItem('crop-theme'); } catch {}`);
await send('Page.navigate', { url: URL_ });
await sleep(2600);

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(data, 'base64');
  writeFileSync(resolve(OUT, name), buf);
  console.log(`  ${name}  ${(buf.length / 1024).toFixed(0)} KB`);
}

/** 设等级并等待重绘 */
async function setLevel(lv) {
  await ev(`(() => {
    const n = document.querySelector('#my-level');
    n.value = '${lv}'; n.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(700);
}

console.log('生成截图：');

// 1. 排行榜 + 散点图（Lv149，与用户截图同状态）
await setLevel(149);
await shot('screenshot-rank.png');

// 2. 收益测算 + 全库基准
await ev(`document.querySelector('[data-tab="calc"]').click()`);
await sleep(800);
await shot('screenshot-calc.png');

// 3. 暗色主题的排行榜
await ev(`document.querySelector('[data-tab="rank"]').click()`);
await sleep(300);
await ev(`document.querySelector('#theme-btn').click()`);
await sleep(900);
await shot('screenshot-dark.png');

// 4. 对比页（先塞 4 个作物）
await ev(`document.querySelector('#theme-btn').click()`);
await sleep(600);
await ev(`(() => {
  const btns = [...document.querySelectorAll('#tbody [data-cmp]')].slice(0, 4);
  btns.forEach(b => b.click());
})()`);
await sleep(400);
await ev(`document.querySelector('[data-tab="compare"]').click()`);
await sleep(900);
await shot('screenshot-compare.png');

// 5. 移动端（另起一份设备指标）
await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 3, mobile: true });
await ev(`document.querySelector('[data-tab="rank"]').click()`);
await sleep(1000);
await ev(`window.scrollTo(0, 0)`);
await sleep(400);
await shot('screenshot-mobile.png');

console.log('\n输出目录:', OUT);
ws.close(); child.kill();
process.exit(0);
