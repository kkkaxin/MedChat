/** 主进程 / 预加载 / 渲染进程共享的数据结构 */

export type ConnState = 'disconnected' | 'connecting' | 'authenticating' | 'online' | 'reconnecting';

export interface Profile {
  username: string;
  role: string; // doctor | patient
  nickname: string;
  signature: string;
  gender: number; // 0 未知 / 1 男 / 2 女
  birthday: string;
  region: string;
  avatar?: string; // data URL 或 base64
  online?: boolean;
}

export interface Contact extends Profile {
  online: boolean;
}

export interface FriendRequest {
  requestId: number;
  from: string;
  nickname: string;
  text: string;
  time: number;
  avatar?: string;
}

export type FileStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'transferring'
  | 'done'
  | 'failed'
  | 'expired'
  | 'md5_mismatch'
  | 'cached';

export interface FileMeta {
  fileId: string;
  name: string;
  size: number;
  path?: string;
  status: FileStatus;
  progress?: number; // 0..1
  reason?: string;
  direction?: 'in' | 'out';
}

export interface Message {
  id: number;
  msgId?: string;
  peer: string;
  direction: 'in' | 'out';
  kind: 'text' | 'file' | 'system';
  text: string;
  ts: number;
  status: 'sending' | 'sent' | 'failed';
  recalled: boolean;
  offline?: boolean;
  file?: FileMeta;
}

export interface SessionSummary {
  peer: string;
  lastText: string;
  lastTs: number;
  unread: number;
  pinned: boolean;
}

export interface OcrItem {
  box: number[][]; // 4 个点 [x, y]
  text: string;
  score: number;
}

export interface OcrResult {
  ok: boolean;
  text: string;
  items: OcrItem[];
  elapsed_ms?: number;
  error?: string;
}

export interface ImageFile {
  path: string;
  name: string;
  size: number;
}

export type AppEvent =
  | { kind: 'connection'; state: ConnState; detail?: string }
  | { kind: 'message'; message: Message }
  | { kind: 'message-update'; messages: Message[] }
  | { kind: 'recall'; peer: string; ts: number }
  | { kind: 'contacts'; contacts: Contact[] }
  | { kind: 'online'; users: Contact[] }
  | { kind: 'friend-request'; request: FriendRequest }
  | { kind: 'friend-response'; success: boolean; username: string; message: string; accepted?: boolean; rejected?: boolean; sent?: boolean }
  | { kind: 'friend-conflict'; target: string; direction: 'incoming' | 'outgoing'; message: string; requestId?: number }
  | { kind: 'profile'; profile: Profile }
  | { kind: 'user-profile'; username: string; profile: Partial<Profile> }
  | { kind: 'kicked'; reason: string }
  | { kind: 'toast'; level: 'info' | 'success' | 'error'; text: string }
  | { kind: 'file-progress'; peer: string; fileId: string; direction: 'in' | 'out'; transferred: number; total: number; status: FileStatus; message?: Message }
  | { kind: 'file-offer'; message: Message }
  | { kind: 'session-update' };

export interface LoginParams {
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface RegisterParams extends LoginParams {
  role: string;
  nickname: string;
  secQuestion: string;
  secAnswer: string;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  profile?: Profile;
}

export interface BootstrapState {
  connected: boolean;
  profile: Profile | null;
  contacts: Contact[];
  onlineUsers: Contact[];
  friendRequests: FriendRequest[];
  connection: ConnState;
}

export interface ProfilePatch {
  nickname?: string;
  signature?: string;
  gender?: number;
  birthday?: string;
  region?: string;
  avatarDataUrl?: string;
}
