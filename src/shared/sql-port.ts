/**
 * Interface SQLite đồng bộ tối giản dùng chung cho cả:
 * - Windows Desktop (`node:sqlite` `DatabaseSync`)
 * - Android Capacitor (`sql.js` WASM + `@capacitor/filesystem`)
 *
 * Nhờ interface này, toàn bộ repository & merge logic giữ nguyên 100% chữ ký đồng bộ
 * (không cần chuyển `src/server/*` sang `async/await`).
 */
export interface SqlStatementPort {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
}

export interface SqlDatabasePort {
  exec(sql: string): void;
  prepare(sql: string): SqlStatementPort;
}

export function generateUuid(): string {
  const gCrypto = globalThis.crypto;
  if (gCrypto && typeof gCrypto.randomUUID === 'function') {
    return gCrypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    gCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function generateShortHex(byteCount = 3): string {
  const bytes = new Uint8Array(byteCount);
  const gCrypto = globalThis.crypto;
  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    gCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const txDepthMap = new WeakMap<object, number>();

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

CREATE INDEX IF NOT EXISTS idx_sentences_lang_extid_lookup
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

function getTableColumnNames(db: SqlDatabasePort, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  return new Set(rows.map((r) => r.name));
}

/**
 * Migration idempotent cho `data/learning.db` cũ trên cả Windows (`node:sqlite`) & Android (`sql.js`).
 */
export function runMigrations(
  db: SqlDatabasePort,
  defaultDeviceName = 'Desktop'
): void {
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
  const addedSyncedContentHash = !sentenceCols.has('synced_content_hash');
  if (addedSyncedContentHash) {
    db.exec('ALTER TABLE sentences ADD COLUMN synced_content_hash TEXT NULL;');
  }
  if (!sentenceCols.has('synced_deleted_at')) {
    db.exec('ALTER TABLE sentences ADD COLUMN synced_deleted_at TEXT NULL;');
  }

  // Bỏ UNIQUE INDEX cứng trên external_id (chuyển sang index thường) để hỗ trợ Giữ cả 2 & chia sẻ file
  db.exec(`
    DROP INDEX IF EXISTS idx_sentences_lang_extid;
    CREATE INDEX IF NOT EXISTS idx_sentences_lang_extid_lookup
        ON sentences(lang, external_id, sentence_role)
        WHERE external_id IS NOT NULL;
  `);

  const reviewLogCols = getTableColumnNames(db, 'review_logs');
  if (!reviewLogCols.has('log_uid')) {
    db.exec('ALTER TABLE review_logs ADD COLUMN log_uid TEXT NULL;');
  }
  if (!reviewLogCols.has('device_id')) {
    db.exec('ALTER TABLE review_logs ADD COLUMN device_id TEXT NULL;');
  }

  const settingsCols = getTableColumnNames(db, 'app_settings');
  if (!settingsCols.has('sync_provider')) {
    db.exec(
      "ALTER TABLE app_settings ADD COLUMN sync_provider TEXT NOT NULL DEFAULT 'none';"
    );
    // Backfill an toàn cho máy cũ đã cấu hình thư mục Sync trước đây
    db.exec(
      "UPDATE app_settings SET sync_provider = 'local_folder' WHERE sync_folder_path IS NOT NULL AND TRIM(sync_folder_path) != '';"
    );
  }
  if (!settingsCols.has('google_account_email')) {
    db.exec(
      'ALTER TABLE app_settings ADD COLUMN google_account_email TEXT NULL;'
    );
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
    const profileId = generateUuid();
    const deviceId = generateUuid();
    db.prepare(
      `INSERT INTO app_settings (
         id, profile_id, device_id, device_name, display_name, default_lang,
         sync_provider, settings_updated_at_json, updated_at
       ) VALUES (1, ?, ?, ?, 'Bạn', 'en', 'none', '{}', ?)`
    ).run(profileId, deviceId, defaultDeviceName, nowIso);
    settingsRow = { id: 1, device_id: deviceId };
  }

  db.exec(
    'UPDATE sentences SET content_updated_at = created_at WHERE content_updated_at IS NULL;'
  );

  const missingSentenceUids = db
    .prepare('SELECT id FROM sentences WHERE sync_uid IS NULL')
    .all() as Array<{ id: number }>;
  if (missingSentenceUids.length > 0) {
    const updateSentenceUidStmt = db.prepare(
      'UPDATE sentences SET sync_uid = ? WHERE id = ?'
    );
    for (const row of missingSentenceUids) {
      updateSentenceUidStmt.run(generateUuid(), row.id);
    }
  }

  const missingLogUids = db
    .prepare('SELECT id FROM review_logs WHERE log_uid IS NULL')
    .all() as Array<{ id: number }>;
  if (missingLogUids.length > 0) {
    const updateLogUidStmt = db.prepare(
      'UPDATE review_logs SET log_uid = ? WHERE id = ?'
    );
    for (const row of missingLogUids) {
      updateLogUidStmt.run(generateUuid(), row.id);
    }
  }

  db.prepare(
    'UPDATE review_logs SET device_id = ? WHERE device_id IS NULL'
  ).run(settingsRow.device_id);

  // Backfill một lần duy nhất cho DB cũ đã từng sync để tránh báo xung đột giả ngay lần sync đầu sau nâng cấp
  if (addedSyncedContentHash) {
    const syncState = db
      .prepare('SELECT last_synced_revision, last_synced_at FROM app_settings WHERE id = 1')
      .get() as { last_synced_revision: number; last_synced_at: string | null } | undefined;
    if (syncState && Number(syncState.last_synced_revision) > 0 && syncState.last_synced_at) {
      db.prepare(
        `UPDATE sentences
         SET synced_content_hash = content_hash,
             synced_deleted_at = deleted_at
         WHERE synced_content_hash IS NULL
           AND COALESCE(content_updated_at, created_at) <= ?`
      ).run(syncState.last_synced_at);
    }
  }
}

/**
 * Thực thi hàm trong 1 SQLite Transaction đồng bộ (hỗ trợ gọi lồng nhau qua SAVEPOINT).
 */
export function withTransaction<T>(db: SqlDatabasePort, fn: () => T): T {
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
