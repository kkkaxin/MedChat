# -*- coding: utf-8 -*-
"""MedChat 全量测试入口：ENV/AUTH/FRIEND/MSG/RECALL/FWD/FILE/PROFILE/NET + ACC。"""
import hashlib
import os
import subprocess
import sys
import traceback

from test_framework import (
    PORT, ROOT, Recorder, prepare_server, read_log, save_report, start_server, stop_server,
)
from run_base_tests import run_baseline
from run_acc_tests import run_acc


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


QT_BIN = r"C:\Qt\Qt5.12.12\5.12.12\mingw73_64\bin"
QT_PLUGINS = r"C:\Qt\Qt5.12.12\5.12.12\mingw73_64\plugins"


def main():
    os.environ["PATH"] = QT_BIN + os.pathsep + os.environ.get("PATH", "")
    os.environ["QT_PLUGIN_PATH"] = QT_PLUGINS
    exe = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "run", "server", "MedChat.exe")
    qt_version = sys.argv[2] if len(sys.argv) > 2 else "Qt 5.12.12 (MinGW 7.3.0 64-bit)"
    src = os.path.join(os.path.dirname(ROOT), "MedChat")
    git_head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=src, text=True).strip()
    dst = prepare_server(exe, clean=True)
    baseline = {"git_head": git_head, "exe_sha256": sha256_file(dst),
                "qt_version": qt_version, "built_from": exe}
    rec = Recorder()
    proc, log, log_path = start_server(dst, PORT)
    try:
        try:
            run_baseline(rec, log_path)
        except Exception as e:
            rec.check("BASE-FATAL", False, "%s: %s" % (type(e).__name__, e))
            traceback.print_exc()
        # ACC 阶段重启服务端，清空内存态会话/限流，保留账号与好友关系
        stop_server(proc, log)
        proc, log, log_path = start_server(dst, PORT)
        try:
            run_acc(rec, log_path)
        except Exception as e:
            rec.check("ACC-FATAL", False, "%s: %s" % (type(e).__name__, e))
            traceback.print_exc()
    finally:
        stop_server(proc, log)
    report = os.path.join(ROOT, "MedChat_全量测试报告.md")
    save_report(report, rec, baseline)
    # 归档日志
    import shutil
    shutil.copy2(log_path, os.path.join(ROOT, "server_final.log"))
    print("\n=== SUMMARY ===", rec.summary(), flush=True)
    print("REPORT:", report, flush=True)


if __name__ == "__main__":
    main()
