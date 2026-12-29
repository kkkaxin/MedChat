# -*- coding: utf-8 -*-
"""
把旧版 MedChat_Test 的 Python 协议/验收用例（BASE + ACC，共 55 条左右）
直接跑在全新的 TypeScript/Node 服务端上，证明「协议 & 数据库 & 日志约定」兼容。

用法：python tests/run_legacy_suite.py
"""
import json
import os
import shutil
import subprocess
import sys
import traceback
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(REPO)
# 兼容两种布局：仓库内归档 legacy-tests/（GitHub 发行版），或同级工作区 MedChat_Test/（开发工作区）
LEGACY = os.path.join(REPO, "legacy-tests")
if not os.path.isfile(os.path.join(LEGACY, "test_framework.py")):
    LEGACY = os.path.join(WORKSPACE, "MedChat_Test")
NODE = shutil.which("node") or "node"
SERVER_JS = os.path.join(REPO, "packages", "server", "dist", "index.js")
ART = os.path.join(HERE, "artifacts")

sys.path.insert(0, LEGACY)
import test_framework as tf  # noqa: E402
import run_base_tests  # noqa: E402
import run_acc_tests  # noqa: E402


def read_log_utf8(path, encodings=("utf-8", "gbk", "latin-1")):
    data = open(path, "rb").read()
    for enc in encodings:
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def start_node_server(exe_path, port=tf.PORT, log_path=None):
    log_path = log_path or os.path.join(tf.SERVER_DIR, "server.log")
    logf = open(log_path, "ab")
    data_dir = os.path.join(tf.SERVER_DIR, "medchat_data")
    cmd = [NODE, SERVER_JS, "--server", "-p", str(port), "--data-dir", data_dir]
    p = subprocess.Popen(cmd, cwd=tf.SERVER_DIR, stdout=logf, stderr=subprocess.STDOUT)
    if not tf.wait_port(port, timeout=20):
        raise RuntimeError("node server did not listen on port %d" % port)
    return p, logf, log_path


def main():
    os.makedirs(ART, exist_ok=True)
    tf.start_server = start_node_server
    tf.read_log = read_log_utf8
    run_base_tests.read_log = read_log_utf8
    run_acc_tests.read_log = read_log_utf8

    if os.path.exists(tf.SERVER_DIR):
        shutil.rmtree(tf.SERVER_DIR, ignore_errors=True)
    os.makedirs(tf.SERVER_DIR, exist_ok=True)
    dummy = os.path.join(tf.SERVER_DIR, "MedChat.exe")
    with open(dummy, "w") as f:
        f.write("node server shim - see tests/run_legacy_suite.py\n")

    rec = tf.Recorder()
    proc, log, log_path = start_node_server(dummy, tf.PORT)
    try:
        try:
            run_base_tests.run_baseline(rec, log_path)
        except Exception as e:
            rec.check("BASE-FATAL", False, "%s: %s" % (type(e).__name__, e))
            traceback.print_exc()
        tf.stop_server(proc, log)
        proc, log, log_path = start_node_server(dummy, tf.PORT)
        try:
            run_acc_tests.run_acc(rec, log_path)
        except Exception as e:
            rec.check("ACC-FATAL", False, "%s: %s" % (type(e).__name__, e))
            traceback.print_exc()
    finally:
        tf.stop_server(proc, log)

    # 归档报告与日志
    summary = rec.summary()
    shutil.copy2(log_path, os.path.join(ART, "legacy_server.log"))
    lines = [
        "# 旧协议测试套件 × 新 Node 服务端 兼容性结果",
        "",
        "- 执行时间: %s" % datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "- 被测服务端: `packages/server/dist/index.js` (Node %s)" % subprocess.check_output([NODE, "-v"], text=True).strip(),
        "- 用例统计: %s" % json.dumps(summary, ensure_ascii=False),
        "",
        "| ID | 结果 | 证据 |",
        "|----|------|------|",
    ]
    for r in rec.rows:
        ev = r["evidence"].replace("|", "\\|").replace("\n", " ")
        lines.append("| %s | %s | %s |" % (r["id"], r["status"], ev[:300]))
    with open(os.path.join(ART, "legacy_suite_result.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(ART, "legacy_suite_result.json"), "w", encoding="utf-8") as f:
        json.dump({"summary": summary, "cases": rec.rows}, f, ensure_ascii=False, indent=2)

    print("\n==== LEGACY SUITE SUMMARY:", json.dumps(summary, ensure_ascii=False))
    fails = [r for r in rec.rows if r["status"] == "FAIL"]
    if fails:
        for r in fails:
            print("FAIL:", r["id"], r["evidence"][:300])
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
