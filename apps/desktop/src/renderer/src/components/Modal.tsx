import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface Props {
  title?: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  footer?: ReactNode;
  padding?: boolean;
}

export function Modal({ title, subtitle, onClose, children, width = 520, footer, padding = true }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ background: 'var(--c-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="anim-pop flex max-h-[88vh] w-full flex-col overflow-hidden rounded-[22px] border border-line bg-panel shadow-2xl"
        style={{ width, boxShadow: '0 30px 80px -20px rgba(0,0,0,.45)' }}
      >
        {(title || subtitle) && (
          <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
            <div>
              {title && <h3 className="text-[16px] font-bold tracking-tight text-ink">{title}</h3>}
              {subtitle && <p className="mt-0.5 text-xs text-ink3">{subtitle}</p>}
            </div>
            <button
              onClick={onClose}
              className="grid h-8 w-8 place-items-center rounded-lg text-ink3 transition hover:bg-panel2 hover:text-ink"
              aria-label="关闭"
            >
              <X size={17} />
            </button>
          </div>
        )}
        <div className={`min-h-0 flex-1 overflow-y-auto ${padding ? 'px-6 py-5' : ''}`}>{children}</div>
        {footer && <div className="flex items-center justify-end gap-2.5 border-t border-line bg-panel2/60 px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}
