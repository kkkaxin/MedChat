import { CheckCircle2, Info, XCircle, X } from 'lucide-react';

export interface ToastItem {
  id: number;
  level: 'success' | 'error' | 'info';
  text: string;
}

interface Props {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}

export function Toasts({ toasts, onDismiss }: Props) {
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-[80] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="anim-fade pointer-events-auto flex items-center gap-2.5 rounded-2xl border border-line bg-elevated px-4 py-2.5 text-[13px] font-medium text-ink shadow-xl"
          style={{ boxShadow: '0 16px 40px -12px rgba(0,0,0,.35)' }}
        >
          {t.level === 'success' && <CheckCircle2 size={16} className="text-ok" />}
          {t.level === 'error' && <XCircle size={16} className="text-danger" />}
          {t.level === 'info' && <Info size={16} className="text-brand" />}
          <span className="max-w-[420px]">{t.text}</span>
          <button onClick={() => onDismiss(t.id)} className="ml-1 text-ink3 hover:text-ink">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
