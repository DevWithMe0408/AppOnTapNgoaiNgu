import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Lightbulb,
  X,
} from 'lucide-react';
import {
  dismissToast,
  subscribeToasts,
  type ToastItem,
  type ToastVariant,
} from '../lib/toast';

const VARIANT_STYLES: Record<
  ToastVariant,
  {
    container: string;
    iconColor: string;
    titleColor: string;
    descColor: string;
    hintBox: string;
    progressBar: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  error: {
    container: 'bg-white border-rose-400 shadow-lg shadow-rose-950/10',
    iconColor: 'text-rose-600',
    titleColor: 'text-rose-950',
    descColor: 'text-slate-700',
    hintBox: 'bg-rose-50 border-rose-200 text-rose-900',
    progressBar: 'bg-rose-500',
    Icon: AlertCircle,
  },
  warning: {
    container: 'bg-white border-amber-400 shadow-lg shadow-amber-950/10',
    iconColor: 'text-amber-600',
    titleColor: 'text-amber-950',
    descColor: 'text-slate-700',
    hintBox: 'bg-amber-50 border-amber-200 text-amber-950',
    progressBar: 'bg-amber-500',
    Icon: AlertTriangle,
  },
  success: {
    container: 'bg-white border-emerald-400 shadow-lg shadow-emerald-950/10',
    iconColor: 'text-emerald-600',
    titleColor: 'text-emerald-950',
    descColor: 'text-slate-700',
    hintBox: 'bg-emerald-50 border-emerald-200 text-emerald-900',
    progressBar: 'bg-emerald-500',
    Icon: CheckCircle2,
  },
  info: {
    container: 'bg-white border-indigo-400 shadow-lg shadow-indigo-950/10',
    iconColor: 'text-indigo-600',
    titleColor: 'text-indigo-950',
    descColor: 'text-slate-700',
    hintBox: 'bg-indigo-50 border-indigo-200 text-indigo-900',
    progressBar: 'bg-indigo-500',
    Icon: Info,
  },
};

const SingleToastCard: React.FC<{ item: ToastItem }> = ({ item }) => {
  const [paused, setPaused] = useState(false);
  const style = VARIANT_STYLES[item.variant];
  const IconComp = style.Icon;

  useEffect(() => {
    if (paused || item.durationMs <= 0) return;
    const timer = window.setTimeout(() => {
      dismissToast(item.id);
    }, item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item.id, item.createdAt, item.durationMs, paused]);

  return (
    <div
      role="alert"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`pointer-events-auto w-full max-w-md rounded-2xl border-l-4 border ${style.container} p-4 transition-all duration-200`}
    >
      <div className="flex items-start gap-3">
        <IconComp className={`w-5 h-5 shrink-0 mt-0.5 ${style.iconColor}`} />

        <div className="flex-1 min-w-0 space-y-1">
          <div className={`text-sm font-bold leading-snug ${style.titleColor}`}>
            {item.title}
          </div>

          {item.description && (
            <div
              className={`text-xs leading-relaxed break-words whitespace-pre-line ${style.descColor}`}
            >
              {item.description}
            </div>
          )}

          {item.hint && (
            <div
              className={`mt-2 px-2.5 py-1.5 rounded-xl border text-[11px] leading-relaxed flex items-start gap-1.5 ${style.hintBox}`}
            >
              <Lightbulb className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                <strong>Cách sửa:</strong> {item.hint}
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => dismissToast(item.id)}
          className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer shrink-0"
          aria-label="Đóng thông báo"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export const ToastContainer: React.FC = () => {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    return subscribeToasts(setItems);
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed top-4 right-4 z-[100] flex flex-col items-end gap-2.5 w-[calc(100vw-2rem)] max-w-md pointer-events-none"
    >
      {items.map((item) => (
        <SingleToastCard key={item.id} item={item} />
      ))}
    </div>
  );
};
