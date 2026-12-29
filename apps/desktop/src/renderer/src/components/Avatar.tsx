import { gradientFor, initialsFor } from '../lib/format';

interface Props {
  name: string;
  src?: string;
  size?: number;
  className?: string;
  online?: boolean;
  showOnline?: boolean;
  role?: string;
}

export function Avatar({ name, src, size = 40, className = '', online, showOnline = false, role }: Props) {
  const fontSize = Math.max(11, Math.round(size * 0.36));
  return (
    <div className={`relative shrink-0 ${className}`} style={{ width: size, height: size }}>
      {src ? (
        <img
          src={src}
          alt={name}
          draggable={false}
          className="h-full w-full rounded-2xl object-cover ring-1 ring-black/5 dark:ring-white/10"
          style={{ borderRadius: size > 48 ? 18 : 12 }}
        />
      ) : (
        <div
          className={`flex h-full w-full items-center justify-center bg-gradient-to-br ${gradientFor(name || '?')} font-semibold text-white shadow-inner`}
          style={{ fontSize, borderRadius: size > 48 ? 18 : 12 }}
        >
          {initialsFor(name || '?')}
        </div>
      )}
      {role === 'doctor' && size >= 36 && (
        <span
          className="absolute -bottom-1 -left-1 flex items-center justify-center rounded-md bg-sky-500 text-[9px] font-bold text-white shadow ring-2 ring-white dark:ring-[#0f1a17]"
          style={{ width: Math.max(15, size * 0.34), height: Math.max(15, size * 0.34) }}
          title="医生"
        >
          医
        </span>
      )}
      {showOnline && (
        <span
          className={`absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-white dark:ring-[#0f1a17] ${
            online ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
          }`}
          style={{ width: Math.max(9, size * 0.26), height: Math.max(9, size * 0.26) }}
        />
      )}
    </div>
  );
}
