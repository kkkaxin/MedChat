import {
  Constants,
  constantTimeEqualHex,
  deriveSecAnswerStoredAsync,
} from '@medchat/protocol';
import type { ServerDB, StoredUser } from './db';
import { log } from './log';

export interface UserInfo {
  uid: number;
  username: string;
  nickname: string;
  role: string;
  avatarBlob: Buffer;
  signature: string;
  gender: number;
  birthday: string;
  region: string;
}

/** 用户管理：注册、凭据校验、资料维护与头像处理 */
export class UserManager {
  constructor(private readonly db: ServerDB) {}

  async registerUser(
    username: string,
    pwHash: string,
    saltHex: string,
    role: string,
    nickname: string,
    secQuestion: string,
    secAnswerFirstHash: string,
    secSaltHex: string,
  ): Promise<boolean> {
    if (!username || !pwHash || !saltHex || !secSaltHex) return false;
    if (this.userExists(username)) return false;

    // P0-04：密保答案首轮哈希再经 PBKDF2-HMAC-SHA256(100000) 慢哈希后落库（异步不阻塞事件循环）
    const secAnswerStored = await deriveSecAnswerStoredAsync(secAnswerFirstHash, secSaltHex, Constants.PBKDF2_ITERATIONS);
    const actualNick = nickname.trim() || username;
    try {
      this.db.db
        .prepare(
          `INSERT INTO users (username, password_hash, salt, nickname, role, sec_question, sec_answer_hash, sec_answer_salt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(username, pwHash, saltHex, actualNick, role, secQuestion, secAnswerStored, secSaltHex);
      log(`[UserManager] 注册用户: ${username} 昵称: ${actualNick} role: ${role}`);
      return true;
    } catch (e) {
      log(`[UserManager] 注册 INSERT 失败: ${(e as Error).message}`);
      return false;
    }
  }

  getPasswordCredential(username: string): { pwHash: string; saltHex: string; role: string } | null {
    const row = this.db.db
      .prepare('SELECT password_hash, salt, role FROM users WHERE username = ?')
      .get(username) as { password_hash: string; salt: string; role: string } | undefined;
    if (!row || !row.password_hash || !row.salt) return null;
    return { pwHash: row.password_hash, saltHex: row.salt, role: row.role };
  }

  updatePasswordCredential(username: string, pwHash: string, saltHex: string): boolean {
    if (!pwHash || !saltHex) return false;
    const r = this.db.db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE username = ?').run(pwHash, saltHex, username);
    return r.changes > 0;
  }

  async verifySecAnswer(username: string, answerFirstHash: string): Promise<boolean> {
    const cred = this.db.getSecCredential(username);
    if (!cred || !answerFirstHash) return false;
    const candidate = await deriveSecAnswerStoredAsync(answerFirstHash, cred.saltHex, Constants.PBKDF2_ITERATIONS);
    return constantTimeEqualHex(candidate, cred.kdfHash);
  }

  userExists(username: string): boolean {
    const row = this.db.db.prepare('SELECT 1 AS x FROM users WHERE username = ? LIMIT 1').get(username);
    return !!row;
  }

  getUidByUsername(username: string): number {
    const row = this.db.db.prepare('SELECT uid FROM users WHERE username = ? LIMIT 1').get(username) as
      | { uid: number }
      | undefined;
    return row ? Number(row.uid) : 0;
  }

  private toInfo(row: StoredUser | undefined): UserInfo | null {
    if (!row) return null;
    return {
      uid: Number(row.uid),
      username: row.username,
      nickname: row.nickname ?? '',
      role: row.role,
      avatarBlob: row.avatarBlob ? Buffer.from(row.avatarBlob) : Buffer.alloc(0),
      signature: row.signature ?? '',
      gender: Number(row.gender ?? 0),
      birthday: row.birthday ?? '',
      region: row.region ?? '',
    };
  }

  private static readonly SELECT_COLS =
    'uid, username, nickname, role, avatar_blob, signature, gender, birthday, region';

  getUserInfo(uid: number): UserInfo | null {
    const row = this.db.db.prepare(`SELECT ${UserManager.SELECT_COLS} FROM users WHERE uid = ?`).get(uid) as
      | StoredUser
      | undefined;
    return this.toInfo(row);
  }

  getUserInfoByName(username: string): UserInfo | null {
    const row = this.db.db.prepare(`SELECT ${UserManager.SELECT_COLS} FROM users WHERE username = ?`).get(username) as
      | StoredUser
      | undefined;
    return this.toInfo(row);
  }

  private exec(field: string, value: string | number, username: string): boolean {
    const r = this.db.db.prepare(`UPDATE users SET ${field} = ? WHERE username = ?`).run(value, username);
    return r.changes > 0;
  }

  updateNickname(username: string, nickname: string): boolean {
    return this.exec('nickname', nickname, username);
  }

  updateSignature(username: string, signature: string): boolean {
    return this.exec('signature', signature, username);
  }

  updateGender(username: string, gender: number): boolean {
    return this.exec('gender', gender, username);
  }

  updateBirthday(username: string, birthday: string): boolean {
    return this.exec('birthday', birthday, username);
  }

  updateRegion(username: string, region: string): boolean {
    return this.exec('region', region, username);
  }

  getAvatar(uid: number): Buffer {
    const row = this.db.db.prepare('SELECT avatar_blob FROM users WHERE uid = ?').get(uid) as
      | { avatar_blob: Buffer | Uint8Array | null }
      | undefined;
    return row && row.avatar_blob ? Buffer.from(row.avatar_blob) : Buffer.alloc(0);
  }

  getSecurityQuestion(username: string): { success: boolean; question?: string; sec_salt?: string; error?: string } {
    return this.db.getSecurityQuestion(username);
  }

  /**
   * 头像预处理：≤2MB 的合法图片 → 自动按 EXIF 转正 → 等比缩放到 200px 内 → PNG 字节。
   * 使用 sharp（libvips）在 CPU 端完成；与旧 QImage 处理结果等价。
   */
  async processAvatar(raw: Buffer): Promise<Buffer | null> {
    if (!raw || raw.length === 0 || raw.length > Constants.AVATAR_MAX_SIZE) return null;
    try {
      // 延迟加载：仅在真正更新头像时初始化 libvips
      const sharpMod = await import('sharp');
      const sharp = sharpMod.default;
      return await sharp(raw)
        .rotate() // 依据 EXIF Orientation 自动转正
        .resize(Constants.AVATAR_DISPLAY_SIZE, Constants.AVATAR_DISPLAY_SIZE, { fit: 'inside' })
        .png()
        .toBuffer();
    } catch (e) {
      log(`[UserManager] 头像处理失败: ${(e as Error).message}`);
      return null;
    }
  }

  async updateAvatar(username: string, rawAvatar: Buffer): Promise<boolean> {
    const processed = await this.processAvatar(rawAvatar);
    if (!processed) return false;
    const r = this.db.db.prepare('UPDATE users SET avatar_blob = ? WHERE username = ?').run(processed, username);
    return r.changes > 0;
  }
}
