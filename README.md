# mcgo.app — Cloudflare Workers + D1

本地恢复版本与验证范围见 [Cloudflare 版本恢复说明](docs/RECOVERY.md)。
本轮可靠性、性能与发布流程改进见 [改进记录](docs/IMPROVEMENTS.md)。建议使用 Node.js 24 和 `npm ci` 安装锁定依赖。

本版本已经从传统 Node.js/Express + MySQL 服务器迁移为：

- Cloudflare Workers：后端 API
- Workers Static Assets：React/Vite 前端
- Cloudflare D1：业务数据库
- Wrangler migrations：数据库结构管理

旧版“执行自定义 JavaScript 脚本”的 SSO 功能已彻底移除。系统现在内置 **9 种受支持的接入方式**，包括下列官方兼容适配器及 PaaS 智能体任务接入：

| 接入方式 | 传输协议 | 官方服务类 | 证据等级 |
|---|---|---|---|
| `java` | HTTP form（`/open` REST） | `NewTrainingInterfaceUtilService` | official-captured |
| `net` | SOAP 1.1 / Axis | `NetGeneralStandardInterfaceUtilService` | official-captured |
| `marketing` | SOAP 1.1 / Axis | `ShichangyingxiaoshapanInterfaceUtilService` | official-captured |
| `commerce` | SOAP 1.1 / Axis | `WangdianyunyingtuiguangGJshapanInterfaceUtilService` | official-captured |
| `managementAccounting` | SOAP 1.1 / Axis | `GuanlikuaijiGJshapanInterfaceUtilService` | official-captured |
| `crossBorderCommerce` | SOAP 1.1 / Axis | `KuajingdianshangshapanInterfaceUtilService` | official-captured |
| `enterpriseManagement` | SOAP 1.1 / Axis | `QiyeguanlishapanInterfaceUtilService` | official-captured |
| `direct` | 浏览器跳转 | （URL 原样返回） | official-static-derived |
| `paasV2` | HTTP JSON → POST form | `PaasV2AgentAdapter` | official-captured |

## 官方兼容层（official-compat）

所有跳转统一走 `official-compat` 执行器，行为与官方 `TrainingEntrance` 对齐：

- 每次跳转都执行官方远端班级/账号检查，不读取本地“已就绪”快捷路径；
- `common*` 方法白名单 + 10011 整方法重试（最多 3 次）并清除 `url/open` token 缓存；
- JAVA token 缓存 1 小时、获取最多 3 次；
- SOAP wire 与 Axis 1.4 一致：SOAPAction、`clientinfo` 头、null 数组省略、bean 字段顺序；
- 登录票据（`GetRegisterCode`：MD5 → DES/CBC/PKCS5）与官方逐字节一致；
- SSRF 防护：精确 host/port/context 校验、禁止重定向、响应字节上限；
- 错误日志结构化脱敏，不记录凭据、请求体与票据。

黄金样本：`tests/official-parity/` 下所有 profile 的请求 XML 均与官方 Axis Stub 的 loopback 捕获**逐字节一致**（`static-derived-captures.test.mjs`、`marketing-add-student-contract.test.mjs` 等）。捕获工具为 `tests/official-parity/soap-business/capture/` 下的 Java 程序，需要官方 JAR + Virbox agent 才能重新生成。

## 已实现范围与缺口

- 已实现的核心 `common*` 方法：`commonReturnTargetId`、`commonGetLoginName`、`commonCheckTrain`、`commonCheckTrainWithTeacher`、`commonReturnStudentBaseInfo`、`commonReturnTeacherBaseInfo`（覆盖登录跳转、建班建号、票据签发）。
- 远程删除班级：`.NET/沙盘类 SOAP` 走 `IsGroupExisted + DelGroup`；`JAVA` 走**账号管理 API 直删数据库**（通用原语 `POST /api/v1/db/delete`：执行端按 mcgo.app 编排的参数化删行操作，`DELETE FROM 班级表 WHERE 班级名列 = 班级名`，`dryRun` 可预览）。JAVA 不再使用 v3 删除密钥模块（v3 删班在真实平台不可用），也不再走 v1 open-API 组合（`markGroupDeleted` 在部分平台 302、`checkClassName` 在部分平台按 `uc_mode=5` 过滤导致班级不可见）。**卡片在编辑中（仅当 SSO 方式为 JAVA 接口时显示）配置"Java 班级删除映射"：选择账号管理 API 服务器 → 数据库 → 班级表 → 班级名列**，未配置时长按删除班级返回 409。长按删除进度条 JAVA 平台为蓝色、.NET/SOAP 为红色。
- 尚未实现的官方 `common*` 管理方法（18 个）：成绩/标签分查询（`commonGetExamPaperScore`、`commonGetTheoreticalScore`、`commonGetStudentTagNameScore*`）、报告与任务汇总（`commonGetTrainReport`、`commonGetTaskCollect`）、重置（`commonResetExamineData`、`commonResetEndExamTime`）、在线数（`commonGetOnlineCount`）、删除/换卷/备份（`commonMarkStudentDeleted`、`commonChangePaper`、`commonStartBackup*` 等）。
- 官方 JAR 中的 20 个旧版适配器（`service.impl`，旧 `ITrainingServiceInterface` 契约）未注册，仅保留取证记录。

## 1. 安装依赖

```bash
npm install
```

## 2. 登录 Cloudflare

```bash
npx wrangler login
```

## 3. 创建 D1 数据库

```bash
npm run db:create
```

命令会返回一个 `database_id`。将它填入 `wrangler.jsonc`：

```json
"database_id": "这里替换为真实的 D1 UUID"
```

## 4. 创建数据库表

```bash
npm run db:migrate:remote
```

## 5. 配置生产 Secrets

至少配置下面三个值，而且三者不要相同：

```bash
npx wrangler secret put JWT_SECRET
npx wrangler secret put SSO_CONFIG_ENCRYPTION_KEY
npx wrangler secret put INITIAL_ADMIN_BOOTSTRAP_SECRET
```

生成随机值可以使用：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

JAVA 接口需要全局默认 Token 时，可继续配置：

```bash
npx wrangler secret put ITMC_PLATFORM_TOKEN_NUMBER
npx wrangler secret put ITMC_PLATFORM_TOKEN_PASSWORD
```

六个 SOAP 沙盘（net、marketing、commerce、managementAccounting、crossBorderCommerce、enterpriseManagement）需要全局 SOAP 凭据时，可配置：

```bash
npx wrangler secret put SOAP_CLIENT_USERNAME
npx wrangler secret put SOAP_CLIENT_PASSWORD
npx wrangler secret put SOAP_STUDENT_INITIAL_PASSWORD
```

也可以在后台“免密登录配置”页按接入方式保存凭据；这些字段会使用 `SSO_CONFIG_ENCRYPTION_KEY` 加密后写入 D1，浏览器读取配置时不会返回密钥原文（管理员可点击“显示”按需解密查看）。

Other智能体来自大渔平台的官方智能体列表，超级管理员可在该分组点「刷新官方智能体」读取最新列表并加入新增的智能体，已有卡片不改动、不删除。读取列表需要一个大渔普通用户账号，可在同一位置点「大渔账号」填写或更换，验证登录成功后加密保存到 D1，优先于下列 Secrets。该刷新和可选的 Dayu 封面增强在未保存账号时使用 `DAYU_COVER_USERNAME` 和 `DAYU_COVER_PASSWORD` Secrets。若该组不完整，则整组回退到 `PAAS_V2_COVER_ADMIN_USERNAME` 和 `PAAS_V2_COVER_ADMIN_PASSWORD`。生产配置 `PAAS_V2_COVER_ADMIN_ENABLED=false` 暂停旧配置回退，确认凭据有效后可改为 `true`。两组均不完整时跳过增强、刷新会提示尚未配置账号，任务目录仍正常同步。封面增强的超时 `DAYU_COVER_TIMEOUT_MS` 默认 5000 毫秒，刷新固定为 60 秒；本地变量模板见 `.dev.vars.example`。

## 6. 修改域名设置

编辑 `wrangler.jsonc` 中的：

```json
"CORS_ORIGINS": "https://你的域名"
```

前端和 API 默认由同一个 Worker 提供，因此前端仍然使用 `/api` 相对路径。

## 7. 部署

```bash
npm run cf:deploy
```

部署完成后访问站点域名（CORS_ORIGINS 中的第一个 https 地址，生产为 https://mcgo.app）。Wrangler 输出的 `workers.dev` 地址上的页面会被跳转到站点域名：在那个地址上登录会因来源不在 CORS_ORIGINS 中而被拒绝。

该命令要求工作区已提交，先执行 `check` 和完整测试，复核代码未变化后发布，并写入 Git 提交号。`npm run cf:deploy:dry-run` 执行同样校验但不发布。`GET /api/version` 返回部署时的提交号；未注入时为 `null`。

GitHub 的 Validate 工作流在 push/PR 时检查代码。Deploy production 工作流只接受 main 分支的手动触发，需要 production 环境中的 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID` Secrets。部署命令不会自动迁移远程数据库；现有生产库应先核对实际 schema、备份并确认迁移。

工单中心依赖 D1 迁移 `0048_support_tickets.sql` 和 `TICKET_FILES` 绑定。首次部署前，在同一 Cloudflare 账户中创建 `mcgo-ticket-attachments` 私有 R2 存储桶，并应用 D1 迁移。工单记录及附件元数据随数据库备份导出，附件文件保存在 R2 中。管理员回复的邮件通知使用站点现有的邮件服务配置。

工作台右下角的客服聊天使用独立的 D1 会话和消息表。上线前应用 `0049_support_chat.sql` 至 `0053_support_chat_knowledge.sql`。聊天附件存放在同一个私有 R2 桶的 `support-chat/` 路径，D1 备份包含聊天记录、附件元数据、自动回复配置和管理员维护的问答语料。

管理员可在「系统管理 → 客服管理」查看接待概览、搜索和筛选会话、回复用户并结束人工接待。超级管理员可在其中的「自动回复」中配置常见问题模板和关键词。AI 回复默认关闭，启用时复用站点「API 设置」里的接口、模型和密钥。用户可直接发送「请转人工客服」。自动回复明确无法解决的问题也会转人工，客服结束接待后，后续消息恢复自动处理。含附件的消息由客服在会话中查看。

在工作台依次点击「系统工具 → 客服管理 → 问答语料」，管理员可维护分类、标准问题、答复、常见用户说法、识别词和追问答复。站点内置的语料可以编辑或停用，修改保存后即可用于客服对话。意图测试可预览匹配、需要澄清和未匹配三种结果。

自定义自动回复模板优先执行。问答语料通过标准问题、用户说法及词汇相似度识别意图。多个意图接近时，客服会列出选项请用户确认。同一会话近期识别到的意图可用于「详细一点」一类追问。语料识别在 Worker 内完成，未匹配时按站点现有的 AI 与人工接待规则处理。

管理员可在「系统工具 → 编辑 → 创建竞赛卡片」创建自己的卡片，并只能编辑、删除自己创建的卡片；名称和分类只提示本人有权限的卡片。卡片可以是普通链接，也可以沿用一张已授权的免密卡片：地址和接入方式取自原卡片并随其更新，创建者失去原卡片权限或原卡片停用后不能再进入。

### 多产品模拟比赛

「系统工具 → 模拟比赛」取代了原「开启竞赛」，管理员和超级管理员可用，各自只能管理自己发起的比赛。管理员只能选用本人有权限的卡片，只能邀请自己分组内的教师和学生参赛或担任评委。管理员失去某张卡片的权限、被停用或不再是管理员后，相应模块停止签发入口。旧竞赛记录保留在数据库中，平台上的班级和成绩不受影响，专用账号仍受保护，不能用于日常登录。

比赛发出邀请后，发起人可在比赛记录里逐个模块「延长时间」，已结束的模块也可以重新开放。赛场入口按新的结束时间开放，所选选手在产品里的时间同时通过 `ResetStuEndTime`（SOAP 类）或 `resetEndExamTime`（JAVA）延长，已交卷的选手会重新开放作答。JAVA 产品延时会撤回已提交的任务，因此先保存现有成绩，之后取较高分；读不到成绩的选手不延长。SOAP 类产品从第一位选手进入时开始计时，此前延长只改赛场时间；大渔智能体平台不单独计时，只延长入口。已有评委提交评分或比赛已关闭时不能延长。

发布前应用 D1 迁移 `0071_simulation_races.sql` 、`0072_simulation_scores.sql`、`0073_simulation_judges.sql`、`0085_simulation_module_look.sql` 、`0086_simulation_score_visibility.sql` 和 `0087_simulation_module_notes.sql`。发起人从「系统工具 → 模拟比赛」选择 2 至 12 个支持独立建班的产品，按北京时间设置各模块的开始和结束时间，为每个模块按「赛项 → 模块 → 整个模块或单个任务」选用原版的竞赛要求和注意事项（QT100103 至 QT100110 共 12 份，另有 GZ047 智能体版 1 份，选用后可修改）或自行填写，邀请最多 100 个其他启用账号。模块可以同时开放，也可以依次开放。顺序按钮只改变展示顺序。每个产品使用单独的比赛班级，全部准备成功后发出站内邀请。中途退出或准备失败，可从「比赛记录」继续准备，也可点「编辑」带着原有模块、时间、要求和名单返回编排。保存后，平台班级不受影响的已就绪模块保持就绪，其余模块重新准备；邀请发出后不能再编辑。

各模块可设置成绩来源（实操或产品支持的理论）、产品满分与计入分值。MCGo 复用卡片的 Java 或 .NET 接口，仅查询已入场的比赛专用账号。发起人可在「比赛记录 → 成绩与排名」手动同步、导出 CSV。Java 每批最多 12 人，优先查询最久未更新的账号。赛中数据只作暂计。智能体模块只认结束前取到的成绩：结束前 5 分钟起每分钟查询全部已入场选手，临近结束再查一次；结束前已交卷、平台仍在评分的，出分后计入。最后一次查询在结束前约 25 秒，此后才交卷的不计入。结束 1 分钟后定分。收尾查询使用独立队列 `mcgo-score-sweeps`，首次部署前执行 `wrangler queues create mcgo-score-sweeps`。模块结束或提前关闭后，每 10 分钟自动处理最多 3 个模块，进行中的 Java 和 .NET 模块另取最多 3 个更新暂计成绩，48 小时内重试未取得的成绩。产品绑定发生变更时暂停取分。

发起人可在「比赛记录 → 成绩与排名 → 邀请评委」选择 1 至 10 个启用中的 MCGo 账号，本场受邀选手和发起人除外。该模块改用人工评分，保留原产品分。产品列表每 30 秒检查邀请，评委可点击右下角通知或「我的评分任务」进入。模块结束后按已入场名单独立评分，提交后锁定。全部评委提交后取平均分。无人提交前可撤回所有邀请以恢复自动取分，已有提交时只能等额替换未提交者。

原始分按千分之一保存，各模块按原始分 ÷ 产品满分 × 计入分值四舍五入到两位小数后相加。比赛结束前按已取得的成绩累加总分并实时排名，标为暂计；全部模块结束后，取得全部赛后有效成绩的选手才正式排名，其余只显示暂计总分（尚无人成绩齐全时继续显示暂计排名）。同分并列并跳过相应名次。榜单可按总分或任一模块的成绩升序、降序排列。缺考、未评分、接口错误不作零分。发起人可在「比赛记录」用「对学生隐藏成绩」或「对学生显示成绩」控制选手能否查看，默认可见。参赛者可在产品列表回看最近 30 场进入过赛场的比赛，其他选手以编号显示。

受邀选手从 MCGo 首页直接进入赛场，可在开赛前进入等候，各模块按设定时间开放。邀请仅授权以选手身份访问本场模块，保留产品及个人开放时段限制，不改变日常产品权限。开赛前不下发竞赛要求，注意事项进入赛场后即可查看。时间以服务器为准。支持返回参数的 .NET 和 Java 产品可返回本场模块列表。比赛记录中的入场数按签发过入口的模块去重。选手重新进入 Java 产品时保留已有答题记录。Java 产品在首位选手进入时写入模块时间，.NET 产品从首位选手进入起按模块时长倒计时。关闭比赛会停止签发新入口，已打开的产品仍按各自规则计时，不会被 MCGo 强制退出。

## 8. 首次初始化

空数据库首次打开时，可以注册第一个 `super_admin`，但必须同时填写由部署者配置的 `INITIAL_ADMIN_BOOTSTRAP_SECRET`。初始化成功后该入口永久关闭；后续账号必须由上级账号在用户管理中创建。建议初始化完成后更换或删除这条 Worker Secret，数据库中的初始化锁仍会阻止再次抢占首个管理员。

## 本地开发

复制本地变量模板：

```bash
cp .dev.vars.example .dev.vars
```

填写至少 `JWT_SECRET`、`SSO_CONFIG_ENCRYPTION_KEY` 和 `INITIAL_ADMIN_BOOTSTRAP_SECRET`，然后执行：

```bash
npm run db:migrate:local
npm run cf:dev
```

默认地址通常为 `http://localhost:8787`。

需要前端热更新时，另开终端运行 `npm run dev`，Vite 将 `/api` 代理至本机 8787。预览与生产默认使用同源 `/api`；独立 API 可在构建时设置 `VITE_API_BASE`。

## 测试

```bash
npm test
```

测试覆盖官方兼容层（300+ 用例：票据、重试、token、SOAP wire、业务分支、e2e 生产路由）以及账号、壁纸、邮件、注册、平台加固等模块。

整套测试只构建一次前端和 Worker，各端到端夹具继续隔离 D1/R2。`npm run test:e2e` 仅运行端到端部分。浏览器测试默认使用本机 Chrome；CI 设置 `MARCHCENTER_TEST_BROWSER=chromium`，并通过 `npm exec -- playwright-core install --with-deps chromium` 安装浏览器。

AI 请求使用统一 fetch 传输，响应正文受超时和 2 MiB 限制。接口地址应填写最终端点；遇到重定向会给出配置提示。

## 数据备份

后台数据库页面可以下载适合小型数据库的“数据 SQL 备份”。恢复时要先执行 migration，再导入备份。

网页备份不使用 `BEGIN TRANSACTION`/`COMMIT`（D1 不支持显式事务），可直接用下方的 `wrangler d1 execute --file` 导入。备份只包含 D1 数据，R2 中的壁纸与封面图片需要单独备份。

完整远程备份建议使用 Wrangler：

```bash
npm run db:export:remote
```

恢复示例：

```bash
npx wrangler d1 execute DB --remote --file marchcenter-d1-backup.sql
```

## 上线前检查

```bash
npm run check
npm run build
npx wrangler deploy --dry-run
```

## 重要说明

- 原压缩包中没有可直接导入的 MySQL 数据库 dump，因此本项目附带的是空 D1 schema，不包含原数据库中的业务数据。
- `java` 适配器调用厂商公开 HTTP 接口，不依赖 Java/JAR/本地进程；六个 SOAP 适配器内置 Axis 契约与黄金样本。
- 目标平台必须能被 Cloudflare 边缘节点通过公网访问。仅局域网可访问的地址无法直接调用。
- 默认仅允许 HTTPS 平台地址。确实需要旧平台 HTTP 时，在对应免密配置中勾选“允许 HTTP 平台”；该权限只作用于这一份配置，不会全局放开其他平台。
- 旧版数据库可编辑 SOAP 工作流、相关接口和表结构已经移除；所有接入方式仅使用代码内置且可测试的固定适配器。
