import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Constants } from '@medchat/protocol';
import { ChatServer } from './server';

test('临时状态定期清理：过期挑战 / 限流 / 未决文件会话与临时文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'medchat-srv-test-'));
  const srv = new ChatServer({ port: 0, dataDir: dir });
  const s = srv as unknown as {
    challenges: Map<number, { createdAt: number }>;
    authFailures: Map<string, { failures: number; lockedUntil: number; lastFailureAt: number }>;
    fileSessions: Map<string, { createdAt: number; state: number; sender: string; receiver: string }>;
    offlineReceives: Map<string, { fd: number | null; tmpPath: string }>;
    cleanupTransientState(): void;
  };
  try {
    // 大于文件会话 TTL（10 分钟），同时满足挑战 TTL（5 分钟）
    const old = Date.now() - 11 * 60 * 1000;
    const staleFailure = Date.now() - Constants.AUTH_LOCKOUT_MS - 1000;
    s.challenges.set(1, { createdAt: old });
    s.challenges.set(2, { createdAt: Date.now() });
    s.authFailures.set('1.2.3.4|a', { failures: 2, lockedUntil: 0, lastFailureAt: staleFailure });
    s.authFailures.set('1.2.3.4|b', { failures: 5, lockedUntil: Date.now() + 60000, lastFailureAt: Date.now() });
    const tmp = join(dir, 'ghost.tmp');
    writeFileSync(tmp, 'pending');
    s.fileSessions.set('fid', { createdAt: old, state: 0, sender: 'a', receiver: 'b' });
    s.offlineReceives.set('fid', { fd: null, tmpPath: tmp });

    s.cleanupTransientState();

    assert.equal(s.challenges.has(1), false);
    assert.equal(s.challenges.has(2), true);
    assert.equal(s.authFailures.has('1.2.3.4|a'), false);
    assert.equal(s.authFailures.has('1.2.3.4|b'), true);
    assert.equal(s.fileSessions.has('fid'), false);
    assert.equal(s.offlineReceives.has('fid'), false);
    assert.equal(existsSync(tmp), false);
  } finally {
    srv.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
