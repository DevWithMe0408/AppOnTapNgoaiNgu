import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  formatLocalDateYYYYMMDD,
  runMigrations,
  SCHEMA_DDL,
  withTransaction,
} from '../shared/sql-port';

export { formatLocalDateYYYYMMDD, runMigrations, SCHEMA_DDL, withTransaction };

export const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');
export const DEFAULT_DB_PATH = process.env.APP_DB_PATH
  ? path.resolve(process.env.APP_DB_PATH)
  : path.join(PROJECT_ROOT, 'data', 'learning.db');
export const DEFAULT_BACKUP_DIR = process.env.APP_BACKUP_DIR
  ? path.resolve(process.env.APP_BACKUP_DIR)
  : path.join(PROJECT_ROOT, 'data', 'backups');

/**
 * Mở kết nối SQLite với cấu hình an toàn tuyệt đối cho thư mục OneDrive:
 * - BẮT BUỘC `PRAGMA journal_mode = DELETE;` (Tuyệt đối không dùng WAL)
 * - Bật `foreign_keys = ON`, `synchronous = NORMAL`, `busy_timeout = 5000`
 */
export function openDatabase(dbPath: string = DEFAULT_DB_PATH): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
  `);
  db.exec(SCHEMA_DDL);
  runMigrations(db);
  return db;
}

/**
 * Tự động tạo bản sao lưu mỗi ngày 1 lần vào `data/backups/learning-YYYY-MM-DD.db`
 * (chỉ sao lưu khi DB đã có ít nhất 1 câu học) và giữ lại tối đa `maxBackups` (7) bản gần nhất.
 */
export function performDailyBackupIfNeeded(
  db: DatabaseSync,
  dbPath: string = DEFAULT_DB_PATH,
  backupDir: string = DEFAULT_BACKUP_DIR,
  now: Date = new Date(),
  maxBackups: number = 7
): string | null {
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return null;
  }

  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM sentences')
    .get() as { cnt: number } | undefined;
  if (!countRow || Number(countRow.cnt) === 0) {
    return null;
  }

  fs.mkdirSync(backupDir, { recursive: true });
  const dateStr = formatLocalDateYYYYMMDD(now);
  const backupFileName = `learning-${dateStr}.db`;
  const targetBackupPath = path.join(backupDir, backupFileName);

  if (!fs.existsSync(targetBackupPath)) {
    fs.copyFileSync(dbPath, targetBackupPath);
  }

  // Giữ lại tối đa 7 bản sao lưu gần nhất
  const allBackups = fs
    .readdirSync(backupDir)
    .filter((name) => /^learning-\d{4}-\d{2}-\d{2}\.db$/.test(name))
    .sort()
    .reverse();

  for (const oldFile of allBackups.slice(maxBackups)) {
    try {
      fs.unlinkSync(path.join(backupDir, oldFile));
    } catch {
      // Không chặn khởi động app nếu OneDrive đang đọc file cũ
    }
  }

  return targetBackupPath;
}

let defaultDbInstance: DatabaseSync | null = null;
let lastDailyBackupDate: string | null = null;

export function getDefaultDb(): DatabaseSync {
  if (!defaultDbInstance) {
    defaultDbInstance = openDatabase(DEFAULT_DB_PATH);
    const todayStr = formatLocalDateYYYYMMDD(new Date());
    if (lastDailyBackupDate !== todayStr) {
      const backupPath = performDailyBackupIfNeeded(
        defaultDbInstance,
        DEFAULT_DB_PATH,
        DEFAULT_BACKUP_DIR
      );
      if (backupPath) {
        lastDailyBackupDate = todayStr;
      }
    }
  }
  return defaultDbInstance;
}

export function closeDefaultDb(): void {
  if (defaultDbInstance) {
    try {
      defaultDbInstance.close();
    } finally {
      defaultDbInstance = null;
    }
  }
}
