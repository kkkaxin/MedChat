import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join, relative } from 'node:path';
import {
  Constants,
  FrameDecoder,
  MsgType,
  Role,
  encodeFrame,
  isHexOfLength,
  isMd5Hex,
  makeAuthResult,
  makeError,
  makeMsg,
  verifyAuthResponse,
  type WireFrame,
} from '@medchat/protocol';
import { ServerDB } from './db';
import { log } from './log';
import { UserManager, type UserInfo } from './users';

interface ClientConn {
  id: number;
  socket: Socket;
  ip: string;
  decoder: FrameDecoder;
  username: string;
  role: string;
  lastActiveMs: number;
}

interface FileSession {
  fileId: string;
  sender: string;
  receiver: string;
  fileName: string;
  fileSize: number;
  isOffline: boolean;
  expectedSeq: number;
  receivedBytes: number;
  state: number; // 0=Offered, 1=Accepted/Transferring, 2=Completed
  createdAt: number;
}

interface DeliveredMessage {
  from: string;
  to: string;
  msgId: string;
  timestamp: number;
  msgType: number;
}

interface AuthChallenge {
  nonce: string;
  salt: string;
  secSalt: string;
  username: string;
  scope: string;
  createdAt: number;
}

interface AuthFailureState {
  failures: number;
  lockedUntil: number;
  lastFailureAt: number;
}

/** 未决文件会话 TTL：避免接收方长期不接受或传输中断导致 Map / 临时文件泄漏 */
const FILE_SESSION_TTL_MS = 10 * 60 * 1000;

interface OfflineReceiveState {
  fileId: string;
  senderUsername: string;
  tmpPath: string;
  finalRelativePath: string;
  fileSize: number;
  receivedBytes: number;
  md5Expected: string;
  fd: number | null;
}

function randomHex(bytes = Constants.AUTH_CHALLENGE_BYTES): string {
  return randomBytes(bytes).toString('hex');
}

const PUBLIC_TYPES = new Set<string>([
  MsgType.AuthPrepare,
  MsgType.Register,
  MsgType.Login,
  MsgType.GetSecQuestion,
  MsgType.ResetPassword,
]);

export interface ChatServerOptions {
  port: number;
  dataDir: string;
}

/**
 * MedChat TCP 服务端（与旧 Qt 服务端协议 / 数据库 / 日志约定兼容）。
 */
export class ChatServer {
  readonly db: ServerDB;
  readonly users: UserManager;
  readonly dataDir: string;
  readonly serverFilesDir: string;
  private tcp: Server | null = null;
  private nextConnId = 1;
  private clients: ClientConn[] = [];
  private fileSessions = new Map<string, FileSession>();
  private deliveredMessages = new Map<string, DeliveredMessage>();
  private challenges = new Map<number, AuthChallenge>();
  private authFailures = new Map<string, AuthFailureState>();
  private offlineReceives = new Map<string, OfflineReceiveState>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private transientTimer: NodeJS.Timeout | null = null;
  private readonly port: number;

  constructor(opts: ChatServerOptions) {
    this.port = opts.port;
    this.dataDir = opts.dataDir;
    this.serverFilesDir = join(this.dataDir, 'server_files');
    this.db = new ServerDB(this.dataDir);
    this.users = new UserManager(this.db);
  }

  /** 启动监听；启动前先做离线文件一致性对账（P1-03） */
  async start(): Promise<void> {
    await new Promise<void>((resolveListen, rejectListen) => {
      const tcp = createServer((socket) => this.onNewConnection(socket));
      tcp.once('error', (err) => rejectListen(err));
      tcp.listen(this.port, '0.0.0.0', () => {
        this.tcp = tcp;
        resolveListen();
      });
    });
    this.reconcileOfflineFiles();
    log(`[服务器] 成功监听端口 ${this.port}`);
    this.heartbeatTimer = setInterval(() => this.checkHeartbeats(), Constants.HEARTBEAT_INTERVAL_MS);
    this.cleanupTimer = setInterval(() => this.cleanupExpiredFiles(), 3600000);
    this.transientTimer = setInterval(() => this.cleanupTransientState(), 60000);
  }

  stop(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    if (this.transientTimer) clearInterval(this.transientTimer);
    this.heartbeatTimer = null;
    this.cleanupTimer = null;
    this.transientTimer = null;
    for (const c of this.clients) c.socket.destroy();
    this.clients = [];
    this.tcp?.close();
    this.tcp = null;
    for (const rec of this.offlineReceives.values()) {
      if (rec.fd !== null) {
        try {
          closeSync(rec.fd);
        } catch {
          /* ignore */
        }
      }
    }
    this.offlineReceives.clear();
    this.db.close();
  }

  // -------------------------------------------------------------------------
  // 连接生命周期
  // -------------------------------------------------------------------------

  private onNewConnection(socket: Socket): void {
    socket.setNoDelay(true);
    const conn: ClientConn = {
      id: this.nextConnId++,
      socket,
      ip: (socket.remoteAddress ?? '').replace(/^::ffff:/, ''),
      decoder: new FrameDecoder(Constants.MAX_FRAME_SIZE),
      username: '',
      role: '',
      lastActiveMs: Date.now(),
    };
    this.clients.push(conn);
    log(`[连接] 新客户端连接 IP=${conn.ip} (当前连接数: ${this.clients.length})`);

    socket.on('data', (chunk: Buffer) => {
      conn.lastActiveMs = Date.now();
      let frames: WireFrame[];
      try {
        frames = conn.decoder.push(chunk);
      } catch (e) {
        log(`[协议错误] ${conn.ip}: ${(e as Error).message}，断开连接`);
        socket.destroy();
        return;
      }
      for (const frame of frames) {
        conn.lastActiveMs = Date.now();
        void this.onFrame(conn, frame).catch((e) => {
          log(`[处理异常] type=${frame.type}: ${(e as Error).stack ?? String(e)}`);
        });
      }
    });
    socket.on('error', () => {
      /* close 事件随后触发清理 */
    });
    socket.on('close', () => this.onDisconnect(conn));
  }

  private send(conn: ClientConn, obj: WireFrame): void {
    if (!conn.socket.destroyed && conn.socket.writable) {
      conn.socket.write(encodeFrame(obj));
    }
  }

  private onDisconnect(conn: ClientConn): void {
    const idx = this.clients.indexOf(conn);
    if (idx < 0) return;
    this.clients.splice(idx, 1);
    this.challenges.delete(conn.id);
    const username = conn.username;
    if (username) {
      // 清理该用户未完成的文件会话
      for (const [fid, s] of [...this.fileSessions]) {
        if (s.sender === username || s.receiver === username) this.fileSessions.delete(fid);
      }
      // 清理该用户未完成的离线文件接收
      for (const [fid, rec] of [...this.offlineReceives]) {
        if (rec.senderUsername === username) this.disposeOfflineReceive(fid, rec);
      }
      log(`[下线] ${username} (${conn.role === Role.Doctor ? '医生' : '患者'}) 断开连接`);
      this.broadcastOnlineStatus();
    } else {
      log(`[断开] 未登录客户端 IP=${conn.ip}`);
    }
    const onlineCount = this.clients.filter((c) => c.username).length;
    log(`[统计] 当前在线用户: ${onlineCount} 人`);
  }

  // -------------------------------------------------------------------------
  // 帧分发
  // -------------------------------------------------------------------------

  private async onFrame(conn: ClientConn, msg: WireFrame): Promise<void> {
    const type = msg.type;
    if (type === MsgType.Ping) {
      this.send(conn, makeMsg(MsgType.Pong));
      return;
    }
    if (type === MsgType.Pong) return;

    try {
      if (!PUBLIC_TYPES.has(type) && !conn.username) {
        this.send(conn, makeError('未登录或会话已失效'));
        return;
      }
      switch (type) {
        case MsgType.AuthPrepare:
          this.handleAuthPrepare(conn, msg);
          break;
        case MsgType.Register:
          await this.handleRegister(conn, msg);
          break;
        case MsgType.Login:
          this.handleLogin(conn, msg);
          break;
        case MsgType.Message:
          this.handleMessage(conn, msg);
          break;
        case MsgType.RecallMessage:
          this.handleRecallMessage(conn, msg);
          break;
        case MsgType.FileOffer:
          this.handleFileOffer(conn, msg);
          break;
        case MsgType.FileAccept:
          this.handleFileAccept(conn, msg);
          break;
        case MsgType.FileData:
          this.handleFileData(conn, msg);
          break;
        case MsgType.FileEnd:
          this.handleFileEnd(conn, msg);
          break;
        case MsgType.FileReject:
          this.handleFileReject(conn, msg);
          break;
        case MsgType.OfflineSyncAck:
          this.handleOfflineSyncAck(conn);
          break;
        case MsgType.UpdateProfile:
          void this.handleUpdateProfile(conn, msg);
          break;
        case MsgType.FriendRequest:
          this.handleFriendRequest(conn, msg);
          break;
        case MsgType.FriendResponse:
          this.handleFriendResponse(conn, msg);
          break;
        case MsgType.GetSecQuestion:
          this.handleGetSecQuestion(conn, msg);
          break;
        case MsgType.ResetPassword:
          await this.handleResetPassword(conn, msg);
          break;
        case MsgType.ChangePassword:
          this.handleChangePassword(conn, msg);
          break;
        default:
          log(`[未知消息] 类型: ${type}`);
      }
    } catch (e) {
      log(`[处理异常] type=${type}: ${(e as Error).stack ?? String(e)}`);
    }
  }

  // -------------------------------------------------------------------------
  // 挑战-响应认证基础设施（P0-01 / P0-04）
  // -------------------------------------------------------------------------

  private verifyChallenge(
    conn: ClientConn,
    scope: string,
    username: string,
    keyHex: string,
    responseHex: string,
    consume = true,
  ): { ok: boolean; error?: string } {
    const ch = this.challenges.get(conn.id);
    if (!ch) return { ok: false, error: '未申请认证挑战' };
    const scopeOk =
      ch.scope === scope ||
      (ch.scope === 'register' && scope === 'sec_register') ||
      (ch.scope === 'reset' && scope === 'sec_reset') ||
      (ch.scope === 'change' && scope === 'change_new');
    const age = Date.now() - ch.createdAt;
    if (!scopeOk || ch.username !== username || age < 0 || age > Constants.AUTH_CHALLENGE_TTL) {
      this.challenges.delete(conn.id);
      return { ok: false, error: '认证挑战无效或已过期' };
    }
    if (!isHexOfLength(keyHex, 64) || !isHexOfLength(responseHex, 64)) {
      this.challenges.delete(conn.id);
      return { ok: false, error: '认证响应格式无效' };
    }
    const ok = verifyAuthResponse(keyHex, ch.nonce, scope, username, responseHex);
    if (!ok) {
      this.challenges.delete(conn.id);
      return { ok: false, error: '认证响应校验失败' };
    }
    if (consume) this.challenges.delete(conn.id);
    return { ok: true };
  }

  private isRateLimited(ip: string, username: string): boolean {
    const key = `${ip}|${username}`;
    const st = this.authFailures.get(key);
    if (!st) return false;
    const now = Date.now();
    if (st.lockedUntil > now) return true;
    if (st.lockedUntil > 0 && st.lockedUntil <= now) {
      this.authFailures.delete(key);
      return false;
    }
    return st.failures >= Constants.AUTH_MAX_FAILURES;
  }

  private recordAuthFailure(ip: string, username: string): void {
    const key = `${ip}|${username}`;
    const now = Date.now();
    let st = this.authFailures.get(key);
    if (st && st.lockedUntil > 0 && st.lockedUntil <= now) st = undefined;
    if (!st) st = { failures: 0, lockedUntil: 0, lastFailureAt: now };
    st.failures += 1;
    st.lastFailureAt = now;
    if (st.failures >= Constants.AUTH_MAX_FAILURES) st.lockedUntil = now + Constants.AUTH_LOCKOUT_MS;
    this.authFailures.set(key, st);
    log(`[认证限流] 失败计数: ${key} ${st.failures}`);
  }

  private clearAuthFailures(ip: string, username: string): void {
    this.authFailures.delete(`${ip}|${username}`);
  }

  private handleAuthPrepare(conn: ClientConn, msg: WireFrame): void {
    const username = String(msg.username ?? '');
    const scope = String(msg.scope ?? '');
    if (!username || (scope !== 'login' && scope !== 'register' && scope !== 'change')) {
      this.send(conn, makeError('认证参数无效'));
      return;
    }
    let pwSaltHex: string;
    let secSaltHex: string;
    if (scope === 'register') {
      pwSaltHex = randomHex();
      secSaltHex = randomHex();
    } else {
      const cred = this.users.getPasswordCredential(username);
      if (cred) {
        pwSaltHex = cred.saltHex;
        const sec = this.users.getSecurityQuestion(username);
        secSaltHex = sec.success && sec.sec_salt ? sec.sec_salt : randomHex();
      } else {
        pwSaltHex = randomHex();
        secSaltHex = randomHex();
      }
    }
    const nonce = randomHex();
    this.challenges.set(conn.id, {
      nonce,
      salt: pwSaltHex,
      secSalt: secSaltHex,
      username,
      scope,
      createdAt: Date.now(),
    });
    this.send(
      conn,
      makeMsg(MsgType.AuthChallenge, { nonce, salt: pwSaltHex, sec_salt: secSaltHex, scope }),
    );
  }

  private async handleRegister(conn: ClientConn, msg: WireFrame): Promise<void> {
    const username = String(msg.username ?? '');
    const pwHash = String(msg.pw_hash ?? '');
    const authResp = String(msg.auth_response ?? '');
    const role = String(msg.role ?? '');
    const nickname = String(msg.nickname ?? '');
    const secQuestion = String(msg.sec_question ?? '');
    const secAnswerHash = String(msg.sec_answer_hash ?? '');
    const secAnswerProof = String(msg.sec_answer_proof ?? '');

    if (!username || !pwHash || !authResp || !role) {
      log('[注册失败] 参数不完整');
      this.send(conn, makeAuthResult(false, '用户名、密码和角色不能为空'));
      return;
    }
    if (!secQuestion || !secAnswerHash || !secAnswerProof) {
      log('[注册失败] 密保问题或答案不能为空');
      this.send(conn, makeAuthResult(false, '请设置密保问题和答案'));
      return;
    }
    if (role !== Role.Doctor && role !== Role.Patient) {
      log(`[注册失败] 无效角色: ${role}`);
      this.send(conn, makeAuthResult(false, '无效的角色类型'));
      return;
    }
    if (this.users.userExists(username)) {
      log(`[注册失败] 用户名已存在: ${username}`);
      this.send(conn, makeAuthResult(false, '用户名已存在'));
      return;
    }

    const ch = this.challenges.get(conn.id);
    const pwSaltHex = ch?.salt ?? '';
    const secSaltHex = ch?.secSalt ?? '';
    const secCheck = this.verifyChallenge(conn, 'sec_register', username, secAnswerHash, secAnswerProof, false);
    const pwCheck = secCheck.ok
      ? this.verifyChallenge(conn, 'register', username, pwHash, authResp, true)
      : { ok: false };
    if (!secCheck.ok || !pwCheck.ok) {
      this.send(conn, makeAuthResult(false, '认证挑战无效或已过期，请重试'));
      return;
    }

    const ok = await this.users.registerUser(username, pwHash, pwSaltHex, role, nickname, secQuestion, secAnswerHash, secSaltHex);
    if (!ok) {
      log(`[注册失败] 存储失败: ${username}`);
      this.send(conn, makeAuthResult(false, '注册失败，请重试'));
      return;
    }
    conn.username = username;
    conn.role = role;
    this.clearAuthFailures(conn.ip, username);
    const info = this.users.getUserInfoByName(username);
    if (!info) {
      this.send(conn, makeAuthResult(false, '注册失败，请重试'));
      return;
    }
    this.send(
      conn,
      makeAuthResult(true, '注册成功', role, {
        nickname: info.nickname,
        signature: info.signature,
        gender: info.gender,
        birthday: info.birthday,
        region: info.region,
      }),
    );
    log(`[注册成功] ${username} (昵称: ${info.nickname || username}, ${role === 'doctor' ? '医生' : '患者'}) 已注册并上线`);
    this.broadcastOnlineStatus();
    this.sendContactList(conn);
  }

  private handleLogin(conn: ClientConn, msg: WireFrame): void {
    const username = String(msg.username ?? '');
    const authResp = String(msg.auth_response ?? '');
    const ip = conn.ip;
    if (!username || !authResp) {
      log('[登录失败] 参数不完整');
      this.send(conn, makeAuthResult(false, '用户名和密码不能为空'));
      return;
    }
    if (this.isRateLimited(ip, username)) {
      log(`[登录限流]  ${username} IP=${ip}`);
      this.send(conn, makeAuthResult(false, '尝试次数过多，请稍后再试'));
      return;
    }
    const other = this.clients.find((c) => c !== conn && c.username === username);
    if (other) {
      log(`[登录拒绝]  ${username}已在其他设备登录`);
      this.send(conn, makeAuthResult(false, '该账号已在其他设备登录'));
      return;
    }

    const cred = this.users.getPasswordCredential(username);
    let ok = false;
    if (cred) {
      ok = this.verifyChallenge(conn, 'login', username, cred.pwHash, authResp).ok;
    }
    if (!ok || !cred) {
      this.recordAuthFailure(ip, username);
      this.challenges.delete(conn.id);
      log(`[登录失败]  ${username} 用户名或密码错误`);
      this.send(conn, makeAuthResult(false, '用户名或密码错误'));
      return;
    }

    conn.username = username;
    conn.role = cred.role;
    this.clearAuthFailures(ip, username);
    const info = this.users.getUserInfoByName(username);
    if (!info) {
      this.send(conn, makeAuthResult(false, '用户名或密码错误'));
      return;
    }
    const result = makeAuthResult(true, '登录成功', cred.role, {
      nickname: info.nickname,
      signature: info.signature,
      gender: info.gender,
      birthday: info.birthday,
      region: info.region,
    });
    if (info.avatarBlob.length > 0) result.avatar_base64 = info.avatarBlob.toString('base64');
    this.send(conn, result);
    log(`[上线] ${username} (昵称: ${info.nickname}, ${cred.role === 'doctor' ? '医生' : '患者'}) 登录成功`);

    const onlineCount = this.clients.filter((c) => c.username).length;
    log(`[统计] 当前在线用户: ${onlineCount} 人`);

    // 离线消息下发：发送 → 标记 status=1 → 等客户端 ACK 后删除
    const uid = info.uid;
    if (uid > 0) {
      const offlineMessages = this.db.getPendingOfflineMessages(uid);
      if (offlineMessages.length > 0) {
        log(`[离线消息] ${username} 有 ${offlineMessages.length} 条离线消息，开始下发`);
        const nowSec = Math.floor(Date.now() / 1000);
        for (const offlineMsg of offlineMessages) {
          if (offlineMsg.is_offline === true) {
            const createdAt = Number(offlineMsg.created_at ?? 0);
            const expireDays = Math.max(0, Constants.OFFLINE_FILE_EXPIRE_DAYS - Math.floor((nowSec - createdAt) / 86400));
            offlineMsg.expire_days = expireDays;
          }
          this.send(conn, offlineMsg);
        }
        this.db.markOfflineMessagesAsSent(uid);
        log(`[离线消息] ${username} 离线消息下发完成，等待ACK`);
      }
      this.deliverPendingFriendRequests(conn);
    }

    this.send(conn, makeMsg(MsgType.OfflineSync, { done: true }));
    this.broadcastOnlineStatus();
    this.sendContactList(conn);
  }

  // -------------------------------------------------------------------------
  // 文本消息与撤回
  // -------------------------------------------------------------------------

  private findClient(username: string): ClientConn | undefined {
    return this.clients.find((c) => c.username === username);
  }

  private handleMessage(conn: ClientConn, msg: WireFrame): void {
    const from = conn.username;
    const to = String(msg.to ?? '');
    const fromUid = this.users.getUidByUsername(from);
    const toUid = this.users.getUidByUsername(to);
    if (fromUid <= 0 || toUid <= 0) {
      log(`[消息拦截] 无法获取 uid: ${from} -> ${to}`);
      this.send(conn, makeMsg(MsgType.ErrorStranger, { text: '对方开启了好友验证，您还不是他(她)的好友' }));
      return;
    }
    if (!this.db.areFriends(fromUid, toUid)) {
      log(`[消息拦截] ${from} -> ${to} : 不是好友，拦截`);
      this.send(conn, makeMsg(MsgType.ErrorStranger, { text: '对方开启了好友验证，您还不是他(她)的好友' }));
      return;
    }

    const text = String(msg.text ?? '');
    const out: WireFrame = { ...msg };
    const msgId = randomUUID();
    const msgTime = typeof msg.time === 'number' ? msg.time : Date.now();
    out.time = msgTime;
    out.msg_id = msgId;

    const target = this.findClient(to);
    if (!target) {
      log(`[消息离线] ${from} -> ${to} : 接收方不在线，保存离线消息`);
      const fwdMsg: WireFrame = { ...out, from, offline: true };
      const saved = this.db.saveOfflineMessage(fromUid, toUid, JSON.stringify(fwdMsg), 0, msgTime);
      if (saved) {
        this.recordDeliveredMessage(from, to, msgId, msgTime, 0);
        this.send(conn, makeMsg(MsgType.MessageAck, { to, time: msgTime, offline: true }));
        log(`[消息离线] ${from} -> ${to} : 离线消息已保存`);
      } else {
        this.send(conn, makeError('消息发送失败，请重试'));
      }
      return;
    }

    this.send(target, { ...out, from });
    this.recordDeliveredMessage(from, to, msgId, msgTime, 0);
    log(`[消息] ${from} -> ${to} : 文本 (len=${text.length}, msg_id=${msgId})`);
    this.send(conn, makeMsg(MsgType.MessageAck, { to, time: msgTime }));
  }

  private handleRecallMessage(conn: ClientConn, msg: WireFrame): void {
    const from = conn.username;
    const to = String(msg.to ?? '');
    const originalTimestamp = Number(msg.original_timestamp ?? 0);
    const msgType = typeof msg.msg_type === 'number' ? msg.msg_type : 0;
    if (String(msg.from ?? '') !== from || !to || (msgType !== 0 && msgType !== 1)) {
      this.send(conn, makeError('撤回失败：身份验证失败'));
      return;
    }
    const fromUid = this.users.getUidByUsername(from);
    const toUid = this.users.getUidByUsername(to);
    if (fromUid <= 0 || toUid <= 0 || !this.db.areFriends(fromUid, toUid)) {
      this.send(conn, makeError('撤回失败：非好友会话'));
      return;
    }
    const timeDiff = Date.now() - originalTimestamp;
    if (timeDiff < 0 || timeDiff > Constants.RECALL_TIME_LIMIT) {
      this.send(conn, makeError('超过撤回时限（2分钟）'));
      return;
    }

    const indexedMsgId = this.findDeliveredMessage(from, to, originalTimestamp, msgType);
    if (msgType === 0 && !indexedMsgId) {
      if (!this.db.offlineMessageExists(fromUid, toUid, originalTimestamp, 0)) {
        this.send(conn, makeError('撤回失败：原消息不存在或已被撤回'));
        return;
      }
    }

    const target = this.findClient(to);
    if (target) {
      const fwd: WireFrame = { ...msg, from };
      if (indexedMsgId) fwd.msg_id = indexedMsgId;
      this.send(target, fwd);
      log(`[撤回] ${from} -> ${to} : 已转发撤回通知（接收方在线）`);
    } else {
      const associatedFileId = this.db.deleteOfflineMessageByTimestamp(fromUid, toUid, originalTimestamp);
      if (associatedFileId && msgType === 1) {
        const fileInfo = this.db.getServerFile(associatedFileId);
        if (fileInfo) {
          const fullPath = join(this.serverFilesDir, fileInfo.storage_path);
          if (existsSync(fullPath)) {
            try {
              unlinkSync(fullPath);
              log(`[撤回] 已删除物理文件: ${fullPath}`);
            } catch {
              log(`[撤回] 删除物理文件失败: ${fullPath}`);
            }
          }
          this.db.deleteServerFile(associatedFileId);
          log(`[撤回] 已清理文件资源: ${associatedFileId}`);
        }
      }
      log(`[撤回] ${from} -> ${to} : 已删除离线消息并清理资源（接收方不在线）`);
    }
    this.eraseDeliveredMessage(from, to, originalTimestamp);
    this.send(conn, makeMsg(MsgType.MessageAck, { to, time: originalTimestamp, recalled: true }));
    log(`[撤回] ${from} 撤回了发给 ${to} 的消息`);
  }

  // -------------------------------------------------------------------------
  // 文件传输（P0-02 会话状态机 / P1-06 幂等 / P1-07 完整性校验）
  // -------------------------------------------------------------------------

  private handleFileOffer(conn: ClientConn, msg: WireFrame): void {
    const from = conn.username;
    const to = String(msg.to ?? '');
    const fileName = String(msg.file_name ?? '');
    const fileSize = Number(msg.file_size ?? 0);
    let fileId = String(msg.file_id ?? '');
    if (!(fileSize > 0) || fileSize > Constants.MAX_FILE_SIZE || !fileName) {
      this.send(conn, makeError('文件参数无效或超过100MB传输限制'));
      return;
    }
    if (!fileId) fileId = randomUUID();
    if (this.fileSessions.has(fileId)) {
      this.send(conn, makeError('文件会话已存在，请重新发送'));
      return;
    }
    const fromUid = this.users.getUidByUsername(from);
    const toUid = this.users.getUidByUsername(to);
    if (fromUid <= 0 || toUid <= 0) {
      log(`[文件拦截] 无法获取 uid: ${from} -> ${to}`);
      this.send(conn, makeMsg(MsgType.ErrorStranger, { text: '对方开启了好友验证，您还不是他(她)的好友' }));
      return;
    }
    if (!this.db.areFriends(fromUid, toUid)) {
      log(`[文件拦截] ${from} -> ${to} : 不是好友，拦截 (文件: ${fileName})`);
      this.send(conn, makeMsg(MsgType.ErrorStranger, { text: '对方开启了好友验证，您还不是他(她)的好友' }));
      return;
    }

    const target = this.findClient(to);
    if (!target) {
      // 接收方离线：≤10MB 走服务端缓存
      if (fileSize > Constants.OFFLINE_FILE_MAX_SIZE) {
        log(`[文件离线] ${from} -> ${to} : 文件超过10MB，拒绝离线发送 (文件: ${fileName}, size=${fileSize})`);
        this.send(conn, makeError('对方不在线，文件超过10MB无法离线发送'));
        return;
      }
      const now = new Date();
      const ym = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}`;
      const dir = join(this.serverFilesDir, ym);
      mkdirSync(dir, { recursive: true });
      const tmpPath = join(dir, `${fileId}.tmp`);
      const relativePath = `${ym}/${fileId}.dat`;
      const nowSec = Math.floor(Date.now() / 1000);
      if (!this.db.insertServerFile(fileId, fileName, fileSize, '', relativePath, nowSec, fromUid, toUid)) {
        this.send(conn, makeError('服务端文件索引创建失败'));
        return;
      }
      let fd: number;
      try {
        fd = openSync(tmpPath, 'w');
      } catch {
        this.db.deleteServerFile(fileId);
        this.send(conn, makeError('服务端无法创建临时文件'));
        return;
      }
      this.fileSessions.set(fileId, {
        fileId,
        sender: from,
        receiver: to,
        fileName,
        fileSize,
        isOffline: true,
        expectedSeq: 0,
        receivedBytes: 0,
        state: 1,
        createdAt: Date.now(),
      });
      this.offlineReceives.set(fileId, {
        fileId,
        senderUsername: from,
        tmpPath,
        finalRelativePath: relativePath,
        fileSize,
        receivedBytes: 0,
        md5Expected: '',
        fd,
      });
      const offlineOffer: WireFrame = { ...msg, from, file_id: fileId, is_offline: true, created_at: nowSec };
      if (!this.db.saveOfflineMessage(fromUid, toUid, JSON.stringify(offlineOffer), 3, nowSec * 1000)) {
        closeSync(fd);
        this.offlineReceives.delete(fileId);
        this.fileSessions.delete(fileId);
        try {
          unlinkSync(tmpPath);
        } catch {
          /* ignore */
        }
        this.db.deleteServerFile(fileId);
        this.send(conn, makeError('离线消息存储失败'));
        return;
      }
      this.send(conn, makeMsg(MsgType.FileAccept, { from, to, file_id: fileId, is_offline: true }));
      log(`[文件离线] ${from} -> ${to} : 开始缓存离线文件 (文件: ${fileName}, file_id=${fileId})`);
      return;
    }

    this.fileSessions.set(fileId, {
      fileId,
      sender: from,
      receiver: to,
      fileName,
      fileSize,
      isOffline: false,
      expectedSeq: 0,
      receivedBytes: 0,
      state: 0,
      createdAt: Date.now(),
    });
    this.send(target, { ...msg, from, file_id: fileId });
    log(`[文件传输] ${from} -> ${to} : 文件请求 (${fileSize} bytes, file_id=${fileId})`);
  }

  private handleFileAccept(conn: ClientConn, msg: WireFrame): void {
    const fileId = String(msg.file_id ?? '');
    const receiver = conn.username;

    // 离线文件：接收方上线后拉取服务端缓存
    const fileRecord = this.db.getServerFile(fileId);
    if (fileRecord && fileRecord.status === 1) {
      if (String(msg.from ?? '') !== receiver) {
        this.send(conn, makeError('文件会话校验失败：身份不匹配'));
        return;
      }
      const receiverUid = this.users.getUidByUsername(receiver);
      if (fileRecord.sender_uid > 0 && fileRecord.receiver_uid > 0) {
        if (fileRecord.receiver_uid !== receiverUid || !this.db.areFriends(fileRecord.sender_uid, fileRecord.receiver_uid)) {
          this.send(conn, makeError('文件会话校验失败：无权接收'));
          return;
        }
      }
      const datPath = join(this.serverFilesDir, fileRecord.storage_path);
      let fd: number;
      try {
        fd = openSync(datPath, 'r');
      } catch {
        log(`[文件离线] 无法打开文件: ${datPath}`);
        const senderInfo = this.users.getUserInfo(fileRecord.sender_uid);
        this.send(conn, makeMsg(MsgType.FileReject, { from: receiver, to: senderInfo?.username ?? '', file_id: fileId, reason: 'file_expired' }));
        return;
      }
      const hash = createHash('md5');
      const chunk = Buffer.alloc(Constants.FILE_CHUNK_SIZE);
      let seq = 0;
      let pos = 0;
      try {
        for (;;) {
          const n = readSync(fd, chunk, 0, chunk.length, pos);
          if (n <= 0) break;
          const part = Buffer.from(chunk.subarray(0, n));
          hash.update(part);
          this.send(conn, { type: MsgType.FileData, file_id: fileId, seq: seq++, data: part.toString('base64'), to: receiver });
          pos += n;
        }
      } finally {
        closeSync(fd);
      }
      this.send(conn, { type: MsgType.FileEnd, file_id: fileId, md5: hash.digest('hex'), to: receiver });
      log(`[文件离线] 虚拟发送完成: ${fileId} to ${receiver}`);
      return;
    }

    // 在线文件：会话状态机
    const sess = this.fileSessions.get(fileId);
    if (!sess || sess.isOffline) {
      this.send(conn, makeError('文件会话不存在或已过期'));
      return;
    }
    if (sess.state !== 0) {
      log(`[文件接受] 忽略重复接受: ${fileId} state=${sess.state}`);
      return;
    }
    if (sess.receiver !== receiver || String(msg.to ?? '') !== sess.sender) {
      this.send(conn, makeError('文件会话校验失败：身份不匹配'));
      return;
    }
    const senderUid = this.users.getUidByUsername(sess.sender);
    const receiverUid = this.users.getUidByUsername(receiver);
    if (senderUid <= 0 || receiverUid <= 0 || !this.db.areFriends(senderUid, receiverUid)) {
      this.send(conn, makeError('文件会话校验失败：非好友'));
      return;
    }
    sess.state = 1;
    const target = this.findClient(sess.sender);
    if (target) {
      this.send(target, makeMsg(MsgType.FileAccept, { from: receiver, to: sess.sender, file_id: fileId }));
      log(`[文件接受] ${receiver} 接受了 ${sess.sender} 的文件传输请求`);
    } else {
      this.fileSessions.delete(fileId);
    }
  }

  private handleFileData(conn: ClientConn, msg: WireFrame): void {
    const fileId = String(msg.file_id ?? '');
    const sender = conn.username;
    const sess = this.fileSessions.get(fileId);
    if (!sess || sess.state !== 1 || sess.sender !== sender || String(msg.to ?? '') !== sess.receiver) {
      log(`[文件拦截] 非法分片或越权发送: ${fileId} from=${sender}`);
      this.send(conn, makeError('文件传输校验失败：会话或身份不匹配'));
      return;
    }
    const seq = typeof msg.seq === 'number' ? msg.seq : -1;
    if (seq !== sess.expectedSeq) {
      log(`[文件拦截] 分片序号不连续: ${fileId} expected=${sess.expectedSeq} got=${seq}`);
      this.send(conn, makeError('文件传输校验失败：分片序号错误'));
      return;
    }
    const chunk = Buffer.from(String(msg.data ?? ''), 'base64');
    if (chunk.length === 0 || chunk.length > Constants.FILE_CHUNK_SIZE || sess.receivedBytes + chunk.length > sess.fileSize) {
      log(`[文件拦截] 分片大小或总字节超限: ${fileId}`);
      this.send(conn, makeError('文件传输校验失败：分片大小异常'));
      return;
    }
    const senderUid = this.users.getUidByUsername(sess.sender);
    const receiverUid = this.users.getUidByUsername(sess.receiver);
    if (senderUid <= 0 || receiverUid <= 0 || !this.db.areFriends(senderUid, receiverUid)) {
      this.send(conn, makeError('文件传输校验失败：非好友'));
      return;
    }

    const rec = this.offlineReceives.get(fileId);
    if (rec) {
      if (rec.fd === null) {
        this.send(conn, makeError('文件传输校验失败：临时文件不可用'));
        return;
      }
      let written = 0;
      while (written < chunk.length) {
        written += writeSync(rec.fd, chunk, written, chunk.length - written);
      }
      rec.receivedBytes += chunk.length;
      sess.expectedSeq += 1;
      sess.receivedBytes += chunk.length;
      return;
    }

    const target = this.findClient(sess.receiver);
    if (target) {
      this.send(target, { ...msg, from: sender, to: sess.receiver });
      sess.expectedSeq += 1;
      sess.receivedBytes += chunk.length;
    }
  }

  private handleFileEnd(conn: ClientConn, msg: WireFrame): void {
    const fileId = String(msg.file_id ?? '');
    const md5 = String(msg.md5 ?? '');
    const sender = conn.username;
    const sess = this.fileSessions.get(fileId);
    if (
      !sess ||
      sess.state !== 1 ||
      sess.sender !== sender ||
      String(msg.to ?? '') !== sess.receiver ||
      !isMd5Hex(md5) ||
      sess.receivedBytes !== sess.fileSize
    ) {
      log(
        `[文件拦截] 非法 file_end: ${fileId} received=${sess ? sess.receivedBytes : -1} expected=${sess ? sess.fileSize : -1}`,
      );
      this.send(conn, makeError('文件传输校验失败：传输未完成或 MD5 无效'));
      return;
    }

    const rec = this.offlineReceives.get(fileId);
    if (rec) {
      const finish = (): void => {
        if (rec.fd !== null) {
          try {
            closeSync(rec.fd);
          } catch {
            /* ignore */
          }
          rec.fd = null;
        }
      };
      finish();
      // 分块计算 MD5，内存占用恒定为 64KB（离线文件上限 10MB，不使用整文件 readFileSync）
      let actualMd5 = '';
      let hashFd: number | null = null;
      try {
        hashFd = openSync(rec.tmpPath, 'r');
        const hash = createHash('md5');
        const readBuf = Buffer.allocUnsafe(Constants.FILE_CHUNK_SIZE);
        let pos = 0;
        for (;;) {
          const n = readSync(hashFd, readBuf, 0, readBuf.length, pos);
          if (n <= 0) break;
          hash.update(readBuf.subarray(0, n));
          pos += n;
        }
        actualMd5 = hash.digest('hex');
      } catch {
        actualMd5 = '';
      } finally {
        if (hashFd !== null) {
          try {
            closeSync(hashFd);
          } catch {
            /* ignore */
          }
        }
      }
      if (actualMd5 !== md5) {
        try {
          unlinkSync(rec.tmpPath);
        } catch {
          /* ignore */
        }
        this.db.deleteServerFile(fileId);
        this.offlineReceives.delete(fileId);
        this.fileSessions.delete(fileId);
        this.send(conn, makeMsg(MsgType.FileReject, { from: sender, to: rec.senderUsername, file_id: fileId, reason: 'md5_mismatch' }));
        log(`[文件离线] MD5 校验失败: ${fileId}`);
        return;
      }
      const datPath = rec.tmpPath.replace(/\.tmp$/, '.dat');
      try {
        renameSync(rec.tmpPath, datPath);
        rec.finalRelativePath = `${rec.finalRelativePath.replace(/\.(tmp|dat)$/, '')}.dat`;
        this.db.updateServerFileStatus(fileId, 1, rec.finalRelativePath, actualMd5);
        log(`[文件离线] 接收完成: ${fileId} path=${rec.finalRelativePath}`);
        const senderConn = this.findClient(rec.senderUsername);
        if (senderConn) {
          this.send(senderConn, { type: MsgType.FileOfflineCached, file_id: fileId, md5: actualMd5 });
          log(`[文件离线] 已通知发送方缓存确认: ${rec.senderUsername} ${fileId}`);
        }
      } catch (e) {
        log(`[文件离线] 重命名失败: ${rec.tmpPath}: ${(e as Error).message}`);
      }
      this.offlineReceives.delete(fileId);
      this.fileSessions.delete(fileId);
      return;
    }

    const target = this.findClient(sess.receiver);
    if (target) {
      this.send(target, { ...msg, from: sender, to: sess.receiver });
      sess.state = 2;
    }
    this.fileSessions.delete(fileId);
  }

  private handleFileReject(conn: ClientConn, msg: WireFrame): void {
    const fileId = String(msg.file_id ?? '');
    const to = String(msg.to ?? '');
    const sess = this.fileSessions.get(fileId);
    if (sess && !sess.isOffline) {
      if (sess.receiver !== conn.username || to !== sess.sender) {
        this.send(conn, makeError('文件会话校验失败：身份不匹配'));
        return;
      }
      this.fileSessions.delete(fileId);
    } else if (String(msg.from ?? '') !== conn.username) {
      this.send(conn, makeError('文件会话校验失败：身份不匹配'));
      return;
    }
    const target = this.findClient(to);
    if (target) {
      this.send(target, { ...msg, from: conn.username });
      log(`[文件拒绝] ${conn.username} 拒绝了 ${to} 的文件传输请求`);
    }
  }

  // -------------------------------------------------------------------------
  // 离线 ACK / 资料 / 好友
  // -------------------------------------------------------------------------

  private handleOfflineSyncAck(conn: ClientConn): void {
    const uid = this.users.getUidByUsername(conn.username);
    if (uid <= 0) {
      log(`[离线ACK] 无法获取 uid: ${conn.username}`);
      return;
    }
    if (this.db.deleteAckedOfflineMessages(uid)) {
      log(`[离线ACK] ${conn.username} 离线消息已确认并清除`);
    } else {
      log(`[离线ACK] 清除离线消息失败: uid=${uid}`);
    }
  }

  private profileBroadcast(info: UserInfo): WireFrame {
    const b = makeMsg(MsgType.ProfileUpdated, {
      username: info.username,
      nickname: info.nickname,
      signature: info.signature,
      gender: info.gender,
      birthday: info.birthday,
      region: info.region,
      avatar_base64: info.avatarBlob.length > 0 ? info.avatarBlob.toString('base64') : '',
    });
    return b;
  }

  private async handleUpdateProfile(conn: ClientConn, msg: WireFrame): Promise<void> {
    const username = conn.username;
    if (!username) {
      this.send(conn, makeError('未登录'));
      return;
    }
    const nickname = String(msg.nickname ?? '');
    const avatarB64 = String(msg.avatar_base64 ?? '');
    const signature = String(msg.signature ?? '');
    const gender = typeof msg.gender === 'number' ? msg.gender : -1;
    const birthday = String(msg.birthday ?? '');
    const region = String(msg.region ?? '');

    log(`[资料更新] 收到 ${username} 的资料更新请求 (nickLen=${nickname.length}, sigLen=${signature.length})`);

    if (nickname) {
      if (!this.users.updateNickname(username, nickname)) {
        this.send(conn, makeError('昵称更新失败'));
        return;
      }
      log(`[资料更新] ${username} 昵称已更新 (len=${nickname.length})`);
    }
    if (avatarB64) {
      const raw = Buffer.from(avatarB64, 'base64');
      const updated = await this.users.updateAvatar(username, raw);
      if (!updated) {
        this.send(conn, makeError('头像更新失败'));
        return;
      }
      log(`[资料更新] ${username} 头像已更新`);
    }
    if ('signature' in msg) this.users.updateSignature(username, signature);
    if (gender >= 0) this.users.updateGender(username, gender);
    if ('birthday' in msg) this.users.updateBirthday(username, birthday);
    if ('region' in msg) this.users.updateRegion(username, region);

    const updatedInfo = this.users.getUserInfoByName(username);
    if (!updatedInfo) return;
    log(`[资料更新] 数据库读回 ${username}: nickLen=${updatedInfo.nickname.length} sigLen=${updatedInfo.signature.length}`);
    const broadcast = this.profileBroadcast(updatedInfo);
    for (const c of this.clients) {
      if (c.username) this.send(c, broadcast);
    }
  }

  private handleFriendRequest(conn: ClientConn, msg: WireFrame): void {
    const fromUsername = conn.username;
    const toUsername = String(msg.to ?? '');
    const text = String(msg.text ?? '');
    if (!fromUsername || !toUsername) {
      this.send(conn, makeError('用户名不能为空'));
      return;
    }
    if (fromUsername === toUsername) {
      this.send(conn, makeError('不能添加自己为好友'));
      return;
    }
    const fromUid = this.users.getUidByUsername(fromUsername);
    const toUid = this.users.getUidByUsername(toUsername);
    if (fromUid <= 0) {
      this.send(conn, makeError('发送方用户不存在'));
      return;
    }
    if (toUid <= 0) {
      this.send(conn, makeError('对方用户不存在'));
      return;
    }
    if (this.db.areFriends(fromUid, toUid)) {
      this.send(conn, makeError('你们已经是好友了'));
      return;
    }

    // 已有待处理请求（双向）→ 结构化冲突帧
    const existing = this.db.getPendingFriendRequestBetween(fromUid, toUid);
    if (existing) {
      const conflict = makeMsg(MsgType.FriendRequestConflict, { target: toUsername });
      if (existing.from_uid === fromUid) {
        conflict.direction = 'outgoing';
        conflict.message = `你已向 ${toUsername} 发送过好友请求，请等待对方处理`;
      } else {
        conflict.direction = 'incoming';
        conflict.request_id = existing.request_id;
        conflict.message = `${toUsername} 已向你发送好友请求，请在好友请求中处理`;
      }
      this.send(conn, conflict);
      log(
        `[好友请求] 冲突检测: ${fromUsername}(UID:${fromUid}) -> ${toUsername}(UID:${toUid}) 已有待处理请求 id=${existing.request_id}`,
      );
      return;
    }

    const requestId = this.db.addFriendRequest(fromUid, toUid, text);
    if (requestId < 0) {
      this.send(conn, makeError('好友请求发送失败，请重试'));
      return;
    }
    log(`[好友请求] ${fromUsername}(UID:${fromUid}) -> ${toUsername}(UID:${toUid}) 请求ID:${requestId}`);

    this.send(
      conn,
      makeMsg(MsgType.FriendResponse, { success: true, username: toUsername, message: '好友请求已发送，等待对方确认', sent: true }),
    );

    const fromInfo = this.users.getUserInfo(fromUid);
    const requestMsg: WireFrame = makeMsg(MsgType.FriendRequest, {
      from: fromUsername,
      text,
      time: Date.now(),
      request_id: requestId,
      nickname: fromInfo?.nickname ?? fromUsername,
    });
    if (fromInfo && fromInfo.avatarBlob.length > 0) requestMsg.avatar_base64 = fromInfo.avatarBlob.toString('base64');

    const target = this.findClient(toUsername);
    if (target) {
      this.send(target, requestMsg);
      log(`[好友请求] 已实时推送给 ${toUsername}`);
    } else {
      this.db.saveOfflineMessage(fromUid, toUid, JSON.stringify(requestMsg), 2, Number(requestMsg.time));
      log(`[好友请求] ${toUsername} 不在线，已保存离线消息`);
    }
  }

  private handleFriendResponse(conn: ClientConn, msg: WireFrame): void {
    const myUsername = conn.username;
    const action = String(msg.action ?? '');
    const requestId = Number(msg.request_id ?? 0);
    const toUsername = String(msg.to ?? '');
    if (!myUsername || !toUsername) {
      this.send(conn, makeError('参数不完整'));
      return;
    }
    const myUid = this.users.getUidByUsername(myUsername);
    const toUid = this.users.getUidByUsername(toUsername);
    if (myUid <= 0 || toUid <= 0) {
      this.send(conn, makeError('用户不存在'));
      return;
    }
    if (action === 'accept') {
      const req = this.db.getFriendRequest(requestId);
      if (!req) {
        this.send(conn, makeError('好友请求不存在'));
        return;
      }
      if (req.to_uid !== myUid) {
        this.send(conn, makeError('无权操作此好友请求'));
        return;
      }
      this.db.acceptFriendRequest(requestId);
      this.db.addFriendship(toUid, myUid);
      log(`[好友请求] ${myUsername} 接受了 ${toUsername} 的好友请求`);
      this.send(
        conn,
        makeMsg(MsgType.FriendResponse, { success: true, username: toUsername, message: `已成功添加 ${toUsername} 为好友`, accepted: true }),
      );
      const target = this.findClient(toUsername);
      if (target) {
        this.send(
          target,
          makeMsg(MsgType.FriendResponse, { success: true, username: myUsername, message: `${myUsername} 已接受你的好友请求`, accepted: true }),
        );
        this.sendContactList(conn);
        this.sendContactList(target);
      } else {
        this.sendContactList(conn);
      }
    } else if (action === 'reject') {
      const req = this.db.getFriendRequest(requestId);
      if (!req) {
        this.send(conn, makeError('好友请求不存在'));
        return;
      }
      if (req.to_uid !== myUid) {
        this.send(conn, makeError('无权操作此好友请求'));
        return;
      }
      this.db.rejectFriendRequest(requestId);
      log(`[好友请求] ${myUsername} 拒绝了 ${toUsername} 的好友请求`);
      this.send(conn, makeMsg(MsgType.FriendResponse, { success: true, username: toUsername, message: '已拒绝好友请求', rejected: true }));
      const target = this.findClient(toUsername);
      if (target) {
        this.send(
          target,
          makeMsg(MsgType.FriendResponse, { success: false, username: myUsername, message: `${myUsername} 拒绝了你的好友请求`, rejected: true }),
        );
      }
    } else {
      this.send(conn, makeError('未知操作'));
    }
  }

  private deliverPendingFriendRequests(conn: ClientConn): void {
    const uid = this.users.getUidByUsername(conn.username);
    if (uid <= 0) return;
    const pending = this.db.getPendingFriendRequests(uid);
    if (pending.length === 0) return;
    log(`[好友请求] ${conn.username} 有 ${pending.length} 条待处理好友请求，开始下发`);
    for (const req of pending) {
      const fromInfo = this.users.getUserInfo(req.from_uid);
      if (!fromInfo) continue;
      const requestMsg: WireFrame = makeMsg(MsgType.FriendRequest, {
        from: fromInfo.username,
        text: req.message,
        time: req.time,
        request_id: req.request_id,
        nickname: fromInfo.nickname,
        synced: true,
      });
      if (fromInfo.avatarBlob.length > 0) requestMsg.avatar_base64 = fromInfo.avatarBlob.toString('base64');
      this.send(conn, requestMsg);
    }
    log(`[好友请求] ${conn.username} 好友请求下发完成`);
  }

  private handleGetSecQuestion(conn: ClientConn, msg: WireFrame): void {
    const username = String(msg.username ?? '');
    const ip = conn.ip;
    const secQRes = (success: boolean, question?: string, error?: string): WireFrame =>
      makeMsg(MsgType.SecQuestionRes, {
        success,
        ...(question ? { question } : {}),
        ...(error ? { error } : {}),
      });
    if (!username) {
      this.send(conn, secQRes(false, undefined, '用户名不能为空'));
      return;
    }
    if (this.isRateLimited(ip, username)) {
      log(`[密码找回限流]  ${username} IP=${ip}`);
      this.send(conn, secQRes(false, undefined, '尝试次数过多，请稍后再试'));
      return;
    }
    const result = this.users.getSecurityQuestion(username);
    if (!result.success) {
      this.recordAuthFailure(ip, username);
      this.send(conn, secQRes(false, undefined, result.error ?? ''));
      return;
    }
    const nonce = randomHex();
    this.challenges.set(conn.id, {
      nonce,
      salt: '',
      secSalt: result.sec_salt ?? '',
      username,
      scope: 'reset',
      createdAt: Date.now(),
    });
    this.send(conn, { ...secQRes(true, result.question), sec_salt: result.sec_salt ?? '', nonce });
  }

  private async handleResetPassword(conn: ClientConn, msg: WireFrame): Promise<void> {
    const username = String(msg.username ?? '');
    const answerHash = String(msg.answer_hash ?? '');
    const answerProof = String(msg.answer_proof ?? '');
    const newSalt = String(msg.new_salt ?? '');
    const newPwHash = String(msg.new_pw_hash ?? '');
    const newAuthResp = String(msg.new_auth_response ?? '');
    const ip = conn.ip;
    const resetRes = (success: boolean, message: string): WireFrame =>
      makeMsg(MsgType.ResetPasswordRes, { success, message });

    if (!username || !answerHash || !answerProof || !newSalt || !newPwHash || !newAuthResp) {
      this.send(conn, resetRes(false, '参数不完整'));
      return;
    }
    if (this.isRateLimited(ip, username)) {
      log(`[密码重置限流]  ${username} IP=${ip}`);
      this.send(conn, resetRes(false, '尝试次数过多，请稍后再试'));
      return;
    }
    const answerOk = await this.users.verifySecAnswer(username, answerHash);
    const proofOk = answerOk && this.verifyChallenge(conn, 'sec_reset', username, answerHash, answerProof, false).ok;
    const pwOk = proofOk && this.verifyChallenge(conn, 'reset', username, newPwHash, newAuthResp, true).ok;
    if (!pwOk || !isHexOfLength(newSalt, 64)) {
      this.recordAuthFailure(ip, username);
      this.challenges.delete(conn.id);
      this.send(conn, resetRes(false, '密保答案错误或重置失败'));
      return;
    }
    if (this.users.updatePasswordCredential(username, newPwHash, newSalt)) {
      this.clearAuthFailures(ip, username);
      for (const h of [...this.clients]) {
        if (h !== conn && h.username === username) {
          this.send(h, makeMsg(MsgType.Kicked, { reason: '密码已重置，请使用新密码重新登录' }));
          h.socket.end();
        }
      }
      log(`[密码重置]  ${username} 密码已重置`);
      this.send(conn, resetRes(true, '密码重置成功，请使用新密码登录'));
    } else {
      this.send(conn, resetRes(false, '密保答案错误或重置失败'));
    }
  }

  private handleChangePassword(conn: ClientConn, msg: WireFrame): void {
    const username = conn.username;
    const res = (success: boolean, message: string): WireFrame => makeMsg(MsgType.ChangePasswordRes, { success, message });
    if (!username) {
      this.send(conn, res(false, '未登录'));
      return;
    }
    const oldAuthResp = String(msg.old_auth_response ?? '');
    const newSalt = String(msg.new_salt ?? '');
    const newPwHash = String(msg.new_pw_hash ?? '');
    const newAuthResp = String(msg.new_auth_response ?? '');
    if (!oldAuthResp || !newSalt || !newPwHash || !newAuthResp) {
      this.send(conn, res(false, '旧密码和新密码不能为空'));
      return;
    }
    const cred = this.users.getPasswordCredential(username);
    const okOld = !!cred && this.verifyChallenge(conn, 'change', username, cred.pwHash, oldAuthResp, false).ok;
    const okNew = okOld && this.verifyChallenge(conn, 'change_new', username, newPwHash, newAuthResp, true).ok;
    if (!okOld || !okNew || !isHexOfLength(newSalt, 64)) {
      this.challenges.delete(conn.id);
      this.send(conn, res(false, '旧密码错误或修改失败'));
      return;
    }
    if (this.users.updatePasswordCredential(username, newPwHash, newSalt)) {
      log(`[修改密码]  ${username} 密码已修改，强制下线`);
      // P1-05：先回成功响应并 flush，再下发 kicked，最后断开
      this.send(conn, res(true, '修改成功'));
      this.send(conn, makeMsg(MsgType.Kicked, { reason: '密码已修改，请使用新密码重新登录' }));
      setTimeout(() => conn.socket.end(), 100);
    } else {
      this.send(conn, res(false, '旧密码错误或修改失败'));
    }
  }

  // -------------------------------------------------------------------------
  // 在线状态与联系人
  // -------------------------------------------------------------------------

  private broadcastOnlineStatus(): void {
    for (const h of this.clients) {
      if (!h.username) continue;
      const users: Array<Record<string, unknown>> = [];
      for (const other of this.clients) {
        if (other === h || !other.username) continue;
        const info = this.users.getUserInfoByName(other.username);
        if (!info) continue;
        const u: Record<string, unknown> = {
          username: other.username,
          nickname: info.nickname,
          role: other.role,
          online: true,
          signature: info.signature,
          gender: info.gender,
          birthday: info.birthday,
          region: info.region,
        };
        if (info.avatarBlob.length > 0) u.avatar_base64 = info.avatarBlob.toString('base64');
        users.push(u);
      }
      this.send(h, makeMsg(MsgType.OnlineStatus, { users }));
    }
  }

  private sendContactList(conn: ClientConn): void {
    const myUid = this.users.getUidByUsername(conn.username);
    const friendUids = this.db.getFriendUids(myUid);
    const onlineNames = new Set(this.clients.filter((h) => h.username).map((h) => h.username));
    const users: Array<Record<string, unknown>> = [];
    for (const friendUid of friendUids) {
      const info = this.users.getUserInfo(friendUid);
      if (!info) continue;
      const u: Record<string, unknown> = {
        username: info.username,
        nickname: info.nickname,
        role: info.role,
        online: onlineNames.has(info.username),
        signature: info.signature,
        gender: info.gender,
        birthday: info.birthday,
        region: info.region,
      };
      if (info.avatarBlob.length > 0) u.avatar_base64 = info.avatarBlob.toString('base64');
      users.push(u);
    }
    this.send(conn, makeMsg(MsgType.ContactList, { contacts: users }));
  }

  // -------------------------------------------------------------------------
  // 已投递消息索引（P0-03）
  // -------------------------------------------------------------------------

  private static deliveredKey(from: string, to: string, ts: number): string {
    return `${from}|${to}|${ts}`;
  }

  private recordDeliveredMessage(from: string, to: string, msgId: string, timestamp: number, msgType: number): void {
    if (this.deliveredMessages.size >= Constants.MAX_DELIVERED_INDEX) {
      let oldestKey = '';
      let oldestTs = Number.POSITIVE_INFINITY;
      for (const [k, v] of this.deliveredMessages) {
        if (v.timestamp < oldestTs) {
          oldestTs = v.timestamp;
          oldestKey = k;
        }
      }
      if (oldestKey) this.deliveredMessages.delete(oldestKey);
    }
    this.deliveredMessages.set(ChatServer.deliveredKey(from, to, timestamp), { from, to, msgId, timestamp, msgType });
  }

  private findDeliveredMessage(from: string, to: string, timestamp: number, msgType: number): string {
    const rec = this.deliveredMessages.get(ChatServer.deliveredKey(from, to, timestamp));
    if (!rec || rec.msgType !== msgType) return '';
    return rec.msgId;
  }

  private eraseDeliveredMessage(from: string, to: string, timestamp: number): void {
    this.deliveredMessages.delete(ChatServer.deliveredKey(from, to, timestamp));
  }

  // -------------------------------------------------------------------------
  // 心跳（P1-02）
  // -------------------------------------------------------------------------

  private checkHeartbeats(): void {
    const now = Date.now();
    for (const h of [...this.clients]) {
      if (!h.socket.destroyed && now - h.lastActiveMs > Constants.HEARTBEAT_TIMEOUT_MS) {
        log(`[心跳超时] 断开半开连接 user=${h.username || '(未登录)'} IP=${h.ip}`);
        h.socket.destroy();
      } else {
        this.send(h, makeMsg(MsgType.Ping));
      }
    }
  }

  // -------------------------------------------------------------------------
  // 离线文件一致性（P1-03）
  // -------------------------------------------------------------------------

  private listFilesRecursive(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else out.push(full);
      }
    };
    walk(root);
    return out;
  }

  private reconcileOfflineFiles(): void {
    if (!existsSync(this.serverFilesDir)) return;
    const normalize = (s: string): string => s.replace(/\\/g, '/').replace(/^\.\//, '');
    const knownPaths = new Set<string>();
    let staleRecords = 0;
    let removedFiles = 0;

    for (const rec of this.db.getAllServerFiles()) {
      const rel = normalize(rec.storage_path);
      knownPaths.add(rel);
      if (rec.status !== 0) continue;
      const base = /\.(tmp|dat)$/.test(rel) ? rel.slice(0, -4) : rel;
      for (const c of [`${base}.tmp`, `${base}.dat`]) {
        const full = join(this.serverFilesDir, c);
        if (existsSync(full)) {
          try {
            unlinkSync(full);
            removedFiles += 1;
          } catch {
            log(`[文件一致性] 删除失败: ${full}`);
          }
        }
      }
      this.db.deleteServerFile(rec.file_id);
      this.db.deleteOfflineFileCards(rec.file_id);
      staleRecords += 1;
    }

    for (const full of this.listFilesRecursive(this.serverFilesDir)) {
      if (!/\.(tmp|dat)$/i.test(full)) continue;
      const rel = normalize(relative(this.serverFilesDir, full));
      if (!knownPaths.has(rel)) {
        try {
          unlinkSync(full);
          removedFiles += 1;
        } catch {
          log(`[文件一致性] 删除孤儿失败: ${full}`);
        }
      }
    }
    log(`[文件一致性] 启动对账完成: 清理未完成记录 ${staleRecords} 条, 删除物理文件 ${removedFiles} 个`);
  }

  private disposeOfflineReceive(fileId: string, rec: OfflineReceiveState): void {
    if (rec.fd !== null) {
      try {
        closeSync(rec.fd);
      } catch {
        /* ignore */
      }
      rec.fd = null;
    }
    try {
      unlinkSync(rec.tmpPath);
    } catch {
      /* ignore */
    }
    this.db.deleteServerFile(fileId);
    this.offlineReceives.delete(fileId);
  }

  /** 定期清理过期挑战、限流记录与未决文件会话，防止长运行内存与临时文件泄漏 */
  private cleanupTransientState(): void {
    const now = Date.now();
    let expiredChallenges = 0;
    let expiredFailures = 0;
    let expiredSessions = 0;

    for (const [id, ch] of [...this.challenges]) {
      if (now - ch.createdAt > Constants.AUTH_CHALLENGE_TTL) {
        this.challenges.delete(id);
        expiredChallenges += 1;
      }
    }
    for (const [key, st] of [...this.authFailures]) {
      const idle = st.lockedUntil > 0 ? st.lockedUntil <= now : now - st.lastFailureAt > Constants.AUTH_LOCKOUT_MS;
      if (idle) {
        this.authFailures.delete(key);
        expiredFailures += 1;
      }
    }
    for (const [fid, sess] of [...this.fileSessions]) {
      const age = now - sess.createdAt;
      if (age <= FILE_SESSION_TTL_MS) continue;
      // 正在传输且双方仍在线：续期，避免误杀大文件慢速传输
      if (sess.state === 1 && (this.findClient(sess.sender) || this.findClient(sess.receiver))) {
        sess.createdAt = now;
        continue;
      }
      this.fileSessions.delete(fid);
      expiredSessions += 1;
      const rec = this.offlineReceives.get(fid);
      if (rec) this.disposeOfflineReceive(fid, rec);
    }
    for (const [fid, rec] of [...this.offlineReceives]) {
      if (!this.fileSessions.has(fid)) this.disposeOfflineReceive(fid, rec);
    }
    if (expiredChallenges || expiredFailures || expiredSessions) {
      log(`[清理] 临时状态: 过期挑战 ${expiredChallenges}, 限流记录 ${expiredFailures}, 文件会话 ${expiredSessions}`);
    }
  }

  private cleanupExpiredFiles(): void {
    const expired = this.db.getExpiredFiles(Constants.OFFLINE_FILE_EXPIRE_DAYS);
    if (expired.length === 0) return;
    let cleaned = 0;
    for (const rec of expired) {
      const base = /\.(tmp|dat)$/.test(rec.storage_path) ? rec.storage_path.slice(0, -4) : rec.storage_path;
      const candidates = [...new Set([rec.storage_path, `${base}.tmp`, `${base}.dat`])];
      for (const c of candidates) {
        const full = join(this.serverFilesDir, c);
        if (existsSync(full)) {
          try {
            unlinkSync(full);
            cleaned += 1;
          } catch {
            log(`[清理] 删除文件失败: ${full}`);
          }
        }
      }
      this.db.deleteServerFile(rec.file_id);
      this.db.deleteOfflineFileCards(rec.file_id);
    }
    log(`[清理] 过期离线文件清理完成: 删除 ${cleaned} 个文件`);
  }
}

export function encodeFrameSafe(obj: WireFrame): Buffer {
  return encodeFrame(obj);
}
