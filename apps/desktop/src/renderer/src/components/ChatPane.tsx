import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  File as FileIcon,
  FileImage,
  FileText,
  FolderOpen,
  Forward,
  MoreHorizontal,
  Paperclip,
  RotateCcw,
  Send,
  Trash2,
  X,
  AlertCircle,
  SendHorizontal,
  CloudDownload,
} from 'lucide-react';
import { api } from '../api';
import type { Contact, FileMeta, Message, Profile } from '../../../shared/types';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import { formatClock, formatSize, formatTimeSeparator, roleLabel } from '../lib/format';

interface ChatPaneProps {
  peer: string;
  peerInfo: Contact | null;
  me: Profile;
  messages: Message[];
  connState: string;
  onSendText: (text: string) => void;
  onSendFile: (path: string) => void;
  onRecall: (msg: Message) => void;
  onDelete: (msg: Message) => void;
  onForward: (msg: Message, target: string) => void;
  toast: (level: 'success' | 'error' | 'info', text: string) => void;
}

function AvatarOrHelper({ peer, peerInfo, me, size = 38 }: { peer: string; peerInfo: Contact | null; me: Profile; size?: number }) {
  if (peer === '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b') {
    return (
      <span
        className="flex shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500 to-emerald-500 text-white shadow-sm"
        style={{ width: size, height: size, borderRadius: size > 48 ? 18 : 12 }}
      >
        <SendHorizontal size={Math.round(size * 0.5)} />
      </span>
    );
  }
  return <Avatar name={peer} src={peerInfo?.avatar} size={size} role={peerInfo?.role} showOnline={false} />;
}

function BubbleAvatar({ msg, peer, peerInfo, me }: { msg: Message; peer: string; peerInfo: Contact | null; me: Profile }) {
  if (msg.direction === 'in') return <AvatarOrHelper peer={peer} peerInfo={peerInfo} me={me} size={34} />;
  return <Avatar name={me.nickname || me.username} src={me.avatar} size={34} role={me.role} />;
}

const FILE_ICONS = (name: string) => {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif'].includes(ext)) return <FileImage size={20} />;
  if (['txt', 'md', 'pdf', 'doc', 'docx', 'csv', 'json'].includes(ext)) return <FileText size={20} />;
  return <FileIcon size={20} />;
};

function FileCard({
  msg,
  peer,
  onAccept,
  onReject,
  toast,
}: {
  msg: Message;
  peer: string;
  onAccept: (fileId: string) => void;
  onReject: (fileId: string) => void;
  toast: ChatPaneProps['toast'];
}) {
  const f = msg.file as FileMeta;
  const isOut = msg.direction === 'out';
  const [exists, setExists] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const pct = Math.round((f.progress ?? 0) * 100);

  useEffect(() => {
    let alive = true;
    if (f.status === 'done' && f.path) {
      void api.files.exists(f.path).then((ok) => {
        if (alive) setExists(ok);
      });
    }
    return () => {
      alive = false;
    };
  }, [f.status, f.path]);

  async function doAccept(): Promise<void> {
    if (busy) return;
    setBusy(true);
    const ok = await api.files.accept(f.fileId);
    if (!ok) toast('error', '无法开始接收文件');
    setTimeout(() => setBusy(false), 400);
  }

  async function doReject(): Promise<void> {
    await api.files.reject(f.fileId);
  }

  const statusLine = (): string => {
    switch (f.status) {
      case 'pending':
        return isOut ? '等待对方接收…' : '对方发来了文件';
      case 'accepted':
      case 'transferring':
        return `传输中 ${pct}%`;
      case 'done':
        return f.reason ? f.reason : '已完成';
      case 'cached':
        return '对方离线 · 已缓存至服务端';
      case 'rejected':
        return isOut ? (f.reason || '对方已拒绝接收') : '已拒绝接收';
      case 'expired':
        return '文件已过期';
      case 'failed':
        return f.reason || '传输失败';
      default:
        return '';
    }
  };

  const active = f.status === 'transferring' || f.status === 'accepted' || f.status === 'pending';

  return (
    <div className="w-[270px] max-w-full">
      <div className="flex items-center gap-3">
        <span
          className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${
            isOut ? 'bg-white/15 text-white' : 'bg-brandsoft text-brand'
          }`}
        >
          {FILE_ICONS(f.name)}
        </span>
        <div className="min-w-0 flex-1">
          <div className={`truncate text-[13.5px] font-semibold ${isOut ? 'text-white' : 'text-ink'}`} title={f.name}>
            {f.name}
          </div>
          <div className={`mt-0.5 text-[11.5px] ${isOut ? 'text-white/75' : 'text-ink3'}`}>
            {formatSize(f.size)} · {statusLine()}
          </div>
        </div>
      </div>

      {(f.status === 'transferring' || f.status === 'accepted') && (
        <div className="mt-2.5">
          <div className={`h-1.5 w-full overflow-hidden rounded-full ${isOut ? 'bg-white/20' : 'bg-line'}`}>
            <div
              className={`h-full rounded-full transition-[width] duration-150 ${isOut ? 'bg-white' : 'bg-brand'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {!isOut && f.status === 'pending' && (
          <>
            <button
              onClick={() => void doAccept()}
              disabled={busy}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-brand px-2.5 text-[12px] font-semibold text-white transition hover:bg-brand2 disabled:opacity-60"
            >
              <Download size={12} /> 接收
            </button>
            <button
              onClick={() => void doReject()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-line px-2.5 text-[12px] font-medium text-ink2 transition hover:bg-panel2"
            >
              <X size={12} /> 拒绝
            </button>
          </>
        )}
        {!isOut && f.status === 'transferring' && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-ink3">
            <CloudDownload size={12} /> 正在接收…
          </span>
        )}
        {f.status === 'done' && f.path && exists !== false && (
          <>
            <button
              onClick={() => void api.files.open(f.path!)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold transition ${
                isOut ? 'bg-white/20 text-white hover:bg-white/30' : 'bg-brand text-white hover:bg-brand2'
              }`}
            >
              <FolderOpen size={12} /> 打开
            </button>
            <button
              onClick={() => void api.files.showInFolder(f.path!)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium transition ${
                isOut ? 'bg-white/10 text-white/90 hover:bg-white/20' : 'border border-line text-ink2 hover:bg-panel2'
              }`}
            >
              打开文件夹
            </button>
            {isOut && f.reason && <span className="text-[11px] text-white/70">{f.reason}</span>}
          </>
        )}
        {f.status === 'cached' && f.path && (
          <button
            onClick={() => void api.files.showInFolder(f.path!)}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-white/15 px-2.5 text-[12px] font-medium text-white transition hover:bg-white/25"
          >
            <FolderOpen size={12} /> 打开本地文件位置
          </button>
        )}
        {(f.status === 'rejected' || f.status === 'expired' || f.status === 'failed') && (
          <span className={`text-[11.5px] ${isOut ? 'text-white/75' : 'text-ink3'}`}>
            {f.status === 'failed' ? f.reason || '传输失败' : '该文件无法接收'}
          </span>
        )}
      </div>
    </div>
  );
}

interface ContextState {
  x: number;
  y: number;
  msg: Message;
}

export function ChatPane({
  peer,
  peerInfo,
  me,
  messages,
  connState,
  onSendText,
  onSendFile,
  onRecall,
  onDelete,
  onForward,
  toast,
}: ChatPaneProps) {
  const [draft, setDraft] = useState('');
  const [ctx, setCtx] = useState<ContextState | null>(null);
  const [forwardMsg, setForwardMsg] = useState<Message | null>(null);
  const [dragging, setDragging] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const isHelper = peer === '\u6587\u4ef6\u4f20\u9001\u52a9\u624b';

  // 切会话时清空草稿并聚焦
  useEffect(() => {
    setDraft('');
    setCtx(null);
    setTimeout(() => inputRef.current?.focus(), 30);
  }, [peer]);

  // 新消息到达滚动到底部
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, peer]);

  useEffect(() => {
    if (!ctx) return;
    const close = (): void => setCtx(null);
    window.addEventListener('click', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('resize', close);
    };
  }, [ctx]);

  const displayName = isHelper ? '文件传输助手' : peerInfo?.nickname || peer;
  const online = isHelper ? true : dirOnline(peerInfo);

  function dirOnline(c: Contact | null): boolean {
    return !!c?.online;
  }

  function submitText(): void {
    const text = draft.trim();
    if (!text) return;
    if (!isHelper && connState !== 'online') {
      toast('error', '当前未连接服务器，无法发送消息');
      return;
    }
    onSendText(draft);
    setDraft('');
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submitText();
    }
  }

  async function pickFiles(): Promise<void> {
    const files = await api.files.choose();
    for (const p of files.slice(0, 8)) onSendFile(p);
  }

  function onDrop(e: DragEvent): void {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files || []);
    for (const f of files) {
      const p = (f as File & { path?: string }).path;
      if (p) onSendFile(p);
    }
  }

  // 时间分隔：与上一条间隔超过 5 分钟或会话首条
  const items: Array<{ sep?: string; msg?: Message }> = [];
  let prevTs = 0;
  for (const m of messages) {
    if (!prevTs || m.ts - prevTs > 5 * 60 * 1000) {
      items.push({ sep: formatTimeSeparator(m.ts) });
    }
    items.push({ msg: m });
    prevTs = m.ts;
  }

  const canRecall = (m: Message): boolean =>
    m.direction === 'out' && !m.recalled && Date.now() - m.ts < 120000 && connState === 'online';

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-chatbg">
      {/* 会话头部 */}
      <div className="flex h-[64px] shrink-0 items-center justify-between gap-3 border-b border-line bg-panel/80 px-5 backdrop-blur">
        <div className="flex min-w-0 items-center gap-3">
          <AvatarOrHelper peer={peer} peerInfo={peerInfo} me={me} size={38} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[15px] font-bold tracking-tight text-ink">{displayName}</span>
              {!isHelper && peerInfo?.role && (
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-bold ${
                    peerInfo.role === 'doctor' ? 'bg-sky-500/12 text-sky-600 dark:text-sky-300' : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                  }`}
                >
                  {roleLabel(peerInfo.role)}
                </span>
              )}
              {isHelper && <span className="rounded-md bg-teal-500/12 px-1.5 py-0.5 text-[10.5px] font-bold text-brand">本地</span>}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-ink3">
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${online ? 'bg-emerald-500' : 'bg-slate-400'}`} />
              {isHelper ? '文本与文件均保存在本机' : peerInfo?.signature ? peerInfo.signature : online ? '在线' : '离线 · 消息将在对方上线后送达'}
            </div>
          </div>
        </div>
      </div>

      {connState !== 'online' && (
        <div className="flex items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-[12px] font-medium text-amber-700 dark:text-amber-300">
          <span className="anim-pulse inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />
          {connState === 'reconnecting' ? '连接已断开，正在自动重连…' : '未连接服务器'}
        </div>
      )}

      {/* 消息列表 */}
      <div
        ref={listRef}
        className="chat-pattern min-h-0 flex-1 overflow-y-auto px-6 py-5"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center text-center text-ink3">
            <div className="mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-panel text-brand shadow-sm ring-1 ring-line">
              <Send size={22} />
            </div>
            <div className="text-[13.5px] font-medium text-ink2">开始与 {displayName} 的对话</div>
            <div className="mt-1 text-[12px]">消息经挑战-响应加密握手后传输，支持离线缓存</div>
          </div>
        )}

        {items.map((it, idx) => {
          if (it.sep) {
            return (
              <div key={`sep-${idx}`} className="my-3 flex justify-center">
                <span className="rounded-full bg-black/[0.055] px-2.5 py-1 text-[11px] text-ink3 dark:bg-white/[0.06]">{it.sep}</span>
              </div>
            );
          }
          const m = it.msg as Message;
          if (m.recalled) {
            return (
              <div key={m.id} className="my-2.5 flex justify-center">
                <span className="rounded-full bg-black/[0.055] px-3 py-1 text-[11.5px] text-ink3 dark:bg-white/[0.06]">
                  {m.direction === 'out' ? '你撤回了一条消息' : `「${displayName}」撤回了一条消息`}
                </span>
              </div>
            );
          }
          const out = m.direction === 'out';
          return (
            <div key={m.id} className={`group my-2.5 flex items-end gap-2.5 ${out ? 'flex-row-reverse' : 'flex-row'}`}>
              <BubbleAvatar msg={m} peer={peer} peerInfo={peerInfo} me={me} />
              <div className={`relative flex max-w-[70%] flex-col ${out ? 'items-end' : 'items-start'}`}>
                <div
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtx({ x: e.clientX, y: e.clientY, msg: m });
                  }}
                  className={
                    m.kind === 'file'
                      ? `cursor-default rounded-2xl px-3.5 py-3 shadow-sm ring-1 ${
                          out
                            ? 'rounded-br-md bg-gradient-to-br from-own to-own2 text-white ring-white/10'
                            : 'rounded-bl-md bg-bubblein text-ink ring-line'
                        }`
                      : `cursor-default px-4 py-2.5 text-[14px] leading-relaxed break-words whitespace-pre-wrap shadow-sm selectable ${
                          out
                            ? 'rounded-2xl rounded-br-md bg-gradient-to-br from-own to-own2 text-white ring-1 ring-white/10'
                            : 'rounded-2xl rounded-bl-md bg-bubblein text-ink ring-1 ring-line'
                        }`
                  }
                >
                  {m.kind === 'file' && m.file ? (
                    <FileCard
                      msg={m}
                      peer={peer}
                      toast={toast}
                      onAccept={(fid) => {
                        void api.files.accept(fid);
                      }}
                      onReject={(fid) => {
                        void api.files.reject(fid);
                      }}
                    />
                  ) : (
                    m.text
                  )}
                </div>
                <div className={`mt-1 flex items-center gap-1.5 px-1 text-[10.5px] text-ink3 ${out ? 'flex-row-reverse' : ''}`}>
                  <span title={formatClock(m.ts)}>{formatClock(m.ts)}</span>
                  {out && m.status === 'sending' && <Clock size={11} className="text-ink3" />}
                  {out && m.status === 'sent' && !m.offline && <Check size={12} className="text-brand" />}
                  {out && m.offline && (
                    <span className="inline-flex items-center gap-0.5 text-[10.5px] text-amber-600 dark:text-amber-400" title="对方离线，消息已由服务端缓存">
                      <CheckCheck size={12} /> 离线
                    </span>
                  )}
                  {m.kind === 'file' && m.file?.status === 'done' && <CheckCheck size={12} className="text-brand" />}
                </div>

                {/* 悬浮更多按钮 */}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setCtx({ x: r.left - 140, y: r.bottom + 4, msg: m });
                  }}
                  className={`absolute top-0 hidden h-6 w-6 place-items-center rounded-lg bg-panel text-ink3 shadow ring-1 ring-line transition hover:text-ink group-hover:grid ${
                    out ? '-left-8' : '-right-8'
                  }`}
                  title="更多操作"
                >
                  <MoreHorizontal size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {dragging && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 mx-6 mb-24 rounded-2xl border-2 border-dashed border-brand bg-brandsoft/90 px-4 py-6 text-center text-[14px] font-semibold text-brand">
          松开鼠标，发送文件给 {displayName}
        </div>
      )}

      {/* 输入区 */}
      <div className="shrink-0 border-t border-line bg-panel px-4 pt-2.5 pb-3.5">
        <div className="mb-1.5 flex items-center gap-1">
          <button
            onClick={() => void pickFiles()}
            disabled={!isHelper && connState !== 'online'}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-ink2 transition hover:bg-panel2 hover:text-ink disabled:opacity-40"
            title="发送文件（≤100MB，可拖拽文件到窗口）"
          >
            <Paperclip size={15} /> 发送文件
          </button>
          <span className="ml-auto text-[11.5px] text-ink3">
            <kbd className="rounded border border-line bg-panel2 px-1 py-0.5 font-mono text-[10px]">Enter</kbd> 发送 ·{' '}
            <kbd className="rounded border border-line bg-panel2 px-1 py-0.5 font-mono text-[10px]">Shift+Enter</kbd> 换行
          </span>
        </div>
        <div className="flex items-end gap-2.5">
          <textarea
            ref={inputRef}
            rows={Math.min(5, Math.max(1, draft.split('\n').length))}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={isHelper ? '输入内容，保存在本机文件传输助手…' : `发消息给 ${displayName}…`}
            className="max-h-[132px] min-h-[44px] flex-1 resize-none rounded-2xl border border-line bg-panel2 px-4 py-2.5 text-[14px] leading-relaxed text-ink outline-none transition placeholder:text-ink3 focus:border-brand focus:bg-panel focus:ring-3 focus:ring-brand/15"
          />
          <button
            onClick={submitText}
            disabled={!draft.trim()}
            className="grid h-11 w-[76px] shrink-0 place-items-center rounded-2xl bg-gradient-to-r from-teal-600 to-emerald-500 text-white shadow-md shadow-teal-600/20 transition hover:brightness-105 active:scale-95 disabled:cursor-not-allowed disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none dark:disabled:from-slate-700 dark:disabled:to-slate-700"
            title="发送 (Enter)"
          >
            <span className="flex items-center gap-1 text-[13px] font-semibold">
              <Send size={15} /> 发送
            </span>
          </button>
        </div>
      </div>

      {/* 右键菜单 */}
      {ctx && (
        <div
          className="anim-pop fixed z-[70] min-w-[168px] overflow-hidden rounded-xl border border-line bg-elevated py-1.5 shadow-2xl"
          style={{ left: Math.min(ctx.x, window.innerWidth - 190), top: Math.min(ctx.y, window.innerHeight - 200) }}
          onClick={(e) => e.stopPropagation()}
        >
          {ctx.msg.kind === 'text' && (
            <MenuItem
              icon={<Copy size={14} />}
              label="复制文本"
              onClick={() => {
                void navigator.clipboard.writeText(ctx.msg.text);
                toast('success', '已复制到剪贴板');
                setCtx(null);
              }}
            />
          )}
          {ctx.msg.kind === 'file' && ctx.msg.file?.path && ctx.msg.file.status === 'done' && (
            <MenuItem
              icon={<FolderOpen size={14} />}
              label="打开文件"
              onClick={() => {
                void api.files.open(ctx.msg.file!.path!);
                setCtx(null);
              }}
            />
          )}
          <MenuItem
            icon={<Forward size={14} />}
            label="转发"
            onClick={() => {
              setForwardMsg(ctx.msg);
              setCtx(null);
            }}
          />
          {ctx.msg.direction === 'out' && !ctx.msg.recalled && (
            <MenuItem
              icon={<RotateCcw size={14} />}
              label={canRecall(ctx.msg) ? '撤回' : '撤回（超过 2 分钟）'}
              danger={false}
              disabled={!canRecall(ctx.msg)}
              onClick={() => {
                if (!canRecall(ctx.msg)) return;
                onRecall(ctx.msg);
                setCtx(null);
              }}
            />
          )}
          <div className="my-1 h-px bg-line" />
          <MenuItem
            icon={<Trash2 size={14} />}
            label="删除"
            danger
            onClick={() => {
              onDelete(ctx.msg);
              setCtx(null);
            }}
          />
        </div>
      )}

      {/* 转发弹窗 */}
      {forwardMsg && (
        <ForwardModal
          message={forwardMsg}
          onClose={() => setForwardMsg(null)}
          onPick={(target) => {
            onForward(forwardMsg, target);
            setForwardMsg(null);
            toast('success', '已转发');
          }}
        />
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13px] transition ${
        disabled ? 'cursor-not-allowed text-ink3 opacity-60' : danger ? 'text-danger hover:bg-danger/8' : 'text-ink hover:bg-panel2'
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function ForwardModal({ message, onClose, onPick }: { message: Message; onClose: () => void; onPick: (target: string) => void }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    void api.app.getBootstrap().then((b) => setContacts(b.contacts));
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = contacts.filter((c) => !q || c.username.toLowerCase().includes(q) || c.nickname.toLowerCase().includes(q));
    const helper: Contact = { username: '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b', nickname: '文件传输助手', role: '', online: true, signature: '', gender: 0, birthday: '', region: '' };
    return q ? list : [helper, ...list];
  }, [contacts, query]);

  return (
    <Modal
      title="转发消息"
      subtitle={message.kind === 'file' ? `文件：${message.file?.name ?? ''}` : message.text.slice(0, 60)}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button onClick={onClose} className="h-9 rounded-xl border border-line px-4 text-[13px] font-medium text-ink2 transition hover:bg-panel2">
            取消
          </button>
          <button
            disabled={!selected}
            onClick={() => selected && onPick(selected)}
            className="h-9 rounded-xl bg-brand px-5 text-[13px] font-semibold text-white transition hover:bg-brand2 disabled:opacity-40"
          >
            转发
          </button>
        </>
      }
    >
      <input
        className="field mb-3 h-10 text-[13px]"
        placeholder="搜索联系人…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus
      />
      <div className="max-h-[320px] space-y-1 overflow-y-auto">
        {filtered.map((c) => (
          <button
            key={c.username}
            onClick={() => setSelected(c.username)}
            className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${
              selected === c.username ? 'bg-brandsoft ring-1 ring-brand/30' : 'hover:bg-panel2'
            }`}
          >
            {c.username === '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b' ? (
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-teal-500 to-emerald-500 text-white">
                <SendHorizontal size={17} />
              </span>
            ) : (
              <Avatar name={c.username} src={c.avatar} size={36} role={c.role} online={c.online} showOnline />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-medium text-ink">{c.nickname || c.username}</div>
              <div className="truncate text-[11.5px] text-ink3">{c.role ? roleLabel(c.role) : '本地回环'}</div>
            </div>
            {selected === c.username && <Check size={16} className="text-brand" />}
          </button>
        ))}
        {filtered.length === 0 && (
          <div className="flex flex-col items-center py-8 text-ink3">
            <AlertCircle size={20} className="mb-2 opacity-50" />
            <span className="text-[12.5px]">没有匹配的联系人</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
