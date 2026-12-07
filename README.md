# TransPaper (`tpaper`)

AI 试卷数字化与交互式模拟测试平台：支持上传 PDF / DOCX / 图片 / HTML / 文本试卷，自动提取题干、选项、LaTeX 公式、几何 SVG 与四段式深度解析，生成独立单文件交互式网页试卷，并通过统一 API 驱动 Web 端与原生移动端（`tpaper-app`）。

> 系统全貌、仓库拓扑、存储层与运维部署命令见 [ARCHITECTURE.md](./ARCHITECTURE.md)。历史早期设计草稿已归档至 `docs/archive/`。

## 快速开始

```bash
cp .env.example .env.local   # 按需填入 Auth / LLM / 邮件 / 支付网关配置
npm install
npm run dev
```

## 常用验证命令

```bash
npx tsc --noEmit
npm test
node -r sucrase/register --test tests/billing.test.cjs tests/admin-and-billing.test.cjs tests/ota-protocol.test.cjs tests/auth-otp.test.cjs tests/auth-signup-verify.test.cjs
npm run build
```

## 线上冒烟校验（Canary E2E）

```bash
node scripts/canary-e2e.mjs --url https://tpaper.tpgofighting.top --cookie "<session_cookie>"
```
