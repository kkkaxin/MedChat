# MedChat Next 测试与优化报告

日期：2026-12-29 · 范围：`packages/protocol`、`packages/server`、`apps/desktop`、`scripts`

## 1. 测试覆盖与结果

| 测试 | 命令 | 结果 |
| --- | --- | --- |
| 协议 / 服务端单元测试 | `npm run test:unit` | **5 PASS / 0 FAIL**（帧编解码、挑战响应、PBKDF2 对照、临时状态清理） |
| 旧 Qt 协议兼容套件 | `python tests/run_legacy_suite.py` | **50 PASS / 0 FAIL / 11 NOT_RUN**（后 11 项依赖旧 GUI 或真实网络抖动） |
| 双 Electron 端到端 | `npm run test:e2e` | **25 PASS / 0 FAIL，控制台错误 0**（含 5MB / 80 分片文件传输与 MD5 校验、文字/文件右键撤回、影像工作台、OCR、导出、明暗主题） |
| 构建与类型检查 | `npm run build` | 协议 / 服务端 / 主进程 / 渲染层 tsc + Vite **全通过**，Worker 产物独立分包 |
| 并发 / 边界探测 | 临时 Python 探针 | 15 并发注册 0.18s 全成功；非法 JSON / 超长帧 / 300 次未验证挑战 / 200 个幽灵文件会话后服务仍健康，0 异常日志 |
| PBKDF2 阻塞基准 | `python tests/perf/bench_pbkdf2.py after` | 15 并发注册 89~117ms，ping→pong 最大延迟 **4.0~5.8ms**（改造前 282ms / **108.4ms**） |

> 并发探测首次出现「15 并发全超时」，定位为探针脚本用 `subprocess.PIPE` 接收服务端 stdout 却未消费，管道写满后阻塞了服务端同步 `process.stdout.write`；改为落盘后 15 并发 0.18s 全过。此现象本身也提示了日志写入的阻塞风险（见第 4 节）。

## 2. 已修复的问题

| 优先级 | 问题与根因 | 改动 | 收益 / 验证 |
| --- | --- | --- | --- |
| P0 | **100MB 文件发送整文件同步读入内存**：`sendFileToPeer` 用 `readFileSync` 算 MD5，`startSendingFile` 再整文件 `readFileSync` 后切片；100MB 文件峰值约 100MB 堆内存，并连续阻塞 Electron 主进程事件循环，可能造成心跳超时 | `apps/desktop/src/main/main.ts` 新增 `md5OfFile()` 流式哈希；`startSendingFile()` 改为 `fs/promises.open` + 64KB 定长缓冲逐块读、逐块 `sendAndDrain`；读取不完整时标记失败，`finally` 关闭 fd 并清理取消集合 | 80MB 实测：整读 41ms + MD5 96ms、峰值 **80MB** → 流式 MD5 120ms、峰值 **64KB**；E2E 5MB / 80 分片 MD5 一致 |
| P0 | **连接层 waiter 泄漏**：`Connection.close(silent=true)` 不调用 `rejectAllWaiters()`，且关闭时 `this.socket = null` 使 `close` 事件回调中的 `current` 为 false，登出/被踢时 pending 的 `waitFor()` 会一直挂到超时 | `apps/desktop/src/main/connection.ts:close()` 无条件 `rejectAllWaiters()` | 登出、踢下线、重连切换时认证/转发等待立即结束，无悬挂 Promise |
| P1 | **服务端临时状态无过期清理**：`challenges`、`authFailures`、`fileSessions`、`offlineReceives` 仅在断开时部分清理；客户端只申请挑战或发出 `file_offer` 后长期挂着会导致 Map 与 `.tmp` 文件泄漏 | `packages/server/src/server.ts` 新增每 60s `cleanupTransientState()`：按 TTL 清理挑战、限流记录与未决文件会话，并对传输中且双方在线的会话续期；提取 `disposeOfflineReceive()` 统一回收 fd / `.tmp` / DB 索引；离线文件 MD5 由 `readFileSync` 改为 64KB 分块读 | 新增单测验证过期挑战/限流/幽灵文件会话及临时文件均被回收；长时间运行内存可控 |
| P1 | **影像增强阻塞渲染主线程**：`applyEnhancements` 在 `useMemo` 中同步计算，1400×1400 中值约 300ms、CLAHE 约 100ms，拖动窗宽窗位/滑块明显卡顿 | 新增 `lib/imageproc.worker.ts`，工作台改为 Worker 异步增强 + 最新请求胜出，右上角显示「增强计算中」；单图另存为与批量导出统一走 Worker；`package.json` 加入渲染层 `tsc --noEmit` | 主线程不再执行逐像素循环；Worker 独立分包 5.82KB |
| P1 | **渲染层共享类型路径全部少一层**：`import type ... from '../shared/types'` 被 Vite 擦除所以运行时未报错，但类型检查从未真正生效，IDE 中这些类型退化为 `any` | 修正 `App.tsx`、`api.ts` 及 6 个组件的引用路径，新增 `tsconfig.renderer.json` 并纳入 `npm run build` | 渲染层严格类型检查 0 错误，避免类似「删除同步函数引用却漏改批量导出」的问题复发 |
| P1 | **服务端同步 PBKDF2 阻塞事件循环**：`pbkdf2Sync`（100000 次约 15ms/次）在注册、密保校验、密码重置时串行占用主线程，高并发下心跳和消息帧一起被卡住 | `@medchat/protocol` 新增 `deriveSecAnswerStoredAsync()`（异步 `pbkdf2` 走 libuv 线程池，输入编码 `latin1` 与算法参数不变）；`UserManager.registerUser/verifySecAnswer` 及 `ChatServer.onFrame/handleRegister/handleResetPassword` 改为异步；同步版保留用于对照 | 15 并发注册 282ms → 89~117ms，ping 最大延迟 108.4ms → 4.0~5.8ms；单测验证异步与同步 / 标准库输出逐字节一致；旧套件 50 PASS、E2E 25 PASS |

> 第 5 项的价值在改造中立刻得到验证：Worker 化后 E2E 曾报「批量导出失败」，原因是 `batchExport()` 仍直接调用已移除的同步 `applyEnhancements`；补上渲染层 `tsc --noEmit` 后，这类问题会在构建阶段直接拦截。

## 3. 量化对比

- **80MB 文件 MD5**：整文件读 `readFileSync` + `update` 约 137ms，峰值 80MB；64KB 流式读约 120ms，峰值 64KB，MD5 结果一致。
- **PBKDF2 并发注册（`tests/perf/bench_pbkdf2.py`，15 线程并发 + 持续 ping 探针）**：

| 版本 | 15 并发注册总耗时 | ping→pong p95 | ping→pong 最大延迟 |
| --- | --- | --- | --- |
| 同步 `pbkdf2Sync`（改造前） | 282ms | 0.1ms | **108.4ms** |
| 异步 `pbkdf2`（改造后，3 次复测） | 89~117ms | 0.1~0.2ms | **4.0~5.8ms** |

  事件循环最大阻塞降低约 **95%**；注册与密保重置的哈希结果保持不变，线协议与数据库内容完全兼容。
- **图像增强（Node 等价基准，像素操作复杂度与浏览器一致）**：

| 尺寸 | 窗宽 + Gamma | CLAHE | 中值 3×3 | Sobel |
| --- | --- | --- | --- | --- |
| 1024×1024 | 3ms | 43ms | 153ms | 85ms |
| 2048×2048 | 13ms | 150ms | 613ms | 327ms |

  移到 Worker 后这些耗时不再占用渲染帧预算，滑块连续拖动只会计算最新一帧。

## 4. 仍可继续优化的建议（按优先级）

1. **日志写入背压**：`log()` 用同步 `process.stdout.write`，当 stdout 指向慢速管道/被阻塞的控制台时会冻结整个服务（并发探测中已复现）。可引入异步队列 + 批量写，同时保留 `[yyyy-MM-dd HH:mm:ss]` 格式以兼容旧测试断言。
2. **大帧发送背压**：`handleFileAccept` 离线虚拟发送（≤10MB）目前同步 `readSync` + `socket.write` 循环，无 `drain` 等待；可改异步流。桌面端 `FileData` 接收与 `image:write-file` 也仍是同步 `writeSync`/`writeFileSync`。
3. **进一步拆分大文件**：`packages/server/src/server.ts`（约 1600 行）与 `apps/desktop/src/main/main.ts`（约 1350 行）可按业务域拆为 `handlers/auth.ts`、`handlers/files.ts`、`handlers/friends.ts` 等；`ImageWorkbench.tsx`（约 1300 行）可拆出工具栏、侧栏与右侧参数面板组件。
4. **OCR 常驻进程**：当前每次识别冷启动 Python 子进程约 1.8s；改为长驻 stdin/stdout 协议可把连续识别降到毫秒级。
5. **影像能力扩展**：解码当前限制 `MAX_SIDE=1400` 并统一转 8-bit RGBA，尚未支持 16-bit DICOM / HU 值窗宽窗位；如需专业看片应引入 `dicom-parser` + 16-bit 渲染管线。
6. **安全与运维**：补单 IP 连接数上限、消息速率限制；接入 `electron-builder` 打包与崩溃日志；补断线重连、文件拒绝/过期、密保找回的 E2E 覆盖。
