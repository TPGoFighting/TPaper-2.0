<div align="center">

<img src="./public/brand/tp-logo.png" alt="TransPaper Logo" width="88" height="88" />

# TransPaper (`TPaper 2.0`)

**AI-Native 试卷数字化重构、模拟出卷与全栈刷题引擎**

让静态 PDF、拍照试卷与课程讲义秒级进化为支持 LaTeX、代码高亮、双语瞬切、深度批注与云端同步的交互式考场

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-15.1-000000?style=flat-square&logo=nextdotjs)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![SQLite WAL](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite)](https://www.sqlite.org/)
[![Better Auth](https://img.shields.io/badge/Auth-Better_Auth-1D63ED?style=flat-square)](https://www.better-auth.com/)
[![Mobile App](https://img.shields.io/badge/Mobile-TransPaper--App-1959C8?style=flat-square&logo=expo)](https://github.com/TPGoFighting/TransPaper-App)

[在线体验](https://tpaper.tpgofighting.top) · [移动端仓库](https://github.com/TPGoFighting/TransPaper-App) · [系统架构](./ARCHITECTURE.md) · [快速开始](#-快速开始) · [环境变量](#-环境变量配置)

</div>

---

## 🧭 TransPaper 开源生态

| 仓库 | 定位 | 线上入口 / 链接 |
| :--- | :--- | :--- |
| **TPaper-2.0** *(本仓库)* | Next.js 15 Web 前台、AI 制卷/模拟出卷流水线、Better Auth 鉴权、SQLite 账本、后台 `/admin` 与自托管 Expo OTA 分发中心 | [github.com/TPGoFighting/TPaper-2.0](https://github.com/TPGoFighting/TPaper-2.0) · [线上站](https://tpaper.tpgofighting.top) |
| **TransPaper-App** | Expo SDK 58 + React Native 0.88 原生客户端（iOS / Android），支持竖屏滑屏刷题、离线缓存、双向进度同步与热更新 | [github.com/TPGoFighting/TransPaper-App](https://github.com/TPGoFighting/TransPaper-App) |

---

## ✨ 核心特性

- **📄 多模态原卷转录流水线**
  - 支持直接上传或分片断点续传（`chunk` + `complete`）PDF、DOCX、拍照图片、HTML 与纯文本试卷。
  - 并发拆页识别结合 `jsonrepair` 容错与质量门禁重试（`fallbackModel`），稳定输出结构化 `manifest.json` 题库与离线单文件 `index.html`。
- **🧠 基于学习资料的 AI 模拟出卷 (`mock-exam-generator`)**
  - 支持导入课堂讲义、复习资料、往年真题或站内试卷，按 **基础 / 标准 / 拔高** 难度与 **与原卷一致 / 按资料规定 / 自定义** 规模量身生成模拟卷。
- **🔬 理工与全英学科深度排版优化**
  - **代码专项优化**：多语言语法高亮、行号定位、自动横滑/折行与代码片段标记。
  - **全英试卷与双语引擎**：原生英文/中文/双语结构提取，支持客观题即时判分与主观题 AI 批改（`POST /api/papers/grade`）。
  - **公式与图形保真**：LaTeX 语义清洗（`latex-sanitize`）搭配本地打包 KaTeX 字体，离线亦可精准渲染数学公式与几何 SVG。
- **💡 四段式结构化答案与多色批注**
  - 为每道题自动生成 **参考答案**、**分色标注卡片（关键思路 / 核心要素 / 易错陷阱）**、**逐步推导解析** 与阅读理解 **原文证据句批注**。
- **☁️ 全端账号与双向云同步 (`study-sync`)**
  - 基于 Better Auth + `@better-auth/expo` 与邮箱 OTP 验证码打通 Web 与移动端；刷题进度、错题集、收藏与每日打卡双向合并同步（`GET/POST /api/me/progress*`）。
- **⚙️ 运营控制台与自托管 OTA**
  - 内置 `/admin` 管理面板（用户、作业队列、试卷审核、财务订单、会员/点数计费规则与审计日志），支持支付宝支付集成（`alipay-sdk` / `tp-pay` Webhook）及原生 App OTA 热更新托管（`app/api/ota/*`）。

---

## 🏛 系统架构

```mermaid
flowchart LR
  Web["Web 前台<br/>Next.js SSR / SPA"] --> API["Next.js 15 App Router API"]
  App["移动端 TransPaper-App<br/>Expo / React Native"] --> API

  API --> Auth["Better Auth + Email OTP<br/>(@better-auth/expo)"]
  API --> Pipeline["AI 制卷调度中心<br/>orchestrator.ts"]
  API --> Sync["进度与学情同步<br/>study-sync.ts"]
  API --> Billing["计费账本 & /admin<br/>Alipay / Webhook"]
  API --> OTA["Expo OTA 分发<br/>app/api/ota/*"]

  Pipeline --> EngineA["antigravity-api<br/>并发拆页 + paper-enricher"]
  Pipeline --> EngineB["mock-exam-generator<br/>按资料定制模拟卷"]
  Pipeline --> EngineC["qwen 兜底引擎<br/>+ HTML 单文件渲染"]

  Auth --> DB[("SQLite WAL<br/>data/tpaper.db")]
  Sync --> DB
  Billing --> DB
  Pipeline --> Disk[("磁盘产物<br/>generated-papers / jobs / ota")]
```

> 更完整的仓库协同拓扑、数据表职责及运维细节，请参阅 [ARCHITECTURE.md](./ARCHITECTURE.md)。

---

## 🛠 技术栈

| 层级 | 选型与版本 | 说明 |
| :--- | :--- | :--- |
| 全栈框架 | `Next.js 15.1.7` + `React 19` + `TypeScript 5` | App Router 前后端一体、SSE/轮询状态流、Standalone 输出 |
| 样式与动效 | `Tailwind CSS 3.4` + `Framer Motion 12` + `Lucide` | 响应式瓷白工作台与交互动画 |
| 数据库与持久化 | `better-sqlite3 13` (WAL 模式) + 本地产物目录 | 零外部数据库依赖，高并发读写用户态、作业与题库索引 |
| 身份认证 | `better-auth 1.7` + `@better-auth/expo` + `Nodemailer` | 会话 Cookie / Bearer 令牌双栈支持，Resend / SMTP 发信 |
| 文档与 AI 工具链 | `unpdf` / `pdf-parse` + `jsonrepair` | PDF 文本/图像提取、多模型兼容调用与结构修复 |
| 数学与单文件构建 | `KaTeX` + 自研 HTML 生成器 (`lib/html-generator.ts`) | 离线自包含交互式网页试卷渲染 |
| 支付与运营 | `alipay-sdk 4.14` + HMAC Webhook 账本 | 支持免费/订阅/按量点数策略切换与手工核验 |

---

## 🚀 快速开始

### 环境要求

- **Node.js** `>= 20.x` 与 **npm** `>= 10.x`
- 编译环境支持 `better-sqlite3` 原生扩展（macOS Xcode Command Line Tools / Linux `build-essential` + `python3`）
- 至少一组可用的 OpenAI 兼容模型接口或阿里云百炼（Qwen）API Key

### 本地启动步骤

```bash
# 1. 克隆仓库
git clone https://github.com/TPGoFighting/TPaper-2.0.git
cd TPaper-2.0

# 2. 复制并配置环境变量
cp .env.example .env.local

# 3. 安装依赖并启动开发服务器
npm install
npm run dev
```

启动后默认访问 `http://localhost:3000`。生产模式构建与启动：

```bash
npm run build
npm run start
```

---

## 🔐 环境变量配置

完整模板见 [`.env.example`](./.env.example)。本地开发仅需配置 **鉴权密钥** 与 **任意一组 AI 模型接口** 即可运行核心制卷功能：

| 分组 | 关键变量 | 必填 | 说明 |
| :--- | :--- | :---: | :--- |
| **鉴权与站点** | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | ✅ | Better Auth 签名密钥（>=32 位）与站点基准 URL |
| **第三方登录** | `GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET` | ➖ | 可选 OAuth 登录提供商 |
| **邮件服务** | `RESEND_API_KEY` / `SMTP_HOST` + `SMTP_USER` + `SMTP_PASS`, `EMAIL_FROM` | ➖ | 用于邮箱 OTP 验证码登录与注册验证（Resend 优先） |
| **主 AI 引擎** | `TPAPER_ENGINE`, `ANTIGRAVITY_API_BASE_URL`, `ANTIGRAVITY_API_MODEL`, `ANTIGRAVITY_API_ENRICH_MODEL`, `ANTIGRAVITY_API_ENRICH_FALLBACK_MODEL` | ✅ | 主力拆页识别与四段式深度解析管线配置 |
| **兜底大模型** | `QWEN_API_KEY`, `QWEN_BASE_URL`, `QWEN_MODEL` | ➖ | OpenAI 兼容兜底模型（如 DashScope Qwen） |
| **支付与收银台** | `ALIPAY_APP_ID`, `ALIPAY_PUBLIC_KEY`, `ALIPAY_PRIVATE_KEY`, `TP_PAY_*` | ➖ | 支付宝网站支付与聚合收银 Webhook 验签配置 |
| **移动端 OTA** | `TPAPER_PUBLIC_ORIGIN`, `TPAPER_OTA_DIR`, `TPAPER_LATEST_VERSION` | ➖ | 面向 `TransPaper-App` 的热更新与版本下发配置 |

---

## 📂 项目结构

```text
TPaper-2.0/
├── app/
│   ├── page.tsx                  # 首页与试卷工作台入口
│   ├── study/ & p/[slug]/        # 在线学习与交互试卷详情页
│   ├── login/ & pricing/ & download/  # 登录、会员定价与 App 下载页
│   ├── admin/                    # 运营后台（用户/作业/订单/试卷/配置/反馈）
│   └── api/
│       ├── auth/[...all]/        # Better Auth + OTP 路由
│       ├── papers/               # 上传、分片、生成、状态轮询、模拟出卷、AI 批改
│       ├── me/                   # 个人画像、每日打卡、云端进度双向同步
│       ├── ota/ & app/           # Expo 移动端 OTA manifest 与资源分发
│       └── admin/ & billing/ & alipay/  # 计费账本、支付与管理接口
├── components/                   # 首页模块、上传卡片、进度动画与桥接脚本
├── lib/
│   ├── agent/                    # orchestrator、拆页解析、mock 生成与 LaTeX 清洗
│   ├── html-generator.ts         # 独立单文件交互 HTML 编译器
│   ├── auth.ts / db.ts / billing.ts / study-sync.ts  # 核心基础设施
│   └── ota/ & alipay.ts / mailer.ts
├── public/                       # 品牌插画、图标与本地 KaTeX 字体资源
├── scripts/                      # Canary E2E、HTML 审计与数据库迁移脚本
├── tests/                        # 单元测试、回归测试与属性测试（PBT）
├── docs/                         # 设计规范与历史归档文档
└── ARCHITECTURE.md               # 系统拓扑与部署指南
```

---

## 🧪 测试与运维校验

```bash
# TypeScript 静态类型检查
npx tsc --noEmit

# 运行核心单测与属性测试
npm test

# 运行鉴权 / 计费 / 后台 / OTA 全量测试套件
node -r sucrase/register --test \
  tests/billing.test.cjs \
  tests/admin-and-billing.test.cjs \
  tests/ota-protocol.test.cjs \
  tests/auth-otp.test.cjs \
  tests/auth-signup-verify.test.cjs \
  tests/study-sync.test.cjs \
  tests/mock-exam.test.cjs

# 生产构建
npm run build

# 线上冒烟校验（Canary E2E）
node scripts/canary-e2e.mjs --url https://tpaper.tpgofighting.top --cookie "<session_cookie>"
```

---

## 🗺 路线图

- [x] PDF / DOCX / 图片分片上传与 AI 自动重构交互式试卷
- [x] 学习资料定制模拟卷生成（难度与规模可配）
- [x] 四段式结构化解析、代码高亮与双语/英文优化
- [x] Better Auth + 邮箱 OTP 鉴权、Web/App 双向进度云同步
- [x] 自托管 Expo OTA 热更新分发与 `/admin` 运营台
- [ ] 更多学科题型模板与错题智能薄弱点图谱

---

## 🤝 参与贡献

欢迎通过 Issue 反馈解析边界案例或提交 Pull Request：

1. Fork 本仓库并创建功能分支（`git checkout -b feat/your-feature`）。
2. 提交前请确保 `npx tsc --noEmit` 与相关 `tests/*.test.cjs` 全部通过。
3. 发起 Pull Request，附带清晰的问题背景与验证输出。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源，可自由用于学习、二次开发与商业部署（需保留原版权声明）。
