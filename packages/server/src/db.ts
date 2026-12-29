import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WireFrame } from '@medchat/protocol';
import { log } from './log';

export interface ServerFileRecord {
  file_id: string;
  file_name: string;
  file_size: number;
  md5: string;
  storage_path: string;
  status: number;
  created_at: number;
  sender_uid: number;
  receiver_uid: number;
}

export interface StoredUser {
  uid: number;
  username: string;
  nickname: string;
  role: string;
  avatarBlob: Buffer | null;
  signature: string;
  gender: number;
  birthday: string;
  region: string;
}

/**
 * 服务端 SQLite 访问层。
 * 表结构与旧版（Qt 5.12 / QSQLITE）完全兼容，可直接接管既有 server.db 文件。
 */
export class ServerDB {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbDir: string) {
    mkdirSync(dbDir, { recursive: true });
    this.dbPath = join(dbDir, 'server.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    log(`[ServerDB] 数据库已打开: ${this.dbPath}`);
    this.createTables();
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }

  private columnNames(table: string): Set<string> {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return new Set(rows.map((r) => r.name));
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        uid              INTEGER PRIMARY KEY AUTOINCREMENT,
        username         TEXT    UNIQUE NOT NULL,
        password_hash    TEXT    NOT NULL,
        salt             TEXT    NOT NULL,
        nickname         TEXT    DEFAULT '',
        role             TEXT    NOT NULL CHECK(role IN ('doctor','patient')),
        avatar_blob      BLOB,
        sec_question     TEXT    DEFAULT '',
        sec_answer_hash  TEXT    DEFAULT '',
        sec_answer_salt  TEXT    DEFAULT '',
        signature        TEXT    DEFAULT '这个人很懒，什么都没写',
        gender           INTEGER DEFAULT 0,
        birthday         TEXT    DEFAULT '',
        region           TEXT    DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS friends (
        uid          INTEGER NOT NULL,
        friend_uid   INTEGER NOT NULL,
        status       INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        PRIMARY KEY (uid, friend_uid),
        FOREIGN KEY (uid)        REFERENCES users(uid),
        FOREIGN KEY (friend_uid) REFERENCES users(uid)
      );
      CREATE TABLE IF NOT EXISTS offline_messages (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_uid    INTEGER NOT NULL,
        receiver_uid  INTEGER NOT NULL,
        payload       TEXT    NOT NULL,
        type          INTEGER NOT NULL DEFAULT 0,
        timestamp     INTEGER NOT NULL,
        status        INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (sender_uid)   REFERENCES users(uid),
        FOREIGN KEY (receiver_uid) REFERENCES users(uid)
      );
      CREATE TABLE IF NOT EXISTS server_files (
        file_id       TEXT PRIMARY KEY,
        file_name     TEXT    NOT NULL,
        file_size     INTEGER NOT NULL,
        md5           TEXT    NOT NULL,
        storage_path  TEXT    NOT NULL,
        status        INTEGER NOT NULL DEFAULT 0,
        created_at    INTEGER NOT NULL,
        sender_uid    INTEGER DEFAULT 0,
        receiver_uid  INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS friend_requests (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        from_uid    INTEGER NOT NULL,
        to_uid      INTEGER NOT NULL,
        message     TEXT    DEFAULT '',
        status      INTEGER NOT NULL DEFAULT 0,
        created_at  INTEGER NOT NULL,
        FOREIGN KEY (from_uid) REFERENCES users(uid),
        FOREIGN KEY (to_uid)   REFERENCES users(uid)
      );
    `);

    // ---- 旧库迁移：按列补齐（与旧 ServerDB::createTables 的 ALTER 兼容策略一致） ----
    const msgCols = this.columnNames('offline_messages');
    if (!msgCols.has('status')) {
      this.db.exec('ALTER TABLE offline_messages ADD COLUMN status INTEGER NOT NULL DEFAULT 0');
      log('[ServerDB] offline_messages 表已添加 status 列');
    }
    const userCols = this.columnNames('users');
    if (!userCols.has('sec_question')) {
      this.db.exec("ALTER TABLE users ADD COLUMN sec_question TEXT DEFAULT ''");
      this.db.exec("ALTER TABLE users ADD COLUMN sec_answer_hash TEXT DEFAULT ''");
      log('[ServerDB] users 表已添加 sec_question 和 sec_answer_hash 列');
    }
    if (!userCols.has('sec_answer_salt')) {
      this.db.exec("ALTER TABLE users ADD COLUMN sec_answer_salt TEXT DEFAULT ''");
      log('[ServerDB] users 表已添加 sec_answer_salt 列');
    }
    if (!userCols.has('signature')) {
      this.db.exec("ALTER TABLE users ADD COLUMN signature TEXT DEFAULT '这个人很懒，什么都没写'");
      this.db.exec('ALTER TABLE users ADD COLUMN gender INTEGER DEFAULT 0');
      this.db.exec("ALTER TABLE users ADD COLUMN birthday TEXT DEFAULT ''");
      this.db.exec("ALTER TABLE users ADD COLUMN region TEXT DEFAULT ''");
      log('[ServerDB] users 表已添加 signature, gender, birthday, region 列');
    }
    const fileCols = this.columnNames('server_files');
    if (!fileCols.has('sender_uid')) {
      this.db.exec('ALTER TABLE server_files ADD COLUMN sender_uid INTEGER DEFAULT 0');
      this.db.exec('ALTER TABLE server_files ADD COLUMN receiver_uid INTEGER DEFAULT 0');
      log('[ServerDB] server_files 表已添加 sender_uid/receiver_uid 列');
    }
    log('[ServerDB] 数据表初始化完成 (users, friends, offline_messages)');
  }

  // ---------------------------------------------------------------------
  // 好友
  // ---------------------------------------------------------------------

  /** 好友关系必须双向一致（A→B 与 B→A 均为 status=1） */
  areFriends(uid1: number, uid2: number): boolean {
    if (uid1 <= 0 || uid2 <= 0 || uid1 === uid2) return false;
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM friends
         WHERE ((uid = ? AND friend_uid = ?) OR (uid = ? AND friend_uid = ?)) AND status = 1`,
      )
      .get(uid1, uid2, uid2, uid1) as { c: number };
    return Number(row.c) === 2;
  }

  addFriendship(uid1: number, uid2: number): boolean {
    if (uid1 <= 0 || uid2 <= 0 || uid1 === uid2) return false;
    const now = Math.floor(Date.now() / 1000);
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO friends (uid, friend_uid, status, created_at) VALUES (?, ?, 1, ?)',
    );
    try {
      stmt.run(uid1, uid2, now);
      stmt.run(uid2, uid1, now);
      log(`[ServerDB] 添加好友关系: uid=${uid1} <-> uid=${uid2}`);
      return true;
    } catch (e) {
      log(`[ServerDB] addFriendship 失败: ${(e as Error).message}`);
      return false;
    }
  }

  getFriendUids(uid: number): number[] {
    const rows = this.db
      .prepare('SELECT friend_uid FROM friends WHERE uid = ? AND status = 1')
      .all(uid) as Array<{ friend_uid: number }>;
    return rows.map((r) => Number(r.friend_uid));
  }

  // ---------------------------------------------------------------------
  // 离线消息
  // ---------------------------------------------------------------------

  saveOfflineMessage(senderUid: number, receiverUid: number, payload: string, type: number, timestamp: number): boolean {
    try {
      this.db
        .prepare('INSERT INTO offline_messages (sender_uid, receiver_uid, payload, type, timestamp) VALUES (?, ?, ?, ?, ?)')
        .run(senderUid, receiverUid, payload, type, timestamp);
      log(`[ServerDB] 离线消息已保存: sender=${senderUid} receiver=${receiverUid} timestamp=${timestamp}`);
      return true;
    } catch (e) {
      log(`[ServerDB] 保存离线消息失败: ${(e as Error).message}`);
      return false;
    }
  }

  /** 查询所有 status<=1 的消息（pending + 已发送待 ACK），按时间升序 */
  getPendingOfflineMessages(receiverUid: number): WireFrame[] {
    const rows = this.db
      .prepare(
        'SELECT id, payload FROM offline_messages WHERE receiver_uid = ? AND status <= 1 ORDER BY timestamp ASC',
      )
      .all(receiverUid) as Array<{ id: number; payload: string }>;
    const messages: WireFrame[] = [];
    for (const row of rows) {
      try {
        const parsed: unknown = JSON.parse(row.payload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) messages.push(parsed as WireFrame);
      } catch {
        log(`[ServerDB] 离线消息 JSON 解析失败: id=${row.id}`);
      }
    }
    log(`[ServerDB] 离线消息查询: receiver=${receiverUid} count=${messages.length}`);
    return messages;
  }

  markOfflineMessagesAsSent(receiverUid: number): boolean {
    const r = this.db
      .prepare('UPDATE offline_messages SET status = 1 WHERE receiver_uid = ? AND status = 0')
      .run(receiverUid);
    log(`[ServerDB] 离线消息标记已发送: receiver=${receiverUid} rows=${r.changes}`);
    return true;
  }

  deleteAckedOfflineMessages(receiverUid: number): boolean {
    try {
      const r = this.db.prepare('DELETE FROM offline_messages WHERE receiver_uid = ? AND status = 1').run(receiverUid);
      log(`[ServerDB] 离线消息ACK删除: receiver=${receiverUid} deleted=${r.changes}`);
      return true;
    } catch (e) {
      log(`[ServerDB] 删除ACK离线消息失败: ${(e as Error).message}`);
      return false;
    }
  }

  /** 撤回离线消息，返回关联的 file_id（文件消息）或空字符串 */
  deleteOfflineMessageByTimestamp(senderUid: number, receiverUid: number, timestamp: number): string {
    const row = this.db
      .prepare('SELECT type, payload FROM offline_messages WHERE sender_uid = ? AND receiver_uid = ? AND timestamp = ?')
      .get(senderUid, receiverUid, timestamp) as { type: number; payload: string } | undefined;
    if (!row) return '';
    let fileId = '';
    if (Number(row.type) === 3) {
      try {
        const obj = JSON.parse(row.payload) as Record<string, unknown>;
        if (typeof obj.file_id === 'string') fileId = obj.file_id;
      } catch {
        /* ignore */
      }
    }
    const r = this.db
      .prepare('DELETE FROM offline_messages WHERE sender_uid = ? AND receiver_uid = ? AND timestamp = ?')
      .run(senderUid, receiverUid, timestamp);
    if (r.changes > 0) {
      log(`[ServerDB] 撤回删除离线消息成功: sender=${senderUid} receiver=${receiverUid} deleted=${r.changes} file_id=${fileId}`);
    } else {
      log(`[ServerDB] 撤回删除离线消息失败(匹配0行): sender=${senderUid}`);
    }
    return fileId;
  }

  // ---------------------------------------------------------------------
  // 好友请求
  // ---------------------------------------------------------------------

  addFriendRequest(fromUid: number, toUid: number, message: string): number {
    if (fromUid <= 0 || toUid <= 0 || fromUid === toUid) return -1;
    const existing = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM friend_requests
         WHERE ((from_uid = ? AND to_uid = ?) OR (from_uid = ? AND to_uid = ?)) AND status = 0`,
      )
      .get(fromUid, toUid, toUid, fromUid) as { c: number };
    if (Number(existing.c) > 0) {
      log(`[ServerDB] 好友请求已存在(待处理): ${fromUid} -> ${toUid}`);
      return -1;
    }
    const now = Math.floor(Date.now() / 1000);
    const r = this.db
      .prepare('INSERT INTO friend_requests (from_uid, to_uid, message, status, created_at) VALUES (?, ?, ?, 0, ?)')
      .run(fromUid, toUid, message, now);
    const id = Number(r.lastInsertRowid);
    log(`[ServerDB] 好友请求已创建: id=${id} from=${fromUid} to=${toUid}`);
    return id;
  }

  /** 双向查找两人之间任意方向的待处理好友请求 */
  getPendingFriendRequestBetween(a: number, b: number): { request_id: number; from_uid: number } | null {
    const row = this.db
      .prepare(
        `SELECT id, from_uid FROM friend_requests
         WHERE ((from_uid = ? AND to_uid = ?) OR (from_uid = ? AND to_uid = ?)) AND status = 0 LIMIT 1`,
      )
      .get(a, b, b, a) as { id: number; from_uid: number } | undefined;
    if (!row) return null;
    return { request_id: Number(row.id), from_uid: Number(row.from_uid) };
  }

  getPendingFriendRequests(toUid: number): Array<{ request_id: number; from_uid: number; message: string; time: number }> {
    const rows = this.db
      .prepare('SELECT id, from_uid, message, created_at FROM friend_requests WHERE to_uid = ? AND status = 0 ORDER BY created_at DESC')
      .all(toUid) as Array<{ id: number; from_uid: number; message: string; created_at: number }>;
    return rows.map((r) => ({
      request_id: Number(r.id),
      from_uid: Number(r.from_uid),
      message: r.message ?? '',
      time: Number(r.created_at),
    }));
  }

  getFriendRequest(requestId: number): { from_uid: number; to_uid: number; status: number } | null {
    const row = this.db.prepare('SELECT from_uid, to_uid, status FROM friend_requests WHERE id = ?').get(requestId) as
      | { from_uid: number; to_uid: number; status: number }
      | undefined;
    if (!row) return null;
    return { from_uid: Number(row.from_uid), to_uid: Number(row.to_uid), status: Number(row.status) };
  }

  acceptFriendRequest(requestId: number): boolean {
    const r = this.db.prepare('UPDATE friend_requests SET status = 1 WHERE id = ? AND status = 0').run(requestId);
    return r.changes > 0;
  }

  rejectFriendRequest(requestId: number): boolean {
    const r = this.db.prepare('UPDATE friend_requests SET status = 2 WHERE id = ? AND status = 0').run(requestId);
    return r.changes > 0;
  }

  // ---------------------------------------------------------------------
  // 密码安全
  // ---------------------------------------------------------------------

  getSecurityQuestion(username: string): { success: boolean; question?: string; sec_salt?: string; error?: string } {
    const row = this.db.prepare('SELECT sec_question, sec_answer_salt FROM users WHERE username = ?').get(username) as
      | { sec_question: string | null; sec_answer_salt: string | null }
      | undefined;
    if (!row) return { success: false, error: '用户不存在' };
    if (!row.sec_question) return { success: false, error: '该用户未设置密保问题' };
    return { success: true, question: row.sec_question, sec_salt: row.sec_answer_salt ?? '' };
  }

  getSecCredential(username: string): { kdfHash: string; saltHex: string } | null {
    const row = this.db.prepare('SELECT sec_answer_hash, sec_answer_salt FROM users WHERE username = ?').get(username) as
      | { sec_answer_hash: string | null; sec_answer_salt: string | null }
      | undefined;
    if (!row || !row.sec_answer_hash || !row.sec_answer_salt) return null;
    return { kdfHash: row.sec_answer_hash, saltHex: row.sec_answer_salt };
  }

  // ---------------------------------------------------------------------
  // server_files
  // ---------------------------------------------------------------------

  insertServerFile(
    fileId: string,
    fileName: string,
    fileSize: number,
    md5: string,
    storagePath: string,
    createdAt: number,
    senderUid = 0,
    receiverUid = 0,
  ): boolean {
    try {
      this.db
        .prepare(
          `INSERT INTO server_files (file_id, file_name, file_size, md5, storage_path, status, created_at, sender_uid, receiver_uid)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(fileId, fileName, fileSize, md5, storagePath, createdAt, senderUid, receiverUid);
      return true;
    } catch (e) {
      log(`[ServerDB] insertServerFile 失败: ${(e as Error).message}`);
      return false;
    }
  }

  updateServerFileStatus(fileId: string, status: number, finalStoragePath: string, md5?: string): boolean {
    try {
      if (md5) {
        this.db
          .prepare('UPDATE server_files SET status = ?, storage_path = ?, md5 = ? WHERE file_id = ?')
          .run(status, finalStoragePath, md5, fileId);
      } else {
        this.db.prepare('UPDATE server_files SET status = ?, storage_path = ? WHERE file_id = ?').run(status, finalStoragePath, fileId);
      }
      return true;
    } catch (e) {
      log(`[ServerDB] updateServerFileStatus 失败: ${(e as Error).message}`);
      return false;
    }
  }

  getServerFile(fileId: string): ServerFileRecord | null {
    const row = this.db
      .prepare(
        'SELECT file_id, file_name, file_size, md5, storage_path, status, created_at, sender_uid, receiver_uid FROM server_files WHERE file_id = ?',
      )
      .get(fileId) as
      | {
          file_id: string;
          file_name: string;
          file_size: number;
          md5: string | null;
          storage_path: string;
          status: number;
          created_at: number;
          sender_uid: number | null;
          receiver_uid: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      file_id: row.file_id,
      file_name: row.file_name,
      file_size: Number(row.file_size),
      md5: row.md5 ?? '',
      storage_path: row.storage_path,
      status: Number(row.status),
      created_at: Number(row.created_at),
      sender_uid: Number(row.sender_uid ?? 0),
      receiver_uid: Number(row.receiver_uid ?? 0),
    };
  }

  deleteServerFile(fileId: string): boolean {
    const r = this.db.prepare('DELETE FROM server_files WHERE file_id = ?').run(fileId);
    return r.changes > 0;
  }

  getExpiredFiles(expireDays: number): Array<{ file_id: string; storage_path: string }> {
    const threshold = Math.floor(Date.now() / 1000) - expireDays * 86400;
    const rows = this.db
      .prepare('SELECT file_id, storage_path FROM server_files WHERE created_at < ?')
      .all(threshold) as Array<{ file_id: string; storage_path: string }>;
    return rows.map((r) => ({ file_id: r.file_id, storage_path: r.storage_path }));
  }

  getAllServerFiles(): Array<{ file_id: string; storage_path: string; status: number; created_at: number }> {
    const rows = this.db.prepare('SELECT file_id, storage_path, status, created_at FROM server_files').all() as Array<{
      file_id: string;
      storage_path: string;
      status: number;
      created_at: number;
    }>;
    return rows.map((r) => ({
      file_id: r.file_id,
      storage_path: r.storage_path,
      status: Number(r.status),
      created_at: Number(r.created_at),
    }));
  }

  /** P1-03：清理指向某离线文件的 type=3 卡片（对账/过期清理共用） */
  deleteOfflineFileCards(fileId: string): void {
    this.db.prepare("DELETE FROM offline_messages WHERE payload LIKE ? AND type = 3").run(`%${fileId}%`);
  }

  /** 撤回离线文本消息时兜底检查原消息是否存在 */
  offlineMessageExists(senderUid: number, receiverUid: number, timestamp: number, type: number): boolean {
    const row = this.db
      .prepare('SELECT 1 AS x FROM offline_messages WHERE sender_uid = ? AND receiver_uid = ? AND timestamp = ? AND type = ? LIMIT 1')
      .get(senderUid, receiverUid, timestamp, type);
    return !!row;
  }
}
