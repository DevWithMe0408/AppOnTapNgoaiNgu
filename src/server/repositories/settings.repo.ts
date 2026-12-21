import type { SqlDatabasePort } from '../../shared/sql-port';
import type {
  AppSettingsDTO,
  Language,
  RequeueMode,
  SyncableSettingKey,
  SyncProvider,
  TodayLangProgressDTO,
  TodayProgressDTO,
  UpdateSettingsRequestDTO,
} from '../../shared/types';
import { getStudyDayStartIso } from '../../shared/srs';

export const SYNCABLE_SETTING_KEYS: SyncableSettingKey[] = [
  'displayName',
  'defaultLang',
  'studyGoalNote',
  'dailyNewLimitEn',
  'dailyNewLimitFr',
  'dailyReviewLimitEn',
  'dailyReviewLimitFr',
  'requireDueBeforeNew',
  'requeueMode',
  'dayResetHour',
  'ttsRate',
];

interface AppSettingsRow {
  id: number;
  profile_id: string;
  device_id: string;
  device_name: string;
  display_name: string;
  default_lang: Language;
  study_goal_note: string | null;
  daily_new_limit_en: number;
  daily_new_limit_fr: number;
  daily_review_limit_en: number;
  daily_review_limit_fr: number;
  require_due_before_new: number;
  requeue_mode: RequeueMode;
  day_reset_hour: number;
  tts_rate: number;
  sync_provider?: SyncProvider;
  google_account_email?: string | null;
  sync_folder_path: string | null;
  auto_sync_enabled: number;
  auto_sync_interval_minutes: number;
  last_synced_revision: number;
  last_synced_at: string | null;
  has_pending_changes: number;
  settings_updated_at_json: string;
  updated_at: string;
}

function parseSettingsUpdatedAt(
  rawJson: string | null | undefined
): Partial<Record<SyncableSettingKey, string>> {
  if (!rawJson) return {};
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Partial<Record<SyncableSettingKey, string>>;
    }
    return {};
  } catch {
    return {};
  }
}

function mapRowToDto(row: AppSettingsRow): AppSettingsDTO {
  return {
    profileId: row.profile_id,
    deviceId: row.device_id,
    deviceName: row.device_name,
    displayName: row.display_name,
    defaultLang: row.default_lang,
    studyGoalNote: row.study_goal_note ?? null,
    dailyNewLimitEn: Number(row.daily_new_limit_en),
    dailyNewLimitFr: Number(row.daily_new_limit_fr),
    dailyReviewLimitEn: Number(row.daily_review_limit_en),
    dailyReviewLimitFr: Number(row.daily_review_limit_fr),
    requireDueBeforeNew: Number(row.require_due_before_new) === 1,
    requeueMode: row.requeue_mode,
    dayResetHour: Number(row.day_reset_hour),
    ttsRate: Number(row.tts_rate),
    syncProvider: row.sync_provider ?? (row.sync_folder_path ? 'local_folder' : 'none'),
    googleAccountEmail: row.google_account_email ?? null,
    syncFolderPath: row.sync_folder_path ?? null,
    autoSyncEnabled: Number(row.auto_sync_enabled) === 1,
    autoSyncIntervalMinutes: Number(row.auto_sync_interval_minutes),
    lastSyncedRevision: Number(row.last_synced_revision),
    lastSyncedAt: row.last_synced_at ?? null,
    hasPendingChanges: Number(row.has_pending_changes) === 1,
    settingsUpdatedAt: parseSettingsUpdatedAt(row.settings_updated_at_json),
    updatedAt: row.updated_at,
  };
}

export function getSettings(db: SqlDatabasePort): AppSettingsDTO {
  const row = db
    .prepare('SELECT * FROM app_settings WHERE id = 1')
    .get() as unknown as AppSettingsRow | undefined;
  if (!row) {
    throw new Error('Không tìm thấy dòng cấu hình app_settings (id = 1).');
  }
  return mapRowToDto(row);
}

export function markPendingChanges(db: SqlDatabasePort): void {
  db.prepare('UPDATE app_settings SET has_pending_changes = 1 WHERE id = 1').run();
}

export function markSynced(
  db: SqlDatabasePort,
  revision: number,
  syncedAtIso: string,
  clearPending: boolean = true
): void {
  if (clearPending) {
    db.prepare(
      `UPDATE app_settings
       SET last_synced_revision = ?,
           last_synced_at = ?,
           has_pending_changes = 0
       WHERE id = 1`
    ).run(revision, syncedAtIso);
  } else {
    db.prepare(
      `UPDATE app_settings
       SET last_synced_revision = ?,
           last_synced_at = ?
       WHERE id = 1`
    ).run(revision, syncedAtIso);
  }
}

export function countLearnedNewToday(
  db: SqlDatabasePort,
  lang: Language,
  studyDayStartIso: string
): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM (
         SELECT rl.sentence_id
         FROM review_logs rl
         JOIN sentences s ON s.id = rl.sentence_id
         WHERE s.lang = ? AND s.deleted_at IS NULL
         GROUP BY rl.sentence_id
         HAVING MIN(rl.reviewed_at) >= ?
       )`
    )
    .get(lang, studyDayStartIso) as { cnt: number } | undefined;
  return Number(row?.cnt ?? 0);
}

export function countReviewedToday(
  db: SqlDatabasePort,
  lang: Language,
  studyDayStartIso: string
): number {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT rl.sentence_id) AS cnt
       FROM review_logs rl
       JOIN sentences s ON s.id = rl.sentence_id
       WHERE s.lang = ? AND s.deleted_at IS NULL AND rl.reviewed_at >= ?`
    )
    .get(lang, studyDayStartIso) as { cnt: number } | undefined;
  return Number(row?.cnt ?? 0);
}

export function getTodayProgress(
  db: SqlDatabasePort,
  settings?: AppSettingsDTO,
  now: Date = new Date()
): TodayProgressDTO {
  const cfg = settings ?? getSettings(db);
  const studyDayStartIso = getStudyDayStartIso(now, cfg.dayResetHour);

  const buildForLang = (
    lang: Language,
    dailyNewLimit: number,
    dailyReviewLimit: number
  ): TodayLangProgressDTO => {
    const learnedNewToday = countLearnedNewToday(db, lang, studyDayStartIso);
    const reviewedToday = countReviewedToday(db, lang, studyDayStartIso);
    return {
      learnedNewToday,
      dailyNewLimit,
      remainingNew:
        dailyNewLimit === 0 ? null : Math.max(0, dailyNewLimit - learnedNewToday),
      reviewedToday,
      dailyReviewLimit,
    };
  };

  return {
    en: buildForLang('en', cfg.dailyNewLimitEn, cfg.dailyReviewLimitEn),
    fr: buildForLang('fr', cfg.dailyNewLimitFr, cfg.dailyReviewLimitFr),
  };
}

function assertNonNegativeInt(value: unknown, fieldLabel: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${fieldLabel} phải là số nguyên >= 0.`);
  }
  return value;
}

export function updateSettings(
  db: SqlDatabasePort,
  patch: UpdateSettingsRequestDTO,
  now: Date = new Date()
): AppSettingsDTO {
  const current = getSettings(db);
  const nowIso = now.toISOString();
  const nextTimestamps: Partial<Record<SyncableSettingKey, string>> = {
    ...current.settingsUpdatedAt,
  };

  const next: AppSettingsDTO = { ...current };
  let syncableChanged = false;
  let anyChanged = false;

  const setSyncable = <K extends SyncableSettingKey>(
    key: K,
    newVal: AppSettingsDTO[K]
  ) => {
    if (current[key] !== newVal) {
      next[key] = newVal;
      nextTimestamps[key] = nowIso;
      syncableChanged = true;
      anyChanged = true;
    }
  };

  if (patch.deviceName !== undefined) {
    const trimmed = String(patch.deviceName).trim();
    if (!trimmed) {
      throw new Error('Tên thiết bị không được để trống.');
    }
    if (trimmed !== current.deviceName) {
      next.deviceName = trimmed.slice(0, 80);
      anyChanged = true;
    }
  }

  if (patch.displayName !== undefined) {
    const trimmed = String(patch.displayName).trim();
    if (!trimmed) {
      throw new Error('Tên hiển thị không được để trống.');
    }
    setSyncable('displayName', trimmed.slice(0, 80));
  }

  if (patch.defaultLang !== undefined) {
    if (patch.defaultLang !== 'en' && patch.defaultLang !== 'fr') {
      throw new Error("Ngôn ngữ mặc định phải là 'en' hoặc 'fr'.");
    }
    setSyncable('defaultLang', patch.defaultLang);
  }

  if (patch.studyGoalNote !== undefined) {
    const cleaned =
      patch.studyGoalNote === null || patch.studyGoalNote.trim() === ''
        ? null
        : patch.studyGoalNote.trim().slice(0, 300);
    setSyncable('studyGoalNote', cleaned);
  }

  if (patch.dailyNewLimitEn !== undefined) {
    setSyncable(
      'dailyNewLimitEn',
      assertNonNegativeInt(patch.dailyNewLimitEn, 'Giới hạn câu mới EN')
    );
  }
  if (patch.dailyNewLimitFr !== undefined) {
    setSyncable(
      'dailyNewLimitFr',
      assertNonNegativeInt(patch.dailyNewLimitFr, 'Giới hạn câu mới FR')
    );
  }
  if (patch.dailyReviewLimitEn !== undefined) {
    setSyncable(
      'dailyReviewLimitEn',
      assertNonNegativeInt(patch.dailyReviewLimitEn, 'Giới hạn ôn tập EN')
    );
  }
  if (patch.dailyReviewLimitFr !== undefined) {
    setSyncable(
      'dailyReviewLimitFr',
      assertNonNegativeInt(patch.dailyReviewLimitFr, 'Giới hạn ôn tập FR')
    );
  }

  if (patch.requireDueBeforeNew !== undefined) {
    if (typeof patch.requireDueBeforeNew !== 'boolean') {
      throw new Error('requireDueBeforeNew phải là kiểu boolean.');
    }
    setSyncable('requireDueBeforeNew', patch.requireDueBeforeNew);
  }

  if (patch.requeueMode !== undefined) {
    if (
      patch.requeueMode !== 'end_of_session' &&
      patch.requeueMode !== 'before_new_cards'
    ) {
      throw new Error(
        "requeueMode chỉ chấp nhận 'end_of_session' hoặc 'before_new_cards'."
      );
    }
    setSyncable('requeueMode', patch.requeueMode);
  }

  if (patch.dayResetHour !== undefined) {
    if (
      typeof patch.dayResetHour !== 'number' ||
      !Number.isInteger(patch.dayResetHour) ||
      patch.dayResetHour < 0 ||
      patch.dayResetHour > 23
    ) {
      throw new Error('Giờ reset ngày mới phải là số nguyên từ 0 đến 23.');
    }
    setSyncable('dayResetHour', patch.dayResetHour);
  }

  if (patch.ttsRate !== undefined) {
    if (
      typeof patch.ttsRate !== 'number' ||
      !Number.isFinite(patch.ttsRate) ||
      patch.ttsRate < 0.5 ||
      patch.ttsRate > 1.5
    ) {
      throw new Error('Tốc độ đọc TTS phải nằm trong khoảng 0.5 đến 1.5.');
    }
    setSyncable('ttsRate', Number(patch.ttsRate.toFixed(2)));
  }

  if (patch.syncProvider !== undefined) {
    if (
      patch.syncProvider !== 'none' &&
      patch.syncProvider !== 'local_folder' &&
      patch.syncProvider !== 'google_drive_appdata'
    ) {
      throw new Error(
        "syncProvider chỉ chấp nhận 'none', 'local_folder' hoặc 'google_drive_appdata'."
      );
    }
    if (patch.syncProvider !== current.syncProvider) {
      next.syncProvider = patch.syncProvider;
      anyChanged = true;
    }
  }

  if (patch.googleAccountEmail !== undefined) {
    const cleaned =
      patch.googleAccountEmail === null || patch.googleAccountEmail.trim() === ''
        ? null
        : patch.googleAccountEmail.trim().slice(0, 120);
    if (cleaned !== current.googleAccountEmail) {
      next.googleAccountEmail = cleaned;
      anyChanged = true;
    }
  }

  if (patch.syncFolderPath !== undefined) {
    const cleaned =
      patch.syncFolderPath === null || patch.syncFolderPath.trim() === ''
        ? null
        : patch.syncFolderPath.trim();
    if (cleaned !== current.syncFolderPath) {
      next.syncFolderPath = cleaned;
      anyChanged = true;
    }
  }

  if (patch.autoSyncEnabled !== undefined) {
    if (typeof patch.autoSyncEnabled !== 'boolean') {
      throw new Error('autoSyncEnabled phải là kiểu boolean.');
    }
    if (patch.autoSyncEnabled !== current.autoSyncEnabled) {
      next.autoSyncEnabled = patch.autoSyncEnabled;
      anyChanged = true;
    }
  }

  if (patch.autoSyncIntervalMinutes !== undefined) {
    if (
      typeof patch.autoSyncIntervalMinutes !== 'number' ||
      !Number.isInteger(patch.autoSyncIntervalMinutes) ||
      patch.autoSyncIntervalMinutes < 5 ||
      patch.autoSyncIntervalMinutes > 180
    ) {
      throw new Error('Chu kỳ tự động đồng bộ phải từ 5 đến 180 phút.');
    }
    if (patch.autoSyncIntervalMinutes !== current.autoSyncIntervalMinutes) {
      next.autoSyncIntervalMinutes = patch.autoSyncIntervalMinutes;
      anyChanged = true;
    }
  }

  if (!anyChanged) {
    return current;
  }

  const nextHasPendingChanges = syncableChanged
    ? 1
    : current.hasPendingChanges
      ? 1
      : 0;

  db.prepare(
    `UPDATE app_settings
     SET device_name = ?,
         display_name = ?,
         default_lang = ?,
         study_goal_note = ?,
         daily_new_limit_en = ?,
         daily_new_limit_fr = ?,
         daily_review_limit_en = ?,
         daily_review_limit_fr = ?,
         require_due_before_new = ?,
         requeue_mode = ?,
         day_reset_hour = ?,
         tts_rate = ?,
         sync_provider = ?,
         google_account_email = ?,
         sync_folder_path = ?,
         auto_sync_enabled = ?,
         auto_sync_interval_minutes = ?,
         has_pending_changes = ?,
         settings_updated_at_json = ?,
         updated_at = ?
     WHERE id = 1`
  ).run(
    next.deviceName,
    next.displayName,
    next.defaultLang,
    next.studyGoalNote,
    next.dailyNewLimitEn,
    next.dailyNewLimitFr,
    next.dailyReviewLimitEn,
    next.dailyReviewLimitFr,
    next.requireDueBeforeNew ? 1 : 0,
    next.requeueMode,
    next.dayResetHour,
    next.ttsRate,
    next.syncProvider,
    next.googleAccountEmail,
    next.syncFolderPath,
    next.autoSyncEnabled ? 1 : 0,
    next.autoSyncIntervalMinutes,
    nextHasPendingChanges,
    JSON.stringify(nextTimestamps),
    nowIso
  );

  return getSettings(db);
}
