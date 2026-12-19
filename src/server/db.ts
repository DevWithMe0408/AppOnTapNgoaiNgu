import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');
export const DEFAULT_DB_PATH = process.env.APP_DB_PATH
  ? path.resolve(process.env.APP_DB_PATH)
  : path.join(PROJECT_ROOT, 'data', 'learning.db');
export const DEFAULT_BACKUP_DIR = process.env.APP_BACKUP_DIR
  ? path.resolve(process.env.APP_BACKUP_DIR)
  : path.join(PROJECT_ROOT, 'data', 'backups');

const txDepthMap = new WeakMap<DatabaseSync, number>();

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS sentences (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id       TEXT NULL,
    lang              TEXT NOT NULL CHECK (lang IN ('en', 'fr')),
    sentence_role     TEXT NOT NULL DEFAULT 'STANDALONE'
                      CHECK (sentence_role IN ('STANDALONE', 'QUESTION', 'ANSWER')),
    has_answer        INTEGER NOT NULL DEFAULT 0 CHECK (has_answer IN (0, 1)),
    pair_group_id     TEXT NULL,
    pair_order        INTEGER NOT NULL DEFAULT 1 CHECK (pair_order IN (1, 2)),

    vi_text           TEXT NOT NULL,
    target_text       TEXT NOT NULL,
    tokens_json       TEXT NOT NULL,
    target_dedup_key  TEXT NOT NULL,
    vi_dedup_key      TEXT NOT NULL,
    content_hash      TEXT NOT NULL,
    search_norm       TEXT NOT NULL,
    note              TEXT NULL,

    status            TEXT NOT NULL DEFAULT 'new'
                      CHECK (status IN ('new', 'learning', 'review', 'suspended')),
    memory_level      INTEGER NOT NULL DEFAULT 0 CHECK (memory_level BETWEEN 0 AND 7),
    repetition_count  INTEGER NOT NULL DEFAULT 0,
    interval_days     REAL NOT NULL DEFAULT 0,
    ease_factor       REAL NOT NULL DEFAULT 2.5,
    lapse_count       INTEGER NOT NULL DEFAULT 0,

    created_at        TEXT NOT NULL,
    last_reviewed_at  TEXT NULL,
    next_review_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vocab_items (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    lang              TEXT NOT NULL CHECK (lang IN ('en', 'fr')),
    item_type         TEXT NOT NULL DEFAULT 'PHRASE' CHECK (item_type IN ('WORD', 'PHRASE')),
    base_target       TEXT NOT NULL,
    base_target_norm  TEXT NOT NULL,
    base_vi           TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    UNIQUE(lang, base_target_norm)
);

CREATE TABLE IF NOT EXISTS sentence_phrases (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    sentence_id              INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
    vocab_id                 INTEGER NULL REFERENCES vocab_items(id) ON DELETE SET NULL,
    color_slot               INTEGER NOT NULL DEFAULT 1,
    vi_highlight_text        TEXT NOT NULL,
    vi_start_idx             INTEGER NOT NULL,
    vi_end_idx               INTEGER NOT NULL,
    target_phrase_text       TEXT NOT NULL,
    target_word_indices_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_logs (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    sentence_id       INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
    reviewed_at       TEXT NOT NULL,
    grade             INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 4),
    hints_used_count  INTEGER NOT NULL DEFAULT 0,
    wrong_words_json  TEXT NOT NULL DEFAULT '[]',
    duration_ms       INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sentences_lang_queue
    ON sentences(lang, status, next_review_at);

CREATE INDEX IF NOT EXISTS idx_sentences_pair_group
    ON sentences(pair_group_id, pair_order)
    WHERE pair_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sentences_unanswered_questions
    ON sentences(lang, sentence_role, has_answer)
    WHERE sentence_role = 'QUESTION' AND has_answer = 0;

CREATE INDEX IF NOT EXISTS idx_sentence_phrases_sid
    ON sentence_phrases(sentence_id);

CREATE INDEX IF NOT EXISTS idx_review_logs_sid
    ON review_logs(sentence_id, reviewed_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sentences_lang_extid
    ON sentences(lang, external_id, sentence_role)
    WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sentences_target_dedup
    ON sentences(target_dedup_key);

CREATE INDEX IF NOT EXISTS idx_sentences_vi_dedup
    ON sentences(vi_dedup_key);

CREATE TABLE IF NOT EXISTS app_settings (
    id                           INTEGER PRIMARY KEY CHECK (id = 1),

    profile_id                   TEXT NOT NULL,
    device_id                    TEXT NOT NULL,
    device_name                  TEXT NOT NULL DEFAULT 'Desktop',
    display_name                 TEXT NOT NULL DEFAULT 'Bạn',
    default_lang                 TEXT NOT NULL DEFAULT 'en' CHECK (default_lang IN ('en', 'fr')),
    study_goal_note              TEXT NULL,

    daily_new_limit_en           INTEGER NOT NULL DEFAULT 15 CHECK (daily_new_limit_en >= 0),
    daily_new_limit_fr           INTEGER NOT NULL DEFAULT 15 CHECK (daily_new_limit_fr >= 0),
    daily_review_limit_en        INTEGER NOT NULL DEFAULT 0  CHECK (daily_review_limit_en >= 0),
    daily_review_limit_fr        INTEGER NOT NULL DEFAULT 0  CHECK (daily_review_limit_fr >= 0),

    require_due_before_new       INTEGER NOT NULL DEFAULT 1  CHECK (require_due_before_new IN (0, 1)),
    requeue_mode                 TEXT NOT NULL DEFAULT 'end_of_session'
                                 CHECK (requeue_mode IN ('end_of_session', 'before_new_cards')),
    day_reset_hour               INTEGER NOT NULL DEFAULT 4  CHECK (day_reset_hour BETWEEN 0 AND 23),
    tts_rate                     REAL NOT NULL DEFAULT 1.0   CHECK (tts_rate BETWEEN 0.5 AND 1.5),

    sync_folder_path             TEXT NULL,
    auto_sync_enabled            INTEGER NOT NULL DEFAULT 0  CHECK (auto_sync_enabled IN (0, 1)),
    auto_sync_interval_minutes   INTEGER NOT NULL DEFAULT 30 CHECK (auto_sync_interval_minutes BETWEEN 5 AND 180),
    last_synced_revision         INTEGER NOT NULL DEFAULT 0,
    last_synced_at               TEXT NULL,
    has_pending_changes          INTEGER NOT NULL DEFAULT 0  CHECK (has_pending_changes IN (0, 1)),

    settings_updated_at_json     TEXT NOT NULL DEFAULT '{}',
    updated_at                   TEXT NOT NULL
);
`;

function getTableColumnNames(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  return new Set(rows.map((r) => r.name));
}

/**
 * Migration idempotent cho `data/learning.db` cũ:
 * - Thêm cột `sync_uid`, `content_updated_at`, `deleted_at` trên `sentences`
 * - Thêm cột `log_uid`, `device_id` trên `review_logs`
 * - Đảm bảo tồn tại dòng cấu hình duy nhất `app_settings` (`id = 1`)
 * - Backfill UUID & timestamp ổn định cho dữ liệu cũ mà không làm mất lịch sử học.
 */
export function runMigrations(db: DatabaseSync): void {
  const sentenceCols = getTableColumnNames(db, 'sentences');
  if (!sentenceCols.has('sync_uid')) {
    db.exec('ALTER TABLE sentences ADD COLUMN sync_uid TEXT NULL;');
  }
  if (!sentenceCols.has('content_updated_at')) {
    db.exec('ALTER TABLE sentences ADD COLUMN content_updated_at TEXT NULL;');
  }
  if (!sentenceCols.has('deleted_at')) {
    db.exec('ALTER TABLE sentences ADD COLUMN deleted_at TEXT NULL;');
  }

  const reviewLogCols = getTableColumnNames(db, 'review_logs');
  if (!reviewLogCols.has('log_uid')) {
    db.exec('ALTER TABLE review_logs ADD COLUMN log_uid TEXT NULL;');
  }
  if (!reviewLogCols.has('device_id')) {
    db.exec('ALTER TABLE review_logs ADD COLUMN device_id TEXT NULL;');
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sentences_sync_uid
        ON sentences(sync_uid)
        WHERE sync_uid IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_logs_uid
        ON review_logs(log_uid)
        WHERE log_uid IS NOT NULL;
  `);

  const nowIso = new Date().toISOString();
  let settingsRow = db
    .prepare('SELECT id, device_id FROM app_settings WHERE id = 1')
    .get() as { id: number; device_id: string } | undefined;

  if (!settingsRow) {
    const profileId = crypto.randomUUID();
    const deviceId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO app_settings (
         id, profile_id, device_id, device_name, display_name, default_lang,
         settings_updated_at_json, updated_at
       ) VALUES (1, ?, ?, 'Desktop', 'Bạn', 'en', '{}', ?)`
    ).run(profileId, deviceId, nowIso);
    settingsRow = { id: 1, device_id: deviceId };
  }

  // Backfill `sentences.content_updated_at` = `created_at`
  db.exec(
    'UPDATE sentences SET content_updated_at = created_at WHERE content_updated_at IS NULL;'
  );

  // Backfill `sentences.sync_uid` bằng UUID ổn định
  const missingSentenceUids = db
    .prepare('SELECT id FROM sentences WHERE sync_uid IS NULL')
    .all() as Array<{ id: number }>;
  if (missingSentenceUids.length > 0) {
    const updateSentenceUidStmt = db.prepare(
      'UPDATE sentences SET sync_uid = ? WHERE id = ?'
    );
    for (const row of missingSentenceUids) {
      updateSentenceUidStmt.run(crypto.randomUUID(), row.id);
    }
  }

  // Backfill `review_logs.log_uid` và `review_logs.device_id`
  const missingLogUids = db
    .prepare('SELECT id FROM review_logs WHERE log_uid IS NULL')
    .all() as Array<{ id: number }>;
  if (missingLogUids.length > 0) {
    const updateLogUidStmt = db.prepare(
      'UPDATE review_logs SET log_uid = ? WHERE id = ?'
    );
    for (const row of missingLogUids) {
      updateLogUidStmt.run(crypto.randomUUID(), row.id);
    }
  }

  db.prepare(
    'UPDATE review_logs SET device_id = ? WHERE device_id IS NULL'
  ).run(settingsRow.device_id);
}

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
 * Thực thi hàm trong 1 SQLite Transaction đồng bộ (hỗ trợ gọi lồng nhau qua SAVEPOINT).
 */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const depth = txDepthMap.get(db) ?? 0;
  txDepthMap.set(db, depth + 1);

  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Bỏ qua nếu SQLite đã tự rollback
      }
      throw err;
    } finally {
      txDepthMap.set(db, 0);
    }
  } else {
    const spName = `sp_${depth}`;
    db.exec(`SAVEPOINT ${spName};`);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${spName};`);
      return result;
    } catch (err) {
      db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
      db.exec(`RELEASE SAVEPOINT ${spName};`);
      throw err;
    } finally {
      txDepthMap.set(db, depth);
    }
  }
}

export function formatLocalDateYYYYMMDD(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

export function getDefaultDb(): DatabaseSync {
  if (!defaultDbInstance) {
    defaultDbInstance = openDatabase(DEFAULT_DB_PATH);
    performDailyBackupIfNeeded(defaultDbInstance, DEFAULT_DB_PATH, DEFAULT_BACKUP_DIR);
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
