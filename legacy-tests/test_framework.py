# -*- coding: utf-8 -*-
"""MedChat 全量测试框架：隔离目录、服务端生命周期、证据记录。"""
import hashlib
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
from datetime import datetime

from proto_probe import MedChatProbe, create_test_files, md5_of

ROOT = os.path.dirname(os.path.abspath(__file__))
RUN_DIR = os.path.join(ROOT, "run")
SERVER_DIR = os.path.join(RUN_DIR, "server")
FILES_DIR = os.path.join(ROOT, "MedChat_TestFiles")
PORT = 19527
HOST = "127.0.0.1"


class Recorder:
    def __init__(self):
        self.rows = []

    def check(self, cid, ok, evidence=""):
        status = "PASS" if ok else "FAIL"
        self.rows.append({"id": cid, "status": status, "evidence": str(evidence)[:1200]})
        print("[%s] %-18s %s" % (status, cid, str(evidence)[:160].replace("\n", " ")), flush=True)
        return bool(ok)

    def notrun(self, cid, reason=""):
        self.rows.append({"id": cid, "status": "NOT_RUN", "evidence": reason})
        print("[NOT_RUN] %-14s %s" % (cid, reason), flush=True)

    def summary(self):
        out = {}
        for r in self.rows:
            out[r["status"]] = out.get(r["status"], 0) + 1
        return out


def wait_port(port, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        try:
            s = socket.create_connection((HOST, port), timeout=0.5)
            s.close()
            return True
        except OSError:
            time.sleep(0.15)
    return False


def prepare_server(exe_path, clean=True):
    if clean and os.path.exists(SERVER_DIR):
        shutil.rmtree(SERVER_DIR, ignore_errors=True)
    os.makedirs(SERVER_DIR, exist_ok=True)
    dst = os.path.join(SERVER_DIR, "MedChat.exe")
    shutil.copy2(exe_path, dst)
    return dst


def start_server(exe_path, port=PORT, log_path=None):
    log_path = log_path or os.path.join(SERVER_DIR, "server.log")
    log = open(log_path, "ab")
    p = subprocess.Popen([exe_path, "--server", "-p", str(port)],
                         cwd=SERVER_DIR, stdout=log, stderr=subprocess.STDOUT)
    if not wait_port(port):
        raise RuntimeError("server did not listen on port %d" % port)
    return p, log, log_path


def stop_server(p, log):
    try:
        p.terminate()
        p.wait(timeout=8)
    except Exception:
        try:
            p.kill()
        except Exception:
            pass
    try:
        log.close()
    except Exception:
        pass


def db_path():
    return os.path.join(SERVER_DIR, "medchat_data", "server.db")


def sql(query, params=()):
    con = sqlite3.connect(db_path())
    try:
        cur = con.execute(query, params)
        rows = cur.fetchall()
        # 写操作必须提交，否则 close() 会回滚（ACC-P1-09 单向删除依赖此提交）
        if cur.description is None:
            con.commit()
        return rows
    finally:
        con.close()


def read_log(log_path, encodings=("gbk", "utf-8", "latin-1")):
    data = open(log_path, "rb").read()
    for enc in encodings:
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def connect(port=PORT):
    return MedChatProbe(HOST, port)


def err_text(frame):
    """Protocol::makeError 使用 text 字段，兼容 message 字段"""
    if not isinstance(frame, dict):
        return ""
    return str(frame.get("text") or frame.get("message") or "")


def send_offline_sync_ack(p):
    """客户端收到 offline_sync 后的标准 ACK（按服务端接收字段）"""
    p.send({"type": "offline_sync_ack", "done": True})


def send_chunks(p, to, file_id, path, seq_start=0, chunk_size=65536, limit=None):
    """读取文件并发送 file_data 分片，返回 (分片数, md5, seq列表)"""
    import hashlib
    h = hashlib.md5()
    seq = seq_start
    sent = 0
    with open(path, "rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            if limit is not None and sent >= limit:
                break
            h.update(chunk)
            p.file_data(to, file_id, chunk, seq)
            seq += 1
            sent += 1
    return sent, h.hexdigest(), list(range(seq_start, seq))


def recv_file_from_frames(frames):
    """从 file_data/file_end 帧序列拼装文件内容与 MD5"""
    import base64
    chunks = {}
    md5 = ""
    for f in frames:
        if f.get("type") == "file_data":
            chunks[int(f["seq"])] = base64.b64decode(f["data"])
        elif f.get("type") == "file_end":
            md5 = f.get("md5", "")
    data = b"".join(chunks[k] for k in sorted(chunks))
    return data, md5, len(chunks)


def save_report(path, rec, baseline, extra=None):
    lines = [
        "# MedChat 测试汇总报告",
        "",
        "- 基准提交（源码）: `%s`" % baseline.get("git_head"),
        "- 执行时间: %s" % datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "- 构建产物哈希 (SHA256): `%s`" % baseline.get("exe_sha256"),
        "- Qt 版本: %s" % baseline.get("qt_version"),
        "- 服务端端口: %d" % PORT,
        "- 用例统计: %s" % json.dumps(rec.summary(), ensure_ascii=False),
        "",
        "## 用例明细",
        "",
        "| ID | 结果 | 证据 |",
        "|----|------|------|",
    ]
    for r in rec.rows:
        ev = r["evidence"].replace("|", "\\|").replace("\n", " ")
        lines.append("| %s | %s | %s |" % (r["id"], r["status"], ev[:400]))
    if extra:
        lines += ["", "## 补充说明", "", extra]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(ROOT, "results.json"), "w", encoding="utf-8") as f:
        json.dump({"baseline": baseline, "cases": rec.rows}, f, ensure_ascii=False, indent=2)
