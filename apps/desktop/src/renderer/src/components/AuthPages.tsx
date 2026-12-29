import { useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Loader2,
  Lock,
  MessageSquareText,
  Server,
  ShieldCheck,
  Stethoscope,
  User,
  UserPlus,
  KeyRound,
  Sparkles,
} from 'lucide-react';
import { api } from '../api';
import type { Profile } from '../../../shared/types';

interface AuthProps {
  onLoggedIn: (profile: Profile) => void;
  onToast: (level: 'success' | 'error' | 'info', text: string) => void;
}

function defaultServer(): { host: string; port: number } {
  const host = localStorage.getItem('medchat.host') || '127.0.0.1';
  const port = Number(localStorage.getItem('medchat.port') || '9527');
  return { host, port: Number.isFinite(port) && port > 0 ? port : 9527 };
}

function saveServer(host: string, port: number): void {
  localStorage.setItem('medchat.host', host);
  localStorage.setItem('medchat.port', String(port));
}

function Field({
  label,
  icon,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <div className="relative">
        {icon && <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink3">{icon}</span>}
        {children}
      </div>
    </label>
  );
}

function ServerFields({
  host,
  port,
  onHost,
  onPort,
}: {
  host: string;
  port: string;
  onHost: (v: string) => void;
  onPort: (v: string) => void;
}) {
  return (
    <div className="grid grid-cols-[1fr_110px] gap-3">
      <Field label="服务器地址" icon={<Server size={15} />}>
        <input className="field pl-9 font-mono text-[13px]" value={host} onChange={(e) => onHost(e.target.value)} placeholder="127.0.0.1" />
      </Field>
      <Field label="端口">
        <input className="field font-mono text-[13px]" value={port} onChange={(e) => onPort(e.target.value.replace(/[^\d]/g, ''))} placeholder="9527" />
      </Field>
    </div>
  );
}

function ErrorBanner({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-danger/25 bg-danger/8 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-danger">
      <ShieldCheck size={15} className="mt-0.5 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

function SubmitButton({ loading, children }: { loading: boolean; children: React.ReactNode }) {
  return (
    <button
      type="submit"
      disabled={loading}
      className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-500 text-[14px] font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-105 active:scale-[.99] disabled:opacity-70"
    >
      {loading && <Loader2 size={16} className="animate-spin" />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 外壳：左侧品牌面板 + 右侧表单
// ---------------------------------------------------------------------------
function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden" style={{ background: 'linear-gradient(135deg,#07201c 0%,#0b3a34 45%,#0e4d45 100%)' }}>
      {/* 装饰光斑 */}
      <div className="pointer-events-none absolute -top-40 -left-24 h-[460px] w-[460px] rounded-full blur-3xl" style={{ background: 'var(--c-auth-glow)' }} />
      <div className="pointer-events-none absolute right-[-120px] bottom-[-160px] h-[520px] w-[520px] rounded-full bg-emerald-400/10 blur-3xl" />
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage: 'radial-gradient(#fff 1px, transparent 1px)',
          backgroundSize: '26px 26px',
        }}
      />

      {/* 左：品牌区 */}
      <div className="relative z-10 hidden w-[46%] flex-col justify-between px-12 py-10 text-white lg:flex">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-2xl bg-white/10 ring-1 ring-white/25 backdrop-blur">
            <Activity size={20} strokeWidth={2.6} className="text-emerald-300" />
          </span>
          <div>
            <div className="text-[19px] leading-none font-bold tracking-tight">MedChat</div>
            <div className="mt-1 text-[11px] tracking-widest text-emerald-100/60 uppercase">Medical Collaboration Suite</div>
          </div>
        </div>

        <div className="max-w-[440px]">
          <div className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-emerald-300/25 bg-emerald-300/10 px-3 py-1 text-[11.5px] font-medium text-emerald-100">
            <Sparkles size={12} /> 全新架构 · Electron + React + TypeScript
          </div>
          <h1 className="text-[34px] leading-[1.22] font-bold tracking-tight">
            让医疗协作与
            <br />
            <span className="bg-gradient-to-r from-emerald-200 to-teal-300 bg-clip-text text-transparent">影像阅片</span>，在一处完成。
          </h1>
          <p className="mt-4 text-[13.5px] leading-relaxed text-emerald-50/70">
            实时消息、文件传输、好友通讯录，以及内置 CT 看片与 OCR 识别的影像工作台 —— 为医生与患者准备的局域网协作桌面端。
          </p>

          <div className="mt-8 space-y-3">
            {[
              { icon: <MessageSquareText size={17} />, title: '端到端安全通讯', desc: '挑战-响应认证 · PBKDF2 密保慢哈希 · 离线消息同步' },
              { icon: <ImageIcon size={17} />, title: '影像工作台', desc: '窗宽窗位、CLAHE、伪彩、测量选区与 RapidOCR 本地识别' },
              { icon: <Stethoscope size={17} />, title: '医疗场景协作', desc: '医生 / 患者双角色 · 文件传输助手 · 离线文件缓存' },
            ].map((f) => (
              <div key={f.title} className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3 backdrop-blur-sm">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-400/15 text-emerald-200">{f.icon}</span>
                <div>
                  <div className="text-[13.5px] font-semibold">{f.title}</div>
                  <div className="mt-0.5 text-[12px] text-emerald-50/60">{f.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11.5px] text-emerald-100/45">
          <ShieldCheck size={13} /> MedChat Next v3.2 · 本地优先 · 无云端依赖
        </div>
      </div>

      {/* 右：表单区 */}
      <div className="relative z-10 flex flex-1 items-center justify-center p-6">
        <div className="anim-pop w-full max-w-[430px] rounded-[28px] border border-white/20 bg-panel p-8 shadow-[0_30px_80px_-20px_rgba(0,0,0,.55)]">
          {children}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 登录
// ---------------------------------------------------------------------------
export function LoginPage({
  onLoggedIn,
  onToast,
  onGoRegister,
  onGoForgot,
  initialUsername = '',
}: AuthProps & { onGoRegister: () => void; onGoForgot: (username: string) => void; initialUsername?: string }) {
  const srv = defaultServer();
  const [host, setHost] = useState(srv.host);
  const [port, setPort] = useState(String(srv.port));
  const [username, setUsername] = useState(initialUsername || localStorage.getItem('medchat.lastUser') || '');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showServer, setShowServer] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (loading) return;
    setError('');
    if (!username.trim() || !password) {
      setError('请输入用户名和密码');
      return;
    }
    const portNum = Number(port);
    if (!host.trim() || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
      setError('服务器地址或端口无效');
      return;
    }
    setLoading(true);
    saveServer(host.trim(), portNum);
    localStorage.setItem('medchat.lastUser', username.trim());
    const res = await api.auth.login({ host: host.trim(), port: portNum, username: username.trim(), password });
    setLoading(false);
    if (res.ok && res.profile) {
      onLoggedIn(res.profile);
    } else {
      setError(res.message || '登录失败');
      onToast('error', res.message || '登录失败');
    }
  }

  return (
    <AuthShell>
      <div className="mb-6">
        <div className="mb-2 flex items-center gap-2 lg:hidden">
          <span className="grid h-8 w-8 place-items-center rounded-xl bg-brand text-white">
            <Activity size={16} />
          </span>
          <span className="text-[16px] font-bold">MedChat</span>
        </div>
        <h2 className="text-[22px] font-bold tracking-tight text-ink">欢迎回来</h2>
        <p className="mt-1 text-[13px] text-ink3">登录你的 MedChat 账号，继续协作与阅片</p>
      </div>

      <form onSubmit={submit} className="space-y-4">
        <ErrorBanner text={error} />
        <Field label="用户名" icon={<User size={15} />}>
          <input
            className="field pl-9"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="请输入用户名"
            autoFocus
            autoComplete="username"
          />
        </Field>
        <Field label="密码" icon={<Lock size={15} />}>
          <input
            className="field pr-11 pl-9"
            type={showPw ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入密码"
            autoComplete="current-password"
          />
          <button
            type="button"
            onClick={() => setShowPw((v) => !v)}
            className="absolute top-1/2 right-3 -translate-y-1/2 text-ink3 transition hover:text-ink"
            tabIndex={-1}
          >
            {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </Field>

        {showServer && <ServerFields host={host} port={port} onHost={setHost} onPort={setPort} />}

        <SubmitButton loading={loading}>
          登录 <ArrowRight size={15} />
        </SubmitButton>

        <div className="flex items-center justify-between pt-1 text-[12.5px]">
          <button type="button" onClick={() => setShowServer((v) => !v)} className="inline-flex items-center gap-1.5 text-ink3 transition hover:text-ink">
            <Server size={13} /> {showServer ? '收起服务器设置' : `${host}:${port}`}
          </button>
          <button
            type="button"
            onClick={() => onGoForgot(username.trim())}
            className="font-medium text-brand transition hover:underline"
          >
            忘记密码？
          </button>
        </div>
      </form>

      <div className="mt-6 border-t border-line pt-5 text-center text-[13px] text-ink3">
        还没有账号？{' '}
        <button
          type="button"
          onClick={onGoRegister}
          className="font-semibold text-brand hover:underline"
        >
          立即注册
        </button>
      </div>
    </AuthShell>
  );
}

// ---------------------------------------------------------------------------
// 注册
// ---------------------------------------------------------------------------
const SEC_QUESTIONS = ['我的第一只宠物叫什么？', '我的小学名称是？', '我最喜欢的城市是？', '我最难忘的一本书是？'];

export function RegisterPage({ onLoggedIn, onToast, onBack }: AuthProps & { onBack: () => void }) {
  const srv = defaultServer();
  const [host, setHost] = useState(srv.host);
  const [port, setPort] = useState(String(srv.port));
  const [username, setUsername] = useState('');
  const [nickname, setNickname] = useState('');
  const [role, setRole] = useState<'patient' | 'doctor'>('patient');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [question, setQuestion] = useState(SEC_QUESTIONS[0]);
  const [customQuestion, setCustomQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (loading) return;
    setError('');
    const q = question === '__custom__' ? customQuestion.trim() : question;
    if (!username.trim()) return setError('请输入用户名');
    if (username.trim().length < 2) return setError('用户名至少 2 个字符');
    if (password.length < 6) return setError('密码至少 6 位');
    if (password !== confirm) return setError('两次输入的密码不一致');
    if (!q) return setError('请填写密保问题');
    if (!answer.trim()) return setError('请填写密保答案');
    const portNum = Number(port);
    if (!host.trim() || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return setError('服务器地址或端口无效');
    setLoading(true);
    saveServer(host.trim(), portNum);
    localStorage.setItem('medchat.lastUser', username.trim());
    const res = await api.auth.register({
      host: host.trim(),
      port: portNum,
      username: username.trim(),
      password,
      role,
      nickname: nickname.trim(),
      secQuestion: q,
      secAnswer: answer.trim(),
    });
    setLoading(false);
    if (res.ok && res.profile) {
      onToast('success', '注册成功，已自动登录');
      onLoggedIn(res.profile);
    } else {
      setError(res.message || '注册失败');
    }
  }

  return (
    <AuthShell>
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-[12.5px] text-ink3 transition hover:text-ink">
        <ArrowLeft size={14} /> 返回登录
      </button>
      <div className="mb-5">
        <h2 className="text-[22px] font-bold tracking-tight text-ink">创建账号</h2>
        <p className="mt-1 text-[13px] text-ink3">加入局域网协作：选择身份并设置密保问题</p>
      </div>

      <form onSubmit={submit} className="space-y-3.5">
        <ErrorBanner text={error} />

        <div className="grid grid-cols-2 gap-3">
          <Field label="用户名" icon={<User size={15} />}>
            <input className="field pl-9" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="登录名" autoFocus />
          </Field>
          <Field label="昵称">
            <input className="field" value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="显示名称（可选）" />
          </Field>
        </div>

        <div>
          <span className="field-label">身份角色</span>
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-panel2 p-1 ring-1 ring-line">
            {(
              [
                { key: 'patient', label: '患者', icon: <User size={14} /> },
                { key: 'doctor', label: '医生', icon: <Stethoscope size={14} /> },
              ] as const
            ).map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setRole(r.key)}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-[13px] font-medium transition ${
                  role === r.key ? 'bg-panel text-brand shadow-sm ring-1 ring-line' : 'text-ink3 hover:text-ink'
                }`}
              >
                {r.icon} {r.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="密码" icon={<Lock size={15} />}>
            <input
              className="field pr-9 pl-9"
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 6 位"
            />
            <button type="button" tabIndex={-1} onClick={() => setShowPw((v) => !v)} className="absolute top-1/2 right-2.5 -translate-y-1/2 text-ink3 hover:text-ink">
              {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </Field>
          <Field label="确认密码">
            <input className="field" type={showPw ? 'text' : 'password'} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="再次输入密码" />
          </Field>
        </div>

        <div className="rounded-2xl border border-line bg-panel2/70 p-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-ink2">
            <KeyRound size={13} className="text-brand" /> 密保问题（用于找回密码）
          </div>
          <select className="field mb-2.5 h-10 text-[13px]" value={question} onChange={(e) => setQuestion(e.target.value)}>
            {SEC_QUESTIONS.map((q) => (
              <option key={q} value={q}>
                {q}
              </option>
            ))}
            <option value="__custom__">自定义问题…</option>
          </select>
          {question === '__custom__' && (
            <input className="field mb-2.5 h-10 text-[13px]" value={customQuestion} onChange={(e) => setCustomQuestion(e.target.value)} placeholder="输入你的密保问题" />
          )}
          <input className="field h-10 text-[13px]" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="密保答案（不区分大小写）" />
        </div>

        <details className="text-[12px] text-ink3">
          <summary className="cursor-pointer select-none hover:text-ink">服务器设置（{host}:{port}）</summary>
          <div className="mt-2.5">
            <ServerFields host={host} port={port} onHost={setHost} onPort={setPort} />
          </div>
        </details>

        <SubmitButton loading={loading}>
          <UserPlus size={15} /> 注册并登录
        </SubmitButton>
      </form>
    </AuthShell>
  );
}

// ---------------------------------------------------------------------------
// 忘记密码
// ---------------------------------------------------------------------------
export function ForgotPage({ onToast, onBack, initialUsername = '' }: { onToast: AuthProps['onToast']; onBack: () => void; initialUsername?: string }) {
  const srv = defaultServer();
  const [host] = useState(srv.host);
  const [port] = useState(srv.port);
  const [username, setUsername] = useState(initialUsername);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState<1 | 2>(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function queryQuestion(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!username.trim()) return setError('请输入用户名');
    setError('');
    setLoading(true);
    const res = await api.auth.getSecQuestion({ host, port, username: username.trim() });
    setLoading(false);
    if (res.ok && res.question) {
      setQuestion(res.question);
      setStep(2);
    } else {
      setError(res.error || '查询失败');
    }
  }

  async function reset(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!answer.trim()) return setError('请输入密保答案');
    if (newPw.length < 6) return setError('新密码至少 6 位');
    if (newPw !== confirm) return setError('两次输入的新密码不一致');
    setError('');
    setLoading(true);
    const res = await api.auth.resetPassword({ username: username.trim(), answer: answer.trim(), newPassword: newPw });
    setLoading(false);
    if (res.ok) {
      localStorage.setItem('medchat.lastUser', username.trim());
      setDone(true);
      onToast('success', res.message || '密码重置成功');
    } else {
      setError(res.message || '重置失败');
    }
  }

  return (
    <AuthShell>
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-[12.5px] text-ink3 transition hover:text-ink">
        <ArrowLeft size={14} /> 返回登录
      </button>
      <div className="mb-5">
        <h2 className="text-[22px] font-bold tracking-tight text-ink">找回密码</h2>
        <p className="mt-1 text-[13px] text-ink3">通过注册时设置的密保问题重置密码</p>
      </div>

      {done ? (
        <div className="anim-fade space-y-4 text-center">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-ok/12 text-ok">
            <ShieldCheck size={28} />
          </div>
          <div className="text-[15px] font-semibold text-ink">密码已重置</div>
          <p className="text-[13px] text-ink3">请使用新密码登录，原登录会话已被强制下线。</p>
          <button
            type="button"
            onClick={onBack}
            className="h-11 w-full rounded-xl bg-brand text-[14px] font-semibold text-white transition hover:bg-brand2"
          >
            返回登录
          </button>
        </div>
      ) : step === 1 ? (
        <form onSubmit={queryQuestion} className="space-y-4">
          <ErrorBanner text={error} />
          <Field label="用户名" icon={<User size={15} />}>
            <input className="field pl-9" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="要找回密码的用户名" autoFocus />
          </Field>
          <SubmitButton loading={loading}>
            下一步：查询密保问题 <ArrowRight size={15} />
          </SubmitButton>
        </form>
      ) : (
        <form onSubmit={reset} className="space-y-3.5">
          <ErrorBanner text={error} />
          <div className="rounded-2xl border border-brand/20 bg-brandsoft px-4 py-3">
            <div className="text-[11.5px] font-semibold text-brand">密保问题</div>
            <div className="mt-1 text-[13.5px] font-medium text-ink">{question}</div>
          </div>
          <Field label="密保答案" icon={<KeyRound size={15} />}>
            <input className="field pl-9" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="请输入密保答案" autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="新密码" icon={<Lock size={15} />}>
              <input className="field pl-9" type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="至少 6 位" />
            </Field>
            <Field label="确认新密码">
              <input className="field" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="再次输入" />
            </Field>
          </div>
          <SubmitButton loading={loading}>重置密码</SubmitButton>
        </form>
      )}
    </AuthShell>
  );
}
