# MedChat Next

局域网医疗即时通讯 + 影像工作台桌面端。原 Qt 5.12 / C++ 版 MedChat 的下一代实现：

**TypeScript 全栈 monorepo** · **Node.js 服务端（`node:net` + `node:sqlite`）** · **Electron 45 + React 19 + Vite 8 + Tailwind CSS 4 桌面端** · **RapidOCR（本地 CPU）**。

- 完整兼容旧版线协议、SQLite 表结构、日志格式与行为语义（旧 Python 协议测试套件直接跑通：50 PASS / 0 FAIL）
- 选型论证、屎山诊断、模块映射见 [`docs/MIGRATION.md`](docs/MIGRATION.md)
- 测试与优化记录（已修复项、量化对比、后续建议）见 [`docs/OPTIMIZATION.md`](docs/OPTIMIZATION.md)

## 功能

- **账号与安全**：挑战-响应登录（HMAC-SHA256）、注册 / 改密、密保问题找回（PBKDF2-HMAC-SHA256 10 万次）、认证失败 5 次限流锁定 10 分钟
- **聊天**：文字消息、消息撤回（2 分钟窗口）、离线消息与上线补偿、在线状态、未读计数、转发
- **好友**：用户名搜索添加、申请列表、同意 / 拒绝、冲突提示、联系人列表
- **文件**：64KB 分片传输、MD5 校验、断点式进度、离线文件缓存（10MB）/ 在线（100MB）、文件传输助手（本地不走服务器）
- **个人资料**：头像上传（≤2MB，`sharp` 按 EXIF 旋转并缩放 200×200 PNG）、昵称 / 性别 / 签名 / 生日 / 地区、修改密码
- **影像工作台**（独立视图，左侧相册 / 中央 Canvas / 右侧三标签）：
  - 看片增强：灰度、窗宽窗位（肺窗 / 软组织窗 / 骨窗 / 脑窗 / 默认预设 + 拖拽调节）、亮度 / 对比度 / Gamma、直方图均衡、CLAHE、高斯降噪、中值滤波、非锐化掩蔽锐化、Sobel 边缘、反相、Jet / Hot / Bone 伪彩、直方图与统计
  - 工具：平移 / 缩放（滚轮）、窗宽窗位拖拽、矩形选区（统计 / 裁剪）、像素测距、鼠标处像素坐标与 RGB / 灰度读数
  - 相册处理：旋转 90°/180°、水平 / 垂直翻转、裁剪到选区、最近邻缩放、撤销栈、恢复原图、另存为 PNG、批量导出相册
  - OCR 识别：RapidOCR 本地 CPU 识别，合并文本复制、文本块列表、Canvas 绿框叠加（几何变换后自动失效避免错位）
- **界面**：浅色 / 深色双主题（联动 Windows 原生标题栏按钮配色）、无边框窗口 + 自定义标题条

## 环境要求

- **Node.js ≥ 22.13**（需要内置 `node:sqlite`；本项目在 v22.23 验证）
- **Python 3.9+** 且安装 `rapidocr_onnxruntime`（仅 OCR 功能需要；不装不影响聊天与看片增强）
- Windows / macOS / Linux 桌面环境（交互式会话）


## 解压即用发行版（Windows）

不想装 Node.js / npm 的话，直接到本仓库 [Releases](https://github.com/kkkaxin/MedChat/releases) 下载
`MedChat-Portable-v2.0.0-win-x64.zip`，解压后双击 `START-TWO.bat`（双端）或 `START.bat`（单端）即可。
发行版内置 Electron 45（含 Node 24，支持 `node:sqlite`）、预构建的前后端产物与 `sharp` 运行时依赖，
无需安装任何运行环境，数据保存在解压目录的 `data/`。用 `node scripts/package-portable.mjs` 可重新制作发行版。

## 快速开始

首次使用先安装依赖（后续直接跳到「一键启动」）：

```bash
cd medchat-next
npm install

# 国内网络下载 Electron 二进制（若 npm install 后 node_modules/electron/dist/electron.exe 不存在）
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" node node_modules/electron/install.js
```

### 一键启动（推荐）

根目录下的 `start.bat`（Windows 双击即可）、`start.sh`（Git Bash / macOS / Linux）和 `npm start` 都会调用 `scripts/dev-start.mjs`，自动完成「增量检测并构建 → 启动服务端 → 启动桌面端」：

```bash
# Windows：双击 start.bat，或双击 start-two.bat 直接起双端
start.bat                     # 单实例，端口 9527
start.bat --two --fresh       # 清空 data/ 后同时启动 2 个桌面端，方便测双端聊天 / 文件传输 / 撤回
start.bat -p 9600 -c 2        # 指定端口与实例数
start.bat --server-only       # 只启动服务端

# Git Bash / macOS / Linux
./start.sh --two
npm start                     # 等价于 node scripts/dev-start.mjs
```

全部选项（`node scripts/dev-start.mjs --help`）：

| 选项 | 说明 |
| --- | --- |
| `-p, --port <n>` | 服务端端口，默认 `9527` |
| `-c, --clients <n>` / `--two` | 桌面端实例数，默认 1（`--two` 即 2 个独立账号数据目录） |
| `--server-only` | 只启动服务端 |
| `--reuse` | 不启动服务端，桌面端连接已运行的服务 |
| `--fresh` | 启动前清空 `data/`（服务端数据 + 桌面端本地数据） |
| `--build` / `--no-build` | 强制重新构建 / 跳过增量构建检测 |

脚本行为约定：

- 产物过期或缺失时自动 `npm run build`；已是最新则直接跳过。
- 数据全部放在工程内 `data/`：`data/server`（服务端）、`data/desktop`（单实例）或 `data/desktop-1..N`（多实例），不污染系统 AppData。
- 关闭所有桌面窗口后自动停止服务端；终端里 `Ctrl+C` 可随时全部退出。
- **Node 版本自动适配**：服务端依赖 `node:sqlite`，需要 Node 22+。若 PATH 里的 node 是旧版本（如 16.x），脚本会按 `MEDCHAT_NODE` → PATH → WorkBuddy 自带 `%USERPROFILE%\.workbuddy\binaries\node\versions\*` → nvm → `Program Files\nodejs` 的顺序寻找 22+ 并自动切换执行；都找不到才提示安装。也可手动指定：`set MEDCHAT_NODE=D:\nodejs22\node.exe`。
- 已处理 `ELECTRON_RUN_AS_NODE=1` 这类 IDE 注入的环境变量，避免 Electron 被当成 Node 启动。

> 客户端登录页左下角「服务器设置」可展开修改服务器地址与端口（默认 `127.0.0.1:9527`）；用 `-p` 改过端口的话，请在登录页同步修改端口。
>
> OCR 解释器探测顺序：环境变量 `MEDCHAT_PYTHON` → `apps/desktop/tools/ocr_runtime` → `PATH` 中的 python → `~/.workbuddy/binaries/python/envs/default`。缺少 `rapidocr_onnxruntime` 时 OCR 面板会提示失败原因，其他功能不受影响。

### 手动启动（分终端）

```bash
npm run build            # 构建全部（protocol → server → desktop 主进程 → 渲染层）
npm run start:server     # 终端 1：服务端（默认 9527，数据目录 ./medchat_data）
npm run start:desktop    # 终端 2：桌面客户端
```

## 脚本

| 命令 | 说明 |
| --- | --- |
| `npm start` / `start.bat` / `./start.sh` | 一键启动：增量构建 + 服务端 + 桌面端（见上） |
| `npm run build` | 依次编译 protocol、server、桌面主进程（tsc）与渲染层（vite） |
| `npm run dev:renderer` | 仅启动 Vite 开发服务器（配合 `MEDCHAT_DEV_URL=http://localhost:5199 npm run start:desktop` 热更新调试） |
| `npm run start:server` | 启动 Node 服务端 |
| `npm run start:desktop` | 启动 Electron 桌面端 |
| `npm run test:unit` | 协议层单元测试（`node:test`，5 项） |
| `python tests/run_legacy_suite.py` | 用旧 `MedChat_Test` Python 协议套件验证新服务端（BASE + ACC） |
| `npm run test:e2e` | Playwright 驱动双 Electron 实例端到端测试并截图（需先 `npm run build`） |
| `python tests/perf/bench_pbkdf2.py after` | 并发注册期间测量事件循环 ping 延迟（PBKDF2 阻塞基准） |

## 目录结构

```
medchat-next/
├─ packages/protocol/     # 共享协议：帧编解码、MsgType、认证/密保哈希、类型（含单测）
├─ packages/server/       # Node 服务端：server.ts / db.ts / users.ts / log.ts / index.ts
├─ apps/desktop/
│  ├─ src/main/           # Electron 主进程：connection.ts / store.ts / ocr.ts / main.ts
│  ├─ src/preload/        # contextBridge 白名单 API
│  ├─ src/shared/         # 主进程与渲染层共享类型
│  ├─ src/renderer/src/   # React UI：App / Sidebar / ChatPane / AuthPages / ProfileModal / ImageWorkbench / lib/imageproc
│  └─ tools/              # ocr_cli.py 与示例图片（samples/report.png、samples/ct_demo.png）
├─ scripts/dev-start.mjs  # 一键启动脚本（start.bat / start.sh / npm start 的入口）
├─ start.bat / start-two.bat / start.sh  # 双击或命令行启动入口
├─ tests/
│  ├─ run_legacy_suite.py # 旧协议套件适配器
│  ├─ e2e/run_e2e.mjs     # 端到端测试
│  └─ artifacts/          # 测试结果 JSON / 日志 / screenshots（不入库）
├─ data/                  # 启动脚本运行数据：server/ 与 desktop*/（不入库，--fresh 可清空）
└─ docs/MIGRATION.md      # 选型对比、屎山治理、模块映射、兼容性清单
```

## 测试与当前结果

| 套件 | 结果 | 产物 |
| --- | --- | --- |
| `npm run test:unit` | 5 PASS / 0 FAIL | 终端输出 |
| `python tests/run_legacy_suite.py` | 50 PASS / 0 FAIL / 11 NOT_RUN（NOT_RUN 为依赖旧 GUI 或真实网络抖动的用例） | `tests/artifacts/legacy_suite_result.{json,md}`、`legacy_server.log` |
| `npm run test:e2e` | 25 PASS / 0 FAIL，控制台错误 0 | `tests/artifacts/e2e_result.json`、`tests/artifacts/screenshots/`（30 张） |

E2E 覆盖：登录 / 注册、好友申请与同意、双端文字聊天、**文件发送 → 接收 → MD5 完整性校验（5MB / 80 个 64KB 分片）**、**右键撤回（文字消息 + 文件消息双端同步）**、影像工作台（空态、CT 原图、窗宽窗位 + Jet 伪彩、CLAHE、OCR 识别与绿框叠加、相册旋转翻转、另存与批量导出）、深色主题、个人资料弹窗、退出登录。

截图（`tests/artifacts/screenshots/`）除上述流程外，还包含文件传输双端卡片（`09a`~`09d`）与撤回前后双端对比（`09e`~`09h`）。

## 运行时数据

- 服务端：`--data-dir` 指定目录（默认 `./medchat_data`），内含 `server.db`、`avatars/`、`files/`；兼容旧版 `run/server/medchat_data/` 数据。
- 客户端：Electron `userData` 目录（可用环境变量 `MEDCHAT_USER_DATA` 覆盖，E2E 用其做实例隔离），内含 `local.db`（会话 / 消息 / KV 本地存储）与下载文件。

## 旧版归档

- `legacy-qt/`：原 Qt 5.12 / C++ 版 MedChat 源码（fork 自 `OneStepBeyond666/MedChat`，保留完整提交历史），不再维护。详见 `legacy-qt/LEGACY.md`。
- `legacy-tests/`：原 Python 协议 / 验收测试的核心脚本，`python tests/run_legacy_suite.py` 会直接启动新版 Node 服务端跑这套基线（50 PASS / 0 FAIL / 11 NOT_RUN）。

本仓库沿用原项目的 GPL-3.0 许可（见根目录 `LICENSE`）。
