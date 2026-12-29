/**
 * MedChat 协议层（跨端共享）
 * ------------------------------------------------------------
 * - 线协议：4 字节大端长度前缀 + UTF-8 JSON 对象
 * - 认证：auth_prepare → auth_challenge(nonce/salt) → HMAC-SHA256 挑战响应
 * - 本文件同时被 Node 服务端、Electron 主进程与单元测试引用
 */
import { createHash, createHmac, pbkdf2, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';

export const PROTOCOL_VERSION = '3.2';

export const Constants = {
  DEFAULT_PORT: 9527,
  MAX_FRAME_SIZE: 104857600, // 100MB 单帧上限
  MAX_FILE_SIZE: 104857600,
  OFFLINE_FILE_MAX_SIZE: 10485760,
  FILE_CHUNK_SIZE: 65536,
  OFFLINE_FILE_EXPIRE_DAYS: 7,
  AVATAR_MAX_SIZE: 2097152,
  AVATAR_DISPLAY_SIZE: 200,
  RECALL_TIME_LIMIT: 120000,
  AUTH_CHALLENGE_BYTES: 32,
  AUTH_CHALLENGE_TTL: 300000,
  AUTH_MAX_FAILURES: 5,
  AUTH_LOCKOUT_MS: 600000,
  PBKDF2_ITERATIONS: 100000,
  MAX_DELIVERED_INDEX: 10000,
  HEARTBEAT_INTERVAL_MS: 15000,
  HEARTBEAT_TIMEOUT_MS: 90000,
  CLIENT_STALE_MS: 45000,
  RECONNECT_INITIAL_MS: 1000,
  RECONNECT_MAX_MS: 5000,
  DB_FOLDER_NAME: 'medchat_data',
} as const;

/** 消息类型（与旧 Qt 客户端协议完全兼容） */
export const MsgType = {
  Register: 'register',
  Login: 'login',
  Logout: 'logout',
  AuthResult: 'auth_result',
  AuthPrepare: 'auth_prepare',
  AuthChallenge: 'auth_challenge',
  MessageAck: 'message_ack',
  Kicked: 'kicked',

  ContactList: 'contact_list',
  OnlineStatus: 'online_status',

  Message: 'message',
  RecallMessage: 'recall_message',

  FileOffer: 'file_offer',
  FileAccept: 'file_accept',
  FileData: 'file_data',
  FileEnd: 'file_end',
  FileReject: 'file_reject',
  FileOfflineCached: 'file_offline_cached',

  Error: 'error',
  ErrorStranger: 'error_stranger',

  Ping: 'ping',
  Pong: 'pong',

  FriendRequest: 'friend_request',
  FriendResponse: 'friend_response',
  FriendRequestConflict: 'friend_request_conflict',
  SyncFriends: 'sync_friends',

  OfflineSync: 'offline_sync',
  OfflineSyncAck: 'offline_sync_ack',

  UpdateProfile: 'update_profile',
  ProfileUpdated: 'profile_updated',

  GetSecQuestion: 'get_sec_question',
  SecQuestionRes: 'sec_question_res',
  ResetPassword: 'reset_password',
  ResetPasswordRes: 'reset_password_res',
  ChangePassword: 'change_password',
  ChangePasswordRes: 'change_password_res',
} as const;

export type AuthScope = 'login' | 'register' | 'change' | 'reset';

export const Role = { Doctor: 'doctor', Patient: 'patient' } as const;
export type RoleType = (typeof Role)[keyof typeof Role];

/** 特殊联系人：文件传输助手（本地回环，不走服务端） */
export const FILE_HELPER_USERNAME = '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b';

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

export interface WireFrame {
  type: string;
  [key: string]: unknown;
}

export interface ContactInfo {
  username: string;
  nickname: string;
  role: string;
  online: boolean;
  signature: string;
  gender: number;
  birthday: string;
  region: string;
  avatar_base64?: string;
}

export interface AuthResultFrame extends WireFrame {
  type: 'auth_result';
  success: boolean;
  message: string;
  role?: string;
  nickname?: string;
  signature?: string;
  gender?: number;
  birthday?: string;
  region?: string;
  avatar_base64?: string;
}

export interface TextMessageFrame extends WireFrame {
  type: 'message';
  from: string;
  to: string;
  text: string;
  time: number;
  msg_id?: string;
  offline?: boolean;
}

export interface FileOfferFrame extends WireFrame {
  type: 'file_offer';
  from: string;
  to: string;
  file_name: string;
  file_size: number;
  file_id: string;
  is_offline?: boolean;
  offline?: boolean;
  expire_days?: number;
}

export interface FileDataFrame extends WireFrame {
  type: 'file_data';
  file_id: string;
  seq: number;
  data: string; // base64
  from?: string;
  to?: string;
}

export interface FriendRequestFrame extends WireFrame {
  type: 'friend_request';
  from: string;
  text: string;
  time: number;
  request_id: number;
  nickname?: string;
  avatar_base64?: string;
  synced?: boolean;
}

// ---------------------------------------------------------------------------
// 线协议编解码
// ---------------------------------------------------------------------------

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

export function encodeFrame(obj: WireFrame | Record<string, unknown>): Buffer {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const out = Buffer.allocUnsafe(4 + body.length);
  out.writeUInt32BE(body.length, 0);
  body.copy(out, 4);
  return out;
}

/** 增量帧解码器：push() 返回本轮完整解析出的帧（非法 JSON 帧被丢弃，超长帧抛 FrameError） */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);

  constructor(private readonly maxFrame: number = Constants.MAX_FRAME_SIZE) {}

  get pendingBytes(): number {
    return this.buf.length;
  }

  push(chunk: Buffer): WireFrame[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const frames: WireFrame[] = [];
    let offset = 0;
    while (this.buf.length - offset >= 4) {
      const len = this.buf.readUInt32BE(offset);
      if (len > this.maxFrame) {
        this.buf = Buffer.alloc(0);
        throw new FrameError(`frame too large: ${len}`);
      }
      if (this.buf.length - offset < 4 + len) break;
      const body = this.buf.subarray(offset + 4, offset + 4 + len);
      offset += 4 + len;
      try {
        const parsed: unknown = JSON.parse(body.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const frame = parsed as WireFrame;
          if (typeof frame.type === 'string') frames.push(frame);
        }
      } catch {
        // 与旧实现一致：单帧 JSON 非法时丢弃该帧，不影响后续帧
      }
    }
    this.buf = offset === 0 ? this.buf : this.buf.subarray(offset);
    if (offset === this.buf.length) this.buf = Buffer.alloc(0);
    return frames;
  }
}

// ---------------------------------------------------------------------------
// 帧构造器
// ---------------------------------------------------------------------------

export function makeMsg(type: string, extra: Record<string, unknown> = {}): WireFrame {
  return { type, ...extra };
}

export function makeError(text: string): WireFrame {
  return makeMsg(MsgType.Error, { text });
}

export function makeAuthResult(
  success: boolean,
  message: string,
  role?: string,
  extras?: Record<string, unknown>,
): WireFrame {
  const obj = makeMsg(MsgType.AuthResult, { success, message });
  if (role) obj.role = role;
  if (extras) Object.assign(obj, extras);
  return obj;
}

// ---------------------------------------------------------------------------
// 密码学工具（与旧 MedCrypto 完全一致）
// ---------------------------------------------------------------------------

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 第一阶段凭据哈希：SHA256(saltHex + secret) 的十六进制 */
export function credentialHash(saltHex: string, secret: string): string {
  return sha256Hex(Buffer.concat([Buffer.from(saltHex, 'latin1'), Buffer.from(secret, 'utf8')]));
}

export function randomHex(bytes: number = Constants.AUTH_CHALLENGE_BYTES): string {
  return randomBytes(bytes).toString('hex');
}

export function isHexOfLength(value: unknown, len: number): value is string {
  return typeof value === 'string' && value.length === len && /^[0-9a-fA-F]+$/.test(value);
}

export function isMd5Hex(value: unknown): value is string {
  return isHexOfLength(value, 32);
}

/** 挑战响应：HMAC-SHA256(key = hex 解码后的凭据, msg = `${nonce}|${scope}|${username}`) */
export function computeAuthResponse(keyHex: string, nonce: string, scope: string, username: string): string {
  return createHmac('sha256', Buffer.from(keyHex, 'hex'))
    .update(`${nonce}|${scope}|${username}`, 'utf8')
    .digest('hex');
}

export function verifyAuthResponse(
  keyHex: string,
  nonce: string,
  scope: string,
  username: string,
  responseHex: string,
): boolean {
  if (!isHexOfLength(keyHex, 64) || !isHexOfLength(responseHex, 64)) return false;
  const expected = Buffer.from(computeAuthResponse(keyHex, nonce, scope, username), 'hex');
  const actual = Buffer.from(responseHex, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** 密保答案慢哈希：PBKDF2-HMAC-SHA256(password = 首轮哈希 ascii, salt = secSalt ascii, 100000 次) */
export function deriveSecAnswerStored(firstHashHex: string, secSaltHex: string, iterations: number = Constants.PBKDF2_ITERATIONS): string {
  return pbkdf2Sync(
    Buffer.from(firstHashHex, 'latin1'),
    Buffer.from(secSaltHex, 'latin1'),
    iterations,
    32,
    'sha256',
  ).toString('hex');
}

/**
 * 异步版本：同样参数与输出，但通过 libuv 线程池执行，不阻塞服务端事件循环。
 * 服务端注册 / 密保校验 / 密码重置统一使用此函数。
 */
export function deriveSecAnswerStoredAsync(
  firstHashHex: string,
  secSaltHex: string,
  iterations: number = Constants.PBKDF2_ITERATIONS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    pbkdf2(
      Buffer.from(firstHashHex, 'latin1'),
      Buffer.from(secSaltHex, 'latin1'),
      iterations,
      32,
      'sha256',
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey.toString('hex'));
      },
    );
  });
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-fA-F]*$/.test(a) || !/^[0-9a-fA-F]*$/.test(b)) return false;
  if (a.length !== b.length) return false;
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
