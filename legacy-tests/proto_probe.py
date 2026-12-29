# -*- coding: utf-8 -*-
"""MedChat 协议探针：4 字节大端长度 + JSON 帧，支持挑战-响应认证。"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import socket
import struct
import time


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def credential_hash(salt_hex: str, secret: str) -> bytes:
    """与 C++ MedCrypto::credentialHash 一致：SHA256(saltHex + secret)"""
    return sha256(salt_hex.encode("utf-8") + secret.encode("utf-8"))


def auth_response(nonce: str, scope: str, username: str, key: bytes) -> str:
    """与 C++ MedCrypto::hmacSha256(key, nonce|scope|username) 一致"""
    msg = (nonce + "|" + scope + "|" + username).encode("utf-8")
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


class MedChatProbe:
    def __init__(self, host="127.0.0.1", port=9527, timeout=10):
        self.s = socket.create_connection((host, port), timeout=timeout)
        self.buf = b""
        self.username = ""

    def send(self, obj: dict):
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.s.sendall(struct.pack(">I", len(body)) + body)

    def recv(self, timeout=3.0):
        self.s.settimeout(timeout)
        end = time.time() + timeout
        while time.time() < end:
            if len(self.buf) >= 4:
                n = struct.unpack(">I", self.buf[:4])[0]
                if n > 200 * 1024 * 1024:
                    raise ValueError("frame too large: %d" % n)
                if len(self.buf) >= 4 + n:
                    body, self.buf = self.buf[4:4 + n], self.buf[4 + n:]
                    msg = json.loads(body.decode("utf-8"))
                    # P1-02：协议探针自动应答服务端心跳，不对用例暴露 ping 帧
                    if msg.get("type") == "ping":
                        self.send({"type": "pong"})
                        continue
                    return msg
            try:
                chunk = self.s.recv(65536)
                if not chunk:
                    return None
                self.buf += chunk
            except socket.timeout:
                return None
        return None

    def recv_until(self, pred, timeout=8.0):
        """持续收包直到 pred(msg) 为真，返回 (匹配帧, 期间收到的其他帧)"""
        end = time.time() + timeout
        others = []
        while time.time() < end:
            m = self.recv(max(0.1, min(2.0, end - time.time())))
            if m is None:
                continue
            if pred(m):
                return m, others
            others.append(m)
        return None, others

    def recv_type(self, typ, timeout=8.0):
        return self.recv_until(lambda m: m.get("type") == typ, timeout)

    def drain(self, timeout=0.25):
        out = []
        while True:
            m = self.recv(timeout)
            if m is None:
                return out
            out.append(m)
            timeout = 0.08

    def close(self):
        try:
            self.s.close()
        except Exception:
            pass

    # ---------- 认证 ----------
    def auth_prepare(self, username, scope):
        self.send({"type": "auth_prepare", "username": username, "scope": scope})
        return self.recv_type("auth_challenge")

    def register(self, username, password, role="patient", nickname="",
                 sec_question="测试问题", sec_answer="TestAnswer"):
        ch, _ = self.auth_prepare(username, "register")
        if not ch:
            return None
        nonce, salt, sec_salt = ch["nonce"], ch["salt"], ch["sec_salt"]
        pw_hash = credential_hash(salt, password)
        ans_hash = credential_hash(sec_salt, sec_answer.strip().lower())
        frame = {
            "type": "register",
            "username": username,
            "role": role,
            "nickname": nickname or username,
            "sec_question": sec_question,
            "pw_hash": pw_hash.hex(),
            "auth_response": auth_response(nonce, "register", username, pw_hash),
            "sec_answer_hash": ans_hash.hex(),
            "sec_answer_proof": auth_response(nonce, "sec_register", username, ans_hash),
        }
        self.send(frame)
        res, _ = self.recv_type("auth_result")
        if res and res.get("success"):
            self.username = username
        return res

    def login(self, username, password, raw=False):
        """raw=True 发送旧版明文帧，用于验证 P0-01 拒绝明文凭据"""
        if raw:
            self.send({"type": "login", "username": username, "password": password})
            res, _ = self.recv_type("auth_result")
            if res and res.get("success"):
                self.username = username
            return res
        ch, _ = self.auth_prepare(username, "login")
        if not ch:
            return None
        key = credential_hash(ch["salt"], password)
        frame = {
            "type": "login",
            "username": username,
            "auth_response": auth_response(ch["nonce"], "login", username, key),
        }
        self.send(frame)
        res, _ = self.recv_type("auth_result")
        if res and res.get("success"):
            self.username = username
        return res

    def get_sec_question(self, username):
        self.send({"type": "get_sec_question", "username": username})
        res, _ = self.recv_type("sec_question_res")
        return res

    def reset_password(self, username, answer, new_password, nonce=None, sec_salt=None):
        if nonce is None:
            q = self.get_sec_question(username)
            if not q or not q.get("success"):
                return q
            nonce, sec_salt = q["nonce"], q["sec_salt"]
        ans_hash = credential_hash(sec_salt, answer.strip().lower())
        new_salt = secrets.token_hex(32)
        new_hash = credential_hash(new_salt, new_password)
        frame = {
            "type": "reset_password",
            "username": username,
            "answer_hash": ans_hash.hex(),
            "answer_proof": auth_response(nonce, "sec_reset", username, ans_hash),
            "new_salt": new_salt,
            "new_pw_hash": new_hash.hex(),
            "new_auth_response": auth_response(nonce, "reset", username, new_hash),
        }
        self.send(frame)
        res, _ = self.recv_type("reset_password_res")
        return res

    def change_password(self, username, old_password, new_password):
        ch, _ = self.auth_prepare(username, "change")
        if not ch:
            return None
        old_hash = credential_hash(ch["salt"], old_password)
        new_salt = secrets.token_hex(32)
        new_hash = credential_hash(new_salt, new_password)
        frame = {
            "type": "change_password",
            "old_auth_response": auth_response(ch["nonce"], "change", username, old_hash),
            "new_salt": new_salt,
            "new_pw_hash": new_hash.hex(),
            "new_auth_response": auth_response(ch["nonce"], "change_new", username, new_hash),
        }
        self.send(frame)
        res, _ = self.recv_type("change_password_res")
        return res

    # ---------- 业务 ----------
    def send_message(self, to, text, timestamp=None, msg_id=None):
        t = int(time.time() * 1000) if timestamp is None else timestamp
        obj = {"type": "message", "to": to, "text": text, "time": t}
        if msg_id:
            obj["msg_id"] = msg_id
        self.send(obj)
        return t

    def friend_request(self, to, text="你好，加个好友"):
        self.send({"type": "friend_request", "to": to, "text": text})

    def friend_response(self, to, request_id, action="accept"):
        self.send({"type": "friend_response", "to": to,
                   "request_id": request_id, "action": action})

    def recall(self, to, original_timestamp, msg_type=0, from_name=None):
        self.send({"type": "recall_message",
                   "from": from_name if from_name is not None else self.username,
                   "to": to,
                   "original_timestamp": original_timestamp,
                   "msg_type": msg_type})

    def file_offer(self, to, file_name, file_size, file_id=None):
        fid = file_id or secrets.token_hex(16)
        self.send({"type": "file_offer", "to": to, "file_name": file_name,
                   "file_size": file_size, "file_id": fid})
        return fid

    def file_accept(self, to, file_id, from_name=None):
        self.send({"type": "file_accept", "from": from_name if from_name is not None else self.username,
                   "to": to, "file_id": file_id})

    def file_reject(self, to, file_id, reason="user_rejected"):
        self.send({"type": "file_reject", "from": self.username,
                   "to": to, "file_id": file_id, "reason": reason})

    def file_data(self, to, file_id, chunk: bytes, seq: int):
        self.send({"type": "file_data", "from": self.username, "to": to,
                   "file_id": file_id, "seq": seq,
                   "data": base64.b64encode(chunk).decode("ascii")})

    def file_end(self, to, file_id, md5: str):
        self.send({"type": "file_end", "from": self.username, "to": to,
                   "file_id": file_id, "md5": md5})

    def update_profile(self, **kwargs):
        obj = {"type": "update_profile"}
        obj.update(kwargs)
        self.send(obj)


def md5_of(path: str) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def create_test_files(base_dir: str):
    os.makedirs(base_dir, exist_ok=True)
    out = {}
    for name, size in [
        ("t_1kb.bin", 1024), ("t_64kb.bin", 65536), ("t_65kb.bin", 65537),
        ("t_10mb.bin", 10485760), ("t_10mb_plus.bin", 10485761),
        ("t_100mb.bin", 104857600), ("t_100mb_plus.bin", 104857601),
    ]:
        p = os.path.join(base_dir, name)
        with open(p, "wb") as f:
            chunk = b"MedChat-Test-Data-0123456789" * 100
            left = size
            while left > 0:
                n = min(left, len(chunk))
                f.write(chunk[:n])
                left -= n
        out[name] = (p, size, md5_of(p))
    cn = os.path.join(base_dir, "病历 记录 2026.txt")
    with open(cn, "wb") as f:
        f.write("病历记录测试：中文与空格文件名\n".encode("utf-8"))
    out["病历 记录 2026.txt"] = (cn, os.path.getsize(cn), md5_of(cn))
    return out
