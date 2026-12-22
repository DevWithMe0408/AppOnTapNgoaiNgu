export type ToastVariant = 'error' | 'warning' | 'success' | 'info';

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  title: string;
  description?: string;
  hint?: string;
  durationMs: number;
  createdAt: number;
}

export interface ToastOptions {
  description?: string;
  hint?: string;
  durationMs?: number;
}

type ToastListener = (items: ToastItem[]) => void;

let toastsState: ToastItem[] = [];
const listeners = new Set<ToastListener>();
let seq = 0;

function emit(): void {
  const snapshot = [...toastsState];
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function subscribeToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  listener([...toastsState]);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissToast(id: string): void {
  const next = toastsState.filter((t) => t.id !== id);
  if (next.length !== toastsState.length) {
    toastsState = next;
    emit();
  }
}

export function clearAllToasts(): void {
  if (toastsState.length > 0) {
    toastsState = [];
    emit();
  }
}

function pushToast(
  variant: ToastVariant,
  title: string,
  options: ToastOptions = {}
): string {
  // Nếu cùng một thông báo đang hiển thị sẵn trên màn hình, làm mới thời gian thay vì xếp chồng nhiều hộp trùng nhau
  const now = Date.now();
  const duplicateIndex = toastsState.findIndex(
    (t) =>
      t.variant === variant &&
      t.title === title &&
      t.description === options.description
  );
  if (duplicateIndex !== -1) {
    const existing = toastsState[duplicateIndex];
    if (now - existing.createdAt >= 300) {
      toastsState = toastsState.map((t, idx) =>
        idx === duplicateIndex
          ? {
              ...t,
              hint: options.hint ?? t.hint,
              createdAt: now,
            }
          : t
      );
      emit();
    }
    return existing.id;
  }

  const defaultDuration =
    variant === 'error' ? 9000 : variant === 'warning' ? 7500 : 4200;

  const item: ToastItem = {
    id: `toast_${now}_${++seq}`,
    variant,
    title,
    description: options.description,
    hint: options.hint,
    durationMs: options.durationMs ?? defaultDuration,
    createdAt: now,
  };

  // Giữ tối đa 5 thông báo trên góc phải màn hình để không tràn khung nhìn
  toastsState = [item, ...toastsState].slice(0, 5);
  emit();
  return item.id;
}

export const toast = {
  error(title: string, options?: ToastOptions): string {
    return pushToast('error', title, options);
  },
  warning(title: string, options?: ToastOptions): string {
    return pushToast('warning', title, options);
  },
  success(title: string, options?: ToastOptions): string {
    return pushToast('success', title, options);
  },
  info(title: string, options?: ToastOptions): string {
    return pushToast('info', title, options);
  },
  dismiss: dismissToast,
  clearAll: clearAllToasts,
};
