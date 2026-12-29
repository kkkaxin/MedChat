import { createHash, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join, extname, basename, dirname } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  shell,
} from 'electron';
import {
  Constants,
  MsgType,
  computeAuthResponse,
  credentialHash,
  encodeFrame,
  randomHex,
  type WireFrame,
} from '@medchat/protocol';
import { Connection } from './connection';
import { runOcr } from './ocr';
import { LocalStore } from './store';
import type {
  ActionResult,
  AppEvent,
  BootstrapState,
  ConnState,
  Contact,
  FileMeta,
  FriendRequest,
  LoginParams,
  Message,
  OcrResult,
  Profile,
  ProfilePatch,
  RegisterParams,
} from '../shared/types';

// ---------------------------------------------------------------------------
// 环境与常量
// ---------------------------------------------------------------------------
const isDev = !app.isPackaged;
const APP_PATH = app.isPackaged ? process.resourcesPath : join(__dirname, '..', '..');
if (process.env.MEDCHAT_USER_DATA) {
  app.setPath('userData', process.env.MEDCHAT_USER_DATA);
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'medimg', privileges: { secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const FILE_HELPER = '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b';
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif']);

// ---------------------------------------------------------------------------
// 全局状态
// ---------------------------------------------------------------------------
let win: BrowserWindow | null = null;
const conn = new Connection();
let store: LocalStore | null = null;

interface SessionState {
  host: string;
  port: number;
  username: string;
  password: string;
  role: string;
  profile: Profile | null;
  contacts: Contact[];
  onlineUsers: Contact[];
  friendRequests: FriendRequest[];
  activePeer: string | null;
  accountDir: string;
}
const state: SessionState = {
  host: '127.0.0.1',
  port: Constants.DEFAULT_PORT,
  username: '',
  password: '',
  role: '',
  profile: null,
  contacts: [],
  onlineUsers: [],
  friendRequests: [],
  activePeer: null,
  accountDir: '',
};

let reconnectEnabled = false;
let reconnectAttempt = 0;
let reconnectTimer: NodeJS.Timeout | null = null;

interface OutgoingFile {
  fileId: string;
  peer: string;
  path: string;
  name: string;
  size: number;
  md5: string;
  ts: number;
}

interface IncomingFile {
  fileId: string;
  peer: string;
  ts: number;
  partPath: string;
  finalPath: string;
  fd: number | null;
  hash: ReturnType<typeof createHash>;
  received: number;
  total: number;
  lastEmit: number;
}

const outgoingFiles = new Map<string, OutgoingFile>();
const incomingFiles = new Map<string, IncomingFile>();
let pendingReset: { host: string; port: number; username: string; nonce: string; secSalt: string } | null = null;
let authSeq = 0;

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
function emit(ev: AppEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('medchat:event', ev);
}

function toast(level: 'info' | 'success' | 'error', text: string): void {
  emit({ kind: 'toast', level, text });
}

function dataUrlFromBase64(b64: string): string | undefined {
  if (!b64) return undefined;
  return b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
}

function setConnState(s: ConnState, detail?: string): void {
  conn.setState(s, detail);
  emit({ kind: 'connection', state: s, detail });
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
}

function mimeOf(path: string): string {
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.bmp': 'image/bmp',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
  };
  return map[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

function accountsRoot(): string {
  return join(app.getPath('userData'), 'accounts');
}

function closeStore(): void {
  if (store) {
    store.close();
    store = null;
  }
}

function openStoreFor(username: string): LocalStore {
  closeStore();
  state.accountDir = join(accountsRoot(), username);
  mkdirSync(join(state.accountDir, 'files'), { recursive: true });
  store = new LocalStore(join(state.accountDir, 'local.db'));
  return store;
}

function profileFromAuthFrame(f: WireFrame, username: string): Profile {
  return {
    username,
    role: String(f.role ?? ''),
    nickname: String(f.nickname ?? username),
    signature: String(f.signature ?? ''),
    gender: Number(f.gender ?? 0),
    birthday: String(f.birthday ?? ''),
    region: String(f.region ?? ''),
    avatar: dataUrlFromBase64(String(f.avatar_base64 ?? '')),
  };
}

function contactFromWire(u: Record<string, unknown>): Contact {
  return {
    username: String(u.username ?? ''),
    nickname: String(u.nickname ?? u.username ?? ''),
    role: String(u.role ?? ''),
    online: !!u.online,
    signature: String(u.signature ?? ''),
    gender: Number(u.gender ?? 0),
    birthday: String(u.birthday ?? ''),
    region: String(u.region ?? ''),
    avatar: dataUrlFromBase64(String(u.avatar_base64 ?? '')),
  };
}

// ---------------------------------------------------------------------------
// 认证底层
// ---------------------------------------------------------------------------
async function rawConnect(host: string, port: number): Promise<void> {
  if (conn.isOpen && conn.host === host && conn.port === port) return;
  conn.close(true);
  await conn.connect(host, port);
}

async function requestChallenge(username: string, scope: 'login' | 'register' | 'change'): Promise<{ nonce: string; salt: string; sec_salt: string }> {
  const waiter = conn.waitFor(
    (f) => (f.type === MsgType.AuthChallenge && f.scope === scope) || f.type === MsgType.Error,
    6000,
  );
  conn.send({ type: 'auth_prepare', username, scope });
  const ch = await waiter;
  if (!ch) throw new Error('认证挑战超时');
  if (ch.type === MsgType.Error) throw new Error(String(ch.text ?? '认证失败'));
  return { nonce: String(ch.nonce ?? ''), salt: String(ch.salt ?? ''), sec_salt: String(ch.sec_salt ?? '') };
}

async function loginFlow(host: string, port: number, username: string, password: string): Promise<Profile> {
  await rawConnect(host, port);
  const ch = await requestChallenge(username, 'login');
  const pwHash = credentialHash(ch.salt, password);
  const resp = computeAuthResponse(pwHash, ch.nonce, 'login', username);
  const waiter = conn.waitFor((f) => f.type === MsgType.AuthResult || f.type === MsgType.Error, 10000);
  conn.send({ type: 'login', username, auth_response: resp });
  const res = await waiter;
  if (!res) throw new Error('登录响应超时');
  if (res.type === MsgType.Error) throw new Error(String(res.text ?? '登录失败'));
  if (!res.success) throw new Error(String(res.message ?? '登录失败'));
  return profileFromAuthFrame(res, username);
}

function afterLoggedIn(host: string, port: number, username: string, password: string, profile: Profile): void {
  const isSameAccount = state.username === username && !!store;
  state.host = host;
  state.port = port;
  state.username = username;
  state.password = password;
  state.role = profile.role;
  state.profile = profile;
  if (!isSameAccount) {
    state.contacts = [];
    state.onlineUsers = [];
    state.friendRequests = [];
    state.activePeer = null;
    openStoreFor(username);
  }
  reconnectEnabled = true;
  reconnectAttempt = 0;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  setConnState('online');
  emit({ kind: 'profile', profile });
}

function clearSession(): void {
  reconnectEnabled = false;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  failActiveTransfers('连接已断开');
  outgoingFiles.clear();
  pendingReset = null;
  state.username = '';
  state.password = '';
  state.profile = null;
  state.contacts = [];
  state.onlineUsers = [];
  state.friendRequests = [];
  state.activePeer = null;
  closeStore();
}

function handleKicked(reason: string): void {
  if (!state.username) return;
  clearSession();
  conn.close(true);
  setConnState('disconnected');
  emit({ kind: 'kicked', reason });
}

function failActiveTransfers(reason: string): void {
  for (const [fileId, inc] of [...incomingFiles]) {
    try {
      if (inc.fd !== null) closeSync(inc.fd);
    } catch {
      /* ignore */
    }
    try {
      if (existsSync(inc.partPath)) unlinkSync(inc.partPath);
    } catch {
      /* ignore */
    }
    incomingFiles.delete(fileId);
    const updated = store?.updateByFileId(fileId, { file: { status: 'failed', reason } });
    if (updated) emit({ kind: 'message-update', messages: [updated] });
  }
}

// ---------------------------------------------------------------------------
// 自动重连（P1-02）
// ---------------------------------------------------------------------------
function scheduleReconnect(): void {
  if (!reconnectEnabled || !state.username || !state.password) return;
  if (conn.state === 'reconnecting') return; // 已在重连流程中
  failActiveTransfers('连接已断开');
  outgoingFiles.clear();
  setConnState('reconnecting');
  const delays = [
    Constants.RECONNECT_INITIAL_MS,
    Constants.RECONNECT_INITIAL_MS * 2,
    Constants.RECONNECT_INITIAL_MS * 4,
    Constants.RECONNECT_MAX_MS,
  ];
  const attempt = async (): Promise<void> => {
    if (!reconnectEnabled) return;
    try {
      const profile = await loginFlow(state.host, state.port, state.username, state.password);
      if (!reconnectEnabled) return;
      state.profile = { ...(state.profile ?? profile), ...profile };
      reconnectAttempt = 0;
      setConnState('online');
      emit({ kind: 'profile', profile: state.profile });
      toast('success', '已重新连接服务器');
    } catch (e) {
      if (!reconnectEnabled) return;
      reconnectAttempt += 1;
      conn.close(true);
      const delay = delays[Math.min(reconnectAttempt - 1, delays.length - 1)];
      reconnectTimer = setTimeout(() => void attempt(), delay);
    }
  };
  reconnectTimer = setTimeout(() => void attempt(), delays[0]);
}

conn.on('closed', () => {
  if (reconnectEnabled && state.username && state.password) {
    scheduleReconnect();
  } else {
    failActiveTransfers('连接已断开');
    if (conn.state !== 'disconnected') setConnState('disconnected');
  }
});

// ---------------------------------------------------------------------------
// 帧处理（业务状态机）
// ---------------------------------------------------------------------------
let writeTick = 0;

async function handleFrame(f: WireFrame): Promise<void> {
  const me = state.username;
  switch (f.type) {
    case MsgType.OfflineSync: {
      if (f.done) conn.send({ type: MsgType.OfflineSyncAck, done: true });
      return;
    }
    case MsgType.Message: {
      if (!store) return;
      const peer = String(f.from ?? '');
      const to = String(f.to ?? '');
      if (!peer || to !== me) return;
      const ts = Number(f.time ?? Date.now());
      const { message, inserted } = store.addMessage(
        {
          msgId: String(f.msg_id ?? ''),
          peer,
          direction: 'in',
          kind: 'text',
          text: String(f.text ?? ''),
          ts,
          status: 'sent',
          recalled: false,
          offline: !!f.offline,
        },
        peer !== state.activePeer,
      );
      if (inserted) {
        if (peer === state.activePeer) store.clearUnread(peer);
        emit({ kind: 'message', message });
        emit({ kind: 'session-update' });
      }
      return;
    }
    case MsgType.MessageAck: {
      if (!store) return;
      const peer = String(f.to ?? '');
      const ts = Number(f.time ?? 0);
      if (f.recalled) {
        store.markRecalled(peer, ts);
        emit({ kind: 'recall', peer, ts });
        emit({ kind: 'session-update' });
        return;
      }
      const msg = store.updateMessage(peer, ts, 'out', { status: 'sent', offline: !!f.offline });
      if (msg) emit({ kind: 'message-update', messages: [msg] });
      return;
    }
    case MsgType.RecallMessage: {
      if (!store) return;
      const peer = String(f.from ?? '');
      const ts = Number(f.original_timestamp ?? 0);
      store.markRecalled(peer, ts);
      emit({ kind: 'recall', peer, ts });
      emit({ kind: 'session-update' });
      return;
    }
    case MsgType.ContactList: {
      const arr = Array.isArray(f.contacts) ? (f.contacts as Array<Record<string, unknown>>) : [];
      state.contacts = arr.map(contactFromWire);
      emit({ kind: 'contacts', contacts: state.contacts });
      return;
    }
    case MsgType.OnlineStatus: {
      const arr = Array.isArray(f.users) ? (f.users as Array<Record<string, unknown>>) : [];
      state.onlineUsers = arr.map(contactFromWire);
      emit({ kind: 'online', users: state.onlineUsers });
      // 同步更新已缓存联系人的在线状态
      const onlineSet = new Set(state.onlineUsers.map((u) => u.username));
      if (state.contacts.length > 0) {
        state.contacts = state.contacts.map((c) => ({ ...c, online: onlineSet.has(c.username) }));
        emit({ kind: 'contacts', contacts: state.contacts });
      }
      return;
    }
    case MsgType.FriendRequest: {
      const req: FriendRequest = {
        requestId: Number(f.request_id ?? 0),
        from: String(f.from ?? ''),
        nickname: String(f.nickname ?? f.from ?? ''),
        text: String(f.text ?? ''),
        time: Number(f.time ?? Date.now()),
        avatar: dataUrlFromBase64(String(f.avatar_base64 ?? '')),
      };
      if (req.requestId && !state.friendRequests.some((r) => r.requestId === req.requestId)) {
        state.friendRequests = [req, ...state.friendRequests];
        emit({ kind: 'friend-request', request: req });
      }
      return;
    }
    case MsgType.FriendResponse: {
      emit({
        kind: 'friend-response',
        success: !!f.success,
        username: String(f.username ?? ''),
        message: String(f.message ?? ''),
        accepted: !!f.accepted,
        rejected: !!f.rejected,
        sent: !!f.sent,
      });
      return;
    }
    case MsgType.FriendRequestConflict: {
      emit({
        kind: 'friend-conflict',
        target: String(f.target ?? ''),
        direction: f.direction === 'incoming' ? 'incoming' : 'outgoing',
        message: String(f.message ?? ''),
        requestId: f.request_id === undefined ? undefined : Number(f.request_id),
      });
      return;
    }
    case MsgType.ProfileUpdated: {
      const username = String(f.username ?? '');
      const patch: Partial<Profile> = {
        nickname: String(f.nickname ?? ''),
        signature: String(f.signature ?? ''),
        gender: Number(f.gender ?? 0),
        birthday: String(f.birthday ?? ''),
        region: String(f.region ?? ''),
      };
      if (f.avatar_base64) patch.avatar = dataUrlFromBase64(String(f.avatar_base64));
      if (username === me && state.profile) {
        state.profile = { ...state.profile, ...patch };
        emit({ kind: 'profile', profile: state.profile });
      }
      const idx = state.contacts.findIndex((c) => c.username === username);
      if (idx >= 0) {
        state.contacts[idx] = { ...state.contacts[idx], ...patch };
        emit({ kind: 'contacts', contacts: state.contacts });
      }
      emit({ kind: 'user-profile', username, profile: patch });
      return;
    }
    case MsgType.Error:
    case MsgType.ErrorStranger: {
      const text = String(f.text ?? '操作失败');
      toast('error', text);
      // 若存在等待接收方同意的出站文件，标记为失败
      for (const [fileId, of] of [...outgoingFiles]) {
        if (of.peer && text.includes('文件')) {
          outgoingFiles.delete(fileId);
          const updated = store?.updateByFileId(fileId, { file: { status: 'failed', reason: text } });
          if (updated) emit({ kind: 'message-update', messages: [updated] });
        }
      }
      return;
    }
    case MsgType.Kicked: {
      handleKicked(String(f.reason ?? '您已被迫下线'));
      return;
    }
    case MsgType.FileOffer: {
      if (!store) return;
      const peer = String(f.from ?? '');
      if (String(f.to ?? '') !== me || !peer) return;
      const fileId = String(f.file_id ?? '');
      // 与发送方 file_offer.time / 撤回通知 original_timestamp 保持一致，否则文件消息撤回无法命中
      const ts = Number(f.time ?? Date.now());
      const offline = !!(f.is_offline || f.offline);
      const { message, inserted } = store.addMessage(
        {
          peer,
          direction: 'in',
          kind: 'file',
          text: '',
          ts,
          status: 'sent',
          recalled: false,
          offline,
          file: {
            fileId,
            name: String(f.file_name ?? ''),
            size: Number(f.file_size ?? 0),
            status: 'pending',
            progress: 0,
          },
        },
        peer !== state.activePeer,
      );
      if (inserted) {
        if (peer === state.activePeer) store.clearUnread(peer);
        emit({ kind: 'file-offer', message });
        emit({ kind: 'session-update' });
      }
      return;
    }
    case MsgType.FileAccept: {
      const fileId = String(f.file_id ?? '');
      if (outgoingFiles.has(fileId)) {
        void startSendingFile(fileId);
      }
      return;
    }
    case MsgType.FileReject: {
      if (!store) return;
      const fileId = String(f.file_id ?? '');
      const reason = String(f.reason ?? '');
      const of = outgoingFiles.get(fileId);
      if (of) outgoingFiles.delete(fileId);
      const status: FileMeta['status'] = reason === 'file_expired' ? 'expired' : reason === 'md5_mismatch' ? 'failed' : 'rejected';
      const textReason =
        reason === 'file_expired'
          ? '文件已过期'
          : reason === 'md5_mismatch'
            ? 'MD5 校验失败，传输已中止'
            : reason === 'user_rejected'
              ? '对方已拒绝接收'
              : reason;
      const updated = store.updateByFileId(fileId, { file: { status, reason: textReason } });
      if (updated) {
        emit({ kind: 'message-update', messages: [updated] });
        if (status !== 'rejected') toast('error', textReason);
      }
      // 被拒绝后可能需要取消仍在进行的出站发送：由 cancelled 标记控制
      cancelledOutgoing.add(fileId);
      setTimeout(() => cancelledOutgoing.delete(fileId), 60000).unref();
      return;
    }
    case MsgType.FileOfflineCached: {
      const fileId = String(f.file_id ?? '');
      const updated = store?.updateByFileId(fileId, {
        file: { status: 'cached', reason: '已缓存至服务端，对方上线后可接收' },
      });
      if (updated) emit({ kind: 'message-update', messages: [updated] });
      return;
    }
    case MsgType.FileData: {
      const fileId = String(f.file_id ?? '');
      const inc = incomingFiles.get(fileId);
      if (!inc || inc.fd === null) return;
      const chunk = Buffer.from(String(f.data ?? ''), 'base64');
      writeAll(inc.fd, chunk);
      inc.hash.update(chunk);
      inc.received += chunk.length;
      const now = Date.now();
      if (now - inc.lastEmit > 80 || inc.received >= inc.total) {
        inc.lastEmit = now;
        const progress = inc.total > 0 ? Math.min(1, inc.received / inc.total) : 0;
        const updated = store?.updateByFileId(fileId, { file: { status: 'transferring', progress } });
        if (updated) emit({ kind: 'message-update', messages: [updated] });
        emit({
          kind: 'file-progress',
          peer: inc.peer,
          fileId,
          direction: 'in',
          transferred: inc.received,
          total: inc.total,
          status: 'transferring',
        });
      }
      return;
    }
    case MsgType.FileEnd: {
      const fileId = String(f.file_id ?? '');
      const inc = incomingFiles.get(fileId);
      if (!inc) return;
      incomingFiles.delete(fileId);
      const expected = String(f.md5 ?? '');
      try {
        if (inc.fd !== null) closeSync(inc.fd);
      } catch {
        /* ignore */
      }
      inc.fd = null;
      const actual = inc.hash.digest('hex');
      if (actual === expected && inc.received === inc.total) {
        try {
          if (existsSync(inc.finalPath)) unlinkSync(inc.finalPath);
          renameSync(inc.partPath, inc.finalPath);
        } catch {
          /* ignore */
        }
        const updated = store?.updateByFileId(fileId, {
          file: { status: 'done', path: inc.finalPath, progress: 1, reason: undefined },
        });
        if (updated) emit({ kind: 'message-update', messages: [updated] });
        emit({
          kind: 'file-progress',
          peer: inc.peer,
          fileId,
          direction: 'in',
          transferred: inc.received,
          total: inc.total,
          status: 'done',
          message: updated ?? undefined,
        });
      } else {
        try {
          if (existsSync(inc.partPath)) unlinkSync(inc.partPath);
        } catch {
          /* ignore */
        }
        const updated = store?.updateByFileId(fileId, {
          file: { status: 'failed', reason: 'MD5 校验失败，文件可能损坏' },
        });
        if (updated) emit({ kind: 'message-update', messages: [updated] });
        toast('error', '文件校验失败，已丢弃');
      }
      return;
    }
    default:
      return;
  }
}

function writeAll(fd: number, buf: Buffer): void {
  let written = 0;
  while (written < buf.length) written += writeSync(fd, buf, written, buf.length - written);
}

conn.on('frame', (f: WireFrame) => {
  void handleFrame(f).catch((e) => {
    console.error('[main] handleFrame error', e);
  });
});

// ---------------------------------------------------------------------------
// 文件发送 / 接收
// ---------------------------------------------------------------------------
const cancelledOutgoing = new Set<string>();

/** 流式计算文件 MD5：固定 64KB 缓冲区，100MB 文件也不会整文件载入内存 */
async function md5OfFile(filePath: string): Promise<string> {
  const fh = await open(filePath, 'r');
  const hash = createHash('md5');
  const buf = Buffer.allocUnsafe(Constants.FILE_CHUNK_SIZE);
  try {
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  return hash.digest('hex');
}

async function startSendingFile(fileId: string): Promise<void> {
  const of = outgoingFiles.get(fileId);
  if (!of) return;
  outgoingFiles.delete(fileId);
  let fh;
  try {
    fh = await open(of.path, 'r');
  } catch {
    const updated = store?.updateByFileId(fileId, { file: { status: 'failed', reason: '无法读取文件' } });
    if (updated) emit({ kind: 'message-update', messages: [updated] });
    return;
  }
  const chunkSize = Constants.FILE_CHUNK_SIZE;
  const total = Math.max(1, Math.ceil(of.size / chunkSize));
  const buf = Buffer.allocUnsafe(chunkSize);
  let lastEmitProgress = -1;
  let updated = store?.updateByFileId(fileId, { file: { status: 'transferring', progress: 0 } });
  if (updated) emit({ kind: 'message-update', messages: [updated] });

  try {
    for (let seq = 0; seq < total; seq += 1) {
      if (!conn.isOpen || cancelledOutgoing.has(fileId)) return;
      const { bytesRead } = await fh.read(buf, 0, chunkSize, seq * chunkSize);
      if (bytesRead <= 0) {
        updated = store?.updateByFileId(fileId, { file: { status: 'failed', reason: '文件读取不完整，发送中止' } });
        if (updated) emit({ kind: 'message-update', messages: [updated] });
        return;
      }
      const part = bytesRead === chunkSize ? buf : buf.subarray(0, bytesRead);
      const ok = await conn.sendAndDrain({
        type: MsgType.FileData,
        file_id: fileId,
        seq,
        data: part.toString('base64'),
        to: of.peer,
      });
      if (!ok) {
        updated = store?.updateByFileId(fileId, { file: { status: 'failed', reason: '连接中断，发送失败' } });
        if (updated) emit({ kind: 'message-update', messages: [updated] });
        return;
      }
      const progress = (seq + 1) / total;
      if (progress - lastEmitProgress >= 0.03 || seq === total - 1) {
        lastEmitProgress = progress;
        updated = store?.updateByFileId(fileId, { file: { status: 'transferring', progress } });
        if (updated) emit({ kind: 'message-update', messages: [updated] });
        emit({ kind: 'file-progress', peer: of.peer, fileId, direction: 'out', transferred: seq * chunkSize + bytesRead, total: of.size, status: 'transferring' });
      }
    }
    if (!conn.isOpen || cancelledOutgoing.has(fileId)) return;
    conn.send({ type: MsgType.FileEnd, file_id: fileId, md5: of.md5, to: of.peer });
  } finally {
    cancelledOutgoing.delete(fileId);
    await fh.close().catch(() => {});
  }
}

async function sendFileToPeer(peer: string, filePath: string): Promise<Message | null> {
  if (!store) return null;
  if (!existsSync(filePath)) {
    toast('error', '文件不存在');
    return null;
  }
  const st = statSync(filePath);
  const size = st.size;
  const name = basename(filePath);
  const ts = Date.now();
  if (peer === FILE_HELPER) {
    const fileId = randomUUID();
    const { message } = store.addMessage({
      peer,
      direction: 'out',
      kind: 'file',
      text: '',
      ts,
      status: 'sent',
      recalled: false,
      file: { fileId, name, size, path: filePath, status: 'done', progress: 1 },
    });
    emit({ kind: 'message', message });
    emit({ kind: 'session-update' });
    return message;
  }
  if (size <= 0 || size > Constants.MAX_FILE_SIZE) {
    toast('error', '文件不能为空且不能超过 100MB');
    return null;
  }
  if (conn.state !== 'online' || !conn.isOpen) {
    toast('error', '当前未连接服务器，无法发送文件');
    return null;
  }
  const fileId = randomUUID();
  let md5: string;
  try {
    md5 = await md5OfFile(filePath);
  } catch {
    toast('error', '无法读取文件');
    return null;
  }
  const { message } = store.addMessage({
    peer,
    direction: 'out',
    kind: 'file',
    text: '',
    ts,
    status: 'sent',
    recalled: false,
    file: { fileId, name, size, path: filePath, status: 'pending', progress: 0 },
  });
  emit({ kind: 'message', message });
  emit({ kind: 'session-update' });
  outgoingFiles.set(fileId, { fileId, peer, path: filePath, name, size, md5, ts });
  conn.send({
    type: MsgType.FileOffer,
    from: state.username,
    to: peer,
    file_name: name,
    file_size: size,
    file_id: fileId,
    time: ts,
  });
  return message;
}

function acceptFile(fileId: string): boolean {
  if (!store) return false;
  const msg = store.getMessageByFileId(fileId);
  if (!msg || !msg.file) return false;
  if (msg.direction !== 'in') return false;
  if (msg.file.status !== 'pending') return false;
  const finalPath = join(state.accountDir, 'files', `${fileId.slice(0, 8)}_${sanitizeFileName(msg.file.name)}`);
  const partPath = `${finalPath}.part`;
  let fd: number;
  try {
    fd = openSync(partPath, 'w');
  } catch {
    toast('error', '无法创建本地文件');
    return false;
  }
  incomingFiles.set(fileId, {
    fileId,
    peer: msg.peer,
    ts: msg.ts,
    partPath,
    finalPath,
    fd,
    hash: createHash('md5'),
    received: 0,
    total: msg.file.size,
    lastEmit: 0,
  });
  const updated = store.updateByFileId(fileId, { file: { status: 'transferring', progress: 0 } });
  if (updated) emit({ kind: 'message-update', messages: [updated] });
  conn.send({ type: MsgType.FileAccept, from: state.username, to: msg.peer, file_id: fileId });
  return true;
}

function rejectFile(fileId: string): boolean {
  if (!store) return false;
  const msg = store.getMessageByFileId(fileId);
  if (!msg || !msg.file) return false;
  if (msg.direction === 'in') {
    conn.send({ type: MsgType.FileReject, from: state.username, to: msg.peer, file_id: fileId, reason: 'user_rejected' });
    const updated = store.updateByFileId(fileId, { file: { status: 'rejected', reason: '已拒绝接收' } });
    if (updated) emit({ kind: 'message-update', messages: [updated] });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// IPC：认证
// ---------------------------------------------------------------------------
ipcMain.handle('auth:login', async (_e, p: LoginParams): Promise<ActionResult> => {
  reconnectEnabled = false;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try {
    setConnState('connecting');
    const profile = await loginFlow(p.host, Number(p.port), p.username.trim(), p.password);
    afterLoggedIn(p.host, Number(p.port), p.username.trim(), p.password, profile);
    return { ok: true, message: '登录成功', profile };
  } catch (e) {
    conn.close(true);
    setConnState('disconnected');
    return { ok: false, message: (e as Error).message || '登录失败' };
  }
});

ipcMain.handle('auth:register', async (_e, p: RegisterParams): Promise<ActionResult> => {
  reconnectEnabled = false;
  try {
    setConnState('connecting');
    const host = p.host;
    const port = Number(p.port);
    const username = p.username.trim();
    await rawConnect(host, port);
    const ch = await requestChallenge(username, 'register');
    const pwHash = credentialHash(ch.salt, p.password);
    const authResp = computeAuthResponse(pwHash, ch.nonce, 'register', username);
    const ansFirst = credentialHash(ch.sec_salt, p.secAnswer.trim().toLowerCase());
    const ansProof = computeAuthResponse(ansFirst, ch.nonce, 'sec_register', username);
    const waiter = conn.waitFor((f) => f.type === MsgType.AuthResult || f.type === MsgType.Error, 10000);
    conn.send({
      type: MsgType.Register,
      username,
      role: p.role,
      nickname: p.nickname.trim() || username,
      sec_question: p.secQuestion.trim(),
      pw_hash: pwHash,
      auth_response: authResp,
      sec_answer_hash: ansFirst,
      sec_answer_proof: ansProof,
    });
    const res = await waiter;
    if (!res) throw new Error('注册响应超时');
    if (res.type === MsgType.Error) throw new Error(String(res.text ?? '注册失败'));
    if (!res.success) throw new Error(String(res.message ?? '注册失败'));
    const profile = profileFromAuthFrame(res, username);
    afterLoggedIn(host, port, username, p.password, profile);
    return { ok: true, message: '注册成功', profile };
  } catch (e) {
    conn.close(true);
    setConnState('disconnected');
    return { ok: false, message: (e as Error).message || '注册失败' };
  }
});

ipcMain.handle('auth:logout', async (): Promise<void> => {
  if (conn.isOpen) conn.send({ type: 'logout' });
  clearSession();
  conn.close(true);
  setConnState('disconnected');
});

ipcMain.handle('auth:get-sec-question', async (_e, p: { host: string; port: number; username: string }) => {
  try {
    const username = p.username.trim();
    await rawConnect(p.host, Number(p.port));
    const waiter = conn.waitFor((f) => f.type === MsgType.SecQuestionRes || f.type === MsgType.Error, 8000);
    conn.send({ type: MsgType.GetSecQuestion, username });
    const res = await waiter;
    if (!res) return { ok: false, error: '查询超时' };
    if (res.type === MsgType.Error) return { ok: false, error: String(res.text ?? '查询失败') };
    if (!res.success) return { ok: false, error: String(res.error ?? res.message ?? '该用户未设置密保问题') };
    pendingReset = {
      host: p.host,
      port: Number(p.port),
      username,
      nonce: String(res.nonce ?? ''),
      secSalt: String(res.sec_salt ?? ''),
    };
    return { ok: true, question: String(res.question ?? '') };
  } catch (e) {
    return { ok: false, error: (e as Error).message || '无法连接服务器' };
  }
});

ipcMain.handle('auth:reset-password', async (_e, p: { username: string; answer: string; newPassword: string }): Promise<ActionResult> => {
  if (!pendingReset || pendingReset.username !== p.username.trim()) {
    return { ok: false, message: '请先查询密保问题' };
  }
  try {
    const ctx = pendingReset;
    const answerHash = credentialHash(ctx.secSalt, p.answer.trim().toLowerCase());
    const answerProof = computeAuthResponse(answerHash, ctx.nonce, 'sec_reset', ctx.username);
    const newSalt = randomHex(32);
    const newPwHash = credentialHash(newSalt, p.newPassword);
    const newAuthResp = computeAuthResponse(newPwHash, ctx.nonce, 'reset', ctx.username);
    const waiter = conn.waitFor((f) => f.type === MsgType.ResetPasswordRes || f.type === MsgType.Error, 10000);
    conn.send({
      type: MsgType.ResetPassword,
      username: ctx.username,
      answer_hash: answerHash,
      answer_proof: answerProof,
      new_salt: newSalt,
      new_pw_hash: newPwHash,
      new_auth_response: newAuthResp,
    });
    const res = await waiter;
    if (!res) return { ok: false, message: '重置响应超时' };
    if (res.type === MsgType.Error) return { ok: false, message: String(res.text ?? '重置失败') };
    if (!res.success) return { ok: false, message: String(res.message ?? '重置失败') };
    pendingReset = null;
    conn.close(true);
    setConnState('disconnected');
    return { ok: true, message: String(res.message ?? '密码重置成功') };
  } catch (e) {
    return { ok: false, message: (e as Error).message || '重置失败' };
  }
});

ipcMain.handle('auth:change-password', async (_e, p: { oldPassword: string; newPassword: string }): Promise<ActionResult> => {
  if (!state.username || !conn.isOpen) return { ok: false, message: '未登录' };
  try {
    const ch = await requestChallenge(state.username, 'change');
    const oldHash = credentialHash(ch.salt, p.oldPassword);
    const oldResp = computeAuthResponse(oldHash, ch.nonce, 'change', state.username);
    const newSalt = randomHex(32);
    const newHash = credentialHash(newSalt, p.newPassword);
    const newResp = computeAuthResponse(newHash, ch.nonce, 'change_new', state.username);
    const waiter = conn.waitFor((f) => f.type === MsgType.ChangePasswordRes || f.type === MsgType.Error, 10000);
    conn.send({
      type: MsgType.ChangePassword,
      old_auth_response: oldResp,
      new_salt: newSalt,
      new_pw_hash: newHash,
      new_auth_response: newResp,
    });
    const res = await waiter;
    if (!res) return { ok: false, message: '修改响应超时' };
    if (res.type === MsgType.Error) return { ok: false, message: String(res.text ?? '修改失败') };
    if (!res.success) return { ok: false, message: String(res.message ?? '修改失败') };
    // 服务端随后会下发 kicked 并断开；这里先主动清理会话，避免自动重连使用旧密码
    const reason = '密码已修改，请使用新密码重新登录';
    setTimeout(() => handleKicked(reason), 150);
    return { ok: true, message: '密码修改成功，请重新登录' };
  } catch (e) {
    return { ok: false, message: (e as Error).message || '修改失败' };
  }
});

// ---------------------------------------------------------------------------
// IPC：应用状态 / 聊天 / 联系人
// ---------------------------------------------------------------------------
ipcMain.handle('app:get-bootstrap', (): BootstrapState => {
  return {
    connected: conn.state === 'online',
    profile: state.profile,
    contacts: state.contacts,
    onlineUsers: state.onlineUsers,
    friendRequests: state.friendRequests,
    connection: conn.state,
  };
});

ipcMain.handle('app:set-active-peer', (_e, peer: string | null) => {
  state.activePeer = peer;
  if (peer && store) store.clearUnread(peer);
});

ipcMain.handle('chat:send-text', async (_e, to: string, text: string): Promise<Message | null> => {
  if (!store) return null;
  const trimmed = text;
  if (!trimmed.trim()) return null;
  const ts = Date.now();
  if (to === FILE_HELPER) {
    const { message } = store.addMessage({
      peer: to,
      direction: 'out',
      kind: 'text',
      text: trimmed,
      ts,
      status: 'sent',
      recalled: false,
    });
    emit({ kind: 'message', message });
    emit({ kind: 'session-update' });
    return message;
  }
  if (conn.state !== 'online' || !conn.isOpen) {
    toast('error', '当前未连接服务器，消息未发送');
    return null;
  }
  const { message } = store.addMessage({
    peer: to,
    direction: 'out',
    kind: 'text',
    text: trimmed,
    ts,
    status: 'sending',
    recalled: false,
  });
  emit({ kind: 'message', message });
  emit({ kind: 'session-update' });
  conn.send({ type: MsgType.Message, from: state.username, to, text: trimmed, time: ts });
  return message;
});

ipcMain.handle('chat:send-file', async (_e, to: string, filePath: string): Promise<Message | null> => {
  return sendFileToPeer(to, filePath);
});

ipcMain.handle('chat:recall', (_e, to: string, ts: number, msgType: number) => {
  if (!conn.isOpen) return;
  conn.send({
    type: MsgType.RecallMessage,
    from: state.username,
    to,
    original_timestamp: ts,
    msg_type: msgType,
  });
});

ipcMain.handle('chat:list-sessions', () => store?.listSessions() ?? []);
ipcMain.handle('chat:list-messages', (_e, peer: string) => store?.listMessages(peer) ?? []);
ipcMain.handle('chat:clear-unread', (_e, peer: string) => {
  store?.clearUnread(peer);
});
ipcMain.handle('chat:delete-message', (_e, peer: string, ts: number, direction: 'in' | 'out') => {
  store?.deleteMessage(peer, ts, direction);
});

ipcMain.handle('chat:forward', async (_e, to: string, msg: Message): Promise<boolean> => {
  if (msg.kind === 'file' && msg.file) {
    if (msg.file.path && existsSync(msg.file.path)) {
      const sent = await sendFileToPeer(to, msg.file.path);
      return !!sent;
    }
    toast('error', '原文件已不可用，无法转发');
    return false;
  }
  const sent = await new Promise<Message | null>((resolve) => {
    // 复用发送逻辑
    if (!store) return resolve(null);
    if (to === FILE_HELPER) {
      const ts = Date.now();
      const { message } = store.addMessage({ peer: to, direction: 'out', kind: 'text', text: msg.text, ts, status: 'sent', recalled: false });
      emit({ kind: 'message', message });
      emit({ kind: 'session-update' });
      return resolve(message);
    }
    if (conn.state !== 'online' || !conn.isOpen) {
      toast('error', '当前未连接服务器，转发失败');
      return resolve(null);
    }
    const ts = Date.now();
    const { message } = store.addMessage({ peer: to, direction: 'out', kind: 'text', text: msg.text, ts, status: 'sending', recalled: false });
    emit({ kind: 'message', message });
    emit({ kind: 'session-update' });
    conn.send({ type: MsgType.Message, from: state.username, to, text: msg.text, time: ts });
    resolve(message);
  });
  return !!sent;
});

ipcMain.handle('friends:request', (_e, to: string, text: string) => {
  if (!conn.isOpen) return { ok: false, message: '未连接服务器' };
  conn.send({ type: MsgType.FriendRequest, from: state.username, to, text });
  return { ok: true, message: '请求已发送' };
});

ipcMain.handle('friends:respond', async (_e, to: string, requestId: number, action: 'accept' | 'reject') => {
  if (!conn.isOpen) return { ok: false, message: '未连接服务器' };
  conn.send({ type: MsgType.FriendResponse, from: state.username, to, request_id: requestId, action });
  state.friendRequests = state.friendRequests.filter((r) => r.requestId !== requestId);
  emit({ kind: 'friend-response', success: true, username: to, message: action === 'accept' ? '已同意' : '已拒绝', accepted: action === 'accept', rejected: action === 'reject' });
  return { ok: true, message: action === 'accept' ? '已同意' : '已拒绝' };
});

ipcMain.handle('profile:update', async (_e, patch: ProfilePatch): Promise<ActionResult> => {
  if (!state.username || !conn.isOpen) return { ok: false, message: '未连接服务器' };
  const frame: WireFrame = { type: MsgType.UpdateProfile };
  if (patch.nickname !== undefined) frame.nickname = patch.nickname;
  if (patch.signature !== undefined) frame.signature = patch.signature;
  if (patch.gender !== undefined) frame.gender = patch.gender;
  if (patch.birthday !== undefined) frame.birthday = patch.birthday;
  if (patch.region !== undefined) frame.region = patch.region;
  if (patch.avatarDataUrl) {
    const idx = patch.avatarDataUrl.indexOf(',');
    frame.avatar_base64 = idx >= 0 ? patch.avatarDataUrl.slice(idx + 1) : patch.avatarDataUrl;
  }
  const waiter = conn.waitFor(
    (f) => (f.type === MsgType.ProfileUpdated && f.username === state.username) || f.type === MsgType.Error,
    6000,
  );
  conn.send(frame);
  const res = await waiter;
  if (!res) return { ok: false, message: '资料更新超时' };
  if (res.type === MsgType.Error) return { ok: false, message: String(res.text ?? '资料更新失败') };
  return { ok: true, message: '资料已保存', profile: state.profile ?? undefined };
});

ipcMain.handle('profile:choose-avatar', async () => {
  if (!win) return { ok: false, error: '窗口不可用' };
  const picked = await dialog.showOpenDialog(win, {
    title: '选择头像图片',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp'] }],
  });
  if (picked.canceled || picked.filePaths.length === 0) return { ok: false, error: '已取消' };
  const p = picked.filePaths[0];
  try {
    const st = statSync(p);
    if (st.size > Constants.AVATAR_MAX_SIZE) {
      return { ok: false, error: '头像文件不能超过 2MB' };
    }
    const buf = readFileSync(p);
    const b64 = buf.toString('base64');
    return { ok: true, dataUrl: `data:${mimeOf(p)};base64,${b64}`, path: p };
  } catch {
    return { ok: false, error: '头像读取失败' };
  }
});

// ---------------------------------------------------------------------------
// IPC：文件 / 对话框 / 系统
// ---------------------------------------------------------------------------
ipcMain.handle('files:accept', (_e, fileId: string) => acceptFile(fileId));
ipcMain.handle('files:reject', (_e, fileId: string) => rejectFile(fileId));
ipcMain.handle('files:open', async (_e, path: string) => (path && existsSync(path) ? shell.openPath(path) : '文件不存在'));
ipcMain.handle('files:show-in-folder', (_e, path: string) => {
  if (path && existsSync(path)) shell.showItemInFolder(path);
});
ipcMain.handle('files:exists', (_e, path: string) => !!path && existsSync(path));

ipcMain.handle('dialog:choose-files', async () => {
  if (!win) return [];
  const picked = await dialog.showOpenDialog(win, { title: '选择要发送的文件', properties: ['openFile', 'multiSelections'] });
  return picked.canceled ? [] : picked.filePaths;
});

function listImagesIn(paths: string[]): Array<{ path: string; name: string; size: number }> {
  const out: Array<{ path: string; name: string; size: number }> = [];
  for (const p of paths) {
    try {
      const st = statSync(p);
      if (st.isDirectory()) {
        for (const name of readdirSync(p)) {
          const full = join(p, name);
          const s = statSync(full);
          if (s.isFile() && IMAGE_EXTS.has(extname(name).toLowerCase())) {
            out.push({ path: full, name, size: s.size });
          }
        }
      } else if (IMAGE_EXTS.has(extname(p).toLowerCase())) {
        out.push({ path: p, name: basename(p), size: st.size });
      }
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
}

ipcMain.handle('image:choose-images', async () => {
  if (!win) return [];
  const picked = await dialog.showOpenDialog(win, {
    title: '打开图片（CT 序列可多选）',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif'] }],
  });
  return picked.canceled ? [] : listImagesIn(picked.filePaths);
});

ipcMain.handle('image:choose-folder', async () => {
  if (!win) return [];
  const picked = await dialog.showOpenDialog(win, { title: '打开文件夹（整目录 CT 序列）', properties: ['openDirectory'] });
  return picked.canceled ? [] : listImagesIn(picked.filePaths);
});

ipcMain.handle('image:list-folder', (_e, folder: string) => listImagesIn([folder]));

ipcMain.handle('dialog:choose-directory', async () => {
  if (!win) return null;
  const picked = await dialog.showOpenDialog(win, { title: '选择输出目录', properties: ['openDirectory', 'createDirectory'] });
  return picked.canceled ? null : picked.filePaths[0];
});

ipcMain.handle('image:write-file', (_e, path: string, dataUrl: string) => {
  try {
    const idx = dataUrl.indexOf(',');
    const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(b64, 'base64'));
    return { ok: true, path };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
});

ipcMain.handle('image:save-as', async (_e, defaultName: string, dataUrl: string) => {
  if (!win) return { saved: false };
  const picked = await dialog.showSaveDialog(win, { title: '导出图片', defaultPath: defaultName });
  if (picked.canceled || !picked.filePath) return { saved: false };
  try {
    const idx = dataUrl.indexOf(',');
    const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
    writeFileSync(picked.filePath, Buffer.from(b64, 'base64'));
    return { saved: true, path: picked.filePath };
  } catch (e) {
    return { saved: false, error: (e as Error).message };
  }
});

ipcMain.handle('ocr:run', async (_e, imagePath: string): Promise<OcrResult> => {
  return runOcr(APP_PATH, imagePath);
});

ipcMain.handle('window:minimize', () => win?.minimize());
ipcMain.handle('window:toggle-maximize', () => {
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.handle('window:close', () => win?.close());
ipcMain.handle('window:is-maximized', () => !!win?.isMaximized());
ipcMain.handle('window:set-overlay', (_e, theme: 'light' | 'dark') => {
  if (win && process.platform === 'win32') {
    try {
      win.setTitleBarOverlay({
        color: theme === 'dark' ? '#0b1512' : '#f6faf8',
        symbolColor: theme === 'dark' ? '#cfe9e3' : '#1f3d36',
        height: 44,
      });
    } catch {
      /* 非 Windows 或当前版本不支持时忽略 */
    }
  }
});

// ---------------------------------------------------------------------------
// 窗口与协议
// ---------------------------------------------------------------------------
function createWindow(): void {
  const onWindows = process.platform === 'win32';
  win = new BrowserWindow({
    width: 1340,
    height: 880,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#0d211d',
    title: 'MedChat',
    autoHideMenuBar: true,
    ...(onWindows
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { color: '#0b1512', symbolColor: '#cfe9e3', height: 44 },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);

  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => {
    win = null;
  });

  const devUrl = process.env.MEDCHAT_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
  }
}

app.whenReady().then(() => {
  protocol.handle('medimg', (request) => {
    try {
      const url = new URL(request.url);
      const p = url.searchParams.get('p') ?? '';
      if (!p || !existsSync(p)) return new Response('not found', { status: 404 });
      const data = readFileSync(p);
      return new Response(data, { status: 200, headers: { 'content-type': mimeOf(p), 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
    } catch {
      return new Response('error', { status: 500 });
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  reconnectEnabled = false;
  conn.close(true);
  closeStore();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// 供 e2e / 调试引用（不参与业务）
export { encodeFrame, net };
