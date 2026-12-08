#!/usr/bin/env node
/**
 * 静态缺陷扫描 v2：规则对准当前实现，不再误报。
 * 用法：node tools/audit.mjs
 * 退出码 0 = 无 P0/P1；1 = 有。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
const js = readFileSync(resolve(ROOT, 'assets/app.js'), 'utf8');
const css = readFileSync(resolve(ROOT, 'assets/style.css'), 'utf8');
const dataSrc = readFileSync(resolve(ROOT, 'assets/data.js'), 'utf8');

const findings = [];
const add = (level, id, title, detail) => findings.push({ level, id, title, detail });

/* ---------- 1. 按钮事件绑定对账 ---------- */
const htmlIds = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
const bound = new Set([...js.matchAll(/\$\('#([\w-]+)'\)\.addEventListener/g)].map(m => m[1]));
const buttonIds = ['clear-cmp', 'export-btn', 'reset-btn', 'prev-page', 'next-page', 'theme-btn'];
for (const id of buttonIds) {
  if (htmlIds.includes(id) && !bound.has(id)) {
    add('P0', 'DEAD-BUTTON', `#${id} 未绑定事件`, '点击无反应。');
  }
}
// 全局委托也算绑定
if (htmlIds.includes('cmp-body') && /'#cmp-body \[data-rm\]'/.test(js)) { /* 已用委托 */ }
else if (htmlIds.includes('cmp-body') && /data-rm/.test(html + js) && !/closest\('#cmp-body/.test(js)) {
  add('P0', 'DEAD-RM', '对比页移除按钮无事件', 'data-rm 存在但无监听。');
}

/* ---------- 2. 主键唯一性（核心：同名作物必须靠 uid 区分） ---------- */
const m = dataSrc.match(/window\.CROPS = (\[[\s\S]*?\]);/);
const crops = m ? JSON.parse(m[1]) : [];
const uids = crops.map(c => c.uid);
const dupUid = uids.filter((v, i) => uids.indexOf(v) !== i);
if (dupUid.length) {
  add('P0', 'DUP-UID', `uid 重复 ${dupUid.length} 个：${[...new Set(dupUid)].slice(0, 5).join(', ')}`, '主键必须唯一。');
}
if (uids.some(u => u == null)) {
  add('P0', 'NO-UID', '存在 uid 为空的记录', '前端按 uid 索引会互相覆盖。');
}

// 同名多条时，必须确认索引用的是 uid 而非 name
const nameCount = new Map();
for (const c of crops) nameCount.set(c.name, (nameCount.get(c.name) || 0) + 1);
const dups = [...nameCount.entries()].filter(([, n]) => n > 1);
if (dups.length && /new Map\(DATA\.map\(c => \[c\.name/.test(js)) {
  add('P0', 'NAME-INDEX', `有 ${dups.length} 组同名作物，但仍用 name 建索引`,
    `${dups.map(([n, k]) => n + '×' + k).join('、')} 会互相覆盖，应改用 uid。`);
} else if (dups.length) {
  // 同名是游戏真实设计（不同等级的同名种子），提示而不是报错
  add('P2', 'DUP-NAME-OK', `同名作物 ${dups.length} 组：${dups.map(([n, k]) => n + '×' + k).join('、')}`,
    '游戏配置里确实存在不同等级的同名种子，已用 uid 区分，属正常数据。');
}

/* ---------- 3. 数字输入钳制 ---------- */
const numInputs = [...html.matchAll(/<input type="number" id="([\w-]+)"/g)].map(m => m[1]);
// 允许先取引用再监听：const num = $('#x') 之后 num.addEventListener
const refOf = id => {
  const m = js.match(new RegExp(`const\\s+(\\w+)\\s*=\\s*\\$\\('#${id}'\\)`));
  return m ? m[1] : null;
};
for (const id of numInputs) {
  const ref = refOf(id);
  const listens = new RegExp(`\\$\\('#${id}'\\)\\.addEventListener`).test(js)
    || (ref && new RegExp(`\\b${ref}\\.addEventListener`).test(js));
  const clamps = /Math\.(max|min)\(/.test(js) && /MIN_LV|MIN\b/.test(js);
  const hasIntIn = /function intIn/.test(js) && new RegExp(`intIn\\(\\$\\('#${id}'`).test(js);
  if (!((listens && clamps) || hasIntIn)) {
    add('P1', 'NO-CLAMP', `#${id} 未钳制上下限`, '手输 0 / 负数 / 超大值 / 小数会算出异常结果。');
  }
}

/* ---------- 4. localStorage 安全 ---------- */
const rawLS = /(?<![\w.])localStorage\.(get|set)Item/.test(js.replace(/try\s*\{[^}]*localStorage[^}]*\}/g, ''));
if (rawLS) add('P1', 'STORAGE', 'localStorage 裸调未包 try/catch', 'file:// 或隐私模式会抛异常，boot 中断导致只渲染一半。');

/* ---------- 5. alert ---------- */
if (/\balert\(/.test(js)) add('P2', 'ALERT', '使用 alert()', '阻塞主线程，改用页内 toast。');

/* ---------- 6. CSV 公式注入 ---------- */
const hasCsvGuard = /function csvCell|\[\s*=\+@\]/.test(js) || /\^\[=\+@\]/.test(js);
if (/exportCsv/.test(js) && !hasCsvGuard) {
  add('P2', 'CSV-INJECT', '导出 CSV 未处理公式注入', '以 = + - @ 开头的单元格会被 Excel 当公式。');
}

/* ---------- 7. 浮点噪音 ---------- */
if (!/round2\s*=/.test(js)) {
  add('P2', 'FLOAT', '无取整函数，浮点噪音会进展示/导出', '利润×时长可能出现 236695.91999999998。');
}

/* ---------- 8. 排序方向双状态源 ---------- */
const setDirFn = /function setSortDir/.test(js);
const dirAssigns = (js.match(/state\.sortDir\s*=/g) || []).length;
if (!setDirFn && dirAssigns > 1) {
  add('P1', 'SORT-DIR', `state.sortDir 有 ${dirAssigns} 处直接赋值，未统一走 setSortDir`,
    '按钮 data-dir 会与实际方向脱节。');
}

/* ---------- 9. 死代码 ---------- */
for (const name of ['avail', 'fmt0', 'nf0']) {
  const decl = new RegExp(`\\b${name}\\s*=`).test(js);
  const uses = (js.match(new RegExp(`\\b${name}\\(`, 'g')) || []).length;
  if (decl && uses === 0) add('P2', 'UNUSED', `${name}() 定义未使用`, '死代码。');
}

/* ---------- 10. CSS 死类 ---------- */
const cssClasses = [...new Set([...css.matchAll(/\.([a-z][\w-]*)(?=[\s,:{.[])/g)].map(m => m[1]))];
const deadCss = cssClasses.filter(c => !(html + js).includes(c));
if (deadCss.length) add('P2', 'DEAD-CSS', `CSS 未使用类：${deadCss.join(', ')}`, '');

/* ---------- 11. Token 层硬编码色 ---------- */
const tokenBlock = css.slice(css.indexOf(':root{'), css.indexOf('*,*::before'));
const outsideTokens = css.slice(css.indexOf('*,*::before'));
const hardcodedOutside = [...outsideTokens.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0]);
if (hardcodedOutside.length > 20) {
  add('P2', 'HARDCODED-COLOR', `Token 区块外硬编码色值 ${hardcodedOutside.length} 处`,
    '组件层应只用 var()，否则换肤不彻底。');
}
const jsColors = [...js.matchAll(/['"](#[0-9a-fA-F]{3,8})['"]/g)].map(m => m[1]);
// 稀有度色板是游戏原始数据（ItemInfo.rarity_color）的兜底常量，属数据不属主题色，豁免
const THEME_SAFE = new Set(['#D2C5AC', '#A8C1F4', '#B09DED', '#D1A21E']);
const themeColors = jsColors.filter(v => !THEME_SAFE.has(v.toUpperCase()));
if (themeColors.length) {
  add('P1', 'JS-COLOR', `JS 硬编码主题色 ${themeColors.length} 处：${[...new Set(themeColors)].join(' ')}`, '切暗色不跟随。');
}

/* ---------- 12. 无障碍 ---------- */
if (!/<html lang=/.test(html)) add('P1', 'A11Y-LANG', 'html 缺 lang', '');
const tabs = (html.match(/role="tab"/g) || []).length;
const panels = (html.match(/role="tabpanel"/g) || []).length;
const ariaSel = (html.match(/aria-selected/g) || []).length;
if (tabs && (panels < tabs || !ariaSel)) {
  add('P2', 'A11Y-TAB', `${tabs} 个 role=tab，tabpanel ${panels} 个，aria-selected ${ariaSel} 处`,
    '读屏器无法得知当前页签。');
}

/* ---------- 输出 ---------- */
const order = { P0: 0, P1: 1, P2: 2 };
findings.sort((a, b) => order[a.level] - order[b.level] || a.id.localeCompare(b.id));
const icons = { P0: '🔴', P1: '🟠', P2: '🟡' };
if (!findings.length) console.log('未发现问题');
for (const f of findings) {
  console.log(`${icons[f.level]} [${f.level}] ${f.id} — ${f.title}`);
  if (f.detail) console.log(`      ${f.detail}`);
}
const p0 = findings.filter(f => f.level === 'P0').length;
const p1 = findings.filter(f => f.level === 'P1').length;
const p2 = findings.filter(f => f.level === 'P2').length;
console.log(`\n合计 ${findings.length} 项：P0 ${p0} · P1 ${p1} · P2 ${p2}`);
process.exit(p0 + p1 ? 1 : 0);
