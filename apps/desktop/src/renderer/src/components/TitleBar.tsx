import type { ReactNode } from 'react';
import { Activity } from 'lucide-react';

interface Props {
  label: string;
  right?: ReactNode;
}

/** 无边框窗口的顶部标题条（可拖动）；Windows 上右侧留出原生窗口按钮区域 */
export function TitleBar({ label, right }: Props) {
  const isWindows = navigator.userAgent.includes('Windows');
  return (
    <header
      className="drag-region relative z-40 flex h-11 shrink-0 items-center gap-3 border-b border-white/10 px-4 text-white"
      style={{
        paddingRight: isWindows ? 148 : 16,
        background: 'linear-gradient(90deg, #0a231f 0%, #0d3a34 55%, #0f5f56 100%)',
      }}
    >
      <div className="flex items-center gap-2.5">
        <span className="grid h-6 w-6 place-items-center rounded-lg bg-white/15 ring-1 ring-white/20">
          <Activity size={14} strokeWidth={2.6} className="text-emerald-300" />
        </span>
        <span className="text-[14px] font-bold tracking-tight">MedChat</span>
      </div>
      <span className="h-4 w-px bg-white/20" />
      <span className="text-[12.5px] text-emerald-100/85">{label}</span>
      <div className="no-drag ml-auto flex items-center gap-1.5">{right}</div>
    </header>
  );
}
