export const FILE_HELPER = '\u6587\u4ef6\u4f20\u8f93\u52a9\u624b';

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()) {
    return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

export function formatTimeSeparator(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay) return time;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

export function formatFullTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const AVATAR_PALETTE = [
  'from-teal-500 to-emerald-600',
  'from-sky-500 to-indigo-600',
  'from-violet-500 to-fuchsia-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-blue-600',
  'from-lime-500 to-green-600',
  'from-slate-500 to-slate-700',
];

export function gradientFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

export function initialsFor(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  // 中文取后两个字（更符合称呼习惯），英文取首字母
  if (/^[\x00-\x7f]+$/.test(trimmed)) {
    const parts = trimmed.split(/\s+/);
    return (parts.length > 1 ? parts[0][0] + parts[1][0] : trimmed.slice(0, 2)).toUpperCase();
  }
  return trimmed.length <= 2 ? trimmed : trimmed.slice(-2);
}

export function roleLabel(role: string | undefined): string {
  if (role === 'doctor') return '医生';
  if (role === 'patient') return '患者';
  return '';
}

export function genderLabel(gender: number | undefined): string {
  if (gender === 1) return '男';
  if (gender === 2) return '女';
  return '保密';
}

/** 生成一个短的浅色底图 dataURL（用于给无头像的图片占位或装饰） */
export function fileStatusText(status: string | undefined, direction?: 'in' | 'out', reason?: string): string {
  switch (status) {
    case 'pending':
      return direction === 'in' ? '等待接收' : '等待对方接收';
    case 'accepted':
    case 'transferring':
      return '传输中';
    case 'done':
      return reason ? reason : '已完成';
    case 'cached':
      return '已缓存至服务端';
    case 'rejected':
      return '已拒绝';
    case 'expired':
      return '文件已过期';
    case 'failed':
      return '发送失败';
    default:
      return '';
  }
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
