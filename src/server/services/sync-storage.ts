import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SyncBackupPayload, SyncMeta } from '../../shared/types';

export const SYNC_META_FILENAME = 'sync-meta.json';
export const SYNC_DATA_FILENAME = 'sync-data.json';

export interface SyncStorageAdapter {
  readMeta(): Promise<SyncMeta | null>;
  readData(): Promise<SyncBackupPayload | null>;
  write(meta: SyncMeta, data: SyncBackupPayload): Promise<void>;
}

export function computeSyncContentHash(data: SyncBackupPayload): string {
  const hashInput = JSON.stringify({
    schemaVersion: data.schemaVersion,
    profileId: data.profileId,
    settings: data.settings,
    vocabItems: data.vocabItems,
    sentences: data.sentences,
    reviewLogs: data.reviewLogs,
  });
  return crypto.createHash('sha256').update(hashInput, 'utf8').digest('hex');
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const json = JSON.stringify(payload, null, 2);
  try {
    fs.writeFileSync(tmpPath, json, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/**
 * Adapter đồng bộ qua thư mục cục bộ (VD: thư mục Google Drive for Desktop cá nhân ở chế độ Private).
 * Ghi an toàn theo kiểu atomic (file `.tmp` rồi `rename`) để tránh đọc/ghi dở khi Drive đang đồng bộ.
 */
export class LocalFolderSyncAdapter implements SyncStorageAdapter {
  readonly folderPath: string;

  constructor(folderPath: string) {
    const trimmed = folderPath.trim();
    if (!trimmed) {
      throw new Error('Đường dẫn thư mục Sync không được để trống.');
    }
    this.folderPath = path.resolve(trimmed);
  }

  get metaPath(): string {
    return path.join(this.folderPath, SYNC_META_FILENAME);
  }

  get dataPath(): string {
    return path.join(this.folderPath, SYNC_DATA_FILENAME);
  }

  async readMeta(): Promise<SyncMeta | null> {
    if (!fs.existsSync(this.metaPath)) {
      return null;
    }
    const raw = fs.readFileSync(this.metaPath, 'utf8');
    const parsed = JSON.parse(raw) as SyncMeta;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.revision !== 'number') {
      throw new Error('File sync-meta.json không hợp lệ.');
    }
    return parsed;
  }

  async readData(): Promise<SyncBackupPayload | null> {
    if (!fs.existsSync(this.dataPath)) {
      return null;
    }
    const raw = fs.readFileSync(this.dataPath, 'utf8');
    return JSON.parse(raw) as SyncBackupPayload;
  }

  async write(meta: SyncMeta, data: SyncBackupPayload): Promise<void> {
    fs.mkdirSync(this.folderPath, { recursive: true });
    // Ghi sync-data.json TRƯỚC, sync-meta.json SAU để client khác không bao giờ thấy meta mới mà data chưa sẵn sàng
    writeJsonAtomic(this.dataPath, data);
    writeJsonAtomic(this.metaPath, meta);
  }
}
