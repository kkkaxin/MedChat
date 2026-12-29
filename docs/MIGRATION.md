# MedChat Next 选型与迁移说明

> 目标：把原 Qt 5.12 / C++ 的 MedChat（局域网医疗即时通讯 + 影像工作台）整体迁移到一套**跨平台、扩展性好、封装工具多、性能好、前端漂亮**的技术栈，同时清理原有"屎山"代码，并保持**线协议 / 数据库 / 日志格式 / 行为语义**与旧版完全兼容。

## 1. 技术选型结论

**选定：TypeScript 全栈 Monorepo（npm workspaces）**

| 层 | 选型 | 版本 | 说明 |
| --- | --- | --- | --- |
| 语言 | TypeScript（strict） | 5.9 | 协议、服务端、桌面端共用一套类型 |
| 服务端 | Node.js + `node:net` + `node:sqlite` + `sharp` | Node 22 | 零原生编译依赖；`node:sqlite` 内置 SQLite；`sharp` 做头像 EXIF 旋转 + 200×200 缩放 |
| 桌面壳 | Electron | 45 | Chromium + Node 同进程，跨 Windows / macOS / Linux；原生对话框、托盘、协议注册、打包工具齐全 |
| 渲染层 | React + Vite | 19 / 8 | 组件化、HMR、生态最大 |
| 样式 | Tailwind CSS v4 + CSS 变量 | 4.1 | 明暗双主题、兼顾美观与一致性 |
| 图标 | lucide-react | 0.520 | 线性图标风格统一 |
| OCR | RapidOCR（`rapidocr_onnxruntime`，CPU） | - | 本地离线中文/英文识别，由 `tools/ocr_cli.py` 桥接 |
| 测试 | `node:test` + 旧 Python 协议套件 + Playwright Electron | - | 单元 / 兼容性 / 端到端三层 |

### 候选方案对比

| 方案 | 跨平台 | 扩展性 / 封装生态 | 性能 | 界面观感 | 本机落地成本 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| 保留 Qt 5.12 / C++ | 好 | 中（Qt 生态大但现代 Web 组件少） | 很好 | 需要大量 QSS/自绘，观感偏旧 | 已有工程 | 无法满足"前端漂亮 + 封装工具多"；旧代码继续膨胀 |
| **Electron + React + TS** | **好（Win/mac/Linux）** | **极好（npm 200 万+ 包、electron-builder、Playwright、sharp、Tailwind）** | **好（V8 JIT + Chromium GPU 合成，服务端 Node 事件循环足够 64KB 分片转发）** | **极好（Tailwind + CSS 变量明暗主题，组件即时迭代）** | **低（仅需 Node，本机已具备）** | **选定** |
| Tauri 2 + React（Rust） | 很好（体积更小、内存低） | 好（Rust crate + 插件） | 很好 | 极好（同样 Web 前端） | 高（本机无 Rust 工具链，WebView2 行为差异需额外适配） | 备选；后续若追求安装包体积可平滑迁移（前端代码可复用） |
| Flutter Desktop | 好 | 中（UI 生态好，系统级/网络/原生能力封装少） | 很好 | 好 | 高（本机无 Flutter，Dart 团队不熟悉） | 不适合网络协议/桌面系统集成类应用 |
| .NET MAUI / Avalonia | 好 | 中 | 好 | 中 | 中（本机仅 dotnet 8，生态偏企业） | 前端迭代效率不如 Web 栈 |
| Wails（Go + Web） | 好 | 中 | 好 | 好 | 高（本机无 Go） | 生态与调试工具链弱于 Electron |

> 限制条件说明：选型同时受"本机可用工具链"约束（已有 Node 22 / Python / dotnet，未安装 Rust / Go / Flutter / Visual Studio）。Electron + React 是其中唯一能**立刻编译、运行、自动化测试**且前端表现力最强的组合。前端为纯 Web 代码，未来若需要更小体积，可仅把 Electron 壳替换为 Tauri，业务代码零改动。

## 2. 目标架构

```
medchat-next/
├─ packages/
│  ├─ protocol/          # 共享协议包：帧编解码 + 认证算法 + 消息类型（服务端/桌面端共用）
│  │  └─ src/index.ts    # encodeFrame / FrameDecoder / HMAC 挑战响应 / PBKDF2 密保哈希
│  └─ server/            # Node 服务端（数据库、认证、消息、文件、限流、日志）
│     └─ src/{index,server,db,users,log}.ts
├─ apps/desktop/
│  ├─ src/main/          # Electron 主进程：connection / store / ocr / main
│  ├─ src/preload/       # contextBridge 白名单 API（contextIsolation=true）
│  ├─ src/shared/        # 主进程与渲染进程共享 TS 类型
│  └─ src/renderer/src/  # React + Tailwind UI
│     ├─ components/     # AuthPages / Sidebar / ChatPane / ProfileModal / ImageWorkbench ...
│     └─ lib/            # format.ts / imageproc.ts（纯 TS 影像算法）
├─ scripts/dev-start.mjs     # 一键启动：增量构建 → 服务端 → 单/多桌面实例
├─ start.bat / start-two.bat / start.sh  # 启动入口（双击或命令行）
├─ tests/
│  ├─ run_legacy_suite.py    # 复用旧 Python 协议测试套件验证新服务端
│  ├─ e2e/run_e2e.mjs        # Playwright 驱动双 Electron 实例端到端测试
│  └─ artifacts/             # 测试结果、日志、截图
└─ docs/MIGRATION.md
```

数据流：

- 服务端：`net.createServer` → `FrameDecoder` → `onFrame` 分发 → `ServerDB`（`node:sqlite` WAL）/ `UserManager`；心跳 15s / 90s 超时；离线文件对账 `reconcileOfflineFiles`。
- 桌面端：渲染进程只通过 `window.medchat`（preload 白名单）→ IPC → 主进程 `Connection` / `LocalStore(SQLite)` / `runOcr`；主进程通过 `medchat:event` 推送事件，渲染层是纯状态视图。
- 影像工作台：`decodeImage(fetch medimg:// → createImageBitmap)` → 底图 `RgbaImage` → `applyEnhancements()` 实时增强 → Canvas 合成 + 覆盖层（OCR 框 / ROI / 测距）。

## 3. 旧代码"屎山"诊断与治理

| 旧代码问题 | 位置（Qt 版） | 治理方式 |
| --- | --- | --- |
| 单体大文件：服务端全部逻辑塞在 1848 行 `ChatServer` | `server/chatserver.cpp` | 拆为 `server.ts`（连接/分发/状态机）、`db.ts`（数据访问）、`users.ts`（账号与头像）、`log.ts`（统一日志） |
| 协议常量、认证哈希、帧编解码分散且重复（客户端/服务端各写一遍） | `common/protocol.*`、`common/crypto.*`、`client/chatclient.cpp`、`server/*` | 抽成 `@medchat/protocol` 单一实现，类型 + 单测对照 `node:crypto` 验证（4 个单测） |
| 数据库访问与业务/网络代码交织，SQL 与字符串拼装混在一起 | `server/serverdb.cpp`（790 行）、`chatserver.cpp` | `ServerDB` 只暴露语义方法（`areFriends`/`saveOfflineMessage`/`reconcile` 等），全部参数化绑定，建表 + 旧库 `ALTER TABLE` 自动迁移 |
| UI 与网络/协议耦合（Widget 里直接拼包、解析、哈希） | `client/*` | Electron 三层隔离：渲染层零 Node 权限，只用 `window.medchat`；主进程独占套接字与本地库；`contextIsolation: true` + `nodeIntegration: false` |
| 离线文件清理、对账逻辑散落各处，易残留 `.tmp/.dat` | 服务端多处 if/else | 集中在 `reconcileOfflineFiles()` / `cleanupExpiredFiles()`，启动对账 + 定时清理 |
| 测试靠脚本硬编码 + 日志关键字，难以维护 | 旧 Python 测试脚本 | 保留旧套件作为**兼容性回归**（`tests/run_legacy_suite.py` 直接启动 Node 服务端跑 50 项），新增 `node:test` 单测与 Playwright 端到端 25 项 |
| 影像处理算法与 Qt 控件/Swing 式信号槽绑定，难复用难测试 | 旧影像工作台 | 纯 TS `lib/imageproc.ts`（灰度 / 窗宽窗位 / Gamma LUT / 均衡 / CLAHE / 高斯 / 中值 / 非锐化掩蔽 / Sobel / Jet·Hot·Bone / 几何变换 / 统计），可独立复用与单测 |
| 界面样式分散、主题缺失 | 旧 QSS | Tailwind v4 + CSS 变量明暗主题（`html.dark` + `titleBarOverlay` 联动原生窗口按钮配色） |

## 4. 模块映射（旧 → 新）

| 旧（Qt / C++） | 新（TypeScript） | 说明 |
| --- | --- | --- |
| `common/protocol.h/.cpp` | `packages/protocol/src/index.ts` | `FrameDecoder`、`encodeFrame`、`MsgType` 常量与字段名 1:1 保持 |
| `common/crypto.*` + 服务端/客户端认证代码 | `packages/protocol/src/index.ts` | `sha256Hex` / `credentialHash` / `computeAuthResponse` / `deriveSecAnswerStored` / `constantTimeEqualHex` |
| `common/constants.h` | `packages/protocol` `Constants` + `packages/server` 引用 | 100MB 单帧、64KB 分片、90s 心跳、120s 撤回窗口、2MB 头像等保持一致 |
| `server/chatserver.cpp` | `packages/server/src/server.ts` | 状态机、心跳、限流、各 `handle*` 一一对应；日志文案保持（`MedChat Server v3.2`、`[统计] 当前在线用户`、`[密码找回限流]` 等） |
| `server/serverdb.cpp` | `packages/server/src/db.ts` | 5 张表 + 旧库迁移；`run/server/medchat_data/server.db` 仍可直接复用 |
| `server/usermanager.cpp` | `packages/server/src/users.ts` | 注册/改密/密保；头像 `sharp` 自动按 EXIF 旋转并缩放 200×200 PNG（≤2MB） |
| `client/chatclient.cpp`（网络/重连/心跳/离线同步） | `apps/desktop/src/main/connection.ts` + `main.ts` + `store.ts` | 挑战响应登录、45s 无响应重连（1/2/4/5s 退避）、离线消息 `offline_sync` / `offline_sync_ack`、`markOfflineMessagesAsSent` 时机一致 |
| `client/*.ui`（登录/注册/聊天/资料/影像工作台） | `apps/desktop/src/renderer/src/components/*` | 全新界面：登录页左右分栏、侧栏三标签（消息/联系人/申请）、聊天气泡与文件卡片、个人资料弹窗、独立影像工作台视图 |
| 旧影像工作台（灰度 / 窗宽窗位 / OCR） | `lib/imageproc.ts` + `components/ImageWorkbench.tsx` + `tools/ocr_cli.py` | 增强管线顺序与旧版一致：灰度 → 窗宽窗位 → 亮度/对比度/Gamma → 均衡/CLAHE → 高斯/中值 → 锐化 → Sobel → 反相 → 伪彩；新增选区统计、测距、直方图、批量导出、OCR 绿框叠加 |
| `MedChat_Test/*`（协议探针与用例） | 原样复用 + `tests/run_legacy_suite.py` 适配启动新服务端 | 未改动旧测试逻辑，`test_framework.start_server` 被替换为启动 Node 服务端 |

## 5. 兼容性清单（已由测试证明）

1. **线协议**：4 字节大端长度前缀 + Compact UTF-8 JSON；`FrameDecoder` 处理半包/粘包/非法 JSON/超大帧；单帧 100MB 上限。
2. **认证**：`auth_prepare`（scope: login/register/change）→ `auth_challenge` → `HMAC-SHA256(SHA256(saltHex+password), nonce|scope|username)`；注册 `sec_register` 证明；改密 `change`/`change_new`；密保 `get_sec_question` → `sec_reset` + `reset`；密保答案首轮 `credentialHash(secSalt, answer.trim().toLowerCase())` 再 PBKDF2 100000 次；按 IP+账号 5 次失败锁定 10 分钟。
3. **数据表**：`users` / `friendships` / `offline_messages` / `friend_requests` / `server_files` 名称、列、索引保持；旧库启动自动迁移。
4. **行为语义**：同时登录互斥、离线消息按 UUID `msg_id` 去重、`offline_sync_ack` 后删除、离线文件 10MB / 在线 100MB、64KB 分片、MD5 强校验、撤回 120s 窗口与归属校验、文件助手本地存储不走服务器。
5. **日志格式**：`[yyyy-MM-dd HH:mm:ss] 内容`，保留旧测试断言依赖的关键字（`MedChat Server v3.2`、`[系统] 服务器已就绪`、`[统计] 当前在线用户: N 人`、限流日志等）。

### 测试结果

| 测试层 | 命令 | 结果 |
| --- | --- | --- |
| 协议 / 服务端单元测试 | `npm run test:unit` | **5 PASS / 0 FAIL**（帧往返、半包粘包/非法帧/超大帧、挑战响应对照 `node:crypto`、PBKDF2 对照、临时状态清理） |
| 旧 Python 协议套件（BASE + ACC，直接跑新服务端） | `python tests/run_legacy_suite.py` | **50 PASS / 0 FAIL / 11 NOT_RUN**（NOT_RUN 均为依赖旧 GUI 交互或真实网络抖动的用例：如 PROFILE-02/03、NET-01/03 等；产物 `tests/artifacts/legacy_suite_result.json`） |
| 桌面端端到端（Playwright + Electron，双客户端） | `npm run test:e2e` | **25 PASS / 0 FAIL**，控制台错误 0；覆盖注册/登录、好友申请与同意、双端聊天、**文件发送 → 接收 → MD5 完整性校验（5MB / 80 个 64KB 分片）**、**右键撤回（文字消息 + 文件消息，双端同步占位）**、影像工作台（窗宽窗位预设、Jet 伪彩、直方图均衡 + CLAHE、OCR 识别 9 处文本 / 112 字符、旋转翻转、另存为 PNG、批量导出 2 张）、深色主题、个人资料弹窗、退出登录；截图 30 张于 `tests/artifacts/screenshots/` |

> 文件消息撤回用例还暴露并修复了一个真实缺陷：桌面端接收 `file_offer` 时用本机 `Date.now()` 作为消息时间戳，而服务端转发的撤回通知携带的是发送方 `file_offer.time`（`original_timestamp`），导致接收端 `markRecalled` 按 `(peer, ts)` 匹配不到文件消息、只显示单侧撤回。现已改用 `Number(f.time ?? Date.now())`，与文字消息一致。

## 6. 遗留与后续建议

- E2E 仍未覆盖的交互：密保找回密码 / 修改密码的 UI 全流程（需要多步表单与踢下线会话）、离线文件（≤10MB 服务端缓存后上线拉取）、拒绝接收文件、2 分钟撤回时限的禁用态——主进程与协议层已有实现，可继续用 Playwright 劫持 `dialog.showOpenDialog` / 操作 `window.medchat` API 补充。
- 一键启动：根目录 `start.bat` / `start-two.bat` / `start.sh` / `npm start` 调用 `scripts/dev-start.mjs`（增量构建、数据落在 `data/`、多实例、`--fresh` 清数据、`--reuse` 复用服务端）；已处理 IDE 注入 `ELECTRON_RUN_AS_NODE=1` 导致 Electron 被当成 Node 启动的问题；系统 PATH 中 node 低于 22（例如 16.20.2）时脚本会自动探测 WorkBuddy 自带 Node 22 / nvm / Program Files 中的新版并切换执行（也可用 `MEDCHAT_NODE` 指定）。
- NOT_RUN 的 11 项旧用例需要旧 Qt 客户端或真实网络抖动/卡顿环境，建议另建带网络代理（tc / clumsy）的专项用例。
- 打包分发：接入 `electron-builder` 生成 Windows NSIS / macOS dmg / Linux AppImage；`APP_PATH` 的取址已兼容 `app.isPackaged`。
- 性能：大尺寸图片载入上限 1400px（保证 8 位 JS 实时增强流畅），后续可把 `imageproc.ts` 的卷积/CLAHE 移入 Web Worker 或 WASM（支持 16-bit DICOM）。
- 影像：目前对 PNG/JPG 8-bit 图像处理，窗宽窗位预设沿用 HU 语义（默认 256/128 适配 8-bit 灰度）；如需真实 CT 阅片，建议后续支持 DICOM 12/16-bit 解析与 HU 转换。
