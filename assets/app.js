/* 作物收益排行 —— 纯前端，无依赖，file:// 直接打开可用
 *
 * 数据来源：asfas31/qq-farm-bot 的 core/src/gameConfig/{Plant,ItemInfo}.json
 * 公式来源：core/src/services/analytics.ts:getPlantRankings（tools/build-data-official.mjs 逐行复刻）
 * 推荐依据：core/src/services/farm/planting.ts 的策略枚举与 requiredLevel <= stateLevel 判定
 * 唯一键：uid（游戏内 plant.id）。同名作物真实存在（「哈哈南瓜」Lv31 与 Lv200 是两种种子），
 *         所有按主键的索引 / 对比 / 测算一律用 uid，绝不按 name。
 */
(() => {
  'use strict';

  const RAW = Array.isArray(window.CROPS) ? window.CROPS : [];
  const META = window.CROPS_META || {};
  const LEVELS = window.CROP_LEVELS || { levels: {}, minLevel: 1, maxLevel: 220 };
  const RARITY_PALETTE = window.CROP_RARITY_PALETTE || { 1: '#D2C5AC', 2: '#A8C1F4', 3: '#B09DED', 4: '#D1A21E' };
  const RARITY_OF = window.CROP_RARITY || {};

  const MIN_LV = LEVELS.minLevel || 1;
  const MAX_LV = LEVELS.maxLevel || 220;

  /* ---------- 派生字段 ---------- */
  const DATA = RAW.map((c, i) => {
    const hours = c.minutes != null ? c.minutes / 60 : null;
    const plantId = c.plantId ?? (String(c.uid || '').replace(/^p/, '') || null);
    return {
      ...c,
      uid: c.uid || `r${c.rank ?? i}`,
      plantId,
      hours,
      // 稀有度：1 普通 / 2 优良 / 3 稀有 / 4 传说
      rarity: RARITY_OF[plantId] ?? null,
      // 单次利润 = 每小时利润 × 成熟小时数
      cycleProfit: c.profit != null && hours != null ? c.profit * hours : null,
      cycleFProfit: c.fprofit != null && hours != null ? c.fprofit * hours : null,
      // 利润/经验比：每点经验能换多少钱，衡量纯刷钱效率
      eff: c.exp != null && c.exp > 0 && c.profit != null ? c.profit / c.exp : null,
      // 森野系 / 活动系作物（源表里混在普通作物中的高收益特例）
      special: /^森野/.test(c.name) || /红包|金币果|经验蘑菇/.test(c.name),
    };
  });

  /* 按 uid 建索引：同名作物各自独立，不会互相覆盖 */
  const BY_UID = new Map(DATA.map(c => [c.uid, c]));

  /* ---------- 工具函数 ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const nf1 = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf2 = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt = v => (v == null || !Number.isFinite(v) ? '—' : nf2.format(v));
  const fmtShort = v => {
    if (v == null || !Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + ' 亿';
    if (a >= 1e4) return (v / 1e4).toFixed(2) + ' 万';
    return nf1.format(v);
  };
  /* 数值取整到分：避免 236695.91999999998 这类浮点噪音落进展示与导出 */
  const round2 = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
  const esc = s => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  /* localStorage 安全包装：file:// 或隐私模式下会抛 SecurityError，
     裸调会让 boot() 中断、整页只渲染一半 */
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 无持久化不影响使用 */ } },
  };

  /* 作物图标：按 plant.id 取，缺失时退化为首字方块 */
  function iconHtml(c, cls = 'crop-ico', size) {
    const rar = c.rarity ? `--rar:var(--rar-${c.rarity})` : '';
    const style = [rar, size ? `width:${size}px;height:${size}px` : ''].filter(Boolean).join(';');
    const attr = style ? ` style="${style}"` : '';
    if (c.plantId) {
      return `<span class="${cls}"${attr}><img src="assets/crops/${esc(c.plantId)}.png" alt="" loading="lazy" decoding="async"></span>`;
    }
    return `<span class="${cls} no-img"${attr}>${esc(String(c.name).slice(0, 1))}</span>`;
  }

  const RARITY_NAME = { 1: '普通', 2: '优良', 3: '稀有', 4: '传说' };

  /* ---------- 全局状态 ---------- */
  const state = {
    q: '',
    sortKey: 'profit',
    sortDir: 'desc',
    level: 'all',
    dur: 'all',
    onlyProfit: false,
    onlySpecial: false,
    onlyUnlocked: false,
    page: 1,
    pageSize: 40,
    compare: [],   // 存 uid
    myLevel: MAX_LV,
  };

  /** 该作物在当前等级下是否可种 */
  const unlocked = c => c.level == null || c.level <= state.myLevel;

  /* ---------- 动效开关 ----------
   * 优先级：URL ?noanim=1 > localStorage > 系统 prefers-reduced-motion
   * 自动化测试走 ?noanim=1，避免断言读到动画中间值
   */
  const ANIM_OFF = (() => {
    try {
      const q = new URLSearchParams(location.search);
      if (q.has('noanim')) return q.get('noanim') !== '0';
    } catch { /* location.search 不可用时忽略 */ }
    if (store.get('crop-noanim') === '1') return true;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  })();
  if (ANIM_OFF) document.documentElement.dataset.noanim = '';
  const canAnimate = () => !document.documentElement.hasAttribute('data-noanim');

  /* 数字滚动：从旧值补间到新值，仅用于统计卡等少量元素 */
  const tweens = new WeakMap();
  function animateNumber(el, to, format) {
    if (el == null) return;
    const raw = String(to);
    // 非纯数字（含「万」「/」「—」等）直接写入，不做补间
    if (!/^-?\d+(\.\d+)?$/.test(raw) || !canAnimate()) {
      el.textContent = to;
      return;
    }
    const target = Number(raw);
    const from = Number(el.dataset.numVal ?? target);
    el.dataset.numVal = String(target);
    if (from === target) { el.textContent = format(target); return; }

    cancelAnimationFrame(tweens.get(el));
    const dur = 620;
    const t0 = performance.now();
    const step = now => {
      const p = Math.min(1, (now - t0) / dur);
      // easeOutCubic
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = format(from + (target - from) * e);
      if (p < 1) tweens.set(el, requestAnimationFrame(step));
    };
    tweens.set(el, requestAnimationFrame(step));
  }

  /** 给元素挂错峰延迟变量，配合 CSS 的 --i */
  function stagger(nodes, step = 55, cap = 12) {
    nodes.forEach((n, i) => {
      if (i < cap) n.style.setProperty('--i', String(i));
    });
  }


  /* ---------- 运行时帧率自适应 ----------
   * 首屏稳定后采样 120 帧，若持续 <45fps 或 5% 的帧 >50ms，
   * 就给 <html> 挂 data-perf="low"，CSS 会关掉背景呼吸、hover 位移、
   * 图标摆动等装饰性动效，保住流畅度。
   * 只测一次，不做持续监听（避免自己变成性能负担）。
   */
  function initPerfWatch() {
    if (!canAnimate()) return;
    const frames = [];
    let last = performance.now();
    let raf = 0;
    let stopped = false;
    const sample = now => {
      if (stopped) return;
      frames.push(now - last);
      last = now;
      if (frames.length < 120) { raf = requestAnimationFrame(sample); return; }
      const f = frames.slice(20).sort((a, b) => a - b);   // 丢掉启动抖动
      const avg = f.reduce((s, v) => s + v, 0) / f.length;
      const fps = 1000 / avg;
      const p95 = f[Math.floor(f.length * 0.95)];
      if (fps < 45 || p95 > 50) document.documentElement.dataset.perf = 'low';
    };
    raf = requestAnimationFrame(sample);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { stopped = true; if (raf) cancelAnimationFrame(raf); }
    }, { once: true });
  }


  function toast(msg) {
    let el = $('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('on'), 2000);
  }

  /* ================= 等级条与推荐 ================= */
  function initLevel() {
    const num = $('#my-level');
    const range = $('#level-range');
    num.min = range.min = MIN_LV;
    num.max = range.max = MAX_LV;

    // 上次用的等级存起来，下次打开直接续上
    const saved = Number(store.get('crop-level'));
    state.myLevel = Number.isFinite(saved) && saved >= MIN_LV && saved <= MAX_LV ? Math.round(saved) : MAX_LV;
    num.value = range.value = state.myLevel;

    const apply = lv => {
      state.myLevel = Math.max(MIN_LV, Math.min(MAX_LV, Math.round(lv) || MIN_LV));
      if (num.value !== String(state.myLevel)) num.value = state.myLevel;
      if (range.value !== String(state.myLevel)) range.value = state.myLevel;
      store.set('crop-level', state.myLevel);
      state.page = 1;
      renderLevelMeta();
      renderReco();
      renderTable();
      drawScatter();
    };
    levelApply = apply;

    // 数字框：输入即生效。越界值不直接丢弃，而是钳到边界再写回输入框，
    // 否则用户看到框里仍是 999，界面状态与内部状态不一致
    const commit = () => {
      const raw = Number(num.value);
      if (!Number.isFinite(raw) || num.value === '') return;   // 空串/中间态不强制改写
      const clamped = Math.max(MIN_LV, Math.min(MAX_LV, Math.round(raw)));
      if (clamped !== raw) num.value = clamped;                 // 越界或小数即写回
      apply(clamped);
    };
    num.addEventListener('input', commit);
    num.addEventListener('change', commit);
    num.addEventListener('blur', () => {
      num.value = state.myLevel;
    });
    range.addEventListener('input', () => apply(Number(range.value)));

    $('#level-max').addEventListener('click', () => apply(MAX_LV));

    $('#only-unlocked').addEventListener('click', e => {
      state.onlyUnlocked = !state.onlyUnlocked;
      const btn = e.currentTarget;
      btn.setAttribute('aria-pressed', state.onlyUnlocked ? 'true' : 'false');
      btn.classList.toggle('chip', true);
      btn.classList.toggle('ghost', !state.onlyUnlocked);
      btn.textContent = state.onlyUnlocked ? '只看可种 ✓' : '只看可种';
      state.page = 1;
      renderTable();
      drawScatter();
    });

    renderLevelMeta();
    renderReco();
  }
  let levelApply = null;

  function renderLevelMeta() {
    const total = DATA.length;
    const pool = DATA.filter(unlocked).length;
    const poolEl = $('#pool-count');
    const prev = poolEl.textContent;
    poolEl.textContent = pool;
    $('#locked-count').textContent = total - pool;
    // 可种数量变化时闪一下，给「升级了，能种更多」这个动作一点反馈
    if (prev !== String(pool) && canAnimate()) {
      const b = poolEl;
      b.classList.remove('flash');
      void b.offsetWidth;          // 强制回流，让动画能重播
      b.classList.add('flash');
    }
  }

  /* 四种推荐策略，对齐官方 planting.ts 的枚举值 */
  const STRATEGIES = [
    { key: 'max_exp', field: 'exp', label: '最大经验/时', metric: '经验/时', metricKey: 'exp', color: 'var(--ui-primary)', official: true },
    { key: 'max_fert_exp', field: 'fexp', label: '普肥经验/时', metric: '普肥经验/时', metricKey: 'fexp', color: 'var(--ui-teal)' },
    { key: 'max_profit', field: 'profit', label: '最大净利润/时', metric: '利润/时', metricKey: 'profit', color: 'var(--ui-gold)' },
    { key: 'max_fert_profit', field: 'fprofit', label: '普肥净利润/时', metric: '普肥利润/时', metricKey: 'fprofit', color: 'var(--ui-violet)' },
  ];

  /**
   * 取当前等级下的四种策略推荐。
   * levels.js 已为 1~满级每一档预生成，正常命中 dict；
   * 万一索引缺档（换数据源/旧缓存），这里按「≤ 当前等级」现算兜底，
   * 保证任何等级输入都不会出现空白推荐区。
   */
  function recoFor(level) {
    const hit = LEVELS.levels[level];
    if (hit && hit.max_exp) return hit;

    const pool = DATA.filter(c => c.level != null && c.level <= level);
    if (!pool.length) return null;
    const best = key => pool.slice().sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity))[0];
    const brief = c => ({
      uid: c.uid, rank: c.rank, exp: c.exp, profit: c.profit,
      fexp: c.fexp, fprofit: c.fprofit, minutes: c.minutes, level: c.level, dur: c.dur,
    });
    return {
      pool: pool.length,
      max_exp: brief(best('exp')),
      max_fert_exp: brief(best('fexp')),
      max_profit: brief(best('profit')),
      max_fert_profit: brief(best('fprofit')),
      level: brief(best('level')),
    };
  }

  function renderReco() {
    const box = $('#reco');
    const entry = recoFor(state.myLevel);
    if (!entry) { box.innerHTML = ''; return; }

    const cards = STRATEGIES.map(s => {
      const brief = entry[s.key];
      if (!brief) return '';
      const c = BY_UID.get(brief.uid);
      if (!c) return '';
      const mv = c[s.metricKey];
      return `<div class="reco-card" data-reco="${esc(c.uid)}" style="--rc:${s.color}" role="button" tabindex="0"
                   title="点击在测算页打开 ${esc(c.name)}">
        <div class="reco-head">
          <span>${s.label}</span>
          <span>${s.official ? '官方默认' : 'Lv' + state.myLevel}</span>
        </div>
        <div class="reco-body">
          ${iconHtml(c, 'reco-icon')}
          <div>
            <div class="reco-name">${esc(c.name)}</div>
            <div class="reco-sub">Lv${c.level ?? '—'} · ${esc(c.dur)}${c.seasons === 2 ? ' · 两季' : ''}</div>
          </div>
        </div>
        <div class="reco-metrics">
          <div><span class="mk">${s.metric}</span><span class="mv ${mv > 0 ? 'pos' : mv < 0 ? 'neg' : ''}">${fmtShort(mv)}</span></div>
          <div><span class="mk">单次利润</span><span class="mv ${c.cycleProfit > 0 ? 'pos' : c.cycleProfit < 0 ? 'neg' : ''}">${fmtShort(round2(c.cycleProfit))}</span></div>
        </div>
      </div>`;
    }).filter(Boolean);

    box.innerHTML = cards.join('');
    // 推荐卡错峰浮入（CSS 用 --i 控制延迟）
    stagger($$('#reco .reco-card'), 70);
    // 点推荐卡 → 跳到测算页并选中该作物
    $$('#reco [data-reco]').forEach(card => {
      const open = () => {
        const uid = card.dataset.reco;
        $('#calc-crop').value = uid;
        switchTab('calc');
        calc();
      };
      card.addEventListener('click', open);
      card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
  }

  /* ================= 排行榜 ================= */
  const tbody = $('#tbody');

  function filtered() {
    const q = state.q.trim().toLowerCase();
    const list = DATA.filter(c => {
      if (q && !String(c.name).toLowerCase().includes(q)) return false;
      if (state.onlyProfit && !(c.profit > 0)) return false;
      if (state.onlySpecial && !c.special) return false;
      if (state.onlyUnlocked && !unlocked(c)) return false;
      if (state.level !== 'all') {
        const [lo, hi] = state.level.split('-').map(Number);
        const lv = c.level;
        if (lv == null || lv < lo || lv > hi) return false;
      }
      if (state.dur !== 'all') {
        const [lo, hi] = state.dur.split('-').map(Number);
        if (c.minutes == null || c.minutes < lo || (hi !== 99999 && c.minutes > hi)) return false;
      }
      return true;
    });
    const k = state.sortKey;
    const dir = state.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const av = a[k], bv = b[k];
      // 缺失值恒排末尾；二级排序用 uid 保证结果稳定
      if (av == null && bv == null) return a.uid.localeCompare(b.uid);
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string') {
        const r = av.localeCompare(bv, 'zh') * dir;
        return r !== 0 ? r : a.uid.localeCompare(b.uid);
      }
      const r = (av - bv) * dir;
      return r !== 0 ? r : a.uid.localeCompare(b.uid);
    });
    return list;
  }

  function renderStats(list) {
    const withProfit = list.filter(c => c.profit != null);
    const best = withProfit.slice().sort((a, b) => b.profit - a.profit)[0];
    const neg = withProfit.filter(c => c.profit < 0);
    const worstNeg = neg.slice().sort((a, b) => a.profit - b.profit)[0];
    const bestCycle = list.filter(c => c.cycleProfit != null).sort((a, b) => b.cycleProfit - a.cycleProfit)[0];
    const fast = list.filter(c => c.minutes != null).sort((a, b) => a.minutes - b.minutes)[0];
    const avgProfit = withProfit.length ? withProfit.reduce((s, c) => s + c.profit, 0) / withProfit.length : null;
    const pool = list.filter(unlocked).length;

    // 负利润为 0 时不再显示「最低 xx」，避免 0 与正数并列的自相矛盾
    const negSub = neg.length
      ? `最低 ${fmtShort(worstNeg.profit)} · ${esc(worstNeg.name)}`
      : '当前范围内没有负利润作物';

    $('#stat-cards').innerHTML = `
      <div class="stat"><div class="k">当前结果</div><div class="v" data-tween="${list.length}">${list.length}</div><div class="s">共 ${DATA.length} 条作物</div></div>
      <div class="stat good"><div class="k">可种 / 未解锁</div><div class="v">${pool} / ${list.length - pool}</div><div class="s">按 Lv${state.myLevel}</div></div>
      <div class="stat gold"><div class="k">最高 利润/时</div><div class="v">${best ? fmtShort(best.profit) : '—'}</div><div class="s">${best ? esc(best.name) : '—'}</div></div>
      <div class="stat"><div class="k">最高 单次利润</div><div class="v">${bestCycle ? fmtShort(round2(bestCycle.cycleProfit)) : '—'}</div><div class="s">${bestCycle ? esc(bestCycle.name) + ' · ' + esc(bestCycle.dur) : '—'}</div></div>
      <div class="stat"><div class="k">最快成熟</div><div class="v">${fast ? esc(fast.dur) : '—'}</div><div class="s">${fast ? esc(fast.name) : '—'}</div></div>
      <div class="stat"><div class="k">平均 利润/时</div><div class="v">${fmtShort(avgProfit)}</div><div class="s">样本 ${withProfit.length} 条</div></div>
      <div class="stat bad"><div class="k">负利润作物</div><div class="v" data-tween="${neg.length}">${neg.length}</div><div class="s">${negSub}</div></div>
    `;

    // 统计卡错峰入场 + 纯数字项滚动补间
    const cards = $$('#stat-cards .stat');
    stagger(cards, 55);
    if (canAnimate()) {
      const cur = cards[0]?.querySelector('.v');
      if (cur) animateNumber(cur, Number(cur.dataset.tween), v => String(Math.round(v)));
      const negEl = $('#stat-cards .stat.bad .v');
      if (negEl) animateNumber(negEl, Number(negEl.dataset.tween), v => String(Math.round(v)));
    }
  }

  function cellProfit(v) {
    if (v == null) return '<td class="num mute">—</td>';
    const cls = v > 0 ? 'pos' : v < 0 ? 'neg' : 'mute';
    return `<td class="num ${cls}">${nf2.format(v)}</td>`;
  }

  function renderTable() {
    const list = filtered();
    const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * state.pageSize;
    const page = list.slice(start, start + state.pageSize);

    renderStats(list);
    $('#result-count').textContent = `匹配 ${list.length} / ${DATA.length}`;
    $('#page-info').textContent = `${state.page} / ${totalPages}`;

    if (!page.length) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty">没有符合条件的作物，试试放宽筛选</td></tr>';
      return;
    }

    tbody.innerHTML = page.map((c, i) => {
      const picked = state.compare.includes(c.uid);
      const open = unlocked(c);
      const durTag = c.minutes != null && c.minutes <= 10 ? '<span class="tag up">快</span>'
        : c.minutes != null && c.minutes >= 1440 ? '<span class="tag warn">长</span>' : '';
      const special = c.special ? '<span class="tag">特</span>' : '';
      const lockTag = open ? '' : '<span class="tag lock">未解锁</span>';
      const twoSeason = c.seasons === 2 ? '<span class="tag">两季</span>' : '';
      const top1 = start + i === 0 && state.sortKey === 'profit' && state.sortDir === 'desc' ? 'top1' : '';
      return `<tr class="row-in ${top1}${open ? '' : ' locked'}" data-uid="${esc(c.uid)}">
        <td class="c-rank"><span class="rank-badge">${c.rank}</span></td>
        <td><span class="crop-name">${iconHtml(c)}<span>${esc(c.name)} ${special}${twoSeason}${durTag}${lockTag}</span></span></td>
        <td class="c-dur mute">${esc(c.dur)}</td>
        <td class="num">${fmt(c.exp)}</td>
        ${cellProfit(c.profit)}
        ${cellProfit(round2(c.cycleProfit))}
        <td class="num hide-sm">${c.eff == null ? '<span class="mute">—</span>' : nf2.format(c.eff)}</td>
        <td class="num hide-sm">${fmt(c.fexp)}</td>
        ${cellProfit(c.fprofit)}
        <td class="num mute">${c.level ?? '—'}</td>
        <td class="c-act"><button class="mini ${picked ? 'on' : ''}" data-cmp="${esc(c.uid)}" title="${picked ? '移出对比' : '加入对比'}">${picked ? '✓' : '＋'}</button></td>
      </tr>`;
    }).join('');

    // 行错峰淡入：只给前 12 行挂延迟，避免长列表视觉噪音
    if (canAnimate()) stagger($$('#tbody tr.row-in'), 26);

    syncSortHeaders();
  }

  function syncSortHeaders() {
    $$('#tbl thead th').forEach(th => {
      th.classList.toggle('sorted', th.dataset.k === state.sortKey);
      th.classList.toggle('asc', th.dataset.k === state.sortKey && state.sortDir === 'asc');
    });
  }

  /* ================= 散点图 =================
   * 数据特征决定了画法：
   *   1) 234 条只有 94 个唯一坐标，最大处 32 条重叠（140经验/953.33利润）——直接逐点画会糊成一坨
   *   2) 利润跨度 -496 ~ 40667，线性轴下 99% 的点被压扁在最底部
   * 对策：
   *   重叠点合并为一个气泡，半径随数量开平方增长，并标出条数
   *   点色按稀有度（游戏 rarity_color），一眼看出品质构成
   *   保留线性轴但按 p99 裁尾，极端值贴边显示（不丢数据、不被它压扁）
   */
  const SCATTER_CLIP_P = 0.995;   // 超过 99.5 分位的值贴到边上

  function drawScatter() {
    const cv = $('#scatter');
    if (!cv) return;
    const list = filtered().filter(c => c.exp != null && c.profit != null);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = cv.clientWidth || 1200;
    // 宽幅画布：宽度大时高度不必等比放大；窄屏（手机）给更高的纵向空间
    const narrow = cssW < 560;
    const cssH = narrow
      ? Math.round(Math.max(330, Math.min(380, cssW * 0.92)))
      : Math.round(Math.max(340, Math.min(430, cssW * 0.34)));
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.height = cssH + 'px';
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);

    // 右侧留 34px 给贴边气泡，顶部留 26px 给「封顶」提示，避免被裁或压住点
    const pad = narrow
      ? { l: 46, r: 26, t: 26, b: 34 }
      : { l: 56, r: 34, t: 26, b: 38 };
    const iw = cssW - pad.l - pad.r;
    const ih = cssH - pad.t - pad.b;
    const cs = getComputedStyle(document.documentElement);
    const col = n => cs.getPropertyValue(n).trim();

    if (!list.length) {
      g.fillStyle = col('--ui-subtle');
      g.font = '12px ' + col('--sans');
      g.textAlign = 'center';
      g.fillText('没有符合条件的数据', cssW / 2, cssH / 2);
      cv._agg = [];
      return;
    }

    /* ---- 轴范围：按分位裁尾，避免单个离群值压扁全图 ---- */
    const asc = (arr, p) => {
      const s = arr.slice().sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.floor(s.length * p))];
    };
    const xs = list.map(c => c.exp);
    const ys = list.map(c => c.profit);
    const xMaxRaw = Math.max(...xs), yMaxRaw = Math.max(...ys);
    const xMinRaw = Math.min(0, ...xs);
    const yMinRaw = Math.min(...ys);
    // 上限取分位与最大值之间的较小者；裁掉的部分贴边画，标一个「更多」提示
    let xMax = Math.max(asc(xs, SCATTER_CLIP_P) * 1.08, 1);
    let yMax = asc(ys.filter(v => v > 0), SCATTER_CLIP_P) * 1.10;
    if (!Number.isFinite(yMax) || yMax <= 0) yMax = Math.max(1, yMaxRaw);
    // 下限：负值区间按实际最小值留白，否则从 0 起
    const yMin = yMinRaw < 0 ? yMinRaw * 1.08 : 0;
    const clampedX = xMaxRaw > xMax;
    const clampedY = yMaxRaw > yMax;

    const X = v => pad.l + ((Math.min(v, xMax) - xMinRaw) / (xMax - xMinRaw || 1)) * iw;
    const Y = v => pad.t + ih - ((Math.min(Math.max(v, yMin), yMax) - yMin) / (yMax - yMin || 1)) * ih;

    /* ---- 网格 + 刻度（抽成函数，动画每帧都要重画，否则会叠影） ---- */
    const paintGrid = () => {
      g.clearRect(0, 0, cssW, cssH);
      g.font = '10px ' + col('--sans');
      g.strokeStyle = col('--ui-border');
      g.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const y = pad.t + (ih / 4) * i;
        g.beginPath(); g.moveTo(pad.l, y); g.lineTo(cssW - pad.r, y); g.stroke();
        g.fillStyle = col('--ui-subtle');
        g.textAlign = 'right'; g.textBaseline = 'middle';
        g.fillText(fmtShort(yMax - ((yMax - yMin) / 4) * i), pad.l - 7, y);
      }
      for (let i = 0; i <= 4; i++) {
        const x = pad.l + (iw / 4) * i;
        g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, pad.t + ih); g.stroke();
        g.fillStyle = col('--ui-subtle');
        g.textAlign = 'center'; g.textBaseline = 'top';
        g.fillText(fmtShort(xMinRaw + ((xMax - xMinRaw) / 4) * i), x, pad.t + ih + 7);
      }
      // 零利润基线
      if (yMin < 0 && yMax > 0) {
        const y0 = Y(0);
        g.strokeStyle = col('--ui-border-strong');
        g.setLineDash([4, 4]);
        g.beginPath(); g.moveTo(pad.l, y0); g.lineTo(cssW - pad.r, y0); g.stroke();
        g.setLineDash([]);
      }
      // 裁尾提示（画在轴外，不压数据）
      if (clampedY || clampedX) {
        g.font = '10px ' + col('--sans');
        g.fillStyle = col('--ui-subtle');
        const parts = [];
        if (clampedY) parts.push(`纵轴封顶 ${fmtShort(yMax)}（最高 ${fmtShort(yMaxRaw)} 贴顶显示）`);
        if (clampedX) parts.push(`横轴封顶 ${fmtShort(xMax)}（最高 ${fmtShort(xMaxRaw)} 贴右显示）`);
        g.textAlign = 'left';
        g.textBaseline = 'top';
        g.fillText(parts.join('　'), pad.l, 3);
      }
    };
    paintGrid();

    /* ---- 聚合重叠点：同坐标合并成一个气泡 ---- */
    const groups = new Map();
    for (const c of list) {
      const k = `${c.exp}|${c.profit}`;
      if (!groups.has(k)) groups.set(k, { exp: c.exp, profit: c.profit, items: [] });
      groups.get(k).items.push(c);
    }
    const upCol = col('--ui-primary');
    const dnCol = col('--ui-danger');

    const agg = [];
    // 稀有度配色走 Token，切暗色自动跟随
    const RARITY_COLOR = {
      1: col('--scatter-rar-1'),
      2: col('--scatter-rar-2'),
      3: col('--scatter-rar-3'),
      4: col('--scatter-rar-4'),
    };
    const inkOnLight = col('--scatter-ink-on-light');
    const pageSolid = col('--ui-surface-solid');
    for (const grp of groups.values()) {
      const x = X(grp.exp), y = Y(grp.profit);
      const n = grp.items.length;
      const locked = grp.items.every(c => !unlocked(c));
      // 半径随数量开平方：1 个点最小 4.5px，32 个点约 12px，不会盖满整图
      const r = Math.min(14, 4 + Math.sqrt(n - 1) * 1.55);
      // 颜色：全部未解锁 → 灰；否则取组内最高稀有度（最能代表这批的品质）
      let color = upCol;
      if (locked) color = col('--ui-subtle');
      else {
        const maxRar = Math.max(...grp.items.map(c => c.rarity ?? 1));
        color = RARITY_COLOR[maxRar] || upCol;
      }
      if (!locked && grp.profit < 0) color = dnCol;
      agg.push({ x, y, r, n, color, locked, grp });
    }
    // 先画大后画小：小点压在大点上才看得见
    agg.sort((a, b) => b.r - a.r);

    /** 画一批气泡；progress ∈ [0,1] 用于入场动画（半径与透明度按进度淡入） */
    const paintBubbles = progress => {
      for (const p of agg) {
        // 重叠越多越晚冒出：让密集簇有种「逐渐聚拢」的感觉
        const k = progress >= 1 ? 1 : Math.max(0, Math.min(1, (progress - p.n * 0.004) * 3));
        if (k <= 0) continue;
        const r = p.r * (0.55 + 0.45 * k);
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        if (p.locked) {
          // 未解锁：淡填充 + 虚线边，不与可种点抢注意力
          g.fillStyle = pageSolid;
          g.globalAlpha = 0.72 * k;
          g.fill();
          g.globalAlpha = k;
          g.strokeStyle = p.color;
          g.lineWidth = 1.2;
          g.setLineDash([2.5, 2.5]);
          g.stroke();
          g.setLineDash([]);
          g.globalAlpha = 1;
        } else {
          g.fillStyle = p.color;
          g.globalAlpha = 0.9 * k;
          g.fill();
          g.globalAlpha = 1;
          g.strokeStyle = pageSolid;
          g.lineWidth = 1.5;
          g.stroke();
          // 大叠圈（≥5）再加一圈同色描边，让它在浅色气泡链里跳出来
          if (p.n >= 5) {
            g.strokeStyle = p.color;
            g.lineWidth = 2;
            g.beginPath();
            g.arc(p.x, p.y, r + 2.5, 0, Math.PI * 2);
            g.globalAlpha = 0.45 * k;
            g.stroke();
            g.globalAlpha = 1;
          }
        }
        // 重叠数 ≥3 时在点内标数字。浅色气泡上白字看不清，按底色亮度自动选深/浅字
        if (p.n >= 3 && p.r >= 7) {
          const hex = p.color.replace('#', '');
          const rr = parseInt(hex.slice(0, 2), 16);
          const gg = parseInt(hex.slice(2, 4), 16);
          const bb = parseInt(hex.slice(4, 6), 16);
          // 感知亮度：亮底用深字，暗底用白字
          const lum = (0.299 * rr + 0.587 * gg + 0.114 * bb) / 255;
          g.fillStyle = p.locked ? col('--ui-muted') : (lum > 0.62 ? inkOnLight : col('--scatter-ink-on-dark'));
          g.globalAlpha = k;
          g.font = `700 ${Math.min(11, Math.round(p.r))}px ${col('--sans')}`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(String(p.n), p.x, p.y + 0.5);
          g.globalAlpha = 1;
        }
      }
    };

    // 入场动画：每帧三件事 —— 清屏、重画网格、按进度画气泡
    if (canAnimate() && !cv._drawn) {
      const t0 = performance.now();
      const tick = now => {
        const p = Math.min(1, (now - t0) / 520);
        paintGrid();
        paintBubbles(1 - Math.pow(1 - p, 3));
        if (p < 1) requestAnimationFrame(tick);
        else cv._drawn = true;
      };
      requestAnimationFrame(tick);
    } else {
      paintBubbles(1);
      cv._drawn = true;
    }
    cv._agg = agg;
    cv._hitR = 0;
  }

  /** 命中测试：在聚合气泡里找最近的一个 */
  function hitTest(cv, clientX, clientY) {
    const r = cv.getBoundingClientRect();
    const mx = clientX - r.left, my = clientY - r.top;
    let best = null, bestD = Infinity;
    for (const p of cv._agg || []) {
      const d = Math.hypot(p.x - mx, p.y - my);
      // 命中容差随半径放大，小点也好点中
      if (d <= Math.max(9, p.r + 3) && d < bestD) { bestD = d; best = p; }
    }
    return best;
  }

  function bindScatterHover() {
    const cv = $('#scatter');
    if (!cv) return;
    let tip = $('.scatter-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'scatter-tip';
      document.body.appendChild(tip);
    }
    const hide = () => tip.classList.remove('on');

    cv.addEventListener('mousemove', e => {
      const hit = hitTest(cv, e.clientX, e.clientY);
      if (!hit) { hide(); return; }
      const items = hit.grp.items;
      const head = items.slice(0, 4).map(c => esc(c.name)).join('、');
      const more = items.length > 4 ? ` 等 ${items.length} 种` : '';
      const lockNote = hit.locked ? '<br><span style="color:var(--ui-danger)">当前等级未解锁</span>' : '';
      tip.innerHTML = `<b>${head}</b>${more}${lockNote}`
        + `<br>经验/时 ${fmtShort(hit.grp.exp)}　利润/时 <span style="color:${hit.grp.profit < 0 ? 'var(--ui-danger)' : 'var(--ui-primary)'}">${fmtShort(hit.grp.profit)}</span>`;
      tip.style.left = Math.min(window.innerWidth - 240, e.clientX + 14) + 'px';
      tip.style.top = (e.clientY + 16) + 'px';
      tip.classList.add('on');
    });
    cv.addEventListener('mouseleave', hide);
    cv.addEventListener('click', e => {
      const hit = hitTest(cv, e.clientX, e.clientY);
      if (!hit) return;
      hide();
      // 重叠组里取排名最好的那个去测算
      const best = hit.grp.items.slice().sort((a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity))[0];
      $('#calc-crop').value = best.uid;
      switchTab('calc');
      calc();
    });
  }

  /* ================= 筛选交互 ================= */
  function initToolbar() {
    const durSel = $('#filter-dur');
    const buckets = [
      ['0-10', '≤10 分'], ['0-60', '≤1 时'], ['0-240', '≤4 时'],
      ['0-720', '≤12 时'], ['0-1440', '≤24 时'], ['1440-99999', '>24 时'],
    ];
    durSel.innerHTML = '<option value="all">全部时长</option>' +
      buckets.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');

    const apply = () => { state.page = 1; renderTable(); drawScatter(); };

    // 搜索防抖 120ms：连打 6 个字只重绘一次
    let qt = null;
    $('#q').addEventListener('input', e => {
      const v = e.target.value;
      clearTimeout(qt);
      qt = setTimeout(() => { state.q = v; apply(); }, 120);
    });
    $('#sort-key').addEventListener('change', e => { state.sortKey = e.target.value; apply(); });
    $('#sort-dir').addEventListener('click', () => {
      setSortDir(state.sortDir === 'desc' ? 'asc' : 'desc');
      apply();
    });
    $('#filter-level').addEventListener('change', e => { state.level = e.target.value; apply(); });
    $('#filter-dur').addEventListener('change', e => { state.dur = e.target.value; apply(); });
    $('#only-profit').addEventListener('change', e => { state.onlyProfit = e.target.checked; apply(); });
    $('#only-event').addEventListener('change', e => { state.onlySpecial = e.target.checked; apply(); });

    $('#reset-btn').addEventListener('click', () => {
      Object.assign(state, {
        q: '', sortKey: 'profit', sortDir: 'desc', level: 'all', dur: 'all',
        onlyProfit: false, onlySpecial: false, onlyUnlocked: false, page: 1,
      });
      $('#q').value = ''; $('#sort-key').value = 'profit';
      $('#filter-level').value = 'all'; $('#filter-dur').value = 'all';
      $('#only-profit').checked = false; $('#only-event').checked = false;
      const ob = $('#only-unlocked');
      ob.setAttribute('aria-pressed', 'false');
      ob.classList.add('ghost');
      ob.textContent = '只看可种';
      setSortDir('desc');          // 同步按钮文字 + data-dir，消除残留状态
      renderTable(); drawScatter();
    });

    $('#prev-page').addEventListener('click', () => {
      if (state.page > 1) { state.page--; renderTable(); }
    });
    $('#next-page').addEventListener('click', () => {
      const tp = Math.max(1, Math.ceil(filtered().length / state.pageSize));
      if (state.page < tp) { state.page++; renderTable(); }
    });
    $('#export-btn').addEventListener('click', exportCsv);

    $$('#tbl thead th[data-k]').forEach(th => th.addEventListener('click', () => {
      const k = th.dataset.k;
      if (state.sortKey === k) setSortDir(state.sortDir === 'desc' ? 'asc' : 'desc');
      else { state.sortKey = k; setSortDir('desc'); }
      $('#sort-key').value = k;
      renderTable(); drawScatter();
    }));

    tbody.addEventListener('click', e => {
      const btn = e.target.closest('[data-cmp]');
      if (btn) toggleCompare(btn.dataset.cmp);
    });
  }

  /** 单一状态源：改 state.sortDir 的同时同步按钮文字与 data-dir */
  function setSortDir(dir) {
    state.sortDir = dir;
    const btn = $('#sort-dir');
    if (btn) {
      btn.dataset.dir = dir;
      btn.textContent = dir === 'desc' ? '降序 ↓' : '升序 ↑';
    }
  }

  /* ---------- 导出 CSV（公式注入防护 + 统一取整） ---------- */
  function csvCell(v) {
    if (v == null) return '';
    let s = String(v);
    // Excel 公式注入：以 = + @ 开头，或 - 后接字母/括号的文本，加前导单引号。
    // 负数（-495.83）不加，否则会被当文本
    if (/^[=+@]/.test(s) || /^-[A-Za-z(]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCsv() {
    const list = filtered();
    const head = ['排名', '名称', '时机', '时长', '分钟', '经验/时', '利润/时', '单次利润', '普肥经验/时', '普肥利润/时', '等级', '当前可种', '利润/经验比'];
    const lines = [head.join(',')];
    for (const c of list) {
      lines.push([
        c.rank, c.name, c.seasons === 2 ? '两季' : '单季', c.dur, round2(c.minutes),
        c.exp, c.profit, round2(c.cycleProfit), c.fexp, c.fprofit,
        c.level, unlocked(c) ? '是' : '否', round2(c.eff),
      ].map(csvCell).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `crop-filtered-lv${state.myLevel}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast(`已导出 ${list.length} 条`);
  }

  /* ================= 对比（按 uid） ================= */
  function toggleCompare(uid) {
    const i = state.compare.indexOf(uid);
    if (i >= 0) state.compare.splice(i, 1);
    else {
      if (state.compare.length >= 8) { toast('最多对比 8 个作物'); return; }
      state.compare.push(uid);
    }
    // 只更新受影响按钮，不整表重绘：连点时后续节点不会被替换掉
    const on = state.compare.includes(uid);
    $$(`#tbody [data-cmp="${CSS.escape(uid)}"]`).forEach(btn => {
      btn.classList.toggle('on', on);
      btn.textContent = on ? '✓' : '＋';
      btn.title = on ? '移出对比' : '加入对比';
    });
    renderCompare();
  }

  function renderCompare() {
    const badge = $('#cmp-badge');
    badge.hidden = state.compare.length === 0;
    badge.textContent = state.compare.length;

    const rows = state.compare.map(u => BY_UID.get(u)).filter(Boolean);
    const empty = $('#cmp-empty'), tbl = $('#cmp-table'), cv = $('#cmp-chart');
    if (!rows.length) {
      empty.hidden = false; tbl.hidden = true; cv.hidden = true;
      $('#cmp-body').innerHTML = '';
      return;
    }
    empty.hidden = true; tbl.hidden = false; cv.hidden = false;

    // 同名作物用等级标签区分，避免看起来重复
    $('#cmp-body').innerHTML = rows.map(c => `<tr>
      <td><span class="crop-name">${iconHtml(c)}<span>${esc(c.name)}</span><span class="tag">Lv${c.level ?? '—'}</span></span></td>
      <td class="num mute">${esc(c.dur)}</td>
      <td class="num">${fmt(c.exp)}</td>
      ${cellProfit(c.profit)}
      ${cellProfit(round2(c.cycleProfit))}
      ${cellProfit(c.fprofit)}
      <td class="num mute">${c.level ?? '—'}</td>
      <td class="c-act"><button class="mini" data-rm="${esc(c.uid)}" title="移除">×</button></td>
    </tr>`).join('');

    drawCompare(rows);
  }

  /* 对比表移除：事件委托，避免每次重绘重复绑定 */
  document.addEventListener('click', e => {
    const btn = e.target.closest('#cmp-body [data-rm]');
    if (btn) toggleCompare(btn.dataset.rm);
  });

  $('#clear-cmp').addEventListener('click', () => {
    if (!state.compare.length) return;
    state.compare = [];
    renderCompare();
    renderTable();
    toast('已清空对比');
  });

  function drawCompare(rows) {
    const cv = $('#cmp-chart');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = cv.clientWidth || 900;
    const cssH = 340;
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.height = cssH + 'px';
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);

    const cs = getComputedStyle(document.documentElement);
    const col = n => cs.getPropertyValue(n).trim();
    const pad = { l: 58, r: 12, t: 16, b: 46 };
    const iw = cssW - pad.l - pad.r, ih = cssH - pad.t - pad.b;

    const series = [
      { key: 'profit', label: '利润/时', color: col('--ui-primary') },
      { key: 'fprofit', label: '普肥利润/时', color: col('--ui-violet') },
      { key: 'cycleProfit', label: '单次利润', color: col('--ui-teal') },
    ];
    const all = rows.flatMap(r => series.map(s => r[s.key])).filter(v => v != null);
    const min = Math.min(0, ...all), max = Math.max(0, ...all);
    const span = (max - min) || 1;
    const Y = v => pad.t + ih - ((v - min) / span) * ih;

    g.font = '10px ' + col('--sans');
    g.strokeStyle = col('--ui-border');
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ih / 4) * i;
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(cssW - pad.r, y); g.stroke();
      g.fillStyle = col('--ui-subtle'); g.textAlign = 'right'; g.textBaseline = 'middle';
      g.fillText(fmtShort(max - (span / 4) * i), pad.l - 6, y);
    }
    const y0 = Y(0);
    g.strokeStyle = col('--ui-border-strong'); g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(pad.l, y0); g.lineTo(cssW - pad.r, y0); g.stroke();
    g.setLineDash([]);

    const groupW = iw / rows.length;
    const barW = Math.max(4, Math.min(22, (groupW - 12) / series.length));
    rows.forEach((r, ri) => {
      const gx = pad.l + groupW * ri + groupW / 2;
      series.forEach((s, si) => {
        const v = r[s.key];
        if (v == null) return;
        const x = gx - (series.length * barW) / 2 + si * barW;
        const top = Math.min(Y(v), y0), h = Math.abs(y0 - Y(v));
        g.fillStyle = s.color;
        g.globalAlpha = v < 0 ? 0.55 : 0.92;
        g.beginPath();
        const rr = Math.min(3, barW / 3);
        g.moveTo(x, top + h);
        g.lineTo(x, top + rr);
        g.quadraticCurveTo(x, top, x + rr, top);
        g.lineTo(x + barW - rr, top);
        g.quadraticCurveTo(x + barW, top, x + barW, top + rr);
        g.lineTo(x + barW, top + h);
        g.closePath(); g.fill();
        g.globalAlpha = 1;
      });
      g.fillStyle = col('--ui-muted'); g.textAlign = 'center'; g.textBaseline = 'top';
      g.font = '11px ' + col('--sans');
      const label = String(r.name).length > 6 ? String(r.name).slice(0, 6) + '…' : String(r.name);
      g.fillText(label, gx, pad.t + ih + 8);
    });

    let lx = pad.l;
    g.textAlign = 'left'; g.textBaseline = 'middle'; g.font = '11px ' + col('--sans');
    series.forEach(s => {
      g.fillStyle = s.color;
      g.fillRect(lx, cssH - 14, 9, 9);
      g.fillStyle = col('--ui-muted');
      g.fillText(s.label, lx + 13, cssH - 9);
      lx += g.measureText(s.label).width + 34;
    });
  }

  /* ================= 测算（按 uid） ================= */
  /** 数字输入：钳到 [min,max] 并取整 */
  function intIn(el, def, min, max) {
    const raw = Number(el.value);
    let v = Number.isFinite(raw) ? Math.round(raw) : def;
    if (!Number.isFinite(v)) v = def;
    v = Math.max(min, Math.min(max, v));
    if (String(el.value) !== String(v) && document.activeElement !== el) el.value = v;
    return v;
  }

  function initCalc() {
    const sel = $('#calc-crop');
    // value 用 uid，同名作物才不会串
    sel.innerHTML = DATA.slice().sort((a, b) => a.rank - b.rank)
      .map(c => `<option value="${esc(c.uid)}">#${c.rank} ${esc(c.name)}${c.level != null ? ' Lv' + c.level : ''}（${esc(c.dur)}）</option>`).join('');
    const best = DATA.filter(c => c.profit > 0).sort((a, b) => b.profit - a.profit)[0];
    if (best) sel.value = best.uid;

    ['#calc-crop', '#calc-plots', '#calc-fertilizer', '#calc-rounds'].forEach(s => {
      const el = $(s);
      if (!el) return;
      el.addEventListener('input', calc);
      el.addEventListener('change', calc);
      el.addEventListener('blur', () => {
        if (s === '#calc-plots') el.value = intIn(el, 1, 1, 500);
        if (s === '#calc-rounds') el.value = intIn(el, 1, 1, 999);
        calc();
      });
    });
    calc();
  }

  function calc() {
    const uid = $('#calc-crop').value;
    const c = BY_UID.get(uid);
    if (!c) return;
    const plots = intIn($('#calc-plots'), 1, 1, 500);
    const rounds = intIn($('#calc-rounds'), 1, 1, 999);
    const useF = $('#calc-fertilizer').value === 'normal';

    const expPerH = useF ? c.fexp : c.exp;
    const proPerH = useF ? c.fprofit : c.profit;
    const cycleExp = expPerH != null && c.hours != null ? expPerH * c.hours : null;
    const cyclePro = proPerH != null && c.hours != null ? proPerH * c.hours : null;
    const totalExp = cycleExp != null ? cycleExp * plots * rounds : null;
    const totalPro = cyclePro != null ? cyclePro * plots * rounds : null;
    const totalMin = c.minutes != null ? c.minutes * rounds : null;
    const perDayPro = proPerH != null ? proPerH * 24 * plots : null;
    const perDayExp = expPerH != null ? expPerH * 24 * plots : null;

    const lockNote = unlocked(c) ? '' : ` <span class="tag lock">未解锁 Lv${c.level}</span>`;
    $('#calc-hint').innerHTML =
      `${iconHtml(c)}<span>${esc(c.name)}${c.level != null ? ' Lv' + c.level : ''}｜时长 ${esc(c.dur)}`
      + `${c.hours != null ? `（${nf2.format(c.hours)} 小时）` : ''}｜${useF ? '普肥' : '无肥'}数据${lockNote}</span>`;

    const cls = v => (v == null ? '' : v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    $('#calc-result').innerHTML = `
      <div class="res"><div class="k">单茬 经验（每块地）</div><div class="v">${fmtShort(round2(cycleExp))}</div></div>
      <div class="res"><div class="k">单茬 利润（每块地）</div><div class="v ${cls(cyclePro)}">${fmtShort(round2(cyclePro))}</div></div>
      <div class="res"><div class="k">总经验（${plots} 地 × ${rounds} 轮）</div><div class="v">${fmtShort(round2(totalExp))}</div></div>
      <div class="res"><div class="k">总利润</div><div class="v ${cls(totalPro)}">${fmtShort(round2(totalPro))}</div></div>
      <div class="res wide"><div class="k">累计耗时</div><div class="v">${totalMin == null ? '—' : fmtShort(round2(totalMin)) + ' 分钟（' + nf2.format(totalMin / 60) + ' 小时）'}</div></div>
      <div class="res"><div class="k">满产 经验 / 天（${plots} 地）</div><div class="v">${fmtShort(round2(perDayExp))}</div></div>
      <div class="res"><div class="k">满产 利润 / 天（${plots} 地）</div><div class="v ${cls(perDayPro)}">${fmtShort(round2(perDayPro))}</div></div>
    `;
  }

  function renderBench() {
    const top = DATA.filter(c => c.profit != null).sort((a, b) => b.profit - a.profit).slice(0, 8);
    const max = top.length ? Math.max(...top.map(c => Math.abs(c.profit))) || 1 : 1;
    $('#bench-list').innerHTML = top.map((c, i) => `<div class="bench-row">
      <span class="rank-badge">${i + 1}</span>
      <span>${iconHtml(c, 'crop-ico', 22)}<b style="margin-left:6px">${esc(c.name)}</b>${c.level != null ? ` <span class="tag">Lv${c.level}</span>` : ''} <span class="mute">· ${esc(c.dur)}</span><span class="bar" style="margin-top:4px"><i style="width:${Math.max(0, Math.min(100, Math.round((c.profit / max) * 100)))}%"></i></span></span>
      <span class="num">${fmtShort(c.profit)}/时</span>
      <span class="num mute">日 ${fmtShort(round2(c.profit * 24))}</span>
    </div>`).join('');
  }

  /* ================= Tab / 主题 ================= */
  function switchTab(name, silent) {
    $$('.tab').forEach(t => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + name));
    if (!silent && location.hash !== '#' + name) {
      try { history.replaceState(null, '', '#' + name); } catch { /* file:// 某些环境不支持，忽略 */ }
    }
    // 只在切到对应页签时画一次，避免 boot 与 rAF 重复绘制
    if (name === 'rank') requestAnimationFrame(drawScatter);
    if (name === 'compare') requestAnimationFrame(renderCompare);
  }

  function initTabs() {
    $$('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    window.addEventListener('hashchange', () => {
      const h = location.hash.slice(1);
      if (['rank', 'calc', 'compare', 'about'].includes(h)) switchTab(h, true);
    });
  }

  function initTheme() {
    const saved = store.get('crop-theme');            // 安全读取，不会抛
    const sys = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = saved || sys;

    /**
     * 主题切换
     * 圆形扩散（View Transition）视觉效果最好，但实测它要把整个视口
     * 做两次快照 + clip-path 合成，1440×900 下只有 36fps。
     * 因此改为：优先用轻量的整体淡入（60fps），
     * 仅当页面元素少 / 视口小（手机）时才用全屏扩散。
     */
    const applyTheme = cur => {
      document.documentElement.dataset.theme = cur;
      store.set('crop-theme', cur);                   // 安全写入
      drawScatter();
      if (state.compare.length) renderCompare();
    };

    $('#theme-btn').addEventListener('click', e => {
      const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      // 直接切换：关动效 / 系统要求减少动效
      if (!canAnimate() || reduce) { applyTheme(cur); return; }

      // 大面积视口用淡入（View Transition 在这种尺寸下会明显掉帧）
      const viewportArea = window.innerWidth * window.innerHeight;
      const heavyViewport = viewportArea > 700 * 900;      // 约 63 万像素以上
      const canVT = typeof document.startViewTransition === 'function';

      if (!canVT || heavyViewport) {
        // 轻量方案：给根元素挂过渡类，靠 CSS transition 做 240ms 交叉淡入
        const root = document.documentElement;
        root.classList.add('theme-fading');
        applyTheme(cur);
        setTimeout(() => root.classList.remove('theme-fading'), 300);
        return;
      }

      // 小视口（手机）：从点击处圆形扩散
      const x = e.clientX, y = e.clientY;
      const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      const vt = document.startViewTransition(() => applyTheme(cur));
      vt.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
          { duration: 380, easing: 'cubic-bezier(.16,1,.3,1)', pseudoElement: '::view-transition-new(root)' },
        );
      }).catch(() => { /* 动画失败不影响已完成的主题切换 */ });
    });
  }

  /* ================= 启动 ================= */
  function boot() {
    if (!DATA.length) {
      document.body.innerHTML = '<div style="padding:40px;text-align:center;font-family:system-ui">'
        + '<h2>数据未加载</h2><p>先执行 <code>node tools/build-data-official.mjs</code> 生成 assets/data.js，再刷新页面。</p></div>';
      return;
    }
    const srcName = (META.source || '').split('/').pop() || '内置数据';
    $('#meta-line').textContent = `${DATA.length} 种作物 · 源 ${srcName}`;
    $('#about-src').textContent = srcName;
    $('#about-count').textContent = DATA.length;

    initTheme();
    initTabs();
    initLevel();        // 等级必须在表格之前初始化，渲染依赖 state.myLevel
    initToolbar();
    initCalc();
    renderTable();
    renderBench();
    renderCompare();
    bindScatterHover();
    initPerfWatch();

    const h = location.hash.slice(1);
    if (['calc', 'compare', 'about'].includes(h)) switchTab(h, true);
    else requestAnimationFrame(drawScatter);

    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        drawScatter();
        if (state.compare.length) renderCompare();
      }, 120);
    });

    document.addEventListener('keydown', e => {
      if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        e.preventDefault(); $('#q').focus();
      } else if (e.key === 'Escape' && document.activeElement === $('#q')) {
        $('#q').value = ''; state.q = ''; state.page = 1; renderTable(); drawScatter();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
