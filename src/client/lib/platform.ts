/**
 * Nhận diện môi trường chạy (Windows Desktop Edge Web vs Android Capacitor APK)
 * mà không bắt buộc phải có `@capacitor/core` khi chạy unit test Node.
 */
interface CapacitorWindowLike {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
}

export function isNativeMobilePlatform(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as CapacitorWindowLike).Capacitor;
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function') {
    return cap.isNativePlatform();
  }
  if (typeof cap.getPlatform === 'function') {
    const p = cap.getPlatform();
    return p === 'android' || p === 'ios';
  }
  return false;
}

export function isNativeAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as CapacitorWindowLike).Capacitor;
  if (!cap) return false;
  const isNative =
    typeof cap.isNativePlatform === 'function' ? cap.isNativePlatform() : false;
  const platform =
    typeof cap.getPlatform === 'function' ? cap.getPlatform() : '';
  return isNative && platform === 'android';
}
