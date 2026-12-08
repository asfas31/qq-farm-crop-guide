# 作物收益排行工具

作物收益排行 + **按等级推荐**的纯前端单页工具，零运行时依赖。数据与视觉都取自游戏本身。

**在线使用** → https://asfas31.github.io/qq-farm-crop-guide/

![排行榜与经验利润分布](docs/images/screenshot-rank.jpg)

<details>
<summary>更多截图（收益测算 / 作物对比 / 暗色主题 / 移动端）</summary>

**收益测算 + 全库基准**

![收益测算](docs/images/screenshot-calc.jpg)

**多作物对比**

![作物对比](docs/images/screenshot-compare.jpg)

**暗色主题**

![暗色主题](docs/images/screenshot-dark.jpg)

**移动端**

<img src="docs/images/screenshot-mobile.jpg" width="360" alt="移动端">

</details>

## 数据来源与可信度

数据源：[asfas31/qq-farm-bot](https://github.com/asfas31/qq-farm-bot) 的 `core/src/gameConfig/{Plant,ItemInfo}.json`（325 条作物配置）。

计算公式**逐行复刻官方实现** `core/src/services/analytics.ts:getPlantRankings`：

| 步骤 | 规则 |
|---|---|
| 纳入范围 | `seed_id > 0` 且 `seed_id !== 29999`（活动白萝卜种子）且 `grow_phases` 非空 |
| 基础时长 | `grow_phases` 各阶段秒数之和（正则 `/:(\d+)$/`） |
| 两季作物 | `seasons === 2` 时：时长 `× 1.5`、单次经验 `× 2`、减时 `× 2` |
| 经验/时 | `harvestExp / growTime × 3600` |
| 普肥经验/时 | 普肥减少第一阶段时长后：`harvestExp / (growTime − reduceSec) × 3600` |
| 果实单价 | `ItemInfo[fruit.id].sells` 首段价格（`"1001:2"` → 2 金币） |
| 种子成本 | `ItemInfo[seed_id].sells` 首段价格（**不是**商店 `Goods.json` 的报价） |
| 单次利润 | `果实产量 × 单价 × (两季?2:1) − 种子成本` |
| 利润/时 | `单次利润 / growTime × 3600` |
| 等级 | `ItemInfo[seed_id].level`（`Plant.land_level_need` 恒为 1，不可用） |

**对账结果**：推导 234 条与人工基准表按「名称+等级」逐条配对，经验/时、利润/时、普肥利润/时、时长 **234/234 全部一致，零误差**。

### 为什么配置 325 条只出 234 条

被排除的 91 条里有 82 条是 `黄金·XXX`（`seed_id` 为 null，只能由变异产出、不能自己种），另有 8 条活动作物同样无种子。官方 `getPlantRankings` 正是靠 `seed_id > 0` 把它们排除。

### 同名作物是真实设计

「哈哈南瓜」在配置里是**两个不同的可种植作物**：

| plant.id | seed_id | 种子等级 | 种子价 | 单次经验 | 利润/时 |
|---|---|---|---|---|---|
| 1020416 | 20416 | 200 | 12000 | 15360 | −495.83 |
| 2029998 | 29998 | 31 | 28080 | 1 | +292.50 |

两条 `seed_id` 都合法，官方实现双双纳入。前端所有主键索引、对比、测算一律用 `uid`（`p<plant.id>`），绝不按名称。

## 等级推荐

顶栏下方有一条**等级条**：输入或拖动设置「我的等级」，全站联动。

| 项 | 规则 |
|---|---|
| 可种判定 | 作物种子等级 ≤ 我的等级，与官方 `planting.ts` 的 `requiredLevel <= stateLevel` 一致 |
| 四种策略 | 对齐官方策略枚举：`max_exp` 最大经验/时（官方默认）、`max_fert_exp` 最大普肥经验/时、`max_profit` 最大净利润/时、`max_fert_profit` 最大普肥净利润/时 |
| 推荐区 | 4 张卡，各给该策略在当前等级下的最优作物，点击跳到测算页 |
| 排行榜 | 未解锁行变灰 + 标「未解锁」；勾「只看可种」可过滤 |
| 散点图 | 未解锁点画成空心灰圈，一眼区分 |
| 持久化 | 等级与主题存 localStorage（读写都包 try/catch，隐私模式下静默降级） |

等级越高推荐越强。把等级从 35 拖到 220，能看到「现在该换什么」。

## 视觉设计

全部取自游戏本体，不是自拟配色：

| 来源 | 取值 |
|---|---|
| 官方面板 `web/src/style.css` :root | 底 `#f3f5ef`、主色 `#438d63`、文字 `#243028`，卡片为 `rgba(255,255,255,.86)` 半透明玻璃 + `blur(18px) saturate(150%)` |
| 官方面板 `.dark` | 中性偏冷深灰 `#111418`，绿只作点缀 `#5bbd88`，层级靠明度 |
| 游戏 `ItemInfo.rarity_color` | 稀有度 1 普通 `#D2C5AC` / 2 优良 `#A8C1F4` / 3 稀有 `#B09DED` / 4 传说 `#D1A21E` |
| 游戏 `theme-*` 变量 | 土壤 `#8b6914`、草地 `#4a8c3f`、天空 `#87ceeb`、阳光 `#f0c040` |
| 游戏 `seed_images_named/seed_images/` | 234 张 100×100 作物图标，按 `plant.id` 取图 |

作物图标底色按稀有度着色，边框同色相加深，扫一眼就能看出品质。

## 目录

```
crop-leaderboard/
├─ index.html                      4 个页签 + 等级条 + 推荐区 + 散点图
├─ assets/
│  ├─ style.css                    Token 层（官方双主题）+ 组件
│  ├─ app.js                       全部交互逻辑
│  ├─ data.js                      ← 生成物（234 条作物）
│  ├─ levels.js                    ← 生成物（1~220 每档的推荐索引）
│  └─ crops/                       ← 生成物（234 张图标 + rarity.js）
├─ tools/
│  ├─ fetch-gamedata.mjs           拉 Plant/ItemInfo 等配置
│  ├─ build-data-official.mjs      推导 + 对账 + 生成 data.js
│  ├─ extract-icons.mjs            提取图标与稀有度色板
│  ├─ build-levels.mjs             生成等级推荐索引
│  ├─ serve.mjs                    零依赖静态服务器
│  ├─ measure.mjs                  CDP 量布局查溢出 + 截图
│  ├─ verify.mjs                   CDP 端到端 38 项断言
│  ├─ verify-levels.mjs            1~220 等级全覆盖验证
│  ├─ shot-docs.mjs                生成 README 用的截图
│  └─ audit.mjs                    静态缺陷扫描
├─ docs/images/                    项目截图
├─ LICENSE                         Apache-2.0
├─ NOTICE                          第三方数据来源声明
└─ README.md
```

> 构建所需的原始游戏配置（`Plant.json` 等）不随仓库分发，运行 `tools/fetch-gamedata.mjs` 会从上游仓库自动拉取。

## 用法

```bash
node tools/fetch-gamedata.mjs        # 1. 拉游戏配置（失败自动走 ghproxy 镜像）
node tools/build-data-official.mjs   # 2. 推导 + 对账 + 生成 data.js
node tools/extract-icons.mjs         # 3. 提取 234 张图标与稀有度色板
node tools/build-levels.mjs          # 4. 生成等级推荐索引
node tools/serve.mjs 8080            # 5. → http://127.0.0.1:8080/
```

`data.js` / `levels.js` / `rarity.js` 都是内联脚本（`window.CROPS` 等），不是 fetch，所以**直接双击 `index.html` 也能全功能跑**。

## 三种使用方式

| 方式 | 说明 |
|---|---|
| **在线** | https://asfas31.github.io/qq-farm-crop-guide/ —— GitHub Pages 托管，打开即用 |
| **本地文件** | clone 后双击 `index.html`，无需 Node、无需构建 |
| **本地服务** | `node tools/serve.mjs 8080`，方便手机同局域网访问 |

## 功能

| 页签 | 内容 |
|---|---|
| 排行榜 | 7 张统计卡（含「可种 / 未解锁」）；搜索（120ms 防抖）、9 种排序、等级分段、时长档位、只看正利润/森野活动、只看可种；表头点击排序；40/页；导出带「当前可种」列的 CSV |
| 收益测算 | 作物 + 地块数 + 肥料模式 + 轮数 → 单茬/总经验利润、累计耗时、满产日收益 |
| 对比 | 最多 8 个，分组柱状图；同名作物按等级区分 |
| 说明 | 推荐算法、数据来源、稀有度色板、构建命令 |

## 图表：两种视角

### 等级阶梯（默认）

![等级阶梯](docs/images/screenshot-rank.jpg)

横轴等级、纵轴利润/时，画成阶梯。**每一级台阶 = 该等级能种的最赚钱作物**，虚线标出「我的等级」。

为什么默认不用散点图：这份数据里经验与时利润相关系数 **r=0.723**（强相关），逐点画必然挤成一条对角线、右上角大片空白 —— 信息密度极低。换成阶梯后，「什么等级该种什么」一眼可见。

### 性价比分布（次选）

横轴经验/时、纵轴「每点经验换多少钱」（利润/经验比），这两维相关性只有 **r=-0.094**，点能散开。能看出「经验越高的作物，每点经验反而不值钱」这个规律。

气泡按稀有度着色，同坐标聚合（气泡内标条数），未解锁画虚线空心圈。悬停看详情，点击跳到测算。

数据本身仍有 94 个唯一坐标 / 234 条，所以聚合逻辑保留；但阶梯视图不受重叠影响。

## 动效

只动 `transform` / `opacity`（GPU 合成，不触发 layout），时长与缓动统一走 Token：

| 位置 | 效果 |
|---|---|
| 背景 | 双层径向光晕 14s 呼吸 |
| 统计卡 / 推荐卡 | 逐张错峰生长入场（`sprout`，带轻微回弹） |
| 统计数字 | 从旧值补间到新值（easeOutCubic，620ms） |
| 表格行 | 前 12 行错峰淡入；hover 整行右移 2px、作物图标轻摆 |
| 散点图 | 气泡按进度渐次冒出（520ms），重叠越多越晚出现 |
| 主题切换 | 从点击处圆形扩散（View Transition API） |
| 等级变化 | 可种数量闪光反馈 |
| 徽标 / Tab / 按钮 | 点击回弹 |

**三个开关**，任一满足即全部关闭：

- 系统开启「减少动态效果」（`prefers-reduced-motion: reduce`）
- URL 加 `?noanim=1`
- `localStorage.crop-noanim = '1'`

自动化测试一律走 `?noanim=1`，避免断言读到动画中间值。

## 自检

```bash
node tools/audit.mjs         # 静态扫描，P0/P1 必须为 0
node tools/verify.mjs        # 端到端 38 项（自动带 ?noanim=1）
node tools/verify-levels.mjs # 1~220 等级全覆盖
node tools/verify-anim.mjs   # 动效验收：CSS 动画真在跑 / 主题扩散 / 数字补间收尾
node tools/measure.mjs http://127.0.0.1:8080/ 430 932   # 移动端溢出检查
```

`verify.mjs` 覆盖：数据装载、uid 唯一、等级索引、稀有度色板、图标真实加载（234/234）、等级条初值、推荐四种策略、**推荐作物等级必须 ≤ 当前等级**、未解锁标记、只看可种过滤、推荐卡点击跳转、同名作物不串号、清空对比、测算四则、地块数与等级输入钳制、排序双源一致、统计卡负利润文案、CSV BOM/无浮点噪音/含可种列、**散点聚合条数守恒 234**、最大气泡 >10、双主题 Token、零未捕获异常、localStorage 不可用仍完整渲染。

实测：`38/38 通过`。

另有 `verify-levels.mjs` 专门逐级验证 1~220：**每个等级都必须有 4 张推荐卡，且推荐作物等级不能超过玩家等级**。这条是为修一个真实 bug 加的——作物等级是离散的（101/103/105…、173 后跳 175/178），早期只按「有作物正好是这一级」建索引，导致 66 个空号等级（Lv111 这类）输入后推荐区全空白。

## 已修复的缺陷

| 级别 | 问题 | 修复 |
|---|---|---|
| P0 | `#clear-cmp` 清空按钮无事件绑定 | 补监听，清空后同步刷新徽标与表格 |
| P0 | 同名作物用 `name` 建索引互相覆盖 | 全部改 `uid`（`p<plant.id>`） |
| P1 | `localStorage` 裸调，异常时 boot 中断、整页只渲染一半 | 包 `store` 安全读写，失败静默降级 |
| P1 | 地块数只钳下限，`99999`/`2.5` 照算 | `intIn()` 上下限 + 取整 |
| P1 | 等级输入越界时不改写输入框（框里留 999，内部却是 220） | 越界值钳到边界并写回输入框 |
| P1 | 排序方向 `state` 与按钮 `data-dir` 双源脱节 | 统一走 `setSortDir()` |
| P1 | 统计卡「负利润 0」却仍显示「最低 57.3」 | 无负值时改文案 |
| P2 | 导出 CSV 带 11 位浮点噪音（80/234 条） | 统一 `round2()` |
| P2 | `alert()` 阻塞、CSV 公式注入、无 tabpanel、死代码/死 CSS、JS 硬编码色 | 逐项清理 |

## 快捷键

- `/` 聚焦搜索框
- `Esc` 清空搜索

## 已知边界

- 被排除的 82 条 `黄金·XXX` 不能自己种（`seed_id` 为 null），果实用金豆豆（货币 1005）计价，与金币不可直接比较，故不纳入收益排行。
- 等级是手动输入，不读取真实账号等级（无账号体系）。
- 数据为静态快照，游戏热更后需重跑前四步。
- 图标共 3.56 MB，全部本地文件，无外链。
