import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FileMeta, FileStatus, Message, SessionSummary } from '../shared/types';

type NewMessage = Omit<Message, 'id'>;

interface Row {
  id: number;
  msg_id: string | null;
  peer: string;
  direction: 'in' | 'out';
  kind: 'text' | 'file' | 'system';
  text: string;
  ts: number;
  status: 'sending' | 'sent' | 'failed';
  recalled: number;
  offline: number;
  file_id: string | null;
  file_name: string | null;
  file_size: number | null;
  file_path: string | null;
  file_status: string | null;
  file_progress: number | null;
  file_reason: string | null;
}

function rowToMessage(r: Row): Message {
  const m: Message = {
    id: Number(r.id),
    msgId: r.msg_id ?? undefined,
    peer: r.peer,
    direction: r.direction,
    kind: r.kind,
    text: r.text ?? '',
    ts: Number(r.ts),
    status: r.status,
    recalled: Number(r.recalled) === 1,
    offline: Number(r.offline) === 1 ? true : undefined,
  };
  if (r.file_id) {
    m.file = {
      fileId: r.file_id,
      name: r.file_name ?? '',
      size: Number(r.file_size ?? 0),
      path: r.file_path ?? undefined,
      status: (r.file_status ?? 'pending') as FileStatus,
      progress: r.file_progress === null ? undefined : Number(r.file_progress),
      reason: r.file_reason ?? undefined,
    };
  }
  return m;
}

/** 客户端本地持久化：每账号独立 SQLite 库（聊天记录 / 会话 / 键值） */
export class LocalStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        msg_id TEXT,
        peer TEXT NOT NULL,
        direction TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'text',
        text TEXT DEFAULT '',
        ts INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'sent',
        recalled INTEGER NOT NULL DEFAULT 0,
        offline INTEGER NOT NULL DEFAULT 0,
        file_id TEXT,
        file_name TEXT,
        file_size INTEGER,
        file_path TEXT,
        file_status TEXT,
        file_progress REAL,
        file_reason TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_dedupe ON messages(peer, ts, direction, kind);
      CREATE INDEX IF NOT EXISTS idx_messages_peer ON messages(peer, ts);
      CREATE TABLE IF NOT EXISTS sessions (
        peer TEXT PRIMARY KEY,
        last_text TEXT DEFAULT '',
        last_ts INTEGER DEFAULT 0,
        unread INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
    `);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  // ---- KV ----
  getKV(key: string): string | null {
    const row = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(key) as { v: string } | undefined;
    return row ? row.v : null;
  }

  setKV(key: string, value: string): void {
    this.db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, value);
  }

  // ---- messages ----

  private preview(m: Pick<Message, 'kind' | 'text' | 'file'>): string {
    if (m.kind === 'file' && m.file) return `[文件] ${m.file.name}`;
    return m.text.length > 40 ? `${m.text.slice(0, 40)}…` : m.text;
  }

  /** 插入消息（幂等：同 peer/ts/direction/kind 已存在则忽略） */
  addMessage(m: NewMessage, unread = false): { message: Message; inserted: boolean } {
    const r = this.db
      .prepare(
        `INSERT OR IGNORE INTO messages
          (msg_id, peer, direction, kind, text, ts, status, recalled, offline,
           file_id, file_name, file_size, file_path, file_status, file_progress, file_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        m.msgId ?? null,
        m.peer,
        m.direction,
        m.kind,
        m.text ?? '',
        m.ts,
        m.status ?? 'sent',
        m.recalled ? 1 : 0,
        m.offline ? 1 : 0,
        m.file?.fileId ?? null,
        m.file?.name ?? null,
        m.file?.size ?? null,
        m.file?.path ?? null,
        m.file?.status ?? null,
        m.file?.progress ?? null,
        m.file?.reason ?? null,
      );
    const inserted = Number(r.changes) > 0;
    const row = this.db
      .prepare(
        `SELECT * FROM messages WHERE peer = ? AND ts = ? AND direction = ? AND kind = ? LIMIT 1`,
      )
      .get(m.peer, m.ts, m.direction, m.kind) as Row | undefined;
    const message = row ? rowToMessage(row) : ({ ...m, id: Number(r.lastInsertRowid) } as Message);
    if (inserted) {
      const existing = this.db.prepare('SELECT peer, pinned, unread FROM sessions WHERE peer = ?').get(m.peer) as
        | { peer: string; pinned: number; unread: number }
        | undefined;
      const lastText = message.recalled ? '消息已撤回' : this.preview(message);
      if (!existing) {
        this.db
          .prepare('INSERT INTO sessions (peer, last_text, last_ts, unread, pinned) VALUES (?, ?, ?, ?, ?)')
          .run(m.peer, lastText, m.ts, unread ? 1 : 0, m.peer === '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b' ? 1 : 0);
      } else {
        this.db
          .prepare('UPDATE sessions SET last_text = ?, last_ts = ?, unread = unread + ? WHERE peer = ?')
          .run(lastText, m.ts, unread ? 1 : 0, m.peer);
      }
    }
    return { message, inserted };
  }

  updateMessage(peer: string, ts: number, direction: 'in' | 'out', patch: Partial<Message>): Message | null {
    const existing = this.db
      .prepare('SELECT * FROM messages WHERE peer = ? AND ts = ? AND direction = ? ORDER BY id DESC LIMIT 1')
      .get(peer, ts, direction) as Row | undefined;
    if (!existing) return null;
    const cur = rowToMessage(existing);
    const next: Message = { ...cur, ...patch };
    if (patch.file) next.file = { ...(cur.file ?? { fileId: '', name: '', size: 0, status: 'pending' }), ...patch.file };
    this.db
      .prepare(
        `UPDATE messages SET msg_id = ?, status = ?, recalled = ?, offline = ?, file_path = ?, file_status = ?,
           file_progress = ?, file_reason = ? WHERE id = ?`,
      )
      .run(
        next.msgId ?? null,
        next.status,
        next.recalled ? 1 : 0,
        next.offline ? 1 : 0,
        next.file?.path ?? null,
        next.file?.status ?? null,
        next.file?.progress ?? null,
        next.file?.reason ?? null,
        cur.id,
      );
    if (patch.recalled) {
      this.db.prepare('UPDATE sessions SET last_text = ? WHERE peer = ? AND last_ts = ?').run('消息已撤回', peer, ts);
    }
    return { ...next, id: cur.id };
  }

  getMessageByFileId(fileId: string): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE file_id = ? ORDER BY id DESC LIMIT 1').get(fileId) as
      | Row
      | undefined;
    return row ? rowToMessage(row) : null;
  }

  updateByFileId(fileId: string, patch: { file?: Partial<FileMeta> }): Message | null {
    const cur = this.getMessageByFileId(fileId);
    if (!cur || !cur.file) return null;
    const nextFile = { ...cur.file, ...patch.file };
    this.db
      .prepare('UPDATE messages SET file_path = ?, file_status = ?, file_progress = ?, file_reason = ? WHERE id = ?')
      .run(nextFile.path ?? null, nextFile.status, nextFile.progress ?? null, nextFile.reason ?? null, cur.id);
    return { ...cur, file: nextFile };
  }

  /** 撤回：把会话内指定时间的消息标记为已撤回（双向） */
  markRecalled(peer: string, ts: number): Message[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE peer = ? AND ts = ? AND recalled = 0')
      .all(peer, ts) as unknown as Row[];
    this.db.prepare('UPDATE messages SET recalled = 1 WHERE peer = ? AND ts = ?').run(peer, ts);
    this.db.prepare('UPDATE sessions SET last_text = ? WHERE peer = ? AND last_ts = ?').run('消息已撤回', peer, ts);
    return rows.map(rowToMessage);
  }

  listMessages(peer: string, limit = 500): Message[] {
    const rows = this.db
      .prepare('SELECT * FROM (SELECT * FROM messages WHERE peer = ? ORDER BY ts DESC, id DESC LIMIT ?) ORDER BY ts ASC, id ASC')
      .all(peer, limit) as unknown as Row[];
    return rows.map(rowToMessage);
  }

  listSessions(): SessionSummary[] {
    const rows = this.db.prepare('SELECT peer, last_text, last_ts, unread, pinned FROM sessions ORDER BY pinned DESC, last_ts DESC').all() as unknown as Array<{
      peer: string;
      last_text: string;
      last_ts: number;
      unread: number;
      pinned: number;
    }>;
    return rows.map((r) => ({
      peer: r.peer,
      lastText: r.last_text ?? '',
      lastTs: Number(r.last_ts),
      unread: Number(r.unread),
      pinned: Number(r.pinned) === 1,
    }));
  }

  clearUnread(peer: string): void {
    this.db.prepare('UPDATE sessions SET unread = 0 WHERE peer = ?').run(peer);
  }

  deleteMessage(peer: string, ts: number, direction: 'in' | 'out'): void {
    this.db.prepare('DELETE FROM messages WHERE peer = ? AND ts = ? AND direction = ?').run(peer, ts, direction);
  }
}
