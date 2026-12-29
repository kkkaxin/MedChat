import { useRef, useState } from 'react';
import { Camera, KeyRound, Loader2, Save, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import type { Profile } from '../../../shared/types';
import { Avatar } from './Avatar';
import { Modal } from './Modal';

interface Props {
  profile: Profile;
  onClose: () => void;
  onProfile: (p: Profile) => void;
  onLoggedOut: (reason?: string) => void;
  toast: (level: 'success' | 'error' | 'info', text: string) => void;
}

export function ProfileModal({ profile, onClose, onProfile, onLoggedOut, toast }: Props) {
  const [nickname, setNickname] = useState(profile.nickname);
  const [signature, setSignature] = useState(profile.signature);
  const [gender, setGender] = useState(profile.gender);
  const [birthday, setBirthday] = useState(profile.birthday);
  const [region, setRegion] = useState(profile.region);
  const [avatar, setAvatar] = useState<string | undefined>(profile.avatar);
  const [avatarChanged, setAvatarChanged] = useState(false);
  const [saving, setSaving] = useState(false);

  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function pickAvatar(): Promise<void> {
    const res = await api.profile.chooseAvatar();
    if (res.ok && res.dataUrl) {
      setAvatar(res.dataUrl);
      setAvatarChanged(true);
    } else if (res.error && res.error !== '已取消') {
      toast('error', res.error);
    }
  }

  async function save(): Promise<void> {
    if (saving) return;
    if (!nickname.trim()) {
      toast('error', '昵称不能为空');
      return;
    }
    setSaving(true);
    const res = await api.profile.update({
      nickname: nickname.trim(),
      signature,
      gender,
      birthday,
      region: region.trim(),
      avatarDataUrl: avatarChanged ? avatar : undefined,
    });
    setSaving(false);
    if (res.ok) {
      toast('success', '资料已保存');
      onProfile(res.profile ?? { ...profile, nickname: nickname.trim(), signature, gender, birthday, region, avatar });
      onClose();
    } else {
      toast('error', res.message || '保存失败');
    }
  }

  async function changePassword(): Promise<void> {
    setPwError('');
    if (!oldPw || !newPw) return setPwError('请输入旧密码和新密码');
    if (newPw.length < 6) return setPwError('新密码至少 6 位');
    if (newPw !== confirmPw) return setPwError('两次输入的新密码不一致');
    setPwBusy(true);
    const res = await api.auth.changePassword({ oldPassword: oldPw, newPassword: newPw });
    setPwBusy(false);
    if (res.ok) {
      toast('success', res.message || '密码修改成功，请重新登录');
      onLoggedOut();
    } else {
      setPwError(res.message || '修改失败');
    }
  }

  return (
    <Modal
      title="个人资料"
      subtitle="编辑昵称、头像与个性签名，或修改登录密码"
      onClose={onClose}
      width={620}
      footer={
        <>
          <button onClick={onClose} className="h-9 rounded-xl border border-line px-4 text-[13px] font-medium text-ink2 transition hover:bg-panel2">
            取消
          </button>
          <button
            onClick={() => void save()}
            disabled={saving}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-brand px-5 text-[13px] font-semibold text-white transition hover:bg-brand2 disabled:opacity-60"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} 保存资料
          </button>
        </>
      }
    >
      <div className="flex gap-7">
        {/* 头像 */}
        <div className="flex w-[132px] shrink-0 flex-col items-center">
          <button onClick={() => void pickAvatar()} className="group relative" title="点击更换头像">
            <Avatar name={nickname || profile.username} src={avatar} size={104} role={profile.role} />
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-[18px] bg-black/45 text-[11px] font-medium text-white opacity-0 transition group-hover:opacity-100">
              <Camera size={20} />
              更换头像
            </span>
          </button>
          <div className="mt-3 text-center text-[12px] font-medium text-ink">{nickname || profile.username}</div>
          <div className="mt-0.5 text-[11px] text-ink3">@{profile.username}</div>
          <div className="mt-2 rounded-md bg-brandsoft px-2 py-0.5 text-[11px] font-semibold text-brand">
            {profile.role === 'doctor' ? '医生账号' : '患者账号'}
          </div>
          <p className="mt-3 text-center text-[11px] leading-relaxed text-ink3">点击头像更换 · JPG/PNG · 不超过 2MB</p>
          <input ref={fileInputRef} type="file" className="hidden" />
        </div>

        {/* 表单 */}
        <div className="min-w-0 flex-1 space-y-3.5">
          <div className="grid grid-cols-[1fr_150px] gap-3">
            <label>
              <span className="field-label">昵称</span>
              <input className="field h-10" value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={30} placeholder="显示名称" />
            </label>
            <div>
              <span className="field-label">性别</span>
              <div className="grid h-10 grid-cols-3 gap-1 rounded-xl bg-panel2 p-1 ring-1 ring-line">
                {[
                  { v: 0, t: '保密' },
                  { v: 1, t: '男' },
                  { v: 2, t: '女' },
                ].map((g) => (
                  <button
                    key={g.v}
                    type="button"
                    onClick={() => setGender(g.v)}
                    className={`rounded-lg text-[12px] font-medium transition ${gender === g.v ? 'bg-panel text-brand shadow-sm ring-1 ring-line' : 'text-ink3 hover:text-ink'}`}
                  >
                    {g.t}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <label className="block">
            <span className="field-label">个性签名</span>
            <input className="field h-10" value={signature} onChange={(e) => setSignature(e.target.value)} maxLength={80} placeholder="一句话介绍自己" />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label>
              <span className="field-label">生日</span>
              <input className="field h-10" type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} />
            </label>
            <label>
              <span className="field-label">地区</span>
              <input className="field h-10" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="如：黑龙江 哈尔滨" maxLength={30} />
            </label>
          </div>
        </div>
      </div>

      <div className="my-5 h-px bg-line" />

      <div>
        <div className="mb-2.5 flex items-center gap-1.5 text-[13px] font-bold text-ink">
          <KeyRound size={14} className="text-brand" /> 修改登录密码
        </div>
        {pwError && (
          <div className="mb-2.5 rounded-lg border border-danger/25 bg-danger/8 px-3 py-2 text-[12px] text-danger">{pwError}</div>
        )}
        <div className="grid grid-cols-3 gap-2.5">
          <input className="field h-10 text-[13px]" type="password" placeholder="旧密码" value={oldPw} onChange={(e) => setOldPw(e.target.value)} />
          <input className="field h-10 text-[13px]" type="password" placeholder="新密码（至少 6 位）" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
          <input className="field h-10 text-[13px]" type="password" placeholder="确认新密码" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1 text-[11.5px] text-ink3">
            <ShieldCheck size={12} /> 修改成功后所有设备将被强制下线，需用新密码重新登录
          </span>
          <button
            onClick={() => void changePassword()}
            disabled={pwBusy}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-panel2 px-3.5 text-[12.5px] font-semibold text-ink transition hover:border-brand/40 hover:text-brand disabled:opacity-60"
          >
            {pwBusy && <Loader2 size={13} className="animate-spin" />} 修改密码
          </button>
        </div>
      </div>
    </Modal>
  );
}
