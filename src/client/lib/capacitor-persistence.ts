import {
  base64ToUint8,
  type BinaryPersistencePort,
  uint8ToBase64,
} from './sql-js-adapter';

const DB_FILENAME = 'learning.db';
const DB_TMP_FILENAME = 'learning.db.tmp';
const FALLBACK_STORAGE_KEY = 'apphocngoaingu_android_db_b64';

/**
 * Lưu file `learning.db` nguyên tử trên Android thông qua `@capacitor/filesystem`
 * tại `Directory.Data` (ghi `.tmp` trước rồi `rename` đè an toàn để chống hỏng file khi tắt ngang).
 */
export function createCapacitorDbPersistence(): BinaryPersistencePort {
  return {
    async readDbBytes(): Promise<Uint8Array | null> {
      try {
        const { Filesystem, Directory } = await import('@capacitor/filesystem');
        const res = await Filesystem.readFile({
          path: DB_FILENAME,
          directory: Directory.Data,
        });
        if (typeof res.data === 'string' && res.data.length > 0) {
          return base64ToUint8(res.data);
        }
        return null;
      } catch {
        // File chưa tồn tại hoặc đang chạy fallback Web
        try {
          const fallback = localStorage.getItem(FALLBACK_STORAGE_KEY);
          return fallback ? base64ToUint8(fallback) : null;
        } catch {
          return null;
        }
      }
    },

    async writeDbBytesAtomic(bytes: Uint8Array): Promise<void> {
      const b64 = uint8ToBase64(bytes);
      try {
        const { Filesystem, Directory } = await import('@capacitor/filesystem');
        await Filesystem.writeFile({
          path: DB_TMP_FILENAME,
          data: b64,
          directory: Directory.Data,
          recursive: true,
        });
        await Filesystem.rename({
          from: DB_TMP_FILENAME,
          to: DB_FILENAME,
          directory: Directory.Data,
          toDirectory: Directory.Data,
        });
      } catch {
        localStorage.setItem(FALLBACK_STORAGE_KEY, b64);
      }
    },
  };
}
