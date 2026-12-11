# 肌智派 AI 测肤小程序（NIHPLOD-MP-Face-Scan）

基于微信小程序的 AI 测肤应用：问卷 + 人脸拍摄 + 云端 AI 分析，生成十维皮肤报告与个性化护肤建议。

- 原生小程序（无框架），基础库 3.16.2，支持 `lazyCodeLoading`
- 人脸采集使用微信 VisionKit（106 关键点）做实时姿态检测与自动拍摄；四步姿态仅用于引导/活体流程，实际分析只提交正脸单图
- 结果页优先使用服务端 `ReportView`（`/api/advisor/reports/:id/view`），历史/档案使用 `history?view=1`；旧报告自动回退原始结果
- 接口与 H5 仓库 `skin-advisor-standalone` 对齐（字段、错误格式、轮询策略）

## 功能流程

```
底部导航：首页 / 档案 / 顾问 / 我的
首页 → 点击「开始测肤」→ 微信官方隐私授权（如需）→ 微信登录（未登录时）
  → 敏感信息同意 Sheet（面部照片 / 健康信息 / 第三方 AI）
  → 问卷答题（性别前置 + dependsOn 条件题 + 次数限额拦截）
  → 人脸采集（正脸/右转/左转/抬头，VisionKit 自动拍摄；四步仅做姿态引导）
  → 正脸单图 base64 提交 face-analyze（失败重试复用 sessionId，不重复扣次）
  → 提交分析（异步任务，3s 轮询 × 60 = 180s）
  → 测肤报告（雷达图 / 维度明细 / 问题与建议 / 商品推荐 / 证书海报）
  → 历史报告（分页列表 + 详情回看）
  → 积分商城 / 账号注销入口（短信验证码 + 冷静期）
```

## 页面

| 页面 | 路径 | 说明 |
| --- | --- | --- |
| 首页 | `pages/index` | 自定义导航栏；最近报告、拍摄准备折叠、隐私同意 Sheet、开始测肤 CTA |
| 登录 | `pages/login` | 微信一键登录；新用户 `getPhoneNumber` 免短信绑手机号 |
| 问卷 | `pages/questionnaire` | 动态题目、`dependsOn` 条件显示、测肤次数限额拦截 |
| 拍摄 | `pages/capture` | 四步姿态引导（方向箭头/提示/暗角），VisionKit 106 关键点自动检测与拍摄；分析只用正脸单图 |
| 分析中 | `pages/analyzing` | 提交异步分析任务并轮询状态，模拟进度条 |
| 报告 | `pages/result` | 吸顶章节导航（总览/十维/问题/方案/产品）、十维雷达图（canvas 2d）、商品推荐、证书海报；端侧 canvas 失败自动回退服务端 `/api/advisor/reports/:id/poster` |
| 档案 | `pages/archive` | 底部 tab；统计 / 趋势 / 打卡 / 护肤历程；统计后置产品反馈入口 |
| 历史 | `pages/history` | 档案的二级页「全部测肤报告」，分页回看；档案仍是测肤记录主入口 |
| 产品反馈 | `pages/product-feedback` | 使用 28 天后对推荐产品评分、肤感、效果、回购意愿（统一 Sheet） |
| 我的 | `pages/profile` | 底部 tab；资料 / 手机号 / 密码 / 地址 / 会员用量 / 积分商城 / 账号注销 |
| 护肤顾问 | `pages/advisor` | 底部 tab；报告上下文通过本地交接；AI/人工会话、图片消息；人工转接仅钻石卡权益（`access.humanAdvisor`） |
| 隐私与授权 | `pages/consent` | 查看/撤回主站隐私政策、服务条款与护肤顾问 AI 处理同意 |
| 账号注销 | `pages/account-deletion` | 短信验证 + 冷静期申请 / 撤回注销 |
| 法务 | `pages/legal` | 隐私政策 / 用户协议（登录页与首页入口） |

### 护肤顾问图片消息

- 支持发送图片：单条 1 张，JPG / PNG / WebP，≤5MB，服务端压缩为 WebP。
- AI 看图：每天 5 张（成功得到 AI 回复才计数）；超出后图片自动转人工，人工收图不设产品日额度（有防滥用上限）。
- 图片走私有存储 + 短时签名 URL；上传接口 `POST /api/advisor/chat/upload`，消息接口新增 `attachmentId`。
- 旧版本客户端兼容：图片消息内容兜底为 `[图片]`。

## 目录结构

```
├── app.js / app.json / app.wxss   # 应用入口、路由、tabBar 与全局设计 token
├── config.js                      # 全局常量（域名、client_id、存储 key、小店占位）
├── project.config.json            # 开发者工具项目配置（appid 等）
├── images/                        # 静态图片资源（tabbar/ 下为底部导航图标）
├── components/                    # 基础 UI 组件
│   ├── ui-sheet/                  # 统一底部弹层（遮罩 / 标题 / 滚动区 / footer 插槽）
│   ├── ui-empty/                  # 统一空状态 / 登录态 / 错误态
│   ├── ui-skeleton/               # 统一骨架屏
│   ├── ui-chip-group/             # 单选 / 多选 chip（支持颜色点 / 网格 / 上限）
│   ├── ui-list-row/               # 设置列表行（label / value / 箭头 / 危险态）
│   └── ui-field/                  # 通用表单字段（input / textarea / 必填 / 错误）
├── pages/                         # 页面（见上表；含 legal / account-deletion）
└── utils/
    ├── auth.js                    # 登录 / 绑手机 / token 刷新 / 登出（OAuth public client）
    ├── request.js                 # 统一请求封装：双 base、401 静默刷新重试、错误解析
    ├── upload.js                  # 通用上传（头像 / 顾问会话图片），401 刷新重试与进度回调
    ├── account.js                 # 用户中心共享逻辑（资料 / 换绑 / 密码 / 重新登录）
    ├── main-consent.js            # 主站法律同意补写（privacy + terms）
    ├── handoff.js                 # 转人工意图识别（排除咨询/否定语境，避免误判）
    ├── subscribe.js               # 报告完成 / 复测提醒订阅消息
    ├── legal-text.js              # 隐私政策 / 用户协议简明版文案
    ├── report-view.js             # ReportView 拉取/缓存/页面字段映射
    ├── analytics.js               # 埋点（与 H5 analytics/track 共用事件枚举）
    ├── radar.js                   # 十维雷达图绘制（canvas 2d，dpr 适配）
    ├── trend.js                   # 肌肤趋势折线图（canvas 2d）
    ├── poster.js                  # 证书海报端侧合成（底图 + 动态数据叠加 + 二维码）
    ├── ingredients.js             # 成分名称规范化
    ├── util.js                    # 维度标签、格式化等公共方法
    └── uuid.js                    # sessionId 生成
```

## 后端接口

| 域名 | 用途 |
| --- | --- |
| `https://nihplod.cn` | 官网主站：登录（`/api/auth/wechat/miniprogram-login`）、token 刷新（`/api/oauth/token`）、撤销（`/api/oauth/revoke`）、资料/地址/密码/换绑、头像上传（`/api/oauth/userinfo/avatar`）、顾问会话图片上传（`/api/advisor/chat/upload`）、主站法律同意（`/api/oauth/consent`）、账号注销（`/api/oauth/account/deletion`，验证码端点 `/api/oauth/account/deletion/send-code`）、专属顾问会话（`/api/advisor/chat`、`/api/advisor/chat/messages`、`/api/advisor/chat/handoff`、`/api/advisor/consent`、`/api/advisor/profile`） |
| `https://smart.nihplod.cn` | 测肤子站：`questions` / `face-analyze` / `analyze` / `session/status` / `advisor/reports/:id/view` / `advisor/reports/:id/feedback` / `advisor/history?view=1` / `user/diary` / `user/skin-trends` / `user/product-feedback/pending` / `user/product-feedback` / `score-percentile` |

鉴权模型：登录拿到 `accessToken` + `refreshToken`，请求层自动注入 `Authorization: Bearer`；token 过期前 5 分钟主动预刷新，401 时静默刷新一次并重试原请求，仅服务端明确拒绝（4xx ≠ 429）才清登录态跳登录页。

## UI 设计体系

- 设计 token 统一在 `app.wxss`：语义色、字号、间距、圆角、阴影、层级与缓动
- 基础组件：`ui-sheet`（底部弹层）、`ui-empty`（空/错误/登录态）、`ui-skeleton`（骨架屏）、`ui-chip-group`（筛选/标签）、`ui-list-row`（设置行）、`ui-field`（表单字段）
- 通用类：`.card` / `.row` / `.row-label` / `.row-value` / `.divider` / `.hint` / `.btn-primary` / `.btn-plain` / `.btn-block`
- 页面只写业务样式；弹层、空状态、骨架屏不再各页重复实现
- 当前不引入第三方 UI 库，保持原生组件 + 自研组件；后续若表单复杂度上升，再评估 TDesign 等可主题化方案
- 登录门禁统一：受保护页面未登录时展示同一个 `ui-empty` 登录态；底部 tab（档案/顾问/我的）未登录点击时直接打开登录页，登录成功后返回原 tab

## 开发与运行

1. 用微信开发者工具「导入项目」选择本项目根目录（AppID：`wxb52753aa11ed6654`）
2. 无需 npm 构建（`nodeModules: false`），直接编译运行
3. 静态完整性检查（JS 语法 / JSON / WXML 标签与事件 / class 定义 / 页面路由 / CSS 变量 / 编码）、ESLint、
   全量 JS 类型检查（`app/config/utils/pages`，基于 miniprogram-api-typings；页面自定义
   实例属性通过 `utils/page.js` 的 `definePage` 放宽为索引签名）与核心逻辑测试：
   ```
   npm run check
   npm run lint
   npm run typecheck
   npm test
   ```
4. 域名需在微信公众平台配置：
   - `request`：`https://nihplod.cn`、`https://smart.nihplod.cn`
   - `uploadFile`：`https://nihplod.cn`（头像与顾问会话图片上传）
   - `downloadFile`：`https://smart.nihplod.cn`、`https://nihplod.cn`（证书底图/图片、顾问图片预览）
5. 环境矩阵（`config.js` 按 `wx.getAccountInfoSync().miniProgram.envVersion` 自动切换）：
   - 开发版（develop）：`127.0.0.1:3000`（主站）/ `127.0.0.1:3002`（子站），需本地启动后端，并在
     `project.private.config.json` 设置 `"urlCheck": false`（该文件不入库，需本地自建）；
   - 体验版（trial）与正式版（release）：使用生产域名，会消耗真实 AI 配额并写入真实账号。

## 发版前置检查

- **OAuth scope**：`wechat-mp-skin` 的 OAuth Client 与官网 `MINIPROGRAM_CLIENTS` 需包含
  `profile:write`（资料/头像）、`password:write`（密码）、`phone:write`（换绑手机号）、
  `account:delete`（注销）。缺少时对应页面会返回 403。
- **收货地址**：官网 `OAUTH_ADDRESS_ALLOWED_CLIENTS` 需包含 `wechat-mp-skin`；
  否则 `/api/oauth/addresses` 全部 403（用户中心显示「暂不可用」）。
- **订阅消息**：`config.js` 中 `SUBSCRIBE_TEMPLATES` 的两个模板需已在小程序后台启用。
- **隐私版本**：`config.js` 的 `PRIVACY_VERSION` 必须与子站 `CONSENT_VERSION` 兼容。
- **顾问图片**：主站需配置私有图片存储（私有 OSS 或 `ALLOW_LOCAL_CHAT_MEDIA_STORAGE=true`）；
  微信后台隐私保护指引需声明「选中的照片或视频信息」用途；`uploadFile` 域名需包含 `https://nihplod.cn`。
- **AI 同意版本**：主站 `ADVISOR_AI_CONSENT_VERSION` 已升级（图片会发送给第三方 AI）；发布后存量用户需重新确认一次。
- **同意撤回链路**：主站需先部署 `DELETE /api/oauth/consent` 与顾问接口，子站需部署
  `/api/internal/user-data/consent`；否则“隐私与授权”页的撤回会因同步失败提示重试。
- **发布顺序**：主站（鉴权/撤回/分页）→ 子站（internal consent + 埋点枚举）→ 小程序。
- **法务文案**：`utils/legal-text.js` 为简明版，发版前与官网最新隐私政策/用户协议核对。
- **真机验证**：摄像头 VisionKit 自动拍摄、相册保存证书、微信小店/第三方小程序短链跳转。

## 配置说明

- `config.js`
  - `OFFICIAL_BASE_URL` / `ADVISORY_BASE_URL`：双后端域名
  - `WECHAT_SHOP`：微信小店 `store-product` 升级用 appid 占位；当前每个商品使用后端 `purchaseLinks` 中的 `miniProgramShortLink`，有短链才显示「微信小店购买」
  - `POINTS_MP`：积分商城小程序 appid/path（用户中心入口；跳转前由用户确认）
  - `PRIVACY_VERSION`：隐私协议版本，随 analyze 请求以上报 `privacyConsent`
  - `STORAGE_KEYS.PENDING_ANALYSIS`：分析失败会话暂存（重试复用 sessionId，避免重复扣次）
- `pages/capture/capture.js` 顶部 `CALIBRATION`：真机方向校准开关（`MIRROR_X` / `SWAP_XY`），跨机型适配时调整
- `project.private.config.json` 为本地私有配置，不入库（见 `.gitignore`）

## 购买渠道

- 四渠道：微信小店、天猫国际、小红书、抖音；后端 `Product.purchaseLinks` 为统一结构。
- 微信小店：商品级 `miniProgramShortLink` 直接 `wx.navigateToMiniProgram({ shortLink })`；跳转失败会复制短链兜底。真实短链需真机验证，并确认 `#微信小店://` 是否受当前微信版本/`app.json` allowlist 限制。
- 天猫国际/小红书/抖音：有 `miniProgramShortLink` 时跳转，否则报告页复制 `url` 后在对应 App 打开。
- 当前后台只写入 H5 URL 与小程序短链；`miniProgramPath`、`storeProductId` 为后续 `store-product` 预留，暂不生效。
- 兼容旧缓存：`purchaseLinks` 缺失的渠道会用旧 `affiliateLinks` 补齐（`taobao` → 天猫国际）。

## 隐私与数据

- 点击「开始测肤」时触发微信官方隐私授权；未登录先登录，登录后在底部 Sheet 勾选协议与敏感信息单独同意，再记录版本/时间并随 analyze 请求作为 privacyConsent 审计载荷（本地按 `userId` 校验归属：登录后同意绑定当前账号，登出后台保留但不跨账号复用）
- 登出会清理：token、用户信息、问卷答案、人脸照片路径、皮肤状态、报告缓存、失败分析暂存
- 四步拍摄完成后仅保留正脸，正脸图片在前端压缩后以 base64 提交子站 `face-analyze`；侧脸/下巴照片仅用于姿态引导并即时清理；头像走主站 `/api/oauth/userinfo/avatar` 专用上传端点
- 账号注销：用户中心 → 账号注销，先获取绑定手机号短信验证码，再走主站冷静期申请/撤回接口
