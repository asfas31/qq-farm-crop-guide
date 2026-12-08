#!/usr/bin/env node
/**
 * 用 CDP 测量页面真实布局：检测横向溢出元素。
 * 用法：node tools/measure.mjs <url> [视口宽] [视口高]
 * 依赖：Node 18+（内置 WebSocket）、本机 Chrome（--remote-debugging-port）
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = process.argv[2] || 'http://127.0.0.1:8123/';
const W = Number(process.argv[3] || 430);
const H = Number(process.argv[4] || 932);
const PORT = 9333;

const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const exe = CHROME_CANDIDATES.find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome/Edge'); process.exit(2); }

const child = spawn(exe, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-measure`,
  `--window-size=${W},${H}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 还没起来 */ }
    await sleep(150);
  }
  throw new Error('CDP 未就绪');
}

const ws = new WebSocket(await getWs());
await new Promise(r => ws.addEventListener('open', r, { once: true }));

let seq = 0;
const pending = new Map();
ws.addEventListener('message', ev => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 720 });
await send('Page.navigate', { url: URL_ });
await sleep(2200);

const expr = `(() => {
  const vw = document.documentElement.clientWidth;
  const out = {
    viewport: vw,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    overflowing: [],
    toolbarBoxes: [],
  };
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 1 || r.left < -1) {
      const cs = getComputedStyle(el);
      // 记录滚动容器内部的关系，避免误报
      out.overflowing.push({
        tag: el.tagName.toLowerCase(),
        cls: el.className && String(el.className).slice(0, 60),
        left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width),
        overflowX: cs.overflowX,
        text: (el.textContent || '').trim().slice(0, 24),
        inScroller: !!el.closest('.table-wrap, .tabs'),
      });
    }
  }
  for (const el of document.querySelectorAll('.toolbar > *')) {
    const r = el.getBoundingClientRect();
    out.toolbarBoxes.push({ tag: el.tagName.toLowerCase(), cls: String(el.className||'').slice(0,30),
      left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width),
      whiteSpace: getComputedStyle(el).whiteSpace });
  }
  return out;
})()`;

const { result } = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
const r = result.value;
console.log('视口宽:', r.viewport, ' 文档 scrollWidth:', r.docScrollWidth, ' body scrollWidth:', r.bodyScrollWidth);
console.log(`\n溢出元素 ${r.overflowing.length} 个（inScroller=true 属正常横向滚动）:`);
for (const o of r.overflowing.slice(0, 25)) {
  console.log(`  ${o.inScroller ? '[滚动容器内]' : '[★真溢出]'} <${o.tag} class="${o.cls}"> left=${o.left} right=${o.right} w=${o.width} ox=${o.overflowX} 「${o.text}」`);
}
console.log('\n工具条子元素:');
for (const t of r.toolbarBoxes) {
  const flag = t.right > r.viewport + 1 ? '  ★越界' : '';
  console.log(`  <${t.tag} class="${t.cls}"> left=${t.left} right=${t.right} w=${t.w} ws=${t.whiteSpace}${flag}`);
}

// 可选截图：第 5 个参数给路径时，用同一套设备指标输出 PNG（比 --screenshot 更贴近真实视口）
const shot = process.argv[5];
if (shot) {
  const { writeFileSync } = await import('node:fs');
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(shot, Buffer.from(data, 'base64'));
  console.log('\n截图:', shot);
}

ws.close();
child.kill();
process.exit(0);
