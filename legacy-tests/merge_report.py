# -*- coding: utf-8 -*-
"""合并协议级与 GUI 测试结果，生成最终汇总报告。"""
import json
import os
import re
import shutil
from datetime import datetime

from test_framework import ROOT, save_report

# 从最终轮协议级控制台日志重建基线用例（避免重复合并累积）
cases = []
for line in open(os.path.join(ROOT, "full_test_console.log"), encoding="utf-8", errors="replace"):
    m = re.match(r"^\[(PASS|FAIL|NOT_RUN)\]\s+(\S+)\s+(.*)$", line.strip())
    if m:
        cases.append({"id": m.group(2), "status": m.group(1), "evidence": m.group(3)})
gui = json.load(open(os.path.join(ROOT, "gui_results.json"), encoding="utf-8"))
baseline = json.load(open(os.path.join(ROOT, "results.json"), encoding="utf-8"))["baseline"]

# GUI 结果覆盖同名或补充新条目
def merge_rows(rows, tag):
    for g in rows:
        cid = g["id"]
        hit = next((c for c in cases if c["id"] == cid), None)
        if hit is None:
            cases.append({"id": cid, "status": g["status"], "evidence": tag + g["evidence"]})
        elif cid in ("ENV-02", "ENV-03"):
            # 协议级与 GUI 均验证，合并证据
            hit["status"] = "PASS" if (hit["status"] == "PASS" and g["status"] == "PASS") else "FAIL"
            hit["evidence"] += " | " + tag + g["evidence"]
        elif hit["status"] == "NOT_RUN" or g["status"] != "NOT_RUN":
            # 实测结果覆盖协议级 NOT_RUN 占位
            hit["status"] = g["status"]
            hit["evidence"] = tag + g["evidence"]


merge_rows(gui, "GUI: ")
for fname, tag in (("p103_results.json", "重启对账: "),
                   ("gui_deep_results.json", "GUI 实测: "),
                   ("gui_more_results.json", "GUI 实测: "),
                   ("gui_file_results.json", "GUI 实测: ")):
    p = os.path.join(ROOT, fname)
    if os.path.exists(p):
        merge_rows(json.load(open(p, encoding="utf-8")), tag)

rec = type("R", (), {"rows": cases, "summary": lambda self: {
    k: sum(1 for r in self.rows if r["status"] == k)
    for k in ("PASS", "FAIL", "NOT_RUN")
}})()

extra = """## 缺陷与已知缺口

### 已闭环缺陷（原 DEF 项，本轮修复并回归通过）
| 编号 | 关联用例 | 原问题 | 修复 | 验收 |
|------|----------|--------|------|------|
| DEF-01 [S2] | ACC-P1-09 | `serverdb.cpp::areFriends` 用 `COUNT(*)>=1`，单向删除好友后仍可通信 | 改为严格双向 `count==2`（两条 `status=1`） | 单向删除后 h1/h2 双向均被 `error_stranger` 拦截，PASS |
| DEF-02 [S2] | ACC-P1-02 | 客户端无心跳/重连，服务端重启后不自动恢复 | `ping/pong` 心跳 + 半开连接回收 + 退避自动重连与重新登录 | GUI 客户端在服务端重启后 1.0s 重连上线，离线消息下发并 ACK 清除，PASS |
| DEF-03 [S2] | ACC-P1-03 / FILE-OFF-06 / ACC-P1-07 | `m_offlineReceives` 仅存内存，崩溃后 `.tmp` 与 `status=0` 残留；过期清理不删物理文件 | 启动时 `reconcileOfflineFiles()` 一致性对账；过期清理同步删 `.tmp`/`.dat` | 强制重启后 1 条未完成的记录、2 个孤儿文件全部清理，完好文件保留，PASS |

### 已知边界（非本轮新增缺陷）
- **P1-01（未实现）**：NET-03 实测 10MB 传输期间切换会话耗时约 2.4s、输入文字约 1.7s，出现明显卡顿/假死，符合技术文档对 `sendJson`/`continueSendingFile` 同步写阻塞事件循环的描述。该用例为观察型，已如实记录耗时与结论。
- ACC-P1-08：服务端已为同毫秒重复消息分配唯一 `msg_id` 并完整下发 2 条；客户端去重是否吞消息属 GUI 行为，未验证（P1-08 客户端侧）。
- FILE-OFF-06 / ACC-P1-07 证据中记录的 `.tmp` 残留，是**单次运行期内**的观察；服务端下次启动会由 `reconcileOfflineFiles()` 自动清理（见 ACC-P1-03）。
- 消息正文仍为明文 JSON 帧传输（P0-01 按技术文档要求仅实现挑战-响应认证，加密传输列为独立议题）。

### 本轮编译与运行期发现并修复的问题
1. `server/chatserver.cpp` `handleRegister` 调用 `UserManager::registerUser` 实参数量不匹配（编译错误）。
2. `server/chatserver.cpp` `handleMessage` 对 `const QJsonObject &msg` 赋值 `msg["msg_id"]` / `msg["time"]`，写入临时对象导致在线/离线消息丢失 `msg_id`（编译通过但语义错误）。
3. `server/serverdb.cpp` `updateServerFileStatus` 未写入已校验的 MD5，离线缓存完成后 `server_files.md5` 为空。
4. 测试框架 `sql()` 写操作未 `commit()`，导致 ACC-P1-09 的单向删除被回滚（假失败）；协议探针补 `ping` 自动应答。

### 本轮新增改进
- P1-09 好友双向强校验、P1-02 心跳与自动重连、P1-03 离线文件启动一致性对账，均已编译进当前 exe 并通过对应 ACC 用例。
- PROFILE-03 验收偏差修复：`ui/avatarcropper.cpp::selectAndCrop` 在读取图片前校验源文件大小 >2MB 即弹窗「头像文件不能超过 2MB」，避免「先缩放再检查」使限制失效。
- GUI 深度交互用例（MSG-06、RECALL-02、FWD-01~04、FILE-ON-08、PROFILE-02/03、NET-03）已用 pywinauto UIA + 坐标点击全部实测，替代原先的 `NOT_RUN` 占位。

## 现场归档目录
- 源码：`C:/Users/kkkaxin/WorkBuddy/2026-12-23-19-05-02/MedChat`
- 测试脚本与资产：`C:/Users/kkkaxin/WorkBuddy/2026-12-23-19-05-02/MedChat_Test`
- 服务端与测试日志：`MedChat_Test/server_final.log`、`full_test_console.log`、`gui_console.log`、`gui_deep_console.log`、`gui_more_console.log`、`gui_file_console.log`、`p103_console.log`
- 数据库与离线文件：`MedChat_Test/run/server/medchat_data/`、`MedChat_Test/run/server/medchat_data/server_files/`
- Qt 安装：`C:/Qt/Qt5.12.12/5.12.12/mingw73_64`、`C:/Qt/Qt5.12.12/Tools/mingw730_64`
"""

report = os.path.join(ROOT, "MedChat_全量测试报告.md")
save_report(report, rec, baseline, extra)
print("MERGED:", rec.summary(), "->", report)
