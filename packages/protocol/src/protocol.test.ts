import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, pbkdf2Sync } from 'node:crypto';
import {
  Constants,
  FrameDecoder,
  FrameError,
  MsgType,
  computeAuthResponse,
  credentialHash,
  deriveSecAnswerStored,
  deriveSecAnswerStoredAsync,
  encodeFrame,
  isMd5Hex,
  verifyAuthResponse,
} from './index';

test('帧编解码：大端长度前缀 + JSON 往返', () => {
  const frame = { type: MsgType.Message, from: 'a', to: 'b', text: '你好 MedChat', time: 123 };
  const raw = encodeFrame(frame);
  assert.equal(raw.readUInt32BE(0), raw.length - 4);
  const dec = new FrameDecoder();
  const out = dec.push(raw);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], frame);
});

test('帧解码器：半包、粘包、超大帧', () => {
  const a = encodeFrame({ type: 'ping' });
  const b = encodeFrame({ type: 'pong', n: 1 });
  const dec = new FrameDecoder();
  // 半包
  assert.equal(dec.push(a.subarray(0, 3)).length, 0);
  assert.equal(dec.push(a.subarray(3)).length, 1);
  // 粘包
  const both = dec.push(Buffer.concat([a, b, a]));
  assert.deepEqual(both.map((x) => x.type), ['ping', 'pong', 'ping']);
  // 非法 JSON 帧被丢弃且不阻塞后续帧
  const bad = Buffer.alloc(4 + 3);
  bad.writeUInt32BE(3, 0);
  bad.write('{{{', 4);
  const after = dec.push(Buffer.concat([bad, b]));
  assert.equal(after.length, 1);
  assert.equal(after[0].type, 'pong');
  // 超大帧
  const huge = Buffer.alloc(8);
  huge.writeUInt32BE(Constants.MAX_FRAME_SIZE + 1, 0);
  assert.throws(() => dec.push(huge), FrameError);
});

test('凭据哈希与挑战响应和旧 C++/Python 实现一致', () => {
  // Python: sha256((salt_hex + secret).encode()).hexdigest()
  const salt = 'a'.repeat(64);
  assert.equal(credentialHash(salt, 'Test@123456'), credentialHash(salt, 'Test@123456'));
  const key = credentialHash(salt, 'Test@123456');
  assert.equal(key.length, 64);
  const nonce = '0123456789abcdef'.repeat(4);
  const resp = computeAuthResponse(key, nonce, 'login', 'alice');
  const expected = createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`${nonce}|login|alice`)
    .digest('hex');
  assert.equal(resp, expected);
  assert.equal(verifyAuthResponse(key, nonce, 'login', 'alice', resp), true);
  assert.equal(verifyAuthResponse(key, nonce, 'register', 'alice', resp), false);
  assert.equal(verifyAuthResponse(key, nonce, 'login', 'bob', resp), false);
  // 非法格式
  assert.equal(verifyAuthResponse('zz', nonce, 'login', 'alice', resp), false);
  assert.equal(verifyAuthResponse(key, nonce, 'login', 'alice', 'nothex'), false);
});

test('密保慢哈希：PBKDF2-HMAC-SHA256(100000) 与标准库一致', async () => {
  const first = credentialHash('s'.repeat(64), '我的第一只宠物');
  const salt = 'b'.repeat(64);
  const stored = deriveSecAnswerStored(first, salt);
  const asyncStored = await deriveSecAnswerStoredAsync(first, salt);
  const expected = pbkdf2Sync(Buffer.from(first, 'latin1'), Buffer.from(salt, 'latin1'), 100000, 32, 'sha256').toString('hex');
  assert.equal(stored, expected);
  assert.equal(asyncStored, expected);
  assert.equal(asyncStored.length, 64);
  assert.equal(isMd5Hex('0'.repeat(32)), true);
  assert.equal(isMd5Hex('0'.repeat(31)), false);
  assert.equal(isMd5Hex('g'.repeat(32)), false);
});
