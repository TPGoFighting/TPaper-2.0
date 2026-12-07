# TransPaper 架构速览

## 1. 三仓协同拓扑

| 仓库 | 线上域名 | 本地监听 | 职责边界 |
| :--- | :--- | :--- | :--- |
| `tpaper` (Next.js 15 + SQLite) | `https://tpaper.tpgofighting.top` | `127.0.0.1:8093` | 主业务后端、Better Auth 鉴权、试卷生成流水线、计费账本、Web 前台与 `/admin`、Expo OTA 分发 |
| `tpaper-app` (Expo Router + RN) | 原生 Android / iOS | — | 移动端主客户端（OTA 热更新直连 `tpaper` API） |
| `tp-pay` (Node HTTP + SQLite) | `https://pay.tpgofighting.top` | `127.0.0.1:8140` | 独立聚合收银网关，集中保管抖音直连商户凭证与微信/支付宝收款码，通过 HMAC Webhook 回调业务站 |

## 2. 核心业务与生成流水线 (`lib/agent/`)

```
上传/分片 (/api/papers/upload*) ─▶ orchestrator.runGenerationPipeline
  ├─ 引擎选择 (`TPAPER_ENGINE`):
  │    ├─ `antigravity-api` (生产主力): `antigravity-api-runner.ts` (并发拆页识别)
  │    │     └─ `paper-enricher.ts` (同步阻塞阶段 2: 四段式解析 + 三色标注 + fallbackModel 重试 + 质量门禁)
  │    ├─ `mock-*` (出模拟卷): `mock-exam-generator.ts` (基于 `llm-transport.ts`)
  │    └─ `qwen` (兜底): `paper-understanding.ts` + `generateStandaloneTestHtml` + `reviewer.ts`
  └─ 通过门禁后写入磁盘产物并同步 SQLite 索引 (`papers_index` / `generation_jobs`) ─▶ 状态置为 `ready`
```

- **领域模型**：`lib/types/paper.ts` 定义 `Paper` / `Question`（`SamplePaper` 为兼容别名）。
- **HTML 产物渲染**：`lib/html-generator.ts` + `lib/html-generator/{styles,client-script}.ts` 生成离线单文件 HTML。

## 3. 持久化分工 (`data/`)

| 介质 | 路径 | 存储内容 |
| :--- | :--- | :--- |
| SQLite (`WAL`) | `data/tpaper.db` | Better Auth (`user`/`session`/`account`/`verification`)、`user_profiles`（含 `membership_expires_at` / `credits`）、`billing_orders`、`entitlement_ledger`、`papers_index`、`generation_jobs`、`system_settings`、`usage_logs`、`daily_checkins`、`user_feedback`、`admin_audit_logs` |
| 磁盘目录 | `data/generated-papers/{id}/` | `manifest.json`（完整题库 JSON）、`index.html`（单文件网页试卷） |
| 磁盘目录 | `data/jobs/{id}/` | 运行态与历史作业 `status.json` / `output/` 快照 |
| 磁盘目录 | `data/ota/{runtimeVersion}/{platform}/{ts}/` | Expo OTA 更新包（由 `tpaper-app/scripts/publish-ota.sh` 上传） |

## 4. 鉴权与计费数据流

- **鉴权 (`lib/auth.ts`)**：Better Auth + `@better-auth/expo` + `emailOTP`（支持 Resend / SMTP，未配置发信且仅注册时可关闭校验）；`GET /api/auth/providers` 动态下发可用方式。
- **计费模式 (`lib/admin.ts` + `lib/billing.ts`)**：支持 `free` / `freemium` / `subscription` / `credits`。`freemium` 下顺序为：`付费有效通票 (membership_expires_at)` → `当日免费次数` → `点数余额 (credits)` → `402 PAYMENT_REQUIRED (/pricing)`。
- **支付闭环 (`app/api/billing/*`)**：下单 (`tp-pay`) → 抖音自动查单/回调 或 微信/支付宝人工核验 → 验签 `/api/billing/webhook` → 单事务更新订单、`user_profiles` 与 `entitlement_ledger`。

## 5. 运维与发布

- **VPS 重建与重启**：`cd /var/www/tpaper && npm run build && pm2 restart tpaper --update-env`
- **移动端 OTA 全通道发布**：`cd /Users/tyler/code/tpaper-app && for args in "android 1.4.0" "android 1.3.0" "android 1.2.0" "ios 1.4.0" "ios 1.3.0"; do ./scripts/publish-ota.sh ${=args}; done`
