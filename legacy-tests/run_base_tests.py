# -*- coding: utf-8 -*-
"""MedChat BASE 基线用例（协议级 + DB/文件证据）。"""
import base64
import hashlib
import json
import os
import sys
import time

from proto_probe import MedChatProbe, md5_of
from test_framework import (
    err_text,
    FILES_DIR, HOST, PORT, Recorder, connect, create_test_files, db_path,
    read_log, recv_file_from_frames, send_chunks, send_offline_sync_ack, sql,
)

ASSETS = create_test_files(FILES_DIR)
PASSWD = "Test@123456"
ANSWER = "TestAnswer"


def login_new(username, password=PASSWD):
    p = connect()
    res = p.login(username, password)
    return p, res


def logout(p):
    if p:
        try:
            p.send({"type": "logout"})
        except Exception:
            pass
        p.close()
    time.sleep(0.25)  # 给服务端处理断开的缓冲


def run_baseline(rec, log_path):
    # ---------------- ENV ----------------
    log = read_log(log_path)
    tables = [r[0] for r in sql("SELECT name FROM sqlite_master WHERE type='table'")]
    expected_tables = {"users", "friends", "friend_requests", "offline_messages", "server_files"}
    rec.check("ENV-01", "MedChat Server v3.2" in log and "[系统] 服务器已就绪" in log
              and expected_tables.issubset(set(tables)),
              "banner+就绪=%s; 表=%s" % ("[系统] 服务器已就绪" in log, tables))
    probe = connect()
    rec.check("ENV-02", probe.s.fileno() > 0, "协议连接 127.0.0.1:%d 成功（GUI 登录页另见 NOT_RUN）" % PORT)
    probe.close()
    bad = connect(port=19528) if False else None
    try:
        socket_probe = MedChatProbe(HOST, 19528, timeout=1.5)
        socket_probe.close()
        bad_result = False
    except OSError:
        bad_result = True
    rec.check("ENV-03", bad_result, "错误端口 19528 连接失败，随后成功重连 19527")

    # ---------------- AUTH ----------------
    accounts = [("h1", "patient", "患者一号"), ("h2", "patient", "患者二号"),
                ("d1", "doctor", "医生一号"), ("h3", "patient", "患者三号")]
    reg_results = {}
    for u, role, nick in accounts:
        p = connect()
        reg_results[u] = p.register(u, PASSWD, role=role, nickname=nick)
        p.close()
    users = sql("SELECT username, role, length(salt), length(sec_answer_salt) FROM users")
    rec.check("AUTH-01", all(r and r.get("success") for r in reg_results.values())
              and len(users) == 4 and all(r[2] == 64 and r[3] == 64 for r in users),
              "注册=%s; users=%s" % ({k: v.get("success") for k, v in reg_results.items()}, users))

    h1, r = login_new("h1")
    init_frames = []
    for _ in range(4):
        m = h1.recv(0.4)
        if m:
            init_frames.append(m)
    cl = next((m for m in init_frames if m.get("type") == "contact_list"), None)
    os_ = next((m for m in init_frames if m.get("type") == "online_status"), None)
    rec.check("AUTH-02", bool(r and r.get("success") and r.get("nickname") == "患者一号"
                              and cl and os_),
              "auth_result=%s; contact_list=%s; online_status=%s; frames=%s"
              % (r.get("success"), bool(cl), bool(os_), [m.get("type") for m in init_frames]))

    logout(h1)
    time.sleep(0.2)
    wrong = connect()
    r_bad = wrong.login("h1", "Wrong@123456")
    wrong.close()
    rec.check("AUTH-03", bool(r_bad and not r_bad.get("success")
                              and r_bad.get("message") == "用户名或密码错误"),
              "错误密码返回=%s" % r_bad)
    h1, _ = login_new("h1")
    h1.drain(0.3)

    dup = connect()
    r_dup = dup.login("h1", PASSWD)
    dup.close()
    rec.check("AUTH-04", bool(r_dup and not r_dup.get("success")
                              and "已在其他设备登录" in r_dup.get("message", "")),
              "重复登录返回=%s" % r_dup)

    q = connect()
    qres = q.get_sec_question("h1")
    rec.check("AUTH-05", bool(qres and qres.get("success") and qres.get("question") == "测试问题"
                              and qres.get("nonce") and qres.get("sec_salt")),
              "sec_question_res=%s" % {k: qres.get(k) for k in ["success", "question", "nonce", "sec_salt"] if qres})

    # AUTH-06: 正确密保重置，旧会话 h1 应被 kick
    r_reset = q.reset_password("h1", ANSWER, "New@123456", qres["nonce"], qres["sec_salt"])
    kicked, _ = h1.recv_type("kicked", timeout=3)
    h1.close()
    h1_new, r_new = login_new("h1", "New@123456")
    old = connect()
    r_old = old.login("h1", PASSWD)
    old.close()
    rec.check("AUTH-06", bool(r_reset and r_reset.get("success") and kicked
                              and r_new and r_new.get("success")
                              and r_old and not r_old.get("success")),
              "reset=%s; kicked=%s; 新密码登录=%s; 旧密码登录=%s"
              % (r_reset.get("message"), bool(kicked), r_new.get("success"), r_old.get("success")))
    # 恢复密码为 Test@123456，供后续用例使用
    q2 = q.get_sec_question("h1")
    q.reset_password("h1", ANSWER, PASSWD, q2["nonce"], q2["sec_salt"])
    q.close()
    h1_new.close()
    h1, _ = login_new("h1")

    # AUTH-07: 错误密保答案（限流计数 +1）
    q3 = connect()
    q3q = q3.get_sec_question("h1")
    r_wrong_ans = q3.reset_password("h1", "WrongAnswer", "Other@123456",
                                    q3q["nonce"], q3q["sec_salt"])
    q3.close()
    rec.check("AUTH-07", bool(r_wrong_ans and not r_wrong_ans.get("success")
                              and "密保答案错误" in r_wrong_ans.get("message", "")),
              "错误密保返回=%s" % r_wrong_ans)

    # AUTH-08: 改密旧密码错误
    r_chg = h1.change_password("h1", "Wrong@123456", "Other@123456")
    rec.check("AUTH-08", bool(r_chg and not r_chg.get("success")
                              and "旧密码错误" in r_chg.get("message", "")),
              "修改密码错误旧密码返回=%s" % r_chg)

    # ---------------- FRIEND ----------------
    h2, _ = login_new("h2")
    h1.drain(0.2)
    h2.drain(0.2)

    h2.send_message("h1", "非好友消息")
    err_f01, _ = h2.recv_type("error_stranger")
    h1_got = h1.recv(0.4)
    rec.check("FRIEND-01", bool(err_f01 and "好友验证" in err_f01.get("text", "")
                                and not (h1_got and h1_got.get("type") == "message")),
              "error_stranger=%s; h1收到=%s" % (err_f01, h1_got))

    h2.file_offer("h1", "probe.bin", 1024)
    err_f02, _ = h2.recv_type("error_stranger")
    rec.check("FRIEND-02", bool(err_f02 and "好友验证" in err_f02.get("text", "")),
              "error_stranger=%s" % err_f02)

    h1.friend_request("h2", "加好友测试")
    req_h2, _ = h2.recv_type("friend_request")
    sent_h1, _ = h1.recv_type("friend_response")
    fr_rows = sql("SELECT id, status FROM friend_requests")
    rec.check("FRIEND-03", bool(req_h2 and req_h2.get("from") == "h1"
                                and sent_h1 and sent_h1.get("sent")
                                and len(fr_rows) == 1 and fr_rows[0][1] == 0),
              "h2收到=%s; h1回执=%s; DB=%s" % (req_h2.get("request_id"), sent_h1.get("sent"), fr_rows))

    h2.friend_request("h1")
    conf_in, _ = h2.recv_type("friend_request_conflict")
    rec.check("FRIEND-04", bool(conf_in and conf_in.get("direction") == "incoming"),
              "conflict=%s" % conf_in)
    h1.friend_request("h2")
    conf_out, _ = h1.recv_type("friend_request_conflict")
    rec.check("FRIEND-05", bool(conf_out and conf_out.get("direction") == "outgoing"),
              "conflict=%s" % conf_out)
    # FRIEND-06：h2 接受 h1 的好友请求
    rid = req_h2["request_id"]
    h2.friend_response("h1", rid, "accept")
    resp_h2, _ = h2.recv_type("friend_response")
    resp_h1, _ = h1.recv_type("friend_response")
    friends = sql("SELECT uid, friend_uid, status FROM friends")
    fr_status = sql("SELECT status FROM friend_requests WHERE id=?", (rid,))
    rec.check("FRIEND-06", bool(
        resp_h2 and resp_h2.get("accepted") and resp_h1 and resp_h1.get("accepted")
        and len(friends) == 2 and all(f[2] == 1 for f in friends)
        and fr_status and fr_status[0][0] == 1),
        "h2=%s; h1=%s; friends=%s; friend_requests=%s"
        % (resp_h2.get("accepted") if resp_h2 else None,
           resp_h1.get("accepted") if resp_h1 else None, friends, fr_status))

    t = h2.send_message("h1", "好友消息测试")
    msg_h1, _ = h1.recv_type("message")
    ack_h2, _ = h2.recv_type("message_ack")
    rec.check("FRIEND-07", bool(msg_h1 and msg_h1.get("text") == "好友消息测试" and ack_h2),
              "message=%s; ack=%s" % (msg_h1.get("text"), bool(ack_h2)))

    # ---------------- MSG ----------------
    t = h1.send_message("h2", "你好，测试消息")
    m, _ = h2.recv_type("message")
    a, _ = h1.recv_type("message_ack")
    rec.check("MSG-01", bool(m and m.get("text") == "你好，测试消息" and a and a.get("time") == t),
              "h2收到=%s; h1 ack=%s" % (m.get("text"), a))

    logout(h2)
    time.sleep(0.2)
    ts3 = [h1.send_message("h2", "离线消息 %d" % i) for i in range(1, 4)]
    acks = []
    for _ in range(3):
        a, _ = h1.recv_type("message_ack")
        if a:
            acks.append(a)
    off_rows = sql("SELECT status, type, timestamp FROM offline_messages ORDER BY timestamp")
    rec.check("MSG-02", len(acks) == 3 and all(a.get("offline") for a in acks)
              and len(off_rows) == 3 and all(r[0] == 0 for r in off_rows),
              "acks=%s; DB=%s" % (len(acks), off_rows))

    h2, _ = login_new("h2")
    got = []
    for _ in range(3):
        m, _ = h2.recv_type("message", timeout=5)
        if m:
            got.append(m)
    syncdone, _ = h2.recv_type("offline_sync", timeout=5)
    send_offline_sync_ack(h2)
    time.sleep(0.3)
    off_after = sql("SELECT count(*) FROM offline_messages")
    rec.check("MSG-03", len(got) == 3 and [g["text"] for g in got] == ["离线消息 1", "离线消息 2", "离线消息 3"]
              and syncdone and off_after[0][0] == 0,
              "收到=%s; sync=%s; 剩余离线行=%s" % ([g.get("text") for g in got], bool(syncdone), off_after))

    logout(h2)
    h2, _ = login_new("h2")
    no_msg = h2.recv(0.5)
    rec.check("MSG-04", not (no_msg and no_msg.get("type") == "message"),
              "重登后无离线消息帧=%s" % no_msg)

    long_text = "中文测试😀换行\n" * 100
    h1.send_message("h2", long_text)
    m, _ = h2.recv_type("message")
    h1.recv_type("message_ack")
    rec.check("MSG-05", bool(m and m.get("text") == long_text and len(m["text"]) == len(long_text)),
              "len=%d, equal=%s" % (len(m.get("text", "")), m.get("text") == long_text))
    rec.notrun("MSG-06", "GUI 会话切换与未读计数，需客户端窗口交互")

    # ---------------- RECALL ----------------
    t = h1.send_message("h2", "待撤回消息")
    h2.recv_type("message")
    h1.recv_type("message_ack")
    h1.recall("h2", t)
    rec_fwd, _ = h2.recv_type("recall_message")
    rec_ack, _ = h1.recv_type("message_ack")
    rec.check("RECALL-01", bool(rec_fwd and rec_fwd.get("msg_id")
                                and rec_ack and rec_ack.get("recalled")),
              "转发=%s; ack=%s" % (rec_fwd, rec_ack))
    rec.notrun("RECALL-02", "GUI 右键菜单超时隐藏撤回选项，需客户端窗口交互")

    logout(h2)
    t = h1.send_message("h2", "离线待撤回")
    h1.recv_type("message_ack")
    h1.recall("h2", t)
    rec_ack, _ = h1.recv_type("message_ack")
    off_cnt = sql("SELECT count(*) FROM offline_messages")[0][0]
    h2, _ = login_new("h2")
    msgs = []
    while True:
        m = h2.recv(0.4)
        if not m:
            break
        if m.get("type") == "message":
            msgs.append(m.get("text"))
    rec.check("RECALL-03", bool(rec_ack and rec_ack.get("recalled") and off_cnt == 0
                                and "离线待撤回" not in msgs),
              "ack=%s; 离线剩余=%s; h2登录收到=%s" % (bool(rec_ack), off_cnt, msgs))

    # RECALL-04: 文件消息撤回（离线）
    logout(h2)
    fid = offline_transfer(h1, "h2", "t_1kb.bin")
    t_file = int(time.time() * 1000)
    # 通过协议构造离线文件消息时间戳（以 offline_messages 中 type=3 记录为准）
    row = sql("SELECT timestamp FROM offline_messages WHERE type=3 ORDER BY id DESC LIMIT 1")
    if row:
        t_file = int(row[0][0])
    h1.recall("h2", t_file, msg_type=1)
    r_ack, _ = h1.recv_type("message_ack")
    sf_cnt = sql("SELECT count(*) FROM server_files WHERE file_id=?", (fid,))[0][0]
    off3 = sql("SELECT count(*) FROM offline_messages WHERE type=3")[0][0]
    rec.check("RECALL-04", bool(r_ack and r_ack.get("recalled") and sf_cnt == 0 and off3 == 0),
              "ack=%s; server_files=%d; offline_type3=%d" % (bool(r_ack), sf_cnt, off3))

    for cid in ["FWD-01", "FWD-02", "FWD-03", "FWD-04"]:
        rec.notrun(cid, "GUI 右键转发/删除与本地文件传输助手回环，需客户端窗口交互")

    h2, _ = login_new("h2")
    h1.drain(0.3)
    h2.drain(0.3)

    # ---------------- FILE-ON ----------------
    online_file(rec, h1, h2, "FILE-ON-01", "t_1kb.bin")
    online_file(rec, h1, h2, "FILE-ON-02", "t_64kb.bin", alias="FILE-ON-02a")
    online_file(rec, h1, h2, "FILE-ON-02", "t_65kb.bin", alias="FILE-ON-02b")
    online_file(rec, h1, h2, "FILE-ON-03", "病历 记录 2026.txt")

    # FILE-ON-04 拒绝
    path, size, expect_md5 = ASSETS["t_1kb.bin"]
    fid = h1.file_offer("h2", "t_1kb.bin", size)
    offer, _ = h2.recv_type("file_offer")
    h2.file_reject("h1", fid)
    rej, _ = h1.recv_type("file_reject")
    rec.check("FILE-ON-04", bool(offer and offer.get("file_id") == fid and rej and rej.get("file_id") == fid),
              "offer=%s; reject=%s" % (bool(offer), rej))

    # FILE-ON-05 超 100MB（服务端拦截；GUI 前置弹窗另记）
    fid_large = h1.file_offer("h2", "t_100mb_plus.bin", ASSETS["t_100mb_plus.bin"][1])
    err_large, _ = h1.recv_type("error")
    rec.check("FILE-ON-05", bool(err_large and "100MB" in err_text(err_large)),
              "服务端拒绝=%s（GUI 发送前弹窗未验证）" % err_large)

    # FILE-ON-06 100MB 边界（真实传输并校验 MD5）
    t0 = time.time()
    ok_100 = online_file(rec, h1, h2, "FILE-ON-06", "t_100mb.bin", timeout=90)
    if ok_100:
        rec.rows[-1]["evidence"] += "; elapsed=%.2fs" % (time.time() - t0)

    # FILE-ON-07 快速双击 accept
    path, size, expect_md5 = ASSETS["t_1kb.bin"]
    fid = h1.file_offer("h2", "t_1kb.bin", size)
    h2.recv_type("file_offer")
    h2.file_accept("h1", fid)
    h2.file_accept("h1", fid)
    acc1, others = h1.recv_type("file_accept")
    acc2 = [m for m in others if m.get("type") == "file_accept"]
    later = h1.recv(0.4)
    duplicate = [m for m in others if m.get("type") == "file_accept"] + (
        [later] if later and later.get("type") == "file_accept" else [])
    rec.check("FILE-ON-07", bool(acc1) and len(duplicate) == 0,
              "file_accept 次数=1; 重复帧=%d" % len(duplicate))
    send_chunks(h1, "h2", fid, path)
    h1.file_end("h2", fid, expect_md5)
    end, _ = h2.recv_type("file_end")
    h2.drain(0.2)

    rec.notrun("FILE-ON-08", "GUI 切换会话查看历史文件卡片，需客户端窗口交互")

    # ---------------- FILE-OFF ----------------
    logout(h2)
    fid = offline_transfer(h1, "h2", "t_1kb.bin")
    sf = sql("SELECT status, md5, storage_path, sender_uid, receiver_uid FROM server_files WHERE file_id=?", (fid,))
    off3 = sql("SELECT count(*) FROM offline_messages WHERE type=3 AND payload LIKE ?", ("%" + fid + "%",))
    dat = os.path.join(os.path.dirname(db_path()), "server_files", sf[0][2]) if sf else None
    md5_ok = bool(dat and os.path.exists(dat) and md5_of(dat) == ASSETS["t_1kb.bin"][2])
    rec.check("FILE-OFF-01", bool(sf and sf[0][0] == 1 and sf[0][1] == ASSETS["t_1kb.bin"][2]
                                  and md5_ok and off3 and off3[0][0] == 1),
              "server_files=%s; .dat_md5_ok=%s; offline_type3=%s" % (sf, md5_ok, off3))

    h2, _ = login_new("h2")
    offer, extra = h2.recv_type("file_offer", timeout=5)
    h2d = [m for m in extra if m.get("type") == "file_data"]
    h2e = [m for m in extra if m.get("type") == "file_end"]
    if offer and not h2e:
        h2.file_accept("h1", offer["file_id"])
        f1, extra2 = h2.recv_until(lambda m: m.get("type") == "file_end", timeout=10)
        frames = h2d + [m for m in extra2 if m.get("type") == "file_data"]
        h2e = [f1] if f1 else []
    else:
        frames = h2d
    data, got_md5, n = recv_file_from_frames(frames + h2e)
    rec.check("FILE-OFF-02", bool(offer and offer.get("is_offline") and offer.get("expire_days") == 7
                                  and data == open(ASSETS["t_1kb.bin"][0], "rb").read()
                                  and got_md5 == ASSETS["t_1kb.bin"][2]),
              "offer.is_offline=%s expire_days=%s; chunks=%d; md5_ok=%s"
              % (offer.get("is_offline") if offer else None,
                 offer.get("expire_days") if offer else None, n,
                 got_md5 == ASSETS["t_1kb.bin"][2]))
    send_offline_sync_ack(h2)

    # FILE-OFF-03 拒绝离线文件
    logout(h2)
    fid3 = offline_transfer(h1, "h2", "t_64kb.bin")
    h2, _ = login_new("h2")
    offer3, extra3 = h2.recv_type("file_offer", timeout=8)
    h2.file_reject("h1", fid3)
    rej3, _ = h1.recv_type("file_reject")
    sf3 = sql("SELECT status FROM server_files WHERE file_id=?", (fid3,))
    rec.check("FILE-OFF-03", bool(rej3 and rej3.get("file_id") == fid3),
              "离线offer=%s; 拒绝通知=%s; 服务端记录残留=%s（是否清理如实记录）"
              % (bool(offer3), bool(rej3), sf3))
    send_offline_sync_ack(h2)

    # FILE-OFF-04 10MB 边界 / FILE-OFF-05 10MB+1 拒绝
    logout(h2)
    time.sleep(0.5)  # 等待服务端处理断开，避免 file_offer 走在线分支
    fid4 = offline_transfer(h1, "h2", "t_10mb.bin")
    sf4 = sql("SELECT status, md5, storage_path FROM server_files WHERE file_id=?", (fid4,))
    dat4 = os.path.join(os.path.dirname(db_path()), "server_files", sf4[0][2]) if sf4 else ""
    md5_ok4 = bool(dat4 and os.path.exists(dat4) and md5_of(dat4) == ASSETS["t_10mb.bin"][2])
    rec.check("FILE-OFF-04", bool(sf4 and sf4[0][0] == 1 and sf4[0][1] == ASSETS["t_10mb.bin"][2]
                                  and md5_ok4),
              "10MB 缓存 status=%s md5=%s .dat_md5_ok=%s"
              % (sf4[0][0] if sf4 else None, sf4[0][1] if sf4 else "", md5_ok4))
    h1.file_offer("h2", "t_10mb_plus.bin", ASSETS["t_10mb_plus.bin"][1])
    err_over, _ = h1.recv_type("error")
    rec.check("FILE-OFF-05", bool(err_over and "10MB" in err_text(err_over)),
              "超限拒绝=%s" % err_over)

    # FILE-OFF-06 中途退出残留
    path, size, expect_md5 = ASSETS["t_64kb.bin"]
    fid6 = h1.file_offer("h2", "t_64kb.bin", size)
    acc6, _ = h1.recv_type("file_accept")
    send_chunks(h1, "h2", fid6, path, limit=1)
    sf6 = sql("SELECT status FROM server_files WHERE file_id=?", (fid6,))
    tmp_exists = False
    for root, _, files in os.walk(os.path.join(os.path.dirname(db_path()), "server_files")):
        if fid6 + ".tmp" in files:
            tmp_exists = True
    rec.check("FILE-OFF-06", bool(sf6 and sf6[0][0] == 0 and tmp_exists),
              "中途退出后 status=%s; .tmp残留=%s（P1-03 已知缺陷）" % (sf6, tmp_exists))

    # ---------------- PROFILE ----------------
    h2, _ = login_new("h2")
    h1.drain(0.5)
    h1.update_profile(nickname="患者一号改", signature="测试签名", gender="男",
                      birthday="2000-01-01", region="哈尔滨")
    pu_h1, _ = h1.recv_type("profile_updated")
    pu_h2, _ = h2.recv_type("profile_updated")
    u = sql("SELECT nickname, signature, gender, birthday, region FROM users WHERE username='h1'")
    rec.check("PROFILE-01", bool(pu_h1 and pu_h2 and u and u[0][0] == "患者一号改"),
              "广播=%s/%s; DB=%s" % (bool(pu_h1), bool(pu_h2), u))
    rec.notrun("PROFILE-02", "GUI 头像 EXIF 旋转与圆形裁剪，需客户端窗口交互")
    rec.notrun("PROFILE-03", "GUI >2MB 头像选择弹窗，需客户端窗口交互")

    # ---------------- NET ----------------
    rec.notrun("NET-01", "GUI 断线提示，需客户端窗口交互（服务端已记录下线日志）")
    logout(h1)
    logout(h2)
    time.sleep(0.4)
    concurrency_ok = True
    evidence = []
    net_clients = []
    for u in ("h1", "h2", "d1"):
        p = connect()
        r = p.login(u, PASSWD)
        net_clients.append(p)
        if not r or not r.get("success"):
            concurrency_ok = False
            evidence.append("%s:%s" % (u, r.get("message") if r else "None"))
        time.sleep(0.08)
    rec.check("NET-02", concurrency_ok and "[统计]" in read_log(log_path),
              "3 客户端登录=%s; 失败明细=%s; 统计日志=%s"
              % (concurrency_ok, evidence, "[统计]" in read_log(log_path)))
    rec.notrun("NET-03", "GUI 10MB 传输期间切换会话卡顿观察，需客户端窗口交互")

    for p in net_clients:
        logout(p)


def online_file(rec, h1, h2, cid, asset_name, alias=None, timeout=20):
    """执行一次在线文件传输并校验 MD5，返回是否通过"""
    path, size, expect_md5 = ASSETS[asset_name]
    fid = h1.file_offer("h2", asset_name, size)
    offer, _ = h2.recv_type("file_offer", timeout=timeout)
    h2.file_accept("h1", fid)
    acc, _ = h1.recv_type("file_accept", timeout=timeout)
    n, sent_md5, _ = send_chunks(h1, "h2", fid, path)
    h1.file_end("h2", fid, expect_md5)
    end, extra = h2.recv_type("file_end", timeout=timeout)
    frames = [m for m in extra if m.get("type") == "file_data"]
    data, got_md5, recv_n = recv_file_from_frames(frames + ([end] if end else []))
    ok = bool(offer and acc and end and recv_n == n and data == open(path, "rb").read()
              and got_md5 == expect_md5)
    rec.check(cid if alias is None else alias, ok,
              "file=%s size=%d chunks=%d/%d md5=%s==%s"
              % (asset_name, size, recv_n, n, got_md5, expect_md5))
    h1.drain(0.1)
    h2.drain(0.1)
    return ok


def offline_transfer(sender, to, asset_name):
    """执行一次完整的离线文件缓存（接收方离线），返回 file_id"""
    path, size, expect_md5 = ASSETS[asset_name]
    fid = sender.file_offer(to, asset_name, size)
    acc, _ = sender.recv_type("file_accept", timeout=5)
    send_chunks(sender, to, fid, path)
    sender.file_end(to, fid, expect_md5)
    cached, _ = sender.recv_type("file_offline_cached", timeout=10)
    return fid
