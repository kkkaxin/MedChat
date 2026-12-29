import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  SendHorizontal,
  Loader2,
  LogOut,
  MessageSquare,
  ScanLine,
  Search,
  UserPlus,
  Users,
  UserRound,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { ConnState, Contact, FriendRequest, Profile, SessionSummary } from '../../../shared/types';
import { Avatar } from './Avatar';
import { formatClock } from '../lib/format';

const FILE_HELPER = '文件传输助手';

interface SidebarProps {
  me: Profile;
  connState: ConnState;
  sessions: SessionSummary[];
  contacts: Contact[];
  onlineUsers: Contact[];
  requests: FriendRequest[];
  activePeer: string | null;
  onSelectPeer: (peer: string) => void;
  onOpenProfile: () => void;
  onOpenWorkbench: () => void;
  onLogout: () => void;
  toast: (level: 'success' | 'error' | 'info', text: string) => void;
}

type Tab = 'chats' | 'contacts' | 'requests';

function connLabel(s: ConnState): string {
  switch (s) {
    case 'online':
      return '已连接服务器';
    case 'connecting':
      return '正在连接…';
    case 'reconnecting':
      return '连接断开，重连中…';
    case 'authenticating':
      return '正在认证…';
    default:
      return '未连接服务器';
  }
}

export function Sidebar({
  me,
  connState,
  sessions,
  contacts,
  onlineUsers,
  requests,
  activePeer,
  onSelectPeer,
  onOpenProfile,
  onOpenWorkbench,
  onLogout,
  toast,
}: SidebarProps) {
  const [tab, setTab] = useState<Tab>('chats');
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addText, setAddText] = useState('你好，我想加你为好友');
  const [adding, setAdding] = useState(false);

  const onlineSet = useRef<Set<string>>(new Set());
  onlineSet.current = new Set(onlineUsers.map((u) => u.username));

  const infoOf = useCallback(
    (username: string): Contact | null =>
      contacts.find((c) => c.username === username) ?? onlineUsers.find((u) => u.username === username) ?? null,
    [contacts, onlineUsers],
  );

  const nameOf = useCallback(
    (username: string): string => {
      if (username === FILE_HELPER) return FILE_HELPER;
      const info = infoOf(username);
      return info?.nickname || info?.username || username;
    },
    [infoOf],
  );

  const isOnline = useCallback(
    (username: string): boolean => {
      if (username === FILE_HELPER) return true;
      if (onlineSet.current.has(username)) return true;
      return infoOf(username)?.online ?? false;
    },
    [infoOf],
  );

  const totalUnread = sessions.reduce((n, s) => n + (s.unread || 0), 0);
  const sortedContacts = [...contacts].sort((a, b) => Number(isOnline(b.username)) - Number(isOnline(a.username)) || nameOf(a.username).localeCompare(nameOf(b.username)));

  async function sendFriendRequest(): Promise<void> {
    const to = addName.trim();
    if (!to) return toast('error', '请输入对方用户名');
    if (to === me.username) return toast('error', '不能添加自己为好友');
    setAdding(true);
    const res = await api.friends.request(to, addText.trim());
    setAdding(false);
    if (res.ok) {
      toast('success', res.message || '好友请求已发送');
      setAddName('');
      setAddOpen(false);
    } else {
      toast('error', res.message || '发送失败');
    }
  }

  async function respond(req: FriendRequest, action: 'accept' | 'reject'): Promise<void> {
    const res = await api.friends.respond(req.from, req.requestId, action);
    if (!res.ok) toast('error', res.message || '操作失败');
    else toast('success', action === 'accept' ? `已同意 ${nameOf(req.from)} 的好友申请` : '已拒绝好友申请');
  }

  return (
    <aside className="flex w-[304px] shrink-0 flex-col border-r border-line bg-panel">
      {/* 个人资料 */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-3">
        <button onClick={onOpenProfile} className="group relative" title="编辑个人资料">
          <Avatar name={me.nickname || me.username} src={me.avatar} size={44} role={me.role} showOnline online={connState === 'online'} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-bold text-ink">{me.nickname || me.username}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-ink3">
            <span className="truncate">@{me.username}</span>
            <span className="rounded bg-brandsoft px-1.5 py-px text-[10px] font-semibold text-brand">
              {me.role === 'doctor' ? '医生' : '患者'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onOpenWorkbench}
            title="影像工作台（CT 看片 / OCR / 相册处理）"
            className="grid h-8 w-8 place-items-center rounded-lg text-ink2 transition hover:bg-brandsoft hover:text-brand"
          >
            <ScanLine size={17} />
          </button>
          <button
            onClick={onOpenProfile}
            title="个人资料"
            className="grid h-8 w-8 place-items-center rounded-lg text-ink2 transition hover:bg-panel2 hover:text-ink"
          >
            <UserRound size={17} />
          </button>
          <button
            onClick={onLogout}
            title="退出登录"
            className="grid h-8 w-8 place-items-center rounded-lg text-ink2 transition hover:bg-danger/10 hover:text-danger"
          >
            <LogOut size={16} />
          </button>
        </div>
      </div>

      {/* 搜索框：添加好友 */}
      <div className="px-4 pb-3">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink3" />
            <input
              value={addOpen ? addName : ''}
              onFocus={() => setAddOpen(true)}
              onChange={(e) => setAddName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void sendFriendRequest();
                if (e.key === 'Escape') setAddOpen(false);
              }}
              placeholder="输入用户名添加好友"
              className="field h-9 pl-8 text-[12.5px]"
            />
          </div>
          <button
            onClick={() => (addOpen ? void sendFriendRequest() : setAddOpen(true))}
            disabled={adding}
            title="添加好友"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand text-white transition hover:bg-brand2 disabled:opacity-60"
          >
            {adding ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />}
          </button>
        </div>
        {addOpen && (
          <div className="anim-fade mt-2 rounded-xl border border-line bg-panel2 p-2.5">
            <input
              value={addText}
              onChange={(e) => setAddText(e.target.value)}
              maxLength={80}
              placeholder="验证消息"
              className="field h-8 text-[12px]"
            />
            <div className="mt-2 flex justify-end gap-1.5">
              <button onClick={() => setAddOpen(false)} className="h-7 rounded-lg px-2.5 text-[12px] text-ink2 hover:bg-panel">
                取消
              </button>
              <button onClick={() => void sendFriendRequest()} className="h-7 rounded-lg bg-brand px-3 text-[12px] font-semibold text-white hover:bg-brand2">
                发送请求
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 标签页 */}
      <div className="mx-4 grid grid-cols-3 gap-1 rounded-xl bg-panel2 p-1">
        {(
          [
            { key: 'chats', label: '消息', icon: <MessageSquare size={13} />, badge: totalUnread },
            { key: 'contacts', label: '联系人', icon: <Users size={13} />, badge: 0 },
            { key: 'requests', label: '申请', icon: <UserPlus size={13} />, badge: requests.length },
          ] as Array<{ key: Tab; label: string; icon: ReactNode; badge: number }>
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`relative flex h-8 items-center justify-center gap-1 rounded-lg text-[12px] font-semibold transition ${
              tab === t.key ? 'bg-panel text-brand shadow-sm ring-1 ring-line' : 'text-ink3 hover:text-ink2'
            }`}
          >
            {t.icon}
            {t.label}
            {t.badge > 0 && (
              <span className="ml-0.5 min-w-[16px] rounded-full bg-danger px-1 text-center text-[10px] leading-4 font-bold text-white">
                {t.badge > 99 ? '99+' : t.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* 列表区 */}
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {tab === 'chats' && (
          <>
            {sessions.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-6 pt-14 text-center text-ink3">
                <MessageSquare size={30} strokeWidth={1.5} />
                <p className="text-[12.5px] leading-relaxed">还没有会话。添加好友后，在联系人里发起第一条消息吧。</p>
              </div>
            )}
            {sessions.map((s) => {
              const active = s.peer === activePeer;
              const helper = s.peer === FILE_HELPER;
              const info = infoOf(s.peer);
              return (
                <button
                  key={s.peer}
                  onClick={() => onSelectPeer(s.peer)}
                  className={`anim-fade group mb-0.5 flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition ${
                    active ? 'bg-brandsoft ring-1 ring-brand/25' : 'hover:bg-panel2'
                  }`}
                >
                  {helper ? (
                    <span className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-teal-500 to-emerald-500 text-white shadow-sm">
                      <SendHorizontal size={20} />
                    </span>
                  ) : (
                    <Avatar name={info?.nickname || s.peer} src={info?.avatar} size={42} role={info?.role} showOnline online={isOnline(s.peer)} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className={`truncate text-[13.5px] font-semibold ${active ? 'text-brand' : 'text-ink'}`}>
                        {nameOf(s.peer)}
                      </span>
                      {s.pinned && !helper && <span className="rounded bg-warn/15 px-1 text-[10px] font-medium text-warn">置顶</span>}
                      <span className="ml-auto shrink-0 text-[10.5px] text-ink3">{s.lastTs ? formatClock(s.lastTs) : ''}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2">
                      <span className="truncate text-[12px] text-ink3">{helper ? s.lastText || '本地文件传输，不经过服务器' : s.lastText || '（无消息）'}</span>
                      {s.unread > 0 && (
                        <span className="ml-auto min-w-[18px] shrink-0 rounded-full bg-danger px-1.5 text-center text-[10.5px] leading-[18px] font-bold text-white">
                          {s.unread > 99 ? '99+' : s.unread}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </>
        )}

        {tab === 'contacts' && (
          <>
            <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5 text-[11px] text-ink3">
              <span>好友 {contacts.length} 人</span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> 在线 {contacts.filter((c) => isOnline(c.username)).length}
              </span>
            </div>
            {contacts.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-6 pt-12 text-center text-ink3">
                <Users size={30} strokeWidth={1.5} />
                <p className="text-[12.5px] leading-relaxed">还没有好友。在上方搜索框输入对方用户名发送好友申请。</p>
              </div>
            )}
            {sortedContacts.map((c) => (
              <button
                key={c.username}
                onClick={() => {
                  setTab('chats');
                  onSelectPeer(c.username);
                }}
                className={`mb-0.5 flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition ${
                  activePeer === c.username ? 'bg-brandsoft ring-1 ring-brand/25' : 'hover:bg-panel2'
                }`}
              >
                <Avatar name={c.nickname || c.username} src={c.avatar} size={38} role={c.role} showOnline online={isOnline(c.username)} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-semibold text-ink">{c.nickname || c.username}</span>
                    <span className="rounded bg-panel2 px-1.5 text-[10px] font-medium text-ink3 ring-1 ring-line">
                      {c.role === 'doctor' ? '医生' : '患者'}
                    </span>
                  </div>
                  <div className="truncate text-[11.5px] text-ink3">{c.signature || `@${c.username}`}</div>
                </div>
                <span className={`shrink-0 text-[10.5px] font-medium ${isOnline(c.username) ? 'text-ok' : 'text-ink3'}`}>
                  {isOnline(c.username) ? '在线' : '离线'}
                </span>
              </button>
            ))}
          </>
        )}

        {tab === 'requests' && (
          <>
            {requests.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-6 pt-14 text-center text-ink3">
                <UserPlus size={30} strokeWidth={1.5} />
                <p className="text-[12.5px]">暂无待处理的好友申请</p>
              </div>
            )}
            {requests.map((r) => (
              <div key={`${r.from}-${r.requestId}`} className="anim-fade mb-2 rounded-xl border border-line bg-panel2/60 p-3">
                <div className="flex items-center gap-2.5">
                  <Avatar name={r.nickname || r.from} src={r.avatar} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold text-ink">{r.nickname || r.from}</div>
                    <div className="text-[11px] text-ink3">@{r.from}</div>
                  </div>
                </div>
                <p className="mt-2 rounded-lg bg-panel px-2.5 py-1.5 text-[12px] text-ink2 ring-1 ring-line">{r.text || '请求添加你为好友'}</p>
                <div className="mt-2.5 flex gap-2">
                  <button
                    onClick={() => void respond(r, 'accept')}
                    className="inline-flex h-7.5 flex-1 items-center justify-center gap-1 rounded-lg bg-brand text-[12px] font-semibold text-white transition hover:bg-brand2"
                  >
                    <Check size={13} /> 同意
                  </button>
                  <button
                    onClick={() => void respond(r, 'reject')}
                    className="inline-flex h-7.5 flex-1 items-center justify-center gap-1 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-danger/40 hover:text-danger"
                  >
                    <X size={13} /> 拒绝
                  </button>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {/* 底部状态 */}
      <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-[11.5px] text-ink3">
        {connState === 'online' ? (
          <Wifi size={13} className="text-ok" />
        ) : (
          <WifiOff size={13} className={connState === 'disconnected' ? 'text-danger' : 'text-warn'} />
        )}
        <span>{connLabel(connState)}</span>
        <span className="ml-auto inline-flex items-center gap-1">
          <>MedChat Next v2.0</>
        </span>
      </div>
    </aside>
  );
}
