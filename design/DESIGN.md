# 创投线索 设计规范 — 现状（继承自 AIHOT）

更新：2026-12-06。**本文件如实记录网站现在的设计。** 它不是改版方案：写下的是代码里已经有的颜色、字号、布局和交互，以便以后改页面时风格保持一致。要改设计规则，先改这里，再改代码。

## 1. 权威来源与验证边界

- 设计的事实来源是代码：`apps/web/app/app.css`（全部 token）、`apps/web/app/components/`、`apps/web/app/features/`、`apps/web/app/routes/`。下文每一条都标了出处路径；**代码和本文不一致时，以代码为准，并把本文改对。**
- 结论来自读代码；单页稿和旅程页用 WebKit 渲染截图检查过，但**没有拿线上真实页面逐页截图核对**。颜色的对比度只记录了取值，没有计算，因此**不能据此声称达到 WCAG**。
- 样式纪律由测试强制（见第 9 节）。新增样式必须通过 `tests/architecture.test.ts`。
- 同步文档：[功能台账](../docs/feature-ledger.md) 记录有什么功能和怎么确认；[用户旅程](mockup/journeys.html) 记录读者和管理员怎么用；`design/mockup/*.html` 是对应的单页静态稿。**改了页面或文案，同一次提交里要同步这三处。**
- 单页稿是静态快照，用本站的 token 画出，数据是示例，**不代表线上功能存在**。

## 2. 产品方向与非目标

- 读者是做项目线索的投资人。站点“抓到的都展示，不做价值判断”（[ADR-0002](../docs/adr/0002-show-everything-no-value-judgement.md)）：模型只标注，不决定条目收不收；`ITEM_COPY.showScore=false`（`site/site.ts`），读者看不到分数；日报、周报、月报暂停（`REPORTS.enabled=false`）；`HOME_IS_ALL=true` 时首页 `/` 重定向到 `/all`。
- 信息流按时间排列，一条一个卡片，整张可点，指向条目详情，详情里有原文链接。
- **非目标（新页面不要加）：** 精选或评分的徽章与文案、“AI 导读”之类强调模型判断的标签、营销首屏、装饰渐变、自家字体文件、给每个控件另起一套样式。
- 融资事件表（issue #13）是下一个大功能，目前**没有**专门的融资页或结构化融资卡片。

## 3. 布局

文件：`apps/web/app/root.tsx`（`SiteShell`）、`apps/web/app/components/shell/*`。

### 三档外壳

| 档位 | 宽度 | 导航 | 说明 |
|---|---|---|---|
| 手机 | < 700px | 顶栏 `PhoneBar`（高 48px，`--bar-h`）+ 底部 `TabBar`（高 50px） | 内容列最宽 640px，左右边距 `--gutter-l`、`--gutter-r` = `max(16px, 安全区)` |
| 窄桌面 | 700–940px | 左侧 64px 竖条 `rail`（`w-16`），图标 20px，标签 11px | 竖条有 5 项：精选、全部、热点、日报、我的（`nav.ts` 的 `rail()`）；其余入口收进“我的”，同手机 |
| 完整桌面 | ≥ 941px | 左侧栏 `w-[180px]`，`sticky`，`border-r`，`bg-sidebar` | 链接项高 `h-10`，激活态 `bg-accent/10` 加半粗字 |

- `/admin*` 完全不走读者外壳（`root.tsx`），后台有自己的布局。
- 手机底栏四项：精选 `/`、热点 `/hot`、日报 `/daily`、我的 `/more`；文章页不显示底栏，改用 `ReaderToolbar`。
- 桌面侧栏分两区：“内容”（精选、全部动态、热点榜、日报、主题、收藏）和第二区（Agent 接入、关于、更新日志、反馈）；底部有“更多”按钮，打开外观、字体浮层（语言项只在有英文版时出现，本站没有）。
- 导航可见性只能通过 `components/shell/nav.ts` 读取（`NAV.hidden`，目前为空）；**其他地方不得自己判断导航入口**（架构测试守）。

### 页面容器

- 列表页最宽 `--page-max-wide: max(1200px, calc(270dvh - 236px))`；阅读页（文章、关于、更多）`--page-max-reading: max(1100px, calc(200dvh - 236px))`；报告页（`ReportLayout`）不用这两个变量，桌面内容最宽 1160px。
- 文章正文列 `max-w-[760px]`，右栏 240px；`2xl` 起三列 `minmax(200px,1fr) minmax(0,760px) minmax(200px,1fr)`（`components/ui/Page.tsx`）。`ReadingLayout` 侧栏 300px，`2xl` 起 340px。管理后台容器 `max-w-[1320px]`。
- `<main>` 底部为底栏预留 `pb-[calc(72px+safe-bottom)]`。

### 信息流

- 按北京日期分组，日期条 `sticky`，位置 `top-[var(--bar-h)]`，层级 z-20。手机是通栏条（`bg-daybar`，高 36 或 44px），桌面是 `bg-bg` 上的 18px 日期标题。
- 桌面每条三列 `64px 22px 1fr`：时间（`.mono`）、时间轴（1px 竖线，7px 圆点）、卡片。
- `/all` 用编号分页：每页 40 条，最多 50 页，手机显示“上一页 · 2 / 50 · 下一页”。主题页每页 20 条，页数由精选集合决定，超出范围返回 404。首页流（精选）用游标，自动加载 3 批后变“加载更多”按钮。

## 4. 视觉 Token

Tailwind 4，配置全在 `app.css` 的 `@theme`，无 `tailwind.config.*`。语义色分两层：`:root` 和 `[data-theme="dark"]` 定义裸变量（`--bg`、`--ink`），`@theme` 里映射为 `--color-*`，组件只写语义类名（`bg-bg`、`text-ink-3`、`bg-accent-soft`）。

### 颜色（`app.css:147-277`）

| 语义 | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--bg` | `#faf9f6` | `#13191c` | 页面底色 |
| `--bg-sunk` | `#f3f3ef` | `#182024` | 凹陷底色、`chip` 底 |
| `--bg-muted` | `#e9ede9` | `#202a2f` | 骨架屏 |
| `--surface` | `#ffffff` | `#1a2226` | 卡片 |
| `--raised` | `#ffffff` | `#202a2f` | 菜单、浮层 |
| `--sidebar` | `#fdfdfb` | `#161e21` | 侧栏 |
| `--daybar` | `#f0f2ee` | `#182024` | 手机日期条 |
| `--ink`（ink-1） | `#202a30` | `#e7eceb` | 主要文字 |
| `--ink-2` | `#303c42` | `#d2dada` | |
| `--ink-3` | `#59656b` | `#a5b0b3` | 摘要、次要文字 |
| `--ink-4` | `#657176` | `#89979d` | 元信息、小字 |
| `--line` / `-strong` / `-soft` | `#dfe4e1` / `#d1d9d5` / `#e9ede9` | 白色 8% / 12% / 6% | 分隔线与描边 |
| `--accent` | `#176b75` | `#12ccd8` | 品牌青，链接、激活态 |
| `--accent-ink` | `#145f68` | `#2ce2e8` | 强调 hover |
| `--accent-soft` | 青 8% | 青 12% | 激活底色 |
| `--accent-contrast` | `#ffffff` | `#000000` | 实色按钮上的字 |
| `--hot` | `#b3402a` | `#d86a52` | 热度、错误、未读点 |
| `--amber` | `#b8873a` | `#d3b26a` | “精选”徽章 |
| `--ok` | `#2f7d5c` | `#5fc79a` | 成功 |
| `--note` | `#526f72` | `#8fb8a8` | 推荐理由文字 |

- 命名里没有 `brand` 或 `primary`，品牌色就是 `accent`（浅色深青，深色亮青）。其余次级色（`--rank-*`、`--code-*`、`--selection`、`--prose-ink`）见 `app.css`。
- 阴影：`--shadow-card`、`--shadow-card-hover`、`--shadow-soft`、`--shadow-thumb`、`--shadow-pop`；深色下卡片阴影为 `none`。
- 原则：无渐变（`app.css` 注释）。例外：`HotTopics` 右上角的径向渐变，以及图表内部的渐变（热点走势 `Sparkline`、事件页 `HeatChart`、关于页 `SignalRiver` 画布）。

### 深浅色

- 靠 `<html data-theme="light|dark">` 切换；`@custom-variant dark` 绑定该属性（`app.css:14`），不是 `prefers-color-scheme` 媒体查询，也不是 `.dark` 类。
- 读者选择存在 `localStorage` 键 `aihot-theme`；无值时跟随系统（默认）。首屏由 `<head>` 内联脚本（`local-state.ts` 的 `APPEARANCE_BOOT_SCRIPT`）预先设置，避免闪烁。
- `<meta name="theme-color">`：浅色 `#faf9f6`，深色 `#13191c`（`THEME_COLOR`，与 `--bg` 重复，改主题色要同步）。
- 切换主题用 View Transition 整页淡入淡出；减少动态时跳过。

### 字体与字号

- **没有任何自托管字体。** `--font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "HarmonyOS Sans SC", "Microsoft YaHei", sans-serif`；`--font-mono` 用 `ui-monospace` 系列，用于时间、数字、代码。读者可在“更多”里选“浏览器字体”（`<html data-font>`，键 `aihot-font`）。
- `body` 14px（`--text-ui-body-sm`），行高 1.5。
- 字号只能用 `--text-ui-*`（`app.css:29-76`，全部为 px：6.5 一直到 170）。常用锚点：信息流标题 17px 加 `font-[650]`；摘要 14.5–15px；元信息 12.5px；桌面页面标题 24px 加半粗；文章标题 `title-2`（26px）到 `display-2`（36px）；正文 `.prose` 17px（`xl` 起 18px），行高 1.8，字距 0.012em。
- 中文排版：`text-autospace: normal` 自动补中英间距，输入框和代码例外；`overflow-wrap: anywhere` 用于正文；标题常用 `text-wrap: balance`。时间一律按**北京时间**显示。

### 圆角、间距、层级、断点

- 圆角比例：`--radius-mark` 5px、`-control` 8px、`-tile` 10px、`-card` 12px、`-panel` 14px、`-sheet` 16px；药丸用 `rounded-full`。**只能用这些。**
- 间距：无自定义比例，用 Tailwind 默认 4px 步长，少量任意像素值。
- 层级（未集中成 token，分散在组件里）：z-10 卡片内可点元素；z-20 日期条；z-30 侧栏、回顶；z-40 手机顶栏和底栏；z-50 菜单、toast；z-[60] 导航进度条；z-[70] Sheet；z-[75] 手机搜索层；z-[80] Lightbox。
- 断点（**覆盖了 Tailwind 默认值**）：`sm` 641px、`lg` **700px**、`md` 768px、`wide` 941px、`side` 1176px、`xl` 1280px、`2xl` 1536px。自定义变体：`touch`（`hover: none`）、`short`（`max-height: 700px`）、`dark`。**写新样式不要按 Tailwind 默认的 `lg=1024px` 习惯。**

### 动效 token

- 时长：`--dur-feedback` 150ms（悬停、按下、变色）、`--dur-move` 240ms（出现、展开、移动）、`--dur-leave` 160ms、`--dur-travel` 400ms（整面板）、`--dur-leave-travel` 280ms、`--dur-draw` 900ms、`--dur-creep` 2400ms。
- 曲线：`--ease-out-quart`、`--ease-drawer`、`--ease-spring`。`apps/web/app/lib/motion.ts` 的 `MOTION` 必须与 `app.css` 一致（测试比对）。
- 主要只动 `opacity`、`translate`、`scale` 和折叠的行高；不循环，例外：`.live-dot`（一区一个）、骨架屏的脉动、`RingMark` 和后台忙碌指示的旋转、关于页 `SignalRiver` 画布的持续动画；页面转场还用到 `filter`（变暗）。
- 手机换页用 View Transition（新页从右滑入）；桌面换页即时。

## 5. 组件与状态契约

### 信息流卡片 `FeedItem`

- 桌面是白色卡片：`card card-hover`，`px-[18px] pb-[14px] pt-[15px]`；手机是无边框紧凑行，行间 1px `line-soft`。
- 结构：头行（来源名，手机跟时间；右侧收藏按钮）→ 标题（17px，半粗）→ 摘要（桌面 3 行截断，手机 2 行）→ 标签行（仅桌面）→ 同事件行 → 推荐理由。
- **标签是纯文字链接，不是药丸**：先是类别（指向 `/all?category=<key>`），再最多 3 个 `#标签`；`其他` 标签对读者隐藏（`TAG_DISPLAY`）。`.chip` 药丸只用在条目详情页。
- 状态：已读（标题变 `ink-4`）、已收藏（图标 accent 且填充）、桌面悬停（阴影加深、上移 1px、边变 `line-strong`，仅 `(hover: hover)`）、触屏按下（`scale 0.97`）。
- 加载：无骨架卡片；底部 `RingMark` 旋转加“加载中…”；失败显示红色药丸“加载失败，重试”；到底显示“已经到底了”。底部区域固定 84px 高，防止跳动。

### 控件

- **按钮 `buttonClass`**：药丸，`primary`（`bg-accent`）与 `secondary`（描边）。高度：触屏 `h-11`（44px），桌面 `lg:h-8` 或 `lg:h-9`。
- **`PillTabs`**：全站唯一的切换控件，灰色药丸轨道加白色滑块；用于类别筛选、精选｜全部、搜索排序、报告类型、原文｜译文。
- **`SearchField`**（桌面，高 42px，宽 240px）与 **`FilterSearch`**（通用的筛选输入框，触屏 `h-11`、桌面 `lg:h-8`，不是手机的站内搜索）：药丸输入框，聚焦时 `ring-accent` 加 3px 外晕；`/` 键聚焦桌面搜索框；`GET /all?q=`。手机点搜索图标打开的 `SearchOverlay` 是另一个组件，输入框高 40px。
- **`Menu`**：下拉菜单，`rounded-tile bg-raised shadow-pop`，方向键、Home/End、Esc、Tab 可用。
- **`Sheet`**：手机底部抽屉，可下拽关闭；`sm` 起变居中对话框。
- **`Toast`**：药丸 `bg-ink text-bg`，`role="status"`，成功 1600ms，出错 2400ms。
- **`Badge`**：高 18px 药丸；tone：selected/amber、accent、hot、ok、neutral。
- 空态 `EmptyState`：标题加一句说明，`py-14`，桌面包在卡片里。
- 来源图标 `SourceAvatar`：圆形 18px，有图用图，无图用 id 哈希色加首字母。

### 管理后台

- 共用同一套 token 和基础组件，有自己的 `features/admin/ui.tsx`（`AdminPage`、`Card`、`Stat`、表格、字段、原因对话框）；侧栏 `w-[216px]`，手机顶部横向滚动 tab。
- 后台 `Badge`（`ring-1`，tone：ok/warn/bad/muted/accent/info）与读者端 `Badge` **同名不同实现**，改动时不要混用。
- 后台代码里没有硬编码的 hex 颜色，但有写死的 `text-white`、`bg-white` 工具类。

## 6. 键盘与焦点

- 全局 `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }`；输入框自己去掉 outline，改用 `ring-accent`。
- `/` 聚焦搜索框（输入框内不触发）。菜单：方向键、Home、End、Esc、Tab。模态（`useModal`）：只让最上层处理键盘，Esc 关闭，Tab 在面板内循环，关闭后焦点还给触发者。
- 没有 j/k 等全局快捷键。“跳到正文”链接（`#main`）。
- 触屏上多数按钮、筛选条等控件保证 44px 点击区（`touch:h-11`，`.chip` 用伪元素扩区）；**不是所有控件都满足**：`SearchOverlay` 的输入框是 40px，桌面搜索框是 42px，Agent 页的复制按钮约 28px，后台按钮也没有 `touch:h-11`。测试只检查两个文件里有 `touch:h-11`，不量点击区。
- 滚动恢复：根 `ScrollRestoration`，列表另有会话快照（`lib/restore.ts`，30 分钟）；前进后退恢复，刷新不恢复。

## 7. 无障碍与国际化（代码里可见的事实）

- `<html lang="zh-CN">`。ARIA 用法：`aria-current="page"`、`aria-pressed`、`aria-expanded`、`role="tablist"`、`role="dialog"`、`role="status"`、`role="search"`；图标按钮都有 `aria-label`；关闭中的菜单面板用 `inert`；手机 h1 用 `sr-only`。
- 状态的表达不全是图标：热点趋势有箭头图标；**已读条目只靠文字变灰**（`text-ink` → `text-ink-4`，`FeedItem.tsx`、`parts.tsx`），没有图标或字重变化，是只靠明度区分的状态。
- `prefers-reduced-motion: reduce` 把动画和过渡压到 0.01ms，并取消 View Transition（`app.css:612-627`）；脚本只通过 `lib/motion.ts` 读取该偏好。
- 英文版是死代码：`ENGLISH = null`（`site/site.ts`），`/en/*` 实际不存在；`t("中文","English")` 的英文参数不会渲染，但测试仍要求写上。
- 浏览器存储键仍是 `aihot-*`（有读者数据依赖，测试守），不要改名。

## 8. 品牌

- 站名：`创投线索`；`SITE.tagline`“中国硬科技创投资讯”；`mcpPrefix` 为 `vcleads`；爬虫标识 `VCLeadsBot/1.0`。`poweredBy`、`github`、`icp`、`psb` 都是 `null`，页脚不显示。
- 界面内字标：`Wordmark`（accent 圆点加站名，`font-black`）；小标记 `RingMark`（圆环加圆点，也作加载动画和错误页图标）（`site/brand/Logo.tsx`）。
- **图标文件与界面内标记不是同一个图形**：`site/brand/logo.svg` 和 `icon.png` 是深色底 `#13191c` 上的青色 `#2ce2e8` 四角星；界面里用的是圆环。这是现状，不是设计决定。
- OG 分享图：1200×630，固定深色样式（背景 `#0a1012`），强调色 `#2ce2e8`、`#ff7a5f`、`#e2b454`，字体 Noto Sans SC（`apps/api/src/routes/og.ts`，绘制在 `packages/backend/src/media/og.ts`）。
- `site/public/manifest.webmanifest`：`background_color` 与 `theme_color` 均为 `#13191c`。

## 9. 改页面时必须遵守的规则

以下由 `tests/architecture.test.ts` 和 `apps/web/tests/` 强制：

1. **字号**：只能用 `--text-ui-*`，不允许 `text-[Npx]`、`font-size: Npx`、内联数字 `fontSize`。新字号先在 `app.css` 的 `@theme` 里加。
2. **圆角**：只能 `rounded-mark/control/tile/card/panel/sheet/full/none`，CSS 里用 `var(--radius-…)`。
3. **动效**：禁止 `cubic-bezier(`、`duration-<数字>`、`transition-all`、`animate-ping/pulse/bounce`、写死毫秒、`behavior:"smooth"`；不得引入 `motion` 或 `framer-motion`。
4. **触屏 44px**：`Controls.tsx`、`FilterSearch.tsx` 必须含 `touch:h-11`。
5. **导航可见性**：只能在 `components/shell/nav.ts` 读 `NAV.hidden`。
6. **文案**：读者可见的中文旁要有英文参数（后台、条款、隐私页除外）；站内链接用 `lib/link.tsx` 的 `Link`；浏览器存储只经 `lib/browser-storage.ts`；页面标题用 `pageMeta()`，不手写站名后缀。
7. **页面宽度**：报告、文章、首页在 320、393、669、711、941px 下不得产生横向溢出（`page-width.test.ts`）。
8. **本地存储键** `aihot-*` 不改名（`local-state.test.ts`）。

新增页面或组件时的约定（来自现有写法，非测试强制）：用语义色类名；卡片用 `card`；切换控件用 `PillTabs`；卡片整张可点；元信息 12.5px、`ink-4`；点击区触屏 44px；时间用 `.mono`，数字用 `.num`。

## 10. 已知不一致与 AIHOT 遗留（现状，不要照抄进新页面）

**文案与产品定位冲突（与 ADR-0002 矛盾）：**

- 关于页第 3 步仍写死“精选 / Pick”和“过去 24 小时 N 条进了精选”（`routes/about.tsx:124-130`），`SignalRiver` 动画里有“精选闸门”（`features/about/SignalRiver.tsx`），按钮“看今天的精选”（`about.tsx`）。
- 条目详情页摘要上方的标签是“AI 导读”（线上抽样的 6 条条目全部如此；`routes/item.tsx:459`、`features/item/ItemChrome.tsx:131`）。只有可见性为“仅摘要”（`summary-only`）的条目才显示“摘要”和“本站只提供摘要与原文链接。”；站内全文关闭（`site_fulltext`）只会让条目没有正文，不会换成这个标签。“AI 评分”文案代码仍在（`Score.tsx`），`showScore=false` 时隐藏。
- 导航仍有 精选 `/`（`HOME_IS_ALL=true` 时重定向到 `/all`，和“全部动态”同一内容）和 日报 `/daily`（`REPORTS.enabled=false`，不再产出新期）；`NAV.hidden` 只支持 `/hot` 与 `/topics`，**不能隐藏精选和日报**（`site/site.ts`、`nav.ts`）。
- 主题页的“N 条精选”读精选集合的总数，本站恒为 0；“共收录 N 条”读全部条目，有真数字；文章列表读精选集合，所以恒空（`routes/topic.tsx`、`packages/backend/src/publication/topics.ts`）。
- `site/changelog.json` 里的上线公告仍写“精选”“日报”；`apps/web/app/lib/seo.ts:265` 英文描述写“AI score”“daily top picks”。
- `industry/taxonomy.ts` 的 `ENTITIES`、`IDENTITY_LEXICON`、`PUBLISHER_DOMAINS` 仍有大量 AI 公司。

**视觉与实现不一致：**

- 品牌图形分裂（见第 8 节）。
- token 之外的硬编码颜色：`components/BrandMark.tsx`（`bg-[#111]`）、`ui/Sheet.tsx`（遮罩和阴影的 rgba）、`ui/Lightbox.tsx`、`app.css:595,600`（页面转场阴影）、`lib/canvas.ts`（画布色回退值复制了 token）、`features/report/Halftone.tsx`、`local-state.ts` 的 `THEME_COLOR`。改主题色时这些地方要同步。
- `HotTopics`（`features/feed/HotTopics.tsx:38`）用了径向渐变，违反“无渐变”原则。
- 同类搜索框桌面高度不同：`SearchField` 42px，`FilterSearch` 32px；桌面按钮 `lg:h-8` 与 `lg:h-9` 混用；`ThemeSwitch` 常规 34px，紧凑 28px。
- z-index 没有 token。
- 内部标识仍是 `aihot`：包名 `@aihot/*`、存储键 `aihot-*`、`<meta name="aihot-release">`、`@keyframes aihot-*`。其中 `<meta name="aihot-release">` 出现在页面源码里。
- `tests/web-text.ts` 的 `CHINESE_ONLY` 引用了不存在的模块路径。

## 11. 变更纪律

- **改页面前**：先查[功能台账](../docs/feature-ledger.md)确认这个功能现在的状态，再看[用户旅程](mockup/journeys.html)判断改动影响哪条路径、哪个角色。
- **改页面时**：用本文第 4 节的 token，守第 9 节的规则；不要为单个页面发明新的颜色、字号、圆角、动效。
- **改页面后，同一次提交里**：更新台账对应行；更新旅程和对应的 `design/mockup/*.html`；如果改的是设计规则本身，更新本文并在第 10 节增删对应条目。
- 单页稿只改要改的 DOM，不对整份 HTML 做全局替换；修改后检查资源链接和受影响的状态。
- 本文是“现状”。新增的设计决定（比如融资事件表的版式）定下来后，写进第 3 到 5 节，并从第 10 节移走已解决的不一致。
