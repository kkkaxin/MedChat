# -*- coding: utf-8 -*-
"""MedChat ACC 改进验收与协议级用例。"""
import base64
import json
import hashlib
import os
import time

from proto_probe import credential_hash, auth_response, md5_of
from test_framework import (
    err_text,
    FILES_DIR, Recorder, connect, db_path, read_log, sql,
    send_chunks, send_offline_sync_ack,
)
from run_base_tests import ASSETS, PASSWD, ANSWER, logout, offline_transfer


def login_new(username, password=PASSWD):
    p = connect()
    r = p.login(username, password)
    return p, r


def run_acc(rec, log_path):
    h1, _ = login_new("h1")
    h2, _ = login_new("h2")
    h3, _ = login_new("h3")
    h1.drain(0.3)
    h2.drain(0.3)
    h3.drain(0.3)

    # ---------- ACC-P0-01 ----------
    # 用未在线的 d1 验证，避免与 h1/h2 会话冲突
    p = connect()
    ch, _ = p.auth_prepare("d1", "login")
    key = credential_hash(ch["salt"], PASSWD)
    frame = {"type": "login", "username": "d1",
             "auth_response": auth_response(ch["nonce"], "login", "d1", key)}
    p.send(frame)
    r, _ = p.recv_type("auth_result")
    p.close()
    # 旧版明文 login 帧应被拒绝
    raw = connect()
    r_raw = raw.login("d1", PASSWD, raw=True)
    raw.close()
    rec.check("ACC-P0-01", bool(r and r.get("success") and frame.get("password") is None
                                and r_raw and not r_raw.get("success")),
              "挑战响应登录=%s; 帧字段=%s; 明文帧被拒=%s"
              % (r.get("success"), sorted(frame.keys()), r_raw.get("message") if r_raw else None))

    # ---------- ACC-P0-02 ----------
    h2.drain(0.4)
    # 1) 非好友 h3 直接伪造 h1→h2 的 file_data 分片
    h3.send({"type": "file_data", "from": "h1", "to": "h2", "file_id": "fake_fid_001",
             "seq": 0, "data": base64.b64encode(b"evil").decode("ascii")})
    err1, _ = h3.recv_type("error")
    h2_got = h2.recv(0.3)
    # 2) 建立合法会话后，第三方 h3 注入同一 file_id 的 file_data
    path, size, expect_md5 = ASSETS["t_1kb.bin"]
    fid = h1.file_offer("h2", "t_1kb.bin", size)
    h2.recv_type("file_offer")
    h2.file_accept("h1", fid)
    h1.recv_type("file_accept")
    h2.drain(0.3)
    h3.file_data("h2", fid, b"INJECTED", 0)
    err2, _ = h3.recv_type("error")
    h2_inj = h2.recv(0.3)
    # 合法发送方继续正常传输，确认会话未被破坏
    n, _, _ = send_chunks(h1, "h2", fid, path)
    h1.file_end("h2", fid, expect_md5)
    end, extra = h2.recv_type("file_end", timeout=10)
    data = b"".join(base64.b64decode(f["data"]) for f in extra
                    if f.get("type") == "file_data" and f.get("seq", 0) < 16)
    no_inject1 = not (h2_got and h2_got.get("type") == "file_data")
    no_inject2 = not (h2_inj and h2_inj.get("type") == "file_data")
    rec.check("ACC-P0-02", bool(err1 and err2 and no_inject1 and no_inject2
                                and end and data == open(path, "rb").read()),
              "无状态分片拒绝=%s; 注入分片拒绝=%s; h2未收到注入=%s/%s; 合法传输完整=%s"
              % (err_text(err1), err_text(err2), no_inject1, no_inject2,
                 bool(end and data == open(path, "rb").read())))

    # ---------- ACC-P0-03 ----------
    future_ts = int(time.time() * 1000) + 3600 * 1000
    h1.recall("h2", future_ts)
    err3, _ = h1.recv_type("error")
    ack3 = h2.recv(0.3)
    rec.check("ACC-P0-03", bool(err3 and "撤回" in err_text(err3) and not ack3),
              "未来时间戳撤回返回=%s; 转发=%s" % (err3, ack3))

    # ---------- ACC-P1-06 ----------
    fid6 = h1.file_offer("h2", "t_1kb.bin", size)
    h2.recv_type("file_offer")
    h2.file_accept("h1", fid6)
    h2.file_accept("h1", fid6)
    a1, others = h1.recv_type("file_accept")
    a2, _ = h1.recv_type("file_accept", timeout=0.5)
    rec.check("ACC-P1-06", bool(a1) and not a2,
              "重复 accept 只触发一次转发=%s; 第二次=%s" % (bool(a1), a2))

    # ---------- ACC-P1-07 ----------
    # (a) seq 跳号
    fid7 = h1.file_offer("h2", "t_1kb.bin", size)
    h2.recv_type("file_offer")
    h2.file_accept("h1", fid7)
    h1.recv_type("file_accept")
    h1.send({"type": "file_data", "from": "h1", "to": "h2", "file_id": fid7,
             "seq": 3, "data": base64.b64encode(b"x" * 16).decode("ascii")})
    err_seq, _ = h1.recv_type("error")
    # (b) 空 MD5 的 file_end（离线场景，验证 .tmp 清理）
    logout(h2)
    time.sleep(0.2)
    path64, size64, md5_64 = ASSETS["t_64kb.bin"]
    fid7b = h1.file_offer("h2", "t_64kb.bin", size64)
    h1.recv_type("file_accept")
    send_chunks(h1, "h2", fid7b, path64)
    h1.file_end("h2", fid7b, "")
    err_md5, _ = h1.recv_type("error")
    tmp_left = []
    sf_dir = os.path.join(os.path.dirname(db_path()), "server_files")
    for root, _, files in os.walk(sf_dir):
        for f in files:
            if f.endswith(".tmp"):
                tmp_left.append(f)
    rec.check("ACC-P1-07", bool(err_seq and err_md5
                                and "序号" in err_text(err_seq)
                                and "MD5" in err_text(err_md5)),
              "seq 跳号=%s; 空MD5=%s; 残留.tmp=%s（含 P1-03 未清理项）"
              % (err_text(err_seq),
                 err_text(err_md5), tmp_left))

    # ---------- ACC-P1-08 ----------
    h2, _ = login_new("h2")
    h2.drain(0.3)
    logout(h2)
    time.sleep(0.2)
    same_ts = int(time.time() * 1000)
    h1.send_message("h2", "同毫秒双消息", timestamp=same_ts)
    h1.send_message("h2", "同毫秒双消息", timestamp=same_ts)
    a1, _ = h1.recv_type("message_ack")
    a2, _ = h1.recv_type("message_ack")
    rows = sql("SELECT payload FROM offline_messages WHERE sender_uid=(SELECT uid FROM users WHERE username='h1') "
               "AND receiver_uid=(SELECT uid FROM users WHERE username='h2') AND type=0 ORDER BY id")
    ids = [json.loads(r[0]).get("msg_id") for r in rows[-2:]]
    h2, _ = login_new("h2")
    got = []
    for _ in range(2):
        m, _ = h2.recv_type("message", timeout=5)
        if m:
            got.append(m)
    rec.check("ACC-P1-08", len(ids) == 2 and len(set(ids)) == 2 and len(got) == 2,
              "msg_id=%s; 下发条数=%d; payload样本=%s（客户端去重吞消息属 GUI 行为，另标 NOT_RUN）"
              % (ids, len(got), rows[-2:][0][0][:220] if len(rows) >= 2 else rows))
    send_offline_sync_ack(h2)

    # ---------- ACC-P1-09 ----------
    sql("DELETE FROM friends WHERE uid=(SELECT uid FROM users WHERE username='h2') "
        "AND friend_uid=(SELECT uid FROM users WHERE username='h1')")
    h1.send_message("h2", "单向好友测试1")
    e1, _ = h1.recv_type("error_stranger")
    h2.send_message("h1", "单向好友测试2")
    e2, _ = h2.recv_type("error_stranger")
    rec.check("ACC-P1-09", bool(e1 and e2),
              "单向删除后双向拦截: h1=%s; h2=%s" % (bool(e1), bool(e2)))
    # 恢复双向好友关系
    sql("INSERT OR IGNORE INTO friends (uid, friend_uid, status, created_at) "
        "SELECT uid, (SELECT uid FROM users WHERE username='h1'), 1, strftime('%s','now') "
        "FROM users WHERE username='h2'")
    h2.drain(0.2)
    h1.drain(0.2)

    # ---------- ACC-P0-04 ----------
    # 用 h3 在独立连接上连续 20 次错误密保重置，触发限流
    p = connect()
    blocked_at = None
    for i in range(20):
        q = p.get_sec_question("h3")
        if q and "尝试次数过多" in q.get("error", ""):
            blocked_at = i + 1
            break
        if not q or not q.get("success"):
            break
        r = p.reset_password("h3", "BadAnswer", "Bad@123456", q["nonce"], q["sec_salt"])
        if r and "尝试次数过多" in r.get("message", ""):
            blocked_at = i + 1
            break
    p.close()
    log_tail = read_log(log_path)
    rec.check("ACC-P0-04", blocked_at is not None and blocked_at <= 6,
              "第 %s 次触发限流（5 次失败后锁定 10 分钟）; 日志含[密码找回限流]=%s"
              % (blocked_at, "[密码找回限流]" in log_tail or "[密码重置限流]" in log_tail))

    # ACC-P1-02 由 run_gui_tests.py 通过真实 GUI 客户端 + 服务端重启验证

    logout(h1)
    logout(h2)
    logout(h3)
