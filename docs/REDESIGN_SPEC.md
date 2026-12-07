# TPaper 理想形态产品重构设计规范 (REDESIGN_SPEC)

> 本规范为所有实现 Subagent 的统一视觉、交互与工程契约，必须严格遵守。

## 1. 视觉系统（白底网格 · 黑白主色 · 淡蓝次色 · 红橙黄绿辅助）

### 1.1 背景与网格
- **禁止**使用旧版暖米黄 `#FAF7F1`、粗黑漫画硬阴影（`4px 4px 0px #0F1115`）、任何 CSS `linear-gradient` / `radial-gradient` 渐变背景、以及任何 Emoji 字符。
- **主画布**：纯白底网格 `.paper-grid`：
  - `background-color: #FFFFFF;`
  - `background-image: linear-gradient(to right, rgba(15, 23, 42, 0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(15, 23, 42, 0.045) 1px, transparent 1px);`
  - `background-size: 24px 24px;`
  - 注意：仅用于背景网格线的 1px 网格规则除外，所有按钮、进度条、卡片、徽章一律纯平色（零装饰性渐变）。
- **卡片与表面**：
  - 纯白卡片 `#FFFFFF`，`1px solid #E2E8F0`，圆角 `14px`–`16px`，极轻投影 `0 1px 2px rgba(15, 23, 42, 0.04)`；hover 时边框转 `#CBD5E1` 或 `#93C5FD`，轻抬 `translateY(-2px)` 与 `0 8px 24px rgba(15, 23, 42, 0.06)`。

### 1.2 色彩 Token
- **主色调（黑 / 白）**：
  - `ink`: `#0F172A`（主文字、主按钮底色、强边框）
  - `ink-secondary`: `#475569`（正文/次要说明）
  - `ink-muted`: `#94A3B8`（占位符/辅助信息）
  - `surface`: `#FFFFFF`、`surface-subtle`: `#F8FAFC`、`border`: `#E2E8F0`
- **次色调（淡蓝 — 品牌与交互焦点色）**：
  - `sky-tint` / `blue-soft`: `#EFF6FF`（淡蓝底卡片、激活态底色）
  - `blue-surface`: `#DBEAFE`（淡蓝徽章、选中选项底色）
  - `blue-border`: `#93C5FD` / `#BFDBFE`（聚焦/激活边框）
  - `blue-accent`: `#2563EB`（主交互高亮、进度条、链接、当前步骤）
- **辅助语义色（红 / 橙 / 黄 / 绿，克制点缀，纯平色）**：
  - **红（错误 / 错题）**：`#DC2626`（字/线）、`#FEF2F2`（底）、`#FECACA`（边框）
  - **橙（AI 解析 / 计时提醒 / 主观题）**：`#EA580C`（字/线）、`#FFF7ED`（底）、`#FED7AA`（边框）
  - **黄（收藏标星 / 易错警示）**：`#CA8A04`（字/线）、`#FEFCE8`（底）、`#FEF08A`（边框）
  - **绿（正确 / 通过 / 完成）**：`#059669`（字/线）、`#ECFDF5`（底）、`#A7F3D0`（边框）

### 1.3 清爽排版原则
- 遵循 **「避免不必要的辅助标签与说明，让布局本身发挥解释作用」**。
- 删除冗长的编号徽章（如 `02 / 核心产品理念`）、重复说明文字、过密装饰边框。
- 全站及生成的单文件 HTML **零 Emoji**，统一使用 Lucide 图标或极简内联 SVG。

## 2. TP 品牌资产映射

所有图片均已压缩并透明抠底至 `/Users/tyler/Code/tpaper/public/brand/`，前端优先使用 `<picture>` 加载 `.webp` 并以 `.png` 兜底（且加 `loading="lazy" decoding="async"`，首屏 Hero 图除外）：
- Logo：`/brand/tp-logo.webp`（`/brand/tp-logo.png`），Favicon：`/favicon.png`
- 单文件导出 HTML 内联 Logo Data URI 存储在 `/brand/tp-logo-inline.txt`（绝对禁止再引用 `/tabbit-logo.jpg`）
- 人物点缀插画：
  - `mascot-greet`（招手问候）：Hero 欢迎态
  - `mascot-think`（托腮思考）：AI 理解试卷 / Before-After 思考
  - `mascot-notes`（手写笔记）：构建 HTML 产物 / 作答
  - `mascot-focus`（专注工作）：QA 质检 / 审计
  - `mascot-like`（开心点赞）：生成完成 / 高分庆祝
  - `mascot-spark`（侧脸灵感）：核心理念 / 灵感闪现
  - `mascot-read`（阅读时光）：样例试卷推荐
  - `mascot-phone`（查看手机）：移动端 100dvh 预览展示

## 3. 动效规范
- 仅使用 GPU 合成属性（`transform`, `opacity`, `clip-path`），遵守 `prefers-reduced-motion: reduce`。
- **关键动效清单**：
  1. Hero 错峰入场动画 + Mascot 轻盈呼吸漂浮与状态切换弹簧过渡（`type: 'spring', stiffness: 320, damping: 24`）。
  2. Dropzone 拖拽磁吸反馈、5-Agent 实时流水线节点脉冲与 2.5px 淡蓝进度线推进。
  3. Before/After 右侧真实交互试做卡片：选项点击按压弹性、即时判对（绿）/判错（红）反馈、手风琴解析平滑展开。
  4. 5-Agent 流水线展示区：点击/轮播节点切换、数据流连接脉冲、对应 Mascot 状态联动。
  5. 移动端/桌面端预览切换器：弹簧滑块 Tab + 设备视口平滑切换。
  6. 单文件 HTML 产物：题目切换平滑滑入/淡出、移动端手势左右切题、底部答题卡抽屉拖拽关闭。

## 4. 关键兼容契约（严禁破坏）
- `lib/html-generator.ts` 生成的 HTML 必须保留：
  - `class="q-card"`（每题一个，供 `reviewer.ts` 计数校验）
  - `submitTest` 与 `timerBadge`
  - HTML 与属性 XSS 转义（通过 `core-regressions.test.cjs` 全部测试）
  - 结构化解析对象格式化（不出现 `[object Object]`）
  - KaTeX `$$` / `$` 闭合与渲染
  - 主观题调用 `gradingEndpoint` (`/api/papers/grade`)
  - `postMessage` 事件：`TPAPER_READY`、`TPAPER_PROGRESS`、`TPAPER_SUBMIT`
  - 移动端 `<= 768px` 具备 Portal 门户大盘 + `100dvh` 锁定单题流
