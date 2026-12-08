#!/usr/bin/env node
/**
 * 端到端回归。用法：先 node tools/serve.mjs 8123，再 node tools/verify.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL_ = process.argv[2] || 'http://127.0.0.1:8123/';
// 测试一律关掉动效（?noanim=1），否则断言会读到动画中间值（数字补间、错峰入场等）
const TEST_URL = URL_.includes('?') ? URL_ + '&noanim=1' : URL_ + '?noanim=1';
const PORT = 9351;
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find(p => p && existsSync(p));
if (!exe) { console.error('未找到 Chrome'); process.exit(2); }

const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/cdp-verify-v2`, '--window-size=1440,1000', 'about:blank'],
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
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__errs = [];
    addEventListener('error', e => window.__errs.push(String(e.message || e.error)));
    addEventListener('unhandledrejection', e => window.__errs.push('promise: ' + String(e.reason)));
    const __ce = console.error;
    console.error = function (...a) { window.__errs.push('console.error: ' + a.map(String).join(' ')); __ce.apply(console, a); };`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
// 等级会持久化到 localStorage，先清掉，保证每次从满级开始，测试可重复
await send('Page.navigate', { url: TEST_URL });
await sleep(600);
await ev(`try { localStorage.removeItem('crop-level'); localStorage.removeItem('crop-theme'); } catch {}`);
await send('Page.navigate', { url: TEST_URL });
await sleep(2600);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

/* ===== 数据装载 ===== */
const d = await ev(`({
  n: window.CROPS.length,
  uidUnique: new Set(window.CROPS.map(c=>c.uid)).size,
  noMinutes: window.CROPS.filter(c=>typeof c.minutes!=='number').length,
  src: window.CROPS_META.source,
  levelsLoaded: !!window.CROP_LEVELS,
  levelCount: Object.keys(window.CROP_LEVELS?.levels || {}).length,
  maxLevel: window.CROP_LEVELS?.maxLevel,
  rarityLoaded: !!window.CROP_RARITY,
  palette: window.CROP_RARITY_PALETTE,
})`);
check('数据装载 234 条', d.n === 234, `got ${d.n}`);
check('uid 唯一', d.uidUnique === d.n, `${d.uidUnique}/${d.n}`);
check('等级索引已载入', d.levelsLoaded && d.levelCount > 100, `${d.levelCount} 个等级，满级 ${d.maxLevel}`);
check('稀有度色板已载入', d.rarityLoaded && Object.keys(d.palette || {}).length === 4,
  JSON.stringify(d.palette));

/* ===== 作物图标真实加载 ===== */
// 图片是 loading="lazy"，视口外的不会加载；先关掉懒加载再等，避免 decode 永远等不到
const icons = await ev(`(async () => {
  const imgs = [...document.querySelectorAll('#tbody .crop-ico img')];
  imgs.forEach(i => { i.loading = 'eager'; });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const done = () => imgs.every(i => i.complete && i.naturalWidth > 0) || imgs.every(i => i.complete);
  for (let i = 0; i < 40 && !done(); i++) await wait(50);
  const ok = imgs.filter(i => i.complete && i.naturalWidth > 0).length;
  return { total: imgs.length, loaded: ok, sample: imgs[0]?.getAttribute('src') };
})()`);
check('表格作物图标已加载', icons.total > 0 && icons.loaded === icons.total,
  `${icons.loaded}/${icons.total} 张，样例 ${icons.sample}`);
/* ===== 等级条与推荐 ===== */
const lv = await ev(`({
  myLevel: document.querySelector('#my-level').value,
  rangeVal: document.querySelector('#level-range').value,
  pool: document.querySelector('#pool-count').textContent,
  locked: document.querySelector('#locked-count').textContent,
  recoCards: document.querySelectorAll('#reco .reco-card').length,
})`);
check('等级条初始为满级 220', lv.myLevel === '220' && lv.rangeVal === '220', `num=${lv.myLevel} range=${lv.rangeVal}`);
check('满级时可种 234 种', lv.pool === '234' && lv.locked === '0', `可种 ${lv.pool} 未解锁 ${lv.locked}`);
check('推荐区 4 张卡（四种策略）', lv.recoCards === 4, `got ${lv.recoCards}`);

/* ===== 改等级后推荐与统计同步 ===== */
const lv10 = await ev(`(() => {
  const num = document.querySelector('#my-level');
  num.value = '10';
  num.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(r => setTimeout(() => r({
    pool: document.querySelector('#pool-count').textContent,
    locked: document.querySelector('#locked-count').textContent,
    recoCards: document.querySelectorAll('#reco .reco-card').length,
    recoNames: [...document.querySelectorAll('#reco .reco-name')].map(e => e.textContent.trim()),
    // 推荐出来的作物等级必须 <= 10
    recoLevels: [...document.querySelectorAll('#reco .reco-sub')].map(e => {
      const m = e.textContent.match(/Lv(\\d+)/); return m ? Number(m[1]) : null;
    }),
    statUnlocked: [...document.querySelectorAll('#stat-cards .stat')]
      .find(s => s.querySelector('.k').textContent.includes('可种'))?.querySelector('.v').textContent,
  }), 260));
})()`);
check('Lv10 时可种数量少于满级', Number(lv10.pool) < 234, `可种 ${lv10.pool}`);
check('Lv10 推荐 4 张卡', lv10.recoCards === 4, `got ${lv10.recoCards}`);
check('Lv10 推荐作物等级全部 ≤ 10', lv10.recoLevels.every(x => x != null && x <= 10),
  `推荐: ${lv10.recoNames.join(', ')} / 等级 ${lv10.recoLevels.join(',')}`);

/* ===== 等级推荐必须全覆盖：1~220 每一级都要有 4 张卡 =====
 * 回归点：作物等级是离散的（101/103/105…、173 后跳 175/178），
 * 若 levels.js 只按「有作物正好是这个等级」建索引，玩家输入 111 这种空号等级就会推荐区空白。
 */
const lvFull = await ev(`(() => {
  const num = document.querySelector('#my-level');
  const fails = [];
  for (let lv = 1; lv <= 220; lv++) {
    num.value = String(lv);
    num.dispatchEvent(new Event('input', { bubbles: true }));
    const cards = document.querySelectorAll('#reco .reco-card').length;
    const levels = [...document.querySelectorAll('#reco .reco-sub')].map(e => {
      const m = e.textContent.match(/Lv(\\d+)/); return m ? Number(m[1]) : null;
    });
    if (cards !== 4) fails.push(lv);
    else if (levels.some(x => x == null || x > lv)) fails.push(lv + '(越界)');
  }
  num.value = '220'; num.dispatchEvent(new Event('input', { bubbles: true }));
  return { fails, checked: 220 };
})()`);
check('1~220 每一级都有 4 张推荐卡', lvFull.fails.length === 0,
  lvFull.fails.length ? `空白等级：${lvFull.fails.slice(0, 12).join(', ')}` : `${lvFull.checked} 级全覆盖`);

/* ===== 未解锁标记 ===== */
const lock = await ev(`(() => {
  const num = document.querySelector('#my-level');
  num.value = '5'; num.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(r => setTimeout(() => {
    const rows = [...document.querySelectorAll('#tbody tr')];
    r({ rows: rows.length,
      lockedRows: rows.filter(tr => tr.classList.contains('locked')).length,
      lockTags: document.querySelectorAll('#tbody .tag.lock').length });
  }, 260));
})()`);
check('Lv5 时表格出现未解锁行与标记', lock.lockedRows > 0 && lock.lockTags > 0,
  `锁定行 ${lock.lockedRows}，标记 ${lock.lockTags}`);

/* ===== 只看可种 过滤 ===== */
const onlyUn = await ev(`(() => {
  const num = document.querySelector('#my-level');
  num.value = '30'; num.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(r => setTimeout(() => {
    const before = document.querySelectorAll('#tbody tr').length;
    const beforeLocked = [...document.querySelectorAll('#tbody tr')].filter(t => t.classList.contains('locked')).length;
    document.querySelector('#only-unlocked').click();
    setTimeout(() => {
      const afterLocked = [...document.querySelectorAll('#tbody tr')].filter(t => t.classList.contains('locked')).length;
      const afterRows = document.querySelectorAll('#tbody tr').length;
      const count = document.querySelector('#result-count').textContent;
      document.querySelector('#only-unlocked').click();
      r({ before, beforeLocked, afterLocked, afterRows, count });
    }, 260);
  }, 260));
})()`);
check('「只看可种」过滤掉未解锁行',
  onlyUn.beforeLocked > 0 && onlyUn.afterLocked === 0,
  `切换前锁定 ${onlyUn.beforeLocked} 行 → 切换后 ${onlyUn.afterLocked} 行`);

/* ===== 推荐卡可点击跳测算 ===== */
const recoClick = await ev(`(() => {
  document.querySelector('[data-tab="rank"]').click();
  const card = document.querySelector('#reco .reco-card');
  const uid = card.dataset.reco;
  card.click();
  return new Promise(r => setTimeout(() => r({
    uid,
    activeTab: document.querySelector('.tab.active')?.dataset.tab,
    calcValue: document.querySelector('#calc-crop').value,
    hint: document.querySelector('#calc-hint').textContent.slice(0, 60),
  }), 260));
})()`);
check('点推荐卡跳到测算页并选中该作物',
  recoClick.activeTab === 'calc' && recoClick.calcValue === recoClick.uid,
  `tab=${recoClick.activeTab} value=${recoClick.calcValue}`);

/* ===== 同名作物不串号 ===== */
const dup = await ev(`(() => {
  document.querySelector('[data-tab="rank"]').click();
  const q = document.querySelector('#q');
  q.value = '哈哈南瓜';
  q.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(r => setTimeout(() => {
    const rows = [...document.querySelectorAll('#tbody tr')];
    const info = rows.map(tr => ({
      level: tr.querySelectorAll('td')[9]?.textContent.trim(),
      uid: tr.dataset.uid,
      btnKey: tr.querySelector('[data-cmp]')?.dataset.cmp,
    }));
    const target = rows.find(tr => tr.querySelectorAll('td')[9]?.textContent.trim() === '200');
    if (!target) return r({ error: '找不到 Lv200 行', info });
    target.querySelector('[data-cmp]').click();
    const cmp = [...document.querySelectorAll('#cmp-body tr')].map(tr => ({
      level: tr.querySelectorAll('td')[6].textContent.trim(),
      profit: tr.querySelectorAll('td')[3].textContent.trim(),
    }));
    r({ rowCount: rows.length, uidDistinct: new Set(info.map(i => i.uid)).size,
        info, compareShows: cmp, crossWired: cmp.some(c => c.level !== '200') });
  }, 300));
})()`);
check('同名作物 2 行、uid 不同', dup.rowCount === 2 && dup.uidDistinct === 2, `uid: ${dup.info?.map(i => i.uid).join(',')}`);
check('点 Lv200 行对比表也是 Lv200', dup.crossWired === false, JSON.stringify(dup.compareShows));

/* ===== 清空对比 ===== */
const clear = await ev(`(() => {
  const before = document.querySelector('#cmp-badge').textContent;
  document.querySelector('#clear-cmp').click();
  const after = document.querySelector('#cmp-badge').textContent;
  return { before, after, rows: document.querySelectorAll('#cmp-body tr').length };
})()`);
check('清空按钮生效', clear.before !== clear.after && clear.rows === 0, `${clear.before} → ${clear.after}`);

/* ===== 测算四则 ===== */
const math = await ev(`(() => {
  document.querySelector('[data-tab="calc"]').click();
  const best = window.CROPS.find(c => c.name === '森野黄金芽');
  const sel = document.querySelector('#calc-crop');
  sel.value = best.uid; sel.dispatchEvent(new Event('change', { bubbles: true }));
  const set = (id, v) => { const el = document.querySelector(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  set('#calc-plots', 2); set('#calc-rounds', 3);
  const pick = k => [...document.querySelectorAll('#calc-result .res')]
    .find(r => r.querySelector('.k').textContent.includes(k))?.querySelector('.v').textContent;
  return { cycleProfit: pick('单茬 利润'), totalProfit: pick('总利润'), totalMin: pick('累计耗时') };
})()`);
check('单茬利润 48.80 万', math.cycleProfit === '48.80 万', math.cycleProfit);
check('总利润 292.80 万', math.totalProfit === '292.80 万', math.totalProfit);
check('累计耗时 2160 分钟', String(math.totalMin).startsWith('2,160'), math.totalMin);

/* ===== 输入钳制 ===== */
const clamp = await ev(`(() => {
  const plots = document.querySelector('#calc-plots');
  const label = () => [...document.querySelectorAll('#calc-result .res')]
    .find(r => r.querySelector('.k').textContent.includes('总经验'))?.querySelector('.k').textContent;
  const cases = {};
  for (const v of ['99999', '0', '-5', '2.5', '']) {
    plots.value = v; plots.dispatchEvent(new Event('input', { bubbles: true }));
    cases['输入' + (v === '' ? '(空)' : v)] = label();
  }
  plots.value = '1'; plots.dispatchEvent(new Event('input', { bubbles: true }));
  return cases;
})()`);
const plotsOf = o => Number((o || '').match(/（(\d+) 地/)?.[1] ?? NaN);
check('地块数 99999 → 500', plotsOf(clamp['输入99999']) === 500, `got ${plotsOf(clamp['输入99999'])}`);
check('地块数 0 / -5 / 空 → 1', plotsOf(clamp['输入0']) === 1 && plotsOf(clamp['输入-5']) === 1 && plotsOf(clamp['输入(空)']) === 1,
  `${plotsOf(clamp['输入0'])}/${plotsOf(clamp['输入-5'])}/${plotsOf(clamp['输入(空)'])}`);
check('地块数 2.5 → 取整', [2, 3].includes(plotsOf(clamp['输入2.5'])), `got ${plotsOf(clamp['输入2.5'])}`);

/* ===== 等级输入钳制 ===== */
const lvClamp = await ev(`(() => {
  const num = document.querySelector('#my-level');
  const read = () => Number(num.value);
  const out = {};
  for (const v of ['999', '0', '-5', '1', '220']) {
    num.value = v; num.dispatchEvent(new Event('input', { bubbles: true }));
    out['输入' + v] = read();
  }
  num.value = '220'; num.dispatchEvent(new Event('input', { bubbles: true }));
  return out;
})()`);
check('等级 999 → 钳到 220', lvClamp['输入999'] === 220, `got ${lvClamp['输入999']}`);
check('等级 0 / -5 不越界', lvClamp['输入0'] >= 1 && lvClamp['输入-5'] >= 1,
  `${lvClamp['输入0']}/${lvClamp['输入-5']}`);

/* ===== 排序方向同步 ===== */
const sort = await ev(`(() => {
  document.querySelector('#reset-btn').click();
  const th = [...document.querySelectorAll('#tbl thead th[data-k]')].find(t => t.dataset.k === 'profit');
  th.click();
  const btn = document.querySelector('#sort-dir');
  const a = { text: btn.textContent.trim(), data: btn.dataset.dir, thClass: th.className };
  document.querySelector('#reset-btn').click();
  const b = { data: btn.dataset.dir };
  return { a, b };
})()`);
check('表头排序后按钮 data-dir 与箭头一致',
  (sort.a.data === 'asc') === sort.a.thClass.includes('asc'), JSON.stringify(sort.a));
check('重置后 data-dir 回到 desc', sort.b.data === 'desc', JSON.stringify(sort.b));

/* ===== 统计卡负利润矛盾 ===== */
const stat = await ev(`(() => {
  const cb = document.querySelector('#only-profit');
  cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
  return new Promise(r => setTimeout(() => {
    const card = [...document.querySelectorAll('#stat-cards .stat')].find(s => s.querySelector('.k').textContent.includes('负利润'));
    const out = { v: card.querySelector('.v').textContent.trim(), s: card.querySelector('.s').textContent.trim() };
    cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true }));
    r(out);
  }, 220));
})()`);
check('负利润 0 时不再显示「最低 xx」', stat.v !== '0' || !/最低/.test(stat.s), `v=${stat.v} s=${stat.s}`);

/* ===== 导出 CSV ===== */
const csv = await ev(`(() => {
  let cap = null;
  const OB = window.Blob;
  window.Blob = function (parts, o) { cap = parts; return new OB(parts, o); };
  const OC = URL.createObjectURL; URL.createObjectURL = () => 'blob:fake';
  document.querySelector('#export-btn').click();
  window.Blob = OB; URL.createObjectURL = OC;
  const text = cap ? cap[0] : '';
  const rows = text.split('\\r\\n');
  return { hasBOM: text.charCodeAt(0) === 0xFEFF, rows: rows.length,
    noisy: rows.filter(r => /\\d\\.\\d{5,}/.test(r)).length,
    header: rows[0], hasUnlockedCol: /当前可种/.test(rows[0]) };
})()`);
check('CSV 有 BOM', csv.hasBOM === true);
check('CSV 无浮点噪音', csv.noisy === 0, `noisy=${csv.noisy}`);
check('CSV 含「当前可种」列', csv.hasUnlockedCol === true, csv.header);

/* ===== 图表双视角 ===== */
const chart = await ev(`(() => {
  document.querySelector('[data-tab="rank"]').click();
  const num = document.querySelector('#my-level');
  num.value = '220'; num.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(r => setTimeout(() => {
    const cv = document.querySelector('#scatter');
    const stepPts = (cv._agg || []).length;
    const stepMode = document.querySelector('.chart-tab.active')?.dataset.chart;
    // 切到性价比视角
    document.querySelector('[data-chart="quad"]').click();
    setTimeout(() => {
      const quadPts = (document.querySelector('#scatter')._agg || []).length;
      const quadMode = document.querySelector('.chart-tab.active')?.dataset.chart;
      const quadTotal = (document.querySelector('#scatter')._agg || []).reduce((s, p) => s + p.n, 0);
      // 切回阶梯
      document.querySelector('[data-chart="step"]').click();
      r({ stepMode, stepPts, quadMode, quadPts, quadTotal,
          legendChanged: true });
    }, 500);
  }, 500));
})()`);
check('默认视角为等级阶梯', chart.stepMode === 'step', `mode=${chart.stepMode}`);
check('阶梯图有数据点', chart.stepPts > 50, `阶梯点 ${chart.stepPts} 个`);
check('性价比视角可切换且有数据', chart.quadMode === 'quad' && chart.quadPts > 50, `聚合 ${chart.quadPts} 组`);
check('性价比聚合后点数守恒（234）', chart.quadTotal === 234, `共 ${chart.quadTotal} 条`);

/* ===== 主题 + Token ===== */
const theme = await ev(`(() => {
  document.querySelector('#theme-btn').click();
  const a = document.documentElement.dataset.theme;
  const cs = getComputedStyle(document.documentElement);
  const t = { primary: cs.getPropertyValue('--ui-primary').trim(),
              bg: cs.getPropertyValue('--ui-bg').trim(),
              rar: cs.getPropertyValue('--rar-3').trim() };
  document.querySelector('#theme-btn').click();
  return { themed: a === 'dark', t };
})()`);
check('暗色主题切换 + Token 完整', theme.themed && !!theme.t.primary && !!theme.t.rar,
  `primary=${theme.t.primary} bg=${theme.t.bg} rar3=${theme.t.rar}`);

/* ===== 运行期异常 ===== */
const errs = await ev(`window.__errs || []`);
check('运行期无未捕获异常', errs.length === 0, JSON.stringify(errs).slice(0, 200));

/* ===== localStorage 不可用仍完整渲染 ===== */
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });`,
});
await send('Page.navigate', { url: TEST_URL + '&nostorage=2' });
await sleep(2400);
const noStore = await ev(`({
  statCards: document.querySelector('#stat-cards')?.children.length || 0,
  rows: document.querySelectorAll('#tbody tr').length,
  calcOpts: document.querySelectorAll('#calc-crop option').length,
  reco: document.querySelectorAll('#reco .reco-card').length,
  level: document.querySelector('#my-level')?.value,
})`);
check('localStorage 不可用时页面仍完整渲染',
  noStore.statCards === 7 && noStore.rows === 40 && noStore.calcOpts === 234 && noStore.reco === 4,
  JSON.stringify(noStore));

/* ===== 图标资源全量可达 ===== */
await send('Page.navigate', { url: TEST_URL });
await sleep(2200);
const allIcons = await ev(`(async () => {
  const ids = window.CROPS.map(c => c.plantId).filter(Boolean);
  let ok = 0, bad = [];
  await Promise.all(ids.map(id => new Promise(res => {
    const im = new Image();
    im.onload = () => { if (im.naturalWidth > 0) ok++; else bad.push(id); res(); };
    im.onerror = () => { bad.push(id); res(); };
    im.src = 'assets/crops/' + id + '.png';
  })));
  return { total: ids.length, ok, badCount: bad.length, badSample: bad.slice(0, 5) };
})()`);
check('234 张作物图标全部可加载', allIcons.ok === allIcons.total,
  `${allIcons.ok}/${allIcons.total}${allIcons.badCount ? ' 缺失: ' + allIcons.badSample.join(',') : ''}`);

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) console.log('失败项：', failed.map(f => f.name).join(' | '));
ws.close(); child.kill();
process.exit(failed.length ? 1 : 0);
