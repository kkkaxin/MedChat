# LEGACY — 此目录已归档（Qt 5.12 / C++ 版 MedChat）

本目录为旧版 MedChat（Qt 5.12 + MinGW 7.3）的只读归档，**不再新增功能**。

- 新一代实现：`../medchat-next/`（TypeScript 全栈：Node 服务端 + Electron + React + Tailwind，含影像工作台）
- 选型对比、屎山治理与旧→新模块映射：`../medchat-next/docs/MIGRATION.md`
- 旧协议测试套件 `../MedChat_Test/` 仍被 `medchat-next/tests/run_legacy_suite.py` 复用来验证新服务端（50 PASS / 0 FAIL）

保留本目录的原因：

1. 作为协议与行为语义的历史参照；
2. 旧 `ocr_cli.py` / 示例图片已复制到 `medchat-next/apps/desktop/tools/`；
3. 部分依赖旧 GUI 交互的历史用例（PROFILE-02/03、NET-01/03 等）仍需旧客户端作对照。
