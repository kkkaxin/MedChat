import { useCallback, useEffect, useRef, useState } from 'react';
import { Moon, ScanLine, Sun } from 'lucide-react';
import { api } from './api';
import type {
  ActionResult,
  ConnState,
  Contact,
  FriendRequest,
  Message,
  Profile,
  SessionSummary,
} from '../../shared/types';
import type { ToastItem } from './components/Toasts';
import { Toasts } from './components/Toasts';
import { TitleBar } from './components/TitleBar';
import { LoginPage, RegisterPage, ForgotPage } from './components/AuthPages';
import { Sidebar } from './components/Sidebar';
import { ChatPane } from './components/ChatPane';
import { ProfileModal } from './components/ProfileModal';
import { ImageWorkbench } from './components/ImageWorkbench';
import { SendHorizontal } from 'lucide-react';

type AuthView = 'login' | 'register' | 'forgot';
type ToastLevel = 'success' | 'error' | 'info';

let toastSeq = 0;

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('medchat.theme');
    return saved === 'dark' || saved === 'light' ? saved : 'light';
  });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [authView, setAuthView] = useState<AuthView>('login');
  const [forgotUser, setForgotUser] = useState('');

  const [profile, setProfile] = useState<Profile | null>(null);
  const [connState, setConnState] = useState<ConnState>('disconnected');
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<Contact[]>([]);
  const [requests, setRequests] = useState<FriendRequest[]>([]);
  const [activePeer, setActivePeer] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const activePeerRef = useRef<string | null>(null);
  const profileRef = useRef<Profile | null>(null);
  activePeerRef.current = activePeer;
  profileRef.current = profile;

  const pushToast = useCallback((level: ToastLevel, text: string) => {
    const id = ++toastSeq;
    setToasts((prev) => [...prev.slice(-3), { id, level, text }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3600);
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.chat.listSessions());
    } catch {
      /* 忽略 */
    }
  }, []);

  const loadMessages = useCallback(async (peer: string | null) => {
    if (!peer) {
      setMessages([]);
      return;
    }
    try {
      setMessages(await api.chat.listMessages(peer));
    } catch {
      /* 忽略 */
    }
  }, []);

  const refreshBootstrap = useCallback(async () => {
    const b = await api.app.getBootstrap();
    if (b.profile) setProfile(b.profile);
    setContacts(b.contacts);
    setOnlineUsers(b.onlineUsers);
    setRequests(b.friendRequests);
    setConnState(b.connection);
  }, []);

  // 主题切换
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('medchat.theme', theme);
    void api.window.setOverlay(theme);
  }, [theme]);

  // 订阅主进程事件
  useEffect(() => {
    const off = api.app.onEvent((ev) => {
      switch (ev.kind) {
        case 'connection':
          setConnState(ev.state);
          if (ev.state === 'online' && ev.detail) pushToast('success', ev.detail);
          break;
        case 'message':
          void refreshSessions();
          if (ev.message.peer === activePeerRef.current) void loadMessages(ev.message.peer);
          break;
        case 'message-update':
          void refreshSessions();
          if (ev.messages.some((m) => m.peer === activePeerRef.current)) void loadMessages(activePeerRef.current);
          break;
        case 'recall':
          void refreshSessions();
          if (ev.peer === activePeerRef.current) void loadMessages(ev.peer);
          break;
        case 'session-update':
          void refreshSessions();
          break;
        case 'file-offer':
          void refreshSessions();
          if (ev.message.peer === activePeerRef.current) void loadMessages(ev.message.peer);
          break;
        case 'contacts':
          setContacts(ev.contacts);
          break;
        case 'online':
          setOnlineUsers(ev.users);
          break;
        case 'friend-request':
          setRequests((prev) =>
            prev.some((r) => r.from === ev.request.from && r.requestId === ev.request.requestId) ? prev : [...prev, ev.request],
          );
          pushToast('info', `${ev.request.nickname || ev.request.from} 请求添加你为好友`);
          break;
        case 'friend-response':
          pushToast(ev.success ? 'success' : 'info', ev.message);
          void refreshBootstrap();
          break;
        case 'friend-conflict':
          pushToast('info', ev.message);
          break;
        case 'profile':
          setProfile(ev.profile);
          break;
        case 'user-profile': {
          const patch = ev.profile;
          const merge = <T extends { username: string }>(list: T[]): T[] =>
            list.map((u) => (u.username === ev.username ? { ...u, ...patch } : u));
          setContacts((prev) => merge(prev));
          setOnlineUsers((prev) => merge(prev));
          break;
        }
        case 'kicked':
          pushToast('error', ev.reason || '账号已在其他设备登录');
          resetToLogin();
          break;
        case 'toast':
          pushToast(ev.level, ev.text);
          break;
        default:
          break;
      }
    });

    void (async () => {
      try {
        const b = await api.app.getBootstrap();
        if (b.profile) {
          setProfile(b.profile);
          setContacts(b.contacts);
          setOnlineUsers(b.onlineUsers);
          setRequests(b.friendRequests);
          setConnState(b.connection);
          void refreshSessions();
        }
      } catch {
        /* 忽略 */
      }
    })();

    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function resetToLogin(): void {
    setProfile(null);
    setActivePeer(null);
    activePeerRef.current = null;
    setMessages([]);
    setSessions([]);
    setContacts([]);
    setOnlineUsers([]);
    setRequests([]);
    setWorkbenchOpen(false);
    setProfileOpen(false);
    setAuthView('login');
  }

  function selectPeer(peer: string): void {
    setActivePeer(peer);
    activePeerRef.current = peer;
    setWorkbenchOpen(false);
    void api.app.setActivePeer(peer);
    void api.chat.clearUnread(peer).then(refreshSessions);
    void loadMessages(peer);
  }

  async function handleLogout(): Promise<void> {
    try {
      await api.auth.logout();
    } catch {
      /* 忽略 */
    }
    resetToLogin();
  }

  async function handleSendText(text: string): Promise<void> {
    const peer = activePeerRef.current;
    if (!peer) return;
    const msg = await api.chat.sendText(peer, text);
    if (!msg) {
      pushToast('error', '消息发送失败');
      return;
    }
    await loadMessages(peer);
    await refreshSessions();
  }

  async function handleSendFile(path: string): Promise<void> {
    const peer = activePeerRef.current;
    if (!peer) return;
    const msg = await api.chat.sendFile(peer, path);
    if (!msg) pushToast('error', '文件发送失败');
    await loadMessages(peer);
    await refreshSessions();
  }

  async function handleRecall(msg: Message): Promise<void> {
    const peer = activePeerRef.current;
    if (!peer) return;
    await api.chat.recall(peer, msg.ts, msg.kind === 'file' ? 1 : 0);
    await loadMessages(peer);
    await refreshSessions();
  }

  async function handleDelete(msg: Message): Promise<void> {
    const peer = activePeerRef.current;
    if (!peer) return;
    await api.chat.deleteMessage(peer, msg.ts, msg.direction);
    await loadMessages(peer);
    await refreshSessions();
  }

  async function handleForward(msg: Message, target: string): Promise<void> {
    const ok = await api.chat.forward(target, msg);
    if (ok) {
      pushToast('success', `已转发给 ${target === '文件传输助手' ? '文件传输助手' : target}`);
      await refreshSessions();
      if (activePeerRef.current === target) await loadMessages(target);
    } else {
      pushToast('error', '转发失败');
    }
  }

  function onLoggedIn(p: Profile): void {
    setProfile(p);
    setAuthView('login');
    void refreshBootstrap();
    void refreshSessions();
  }

  const peerInfo: Contact | null = activePeer
    ? contacts.find((c) => c.username === activePeer) ?? onlineUsers.find((u) => u.username === activePeer) ?? null
    : null;

  const title = !profile
    ? '安全医疗即时通讯'
    : workbenchOpen
      ? '影像工作台 · CT 看片 / OCR / 相册处理'
      : activePeer
        ? `与 ${peerInfo?.nickname || activePeer} 的对话`
        : '消息';

  const titleRight = profile ? (
    <>
      <button
        onClick={() => setWorkbenchOpen((v) => !v)}
        title={workbenchOpen ? '返回聊天' : '影像工作台'}
        className={`grid h-7 w-7 place-items-center rounded-lg transition ${
          workbenchOpen ? 'bg-white/20 text-white' : 'text-white/80 hover:bg-white/15 hover:text-white'
        }`}
      >
        <ScanLine size={15} />
      </button>
      <button
        onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
        className="grid h-7 w-7 place-items-center rounded-lg text-white/80 transition hover:bg-white/15 hover:text-white"
      >
        {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
      </button>
    </>
  ) : null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-app text-ink select-none">
      <TitleBar label={title} right={titleRight} />

      {!profile ? (
        <div className="min-h-0 flex-1">
          {authView === 'login' && (
            <LoginPage
              onLoggedIn={onLoggedIn}
              onToast={pushToast}
              onGoRegister={() => setAuthView('register')}
              onGoForgot={(u) => {
                setForgotUser(u);
                setAuthView('forgot');
              }}
            />
          )}
          {authView === 'register' && (
            <RegisterPage onLoggedIn={onLoggedIn} onToast={pushToast} onBack={() => setAuthView('login')} />
          )}
          {authView === 'forgot' && (
            <ForgotPage onToast={pushToast} initialUsername={forgotUser} onBack={() => setAuthView('login')} />
          )}
        </div>
      ) : workbenchOpen ? (
        <ImageWorkbench onBack={() => setWorkbenchOpen(false)} toast={pushToast} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <Sidebar
            me={profile}
            connState={connState}
            sessions={sessions}
            contacts={contacts}
            onlineUsers={onlineUsers}
            requests={requests}
            activePeer={activePeer}
            onSelectPeer={selectPeer}
            onOpenProfile={() => setProfileOpen(true)}
            onOpenWorkbench={() => setWorkbenchOpen(true)}
            onLogout={() => void handleLogout()}
            toast={pushToast}
          />

          {activePeer ? (
            <ChatPane
              peer={activePeer}
              peerInfo={peerInfo}
              me={profile}
              messages={messages}
              connState={connState}
              onSendText={(t) => void handleSendText(t)}
              onSendFile={(p) => void handleSendFile(p)}
              onRecall={(m) => void handleRecall(m)}
              onDelete={(m) => void handleDelete(m)}
              onForward={(m, target) => void handleForward(m, target)}
              toast={pushToast}
            />
          ) : (
            <main className="chat-pattern relative flex min-w-0 flex-1 flex-col items-center justify-center overflow-hidden bg-chatbg">
              <div className="pointer-events-none absolute -top-28 -right-24 h-80 w-80 rounded-full bg-brand/10 blur-3xl" />
              <div className="pointer-events-none absolute -bottom-32 -left-20 h-96 w-96 rounded-full bg-emerald-400/10 blur-3xl" />
              <div className="anim-pop relative flex flex-col items-center gap-4 text-center">
                <span className="grid h-16 w-16 place-items-center rounded-[22px] bg-gradient-to-br from-teal-500 to-emerald-600 text-white shadow-lg shadow-teal-600/25">
                  <SendHorizontal size={28} />
                </span>
                <div>
                  <h2 className="text-[18px] font-bold text-ink">欢迎回来，{profile.nickname || profile.username}</h2>
                  <p className="mt-1.5 text-[13px] text-ink2">
                    从左侧选择会话开始聊天，或进入
                    <button onClick={() => setWorkbenchOpen(true)} className="mx-1 font-semibold text-brand hover:underline">
                      影像工作台
                    </button>
                    查看 CT 影像 / OCR 识别 / 相册处理
                  </p>
                </div>
                <div className="mt-1 flex gap-2 text-[11.5px] text-ink3">
                  <span className="rounded-full border border-line bg-panel/80 px-3 py-1">端到端挑战响应认证</span>
                  <span className="rounded-full border border-line bg-panel/80 px-3 py-1">本地 SQLite 消息存储</span>
                  <span className="rounded-full border border-line bg-panel/80 px-3 py-1">RapidOCR 本地 CPU 识别</span>
                </div>
              </div>
            </main>
          )}
        </div>
      )}

      {profile && profileOpen && (
        <ProfileModal
          profile={profile}
          onClose={() => setProfileOpen(false)}
          onProfile={(p) => {
            setProfile(p);
            void refreshBootstrap();
          }}
          onLoggedOut={() => resetToLogin()}
          toast={pushToast}
        />
      )}

      <Toasts toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
