import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import { Constants, FrameDecoder, MsgType, encodeFrame, type WireFrame } from '@medchat/protocol';
import type { ConnState } from '../shared/types';

interface Waiter {
  predicate: (f: WireFrame) => boolean;
  resolve: (f: WireFrame | null) => void;
  timer: NodeJS.Timeout;
}

/**
 * 传输层：TCP 长连接 + 帧编解码 + 心跳保活。
 * 业务层通过 'frame' 事件接收每一帧，或用 waitFor() 等待特定响应帧。
 */
export class Connection extends EventEmitter {
  private socket: Socket | null = null;
  private decoder = new FrameDecoder(Constants.MAX_FRAME_SIZE);
  private waiters: Waiter[] = [];
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastServerActivity = 0;
  private intentionalClose = false;

  state: ConnState = 'disconnected';
  host = '127.0.0.1';
  port: number = Constants.DEFAULT_PORT;

  /** 底层 TCP 是否处于已连接状态 */
  get isOpen(): boolean {
    return !!this.socket && !this.socket.destroyed && this.socket.writable;
  }

  setState(state: ConnState, detail?: string): void {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state, detail);
  }

  connect(host: string, port: number, timeoutMs = 8000): Promise<void> {
    this.close(false);
    this.intentionalClose = false;
    this.host = host;
    this.port = port;
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      this.socket = socket;
      this.decoder = new FrameDecoder(Constants.MAX_FRAME_SIZE);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error('连接超时'));
        }
      }, timeoutMs);

      socket.setNoDelay(true);
      socket.once('connect', () => {
        settled = true;
        clearTimeout(timer);
        this.lastServerActivity = Date.now();
        this.startHeartbeat();
        resolve();
      });
      socket.on('data', (chunk: Buffer) => {
        this.lastServerActivity = Date.now();
        let frames: WireFrame[];
        try {
          frames = this.decoder.push(chunk);
        } catch (e) {
          this.emit('protocol-error', (e as Error).message);
          socket.destroy();
          return;
        }
        for (const frame of frames) {
          this.lastServerActivity = Date.now();
          if (frame.type === MsgType.Ping) {
            this.send({ type: MsgType.Pong });
            continue;
          }
          if (frame.type === MsgType.Pong) continue;
          this.dispatch(frame);
        }
      });
      socket.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        } else {
          this.emit('socket-error', err.message);
        }
      });
      socket.on('close', () => {
        const current = this.socket === socket;
        if (current) this.socket = null;
        this.stopHeartbeat();
        this.rejectAllWaiters();
        if (current && !this.intentionalClose) this.emit('closed');
      });
      socket.connect(port, host);
    });
  }

  private dispatch(frame: WireFrame): void {
    // 先满足等待者（第一个匹配），再广播
    const idx = this.waiters.findIndex((w) => {
      try {
        return w.predicate(frame);
      } catch {
        return false;
      }
    });
    if (idx >= 0) {
      const [w] = this.waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(frame);
    }
    this.emit('frame', frame);
  }

  private rejectAllWaiters(): void {
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
  }

  send(obj: WireFrame): boolean {
    const socket = this.socket;
    if (!socket || socket.destroyed || !socket.writable) return false;
    return socket.write(encodeFrame(obj));
  }

  /** 发送大帧（文件分片），必要时等待 socket drain 背压解除 */
  sendAndDrain(obj: WireFrame, timeoutMs = 30000): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = this.socket;
      if (!socket || socket.destroyed || !socket.writable) {
        resolve(false);
        return;
      }
      const ok = socket.write(encodeFrame(obj));
      if (ok) {
        resolve(true);
        return;
      }
      const onDrain = (): void => {
        clearTimeout(timer);
        socket.off('close', onClose);
        resolve(true);
      };
      const onClose = (): void => {
        clearTimeout(timer);
        socket.off('drain', onDrain);
        resolve(false);
      };
      const timer = setTimeout(() => {
        socket.off('drain', onDrain);
        socket.off('close', onClose);
        resolve(false);
      }, timeoutMs);
      socket.once('drain', onDrain);
      socket.once('close', onClose);
    });
  }

  waitFor(predicate: (f: WireFrame) => boolean, timeoutMs: number): Promise<WireFrame | null> {
    return new Promise((resolve) => {
      const waiter: Waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          resolve(null);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** 主动关闭底层连接（不触发 'closed' 意外断开事件） */
  close(silent = true): void {
    this.intentionalClose = true;
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.removeAllListeners('data');
      socket.destroy();
    }
    // 连接关闭后任何 waitFor() 都不可能再被满足；必须无条件结束等待者，
    // 否则 logout / kicked 等 silent 关闭会让 pending Promise 挂到超时。
    this.rejectAllWaiters();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.socket) return;
      if (Date.now() - this.lastServerActivity > Constants.CLIENT_STALE_MS) {
        this.emit('stale');
        this.socket.destroy();
        return;
      }
      this.send({ type: MsgType.Ping });
    }, Constants.HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
