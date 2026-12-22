import {
  generateUuid,
  type SqlDatabasePort,
  withTransaction,
} from '../../shared/sql-port';
import type {
  AppSettingsDTO,
  Language,
  PhraseHighlight,
  ReviewGrade,
  SentenceRole,
  SentenceToken,
  SrsState,
  StudyStatus,
  SyncableSettingKey,
  SyncBackupPayload,
  SyncBackupPhrase,
  SyncBackupReviewLog,
  SyncBackupSentence,
  SyncBackupVocabItem,
  SyncConflictCardSnapshot,
  SyncConflictChoice,
  SyncConflictItemDTO,
  SyncConflictKind,
  SyncMergeResultDTO,
  SyncMeta,
  SyncPreviewDTO,
} from '../../shared/types';
import { calculateNextSrsState, createInitialSrsState } from '../../shared/srs';
import { syncPairNextReviewAt } from '../repositories/sentence.repo';
import { getSettings } from '../repositories/settings.repo';

export const SYNC_SCHEMA_VERSION = 1;

interface DbSentenceRow {
  id: number;
  sync_uid: string | null;
  external_id: string | null;
  lang: Language;
  sentence_role: SentenceRole;
  has_answer: number;
  pair_group_id: string | null;
  pair_order: number;
  vi_text: string;
  target_text: string;
  tokens_json: string;
  target_dedup_key: string;
  vi_dedup_key: string;
  content_hash: string;
  search_norm: string;
  note: string | null;
  status: StudyStatus;
  memory_level: number;
  repetition_count: number;
  interval_days: number;
  ease_factor: number;
  lapse_count: number;
  created_at: string;
  last_reviewed_at: string | null;
  next_review_at: string;
  content_updated_at: string | null;
  deleted_at: string | null;
  synced_content_hash?: string | null;
  synced_deleted_at?: string | null;
}

interface DbVocabRow {
  id: number;
  lang: Language;
  item_type: 'WORD' | 'PHRASE';
  base_target: string;
  base_target_norm: string;
  base_vi: string;
  created_at: string;
}

interface DbPhraseRow {
  id: number;
  sentence_id: number;
  vocab_id: number | null;
  color_slot: number;
  vi_highlight_text: string;
  vi_start_idx: number;
  vi_end_idx: number;
  target_phrase_text: string;
  target_word_indices_json: string;
  vocab_lang?: Language | null;
  vocab_norm?: string | null;
}

interface DbReviewLogRow {
  id: number;
  log_uid: string | null;
  sentence_id: number;
  sentence_sync_uid?: string | null;
  reviewed_at: string;
  grade: number;
  hints_used_count: number;
  wrong_words_json: string;
  duration_ms: number;
  device_id: string | null;
}

function compareIso(a: string | null | undefined, b: string | null | undefined): number {
  const ta = a ? Date.parse(a) : 0;
  const tb = b ? Date.parse(b) : 0;
  const na = Number.isFinite(ta) ? ta : 0;
  const nb = Number.isFinite(tb) ? tb : 0;
  if (na === nb) return 0;
  return na > nb ? 1 : -1;
}

export function validateBackupPayload(raw: unknown): SyncBackupPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Gói Backup/Sync không phải là JSON object hợp lệ.');
  }
  const obj = raw as Partial<SyncBackupPayload>;
  if (obj.schemaVersion !== SYNC_SCHEMA_VERSION) {
    throw new Error(
      `Phiên bản schemaVersion không được hỗ trợ (${String(obj.schemaVersion)}). Yêu cầu schemaVersion = ${SYNC_SCHEMA_VERSION}.`
    );
  }
  if (!obj.settings || typeof obj.settings !== 'object') {
    throw new Error('Thiếu mục settings trong gói Backup/Sync.');
  }
  if (!Array.isArray(obj.vocabItems)) {
    throw new Error('Thiếu hoặc sai định dạng vocabItems.');
  }
  if (!Array.isArray(obj.sentences)) {
    throw new Error('Thiếu hoặc sai định dạng sentences.');
  }
  if (!Array.isArray(obj.reviewLogs)) {
    throw new Error('Thiếu hoặc sai định dạng reviewLogs.');
  }
  return obj as SyncBackupPayload;
}

export function buildBackupPayload(
  db: SqlDatabasePort,
  now: Date = new Date()
): SyncBackupPayload {
  const settings = getSettings(db);

  const vocabRows = db
    .prepare('SELECT * FROM vocab_items ORDER BY lang ASC, base_target_norm ASC')
    .all() as unknown as DbVocabRow[];

  const vocabItems: SyncBackupVocabItem[] = vocabRows.map((v) => ({
    lang: v.lang,
    itemType: v.item_type,
    baseTarget: v.base_target,
    baseTargetNorm: v.base_target_norm,
    baseVi: v.base_vi,
    createdAt: v.created_at,
  }));

  const sentenceRows = db
    .prepare('SELECT * FROM sentences ORDER BY id ASC')
    .all() as unknown as DbSentenceRow[];

  const phraseRows = db
    .prepare(
      `SELECT sp.*, v.lang AS vocab_lang, v.base_target_norm AS vocab_norm
       FROM sentence_phrases sp
       LEFT JOIN vocab_items v ON v.id = sp.vocab_id
       ORDER BY sp.sentence_id ASC, sp.color_slot ASC, sp.id ASC`
    )
    .all() as unknown as DbPhraseRow[];

  const phrasesBySid = new Map<number, SyncBackupPhrase[]>();
  for (const pr of phraseRows) {
    const sid = Number(pr.sentence_id);
    const list = phrasesBySid.get(sid) ?? [];
    list.push({
      vocabLang: pr.vocab_lang ?? undefined,
      vocabBaseTargetNorm: pr.vocab_norm ?? null,
      colorSlot: Number(pr.color_slot),
      viHighlightText: pr.vi_highlight_text,
      viStartIdx: Number(pr.vi_start_idx),
      viEndIdx: Number(pr.vi_end_idx),
      targetPhraseText: pr.target_phrase_text,
      targetWordIndices: JSON.parse(pr.target_word_indices_json) as number[],
    });
    phrasesBySid.set(sid, list);
  }

  const sentences: SyncBackupSentence[] = sentenceRows.map((r) => ({
    syncUid: r.sync_uid || generateUuid(),
    externalId: r.external_id ?? null,
    lang: r.lang,
    sentenceRole: r.sentence_role,
    hasAnswer: Number(r.has_answer) === 1,
    pairGroupId: r.pair_group_id ?? null,
    pairOrder: (Number(r.pair_order) === 2 ? 2 : 1) as 1 | 2,
    viText: r.vi_text,
    targetText: r.target_text,
    tokens: JSON.parse(r.tokens_json) as SentenceToken[],
    targetDedupKey: r.target_dedup_key,
    viDedupKey: r.vi_dedup_key,
    contentHash: r.content_hash,
    searchNorm: r.search_norm,
    note: r.note ?? null,
    phrases: phrasesBySid.get(Number(r.id)) ?? [],
    status: r.status,
    memoryLevel: Number(r.memory_level),
    repetitionCount: Number(r.repetition_count),
    intervalDays: Number(r.interval_days),
    easeFactor: Number(r.ease_factor),
    lapseCount: Number(r.lapse_count),
    createdAt: r.created_at,
    lastReviewedAt: r.last_reviewed_at ?? null,
    nextReviewAt: r.next_review_at,
    contentUpdatedAt: r.content_updated_at ?? r.created_at,
    deletedAt: r.deleted_at ?? null,
  }));

  const logRows = db
    .prepare(
      `SELECT rl.*, s.sync_uid AS sentence_sync_uid
       FROM review_logs rl
       JOIN sentences s ON s.id = rl.sentence_id
       ORDER BY rl.reviewed_at ASC, rl.id ASC`
    )
    .all() as unknown as DbReviewLogRow[];

  const reviewLogs: SyncBackupReviewLog[] = logRows
    .filter((l) => Boolean(l.sentence_sync_uid))
    .map((l) => ({
      logUid: l.log_uid || generateUuid(),
      sentenceSyncUid: l.sentence_sync_uid!,
      reviewedAt: l.reviewed_at,
      grade: Number(l.grade) as ReviewGrade,
      hintsUsedCount: Number(l.hints_used_count),
      wrongWords: JSON.parse(l.wrong_words_json || '[]') as string[],
      durationMs: Number(l.duration_ms),
      deviceId: l.device_id ?? null,
    }));

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    profileId: settings.profileId,
    deviceId: settings.deviceId,
    deviceName: settings.deviceName,
    settings: {
      displayName: settings.displayName,
      defaultLang: settings.defaultLang,
      studyGoalNote: settings.studyGoalNote,
      dailyNewLimitEn: settings.dailyNewLimitEn,
      dailyNewLimitFr: settings.dailyNewLimitFr,
      dailyReviewLimitEn: settings.dailyReviewLimitEn,
      dailyReviewLimitFr: settings.dailyReviewLimitFr,
      requireDueBeforeNew: settings.requireDueBeforeNew,
      requeueMode: settings.requeueMode,
      dayResetHour: settings.dayResetHour,
      ttsRate: settings.ttsRate,
      settingsUpdatedAt: settings.settingsUpdatedAt,
    },
    vocabItems,
    sentences,
    reviewLogs,
  };
}

const SYNCABLE_KEY_TO_COLUMN: Record<SyncableSettingKey, string> = {
  displayName: 'display_name',
  defaultLang: 'default_lang',
  studyGoalNote: 'study_goal_note',
  dailyNewLimitEn: 'daily_new_limit_en',
  dailyNewLimitFr: 'daily_new_limit_fr',
  dailyReviewLimitEn: 'daily_review_limit_en',
  dailyReviewLimitFr: 'daily_review_limit_fr',
  requireDueBeforeNew: 'require_due_before_new',
  requeueMode: 'requeue_mode',
  dayResetHour: 'day_reset_hour',
  ttsRate: 'tts_rate',
};

function mergeSettingsLww(
  db: SqlDatabasePort,
  remote: SyncBackupPayload,
  nowIso: string
): number {
  const local = getSettings(db);
  const remoteTs = remote.settings.settingsUpdatedAt ?? {};
  const localTs = local.settingsUpdatedAt ?? {};
  const mergedTs: Partial<Record<SyncableSettingKey, string>> = { ...localTs };

  const updates: string[] = [];
  const params: Array<string | number | null> = [];
  let fieldsUpdated = 0;

  const keys = Object.keys(SYNCABLE_KEY_TO_COLUMN) as SyncableSettingKey[];
  for (const key of keys) {
    const rVal = remote.settings[key];
    if (rVal === undefined) continue;

    const rTime = remoteTs[key] ?? null;
    const lTime = localTs[key] ?? null;

    // Bên nào có timestamp mới hơn thì thắng
    if (rTime && compareIso(rTime, lTime) > 0) {
      const col = SYNCABLE_KEY_TO_COLUMN[key];
      const dbVal =
        typeof rVal === 'boolean' ? (rVal ? 1 : 0) : (rVal as string | number | null);
      updates.push(`${col} = ?`);
      params.push(dbVal);
      mergedTs[key] = rTime;
      fieldsUpdated++;
    }
  }

  if (fieldsUpdated > 0) {
    updates.push('settings_updated_at_json = ?', 'updated_at = ?');
    params.push(JSON.stringify(mergedTs), nowIso);
    db.prepare(`UPDATE app_settings SET ${updates.join(', ')} WHERE id = 1`).run(
      ...params
    );
  }

  return fieldsUpdated;
}

function replacePhrasesForSentence(
  db: SqlDatabasePort,
  sentenceId: number,
  lang: Language,
  phrases: SyncBackupPhrase[],
  vocabIdMap: Map<string, number>
): void {
  db.prepare('DELETE FROM sentence_phrases WHERE sentence_id = ?').run(sentenceId);
  const insertStmt = db.prepare(
    `INSERT INTO sentence_phrases (
       sentence_id, vocab_id, color_slot,
       vi_highlight_text, vi_start_idx, vi_end_idx,
       target_phrase_text, target_word_indices_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const p of phrases) {
    const vocabKey = p.vocabBaseTargetNorm
      ? `${p.vocabLang ?? lang}::${p.vocabBaseTargetNorm}`
      : null;
    const vocabId = vocabKey ? (vocabIdMap.get(vocabKey) ?? null) : null;
    insertStmt.run(
      sentenceId,
      vocabId,
      p.colorSlot,
      p.viHighlightText,
      p.viStartIdx,
      p.viEndIdx,
      p.targetPhraseText,
      JSON.stringify(p.targetWordIndices)
    );
  }
}

function applySrsToSentence(db: SqlDatabasePort, sentenceId: number, srs: SrsState): void {
  db.prepare(
    `UPDATE sentences
     SET status = ?,
         memory_level = ?,
         repetition_count = ?,
         interval_days = ?,
         ease_factor = ?,
         lapse_count = ?,
         last_reviewed_at = ?,
         next_review_at = ?
     WHERE id = ?`
  ).run(
    srs.status,
    srs.memoryLevel,
    srs.repetitionCount,
    srs.intervalDays,
    srs.easeFactor,
    srs.lapseCount,
    srs.lastReviewedAt,
    srs.nextReviewAt,
    sentenceId
  );
}

function replaySrsForSentence(
  db: SqlDatabasePort,
  sentenceId: number,
  createdAtIso: string
): SrsState {
  const logs = db
    .prepare(
      `SELECT reviewed_at, grade, log_uid
       FROM review_logs
       WHERE sentence_id = ?
       ORDER BY reviewed_at ASC, log_uid ASC`
    )
    .all(sentenceId) as Array<{
    reviewed_at: string;
    grade: number;
    log_uid: string | null;
  }>;

  const startDate = new Date(createdAtIso);
  let state = createInitialSrsState(
    Number.isFinite(startDate.getTime()) ? startDate : new Date()
  );

  for (const log of logs) {
    const reviewDate = new Date(log.reviewed_at);
    const grade = Math.min(4, Math.max(1, Number(log.grade))) as ReviewGrade;
    state = calculateNextSrsState(
      state,
      grade,
      Number.isFinite(reviewDate.getTime()) ? reviewDate : new Date()
    );
  }

  applySrsToSentence(db, sentenceId, state);
  return state;
}

function loadLocalPhrasesBySentenceId(
  db: SqlDatabasePort
): Map<number, PhraseHighlight[]> {
  const phraseRows = db
    .prepare(
      `SELECT sp.*, v.base_vi, v.base_target
       FROM sentence_phrases sp
       LEFT JOIN vocab_items v ON v.id = sp.vocab_id
       ORDER BY sp.sentence_id ASC, sp.color_slot ASC, sp.id ASC`
    )
    .all() as unknown as Array<
    DbPhraseRow & { base_vi?: string | null; base_target?: string | null }
  >;

  const map = new Map<number, PhraseHighlight[]>();
  for (const pr of phraseRows) {
    const sid = Number(pr.sentence_id);
    const list = map.get(sid) ?? [];
    list.push({
      id: Number(pr.id),
      vocabId: pr.vocab_id !== null ? Number(pr.vocab_id) : null,
      colorSlot: Number(pr.color_slot),
      viHighlightText: pr.vi_highlight_text,
      viStartIdx: Number(pr.vi_start_idx),
      viEndIdx: Number(pr.vi_end_idx),
      targetPhraseText: pr.target_phrase_text,
      targetWordIndices: JSON.parse(pr.target_word_indices_json) as number[],
      baseVi: pr.base_vi ?? undefined,
      baseTarget: pr.base_target ?? undefined,
    });
    map.set(sid, list);
  }
  return map;
}

type ThreeWayClassification =
  | 'UNCHANGED'
  | 'FAST_FORWARD_PULL_UPDATE'
  | 'FAST_FORWARD_PULL_DELETE'
  | 'FAST_FORWARD_PUSH_UPDATE'
  | 'FAST_FORWARD_PUSH_DELETE'
  | 'CONFLICT';

function classifyThreeWaySentence(
  local: DbSentenceRow,
  remote: SyncBackupSentence
): { status: ThreeWayClassification; conflictKind?: SyncConflictKind } {
  const localDeleted = Boolean(local.deleted_at);
  const remoteDeleted = Boolean(remote.deletedAt);
  const sameState =
    local.content_hash === remote.contentHash &&
    localDeleted === remoteDeleted &&
    local.sentence_role === remote.sentenceRole &&
    Number(local.has_answer) === (remote.hasAnswer ? 1 : 0);

  if (sameState) {
    return { status: 'UNCHANGED' };
  }

  const baseHash = local.synced_content_hash ?? null;
  const baseDeleted = Boolean(local.synced_deleted_at);
  const hasBaseline = baseHash !== null;

  if (hasBaseline) {
    const localChanged =
      local.content_hash !== baseHash || localDeleted !== baseDeleted;
    const remoteChanged =
      remote.contentHash !== baseHash || remoteDeleted !== baseDeleted;

    if (!localChanged && remoteChanged) {
      return {
        status: remoteDeleted
          ? 'FAST_FORWARD_PULL_DELETE'
          : 'FAST_FORWARD_PULL_UPDATE',
      };
    }

    if (localChanged && !remoteChanged) {
      return {
        status: localDeleted
          ? 'FAST_FORWARD_PUSH_DELETE'
          : 'FAST_FORWARD_PUSH_UPDATE',
      };
    }

    // Cả 2 bên đều thay đổi so với lần sync gần nhất -> Xung đột thật!
    if (localDeleted && !remoteDeleted) {
      return { status: 'CONFLICT', conflictKind: 'delete_vs_edit' };
    }
    if (!localDeleted && remoteDeleted) {
      return { status: 'CONFLICT', conflictKind: 'edit_vs_delete' };
    }
    return { status: 'CONFLICT', conflictKind: 'edit_vs_edit' };
  }

  // Chưa có mốc baseline (lần đầu ghép 2 máy đã có sẵn cùng 1 câu khác nội dung)
  if (localDeleted && !remoteDeleted) {
    return { status: 'CONFLICT', conflictKind: 'delete_vs_edit' };
  }
  if (!localDeleted && remoteDeleted) {
    return { status: 'CONFLICT', conflictKind: 'edit_vs_delete' };
  }
  return { status: 'CONFLICT', conflictKind: 'first_sync_mismatch' };
}

function buildLocalConflictSnapshot(
  row: DbSentenceRow,
  phrases: PhraseHighlight[]
): SyncConflictCardSnapshot {
  return {
    viText: row.vi_text,
    targetText: row.target_text,
    phrases,
    note: row.note ?? null,
    sentenceRole: row.sentence_role,
    hasAnswer: Number(row.has_answer) === 1,
    deletedAt: row.deleted_at ?? null,
    contentUpdatedAt: row.content_updated_at ?? row.created_at,
    status: row.status,
    memoryLevel: Number(row.memory_level),
    repetitionCount: Number(row.repetition_count),
  };
}

function buildRemoteConflictSnapshot(
  rs: SyncBackupSentence
): SyncConflictCardSnapshot {
  return {
    viText: rs.viText,
    targetText: rs.targetText,
    phrases: (rs.phrases ?? []).map((p) => ({
      colorSlot: p.colorSlot,
      viHighlightText: p.viHighlightText,
      viStartIdx: p.viStartIdx,
      viEndIdx: p.viEndIdx,
      targetPhraseText: p.targetPhraseText,
      targetWordIndices: p.targetWordIndices,
    })),
    note: rs.note ?? null,
    sentenceRole: rs.sentenceRole,
    hasAnswer: Boolean(rs.hasAnswer),
    deletedAt: rs.deletedAt ?? null,
    contentUpdatedAt: rs.contentUpdatedAt ?? rs.createdAt,
    status: rs.status,
    memoryLevel: rs.memoryLevel,
    repetitionCount: rs.repetitionCount,
  };
}

/**
 * Cập nhật mốc `synced_content_hash` & `synced_deleted_at` sau khi đồng bộ thành công.
 * Nếu truyền `onlySentenceIds`, chỉ đánh dấu những câu đó; mặc định đánh dấu toàn bộ bảng `sentences`.
 */
export function snapshotSyncedHashes(
  db: SqlDatabasePort,
  onlySentenceIds?: number[]
): void {
  if (!onlySentenceIds) {
    db.exec(
      `UPDATE sentences
       SET synced_content_hash = content_hash,
           synced_deleted_at = deleted_at;`
    );
    return;
  }
  if (onlySentenceIds.length === 0) return;
  const stmt = db.prepare(
    `UPDATE sentences
     SET synced_content_hash = content_hash,
         synced_deleted_at = deleted_at
     WHERE id = ?`
  );
  for (const id of onlySentenceIds) {
    stmt.run(id);
  }
}

/**
 * Phân tích thay đổi 3 chiều (Dry-run, KHÔNG ghi vào DB) giữa dữ liệu Local và gói Cloud trên Drive.
 * Chỉ gắn cờ `conflicts` khi có **Xung đột thật (True Conflict)** — thay đổi 1 chiều sẽ tự động fast-forward.
 */
export function analyzeSyncDiff(
  db: SqlDatabasePort,
  remoteInput: SyncBackupPayload | null,
  remoteMeta: SyncMeta | null = null
): SyncPreviewDTO {
  const settings = getSettings(db);
  const localRows = db
    .prepare('SELECT * FROM sentences ORDER BY id ASC')
    .all() as unknown as DbSentenceRow[];

  if (!remoteInput) {
    const activeLocal = localRows.filter((r) => !r.deleted_at);
    return {
      hasRemoteData: false,
      remoteMeta,
      remoteRevision: remoteMeta?.revision ?? null,
      localDeviceName: settings.deviceName,
      remoteDeviceName: remoteMeta?.deviceName ?? null,
      incomingNewCount: 0,
      outgoingNewCount: activeLocal.length,
      autoPullUpdateCount: 0,
      autoPushUpdateCount: 0,
      autoPullDeleteCount: 0,
      autoPushDeleteCount: 0,
      incomingReviewLogsCount: 0,
      conflicts: [],
    };
  }

  const remote = validateBackupPayload(remoteInput);
  const localPhrasesById = loadLocalPhrasesBySentenceId(db);

  const localBySyncUid = new Map<string, DbSentenceRow>();
  const localByTargetDedupActive = new Map<string, DbSentenceRow>();
  for (const row of localRows) {
    if (row.sync_uid) localBySyncUid.set(row.sync_uid, row);
    if (!row.deleted_at && !localByTargetDedupActive.has(row.target_dedup_key)) {
      localByTargetDedupActive.set(row.target_dedup_key, row);
    }
  }

  const matchedLocalIds = new Set<number>();
  let incomingNewCount = 0;
  let autoPullUpdateCount = 0;
  let autoPushUpdateCount = 0;
  let autoPullDeleteCount = 0;
  let autoPushDeleteCount = 0;
  const conflicts: SyncConflictItemDTO[] = [];

  for (const rs of remote.sentences) {
    // Chỉ khớp bằng `sync_uid`, fallback an toàn sang `target_dedup_key` (còn sống). Bỏ hẳn fallback `external_id`!
    const matchedLocal =
      localBySyncUid.get(rs.syncUid) ??
      (!rs.deletedAt ? localByTargetDedupActive.get(rs.targetDedupKey) : undefined);

    if (!matchedLocal) {
      if (!rs.deletedAt) {
        incomingNewCount++;
      }
      continue;
    }

    matchedLocalIds.add(Number(matchedLocal.id));
    const classified = classifyThreeWaySentence(matchedLocal, rs);

    switch (classified.status) {
      case 'UNCHANGED':
        break;
      case 'FAST_FORWARD_PULL_UPDATE':
        autoPullUpdateCount++;
        break;
      case 'FAST_FORWARD_PULL_DELETE':
        autoPullDeleteCount++;
        break;
      case 'FAST_FORWARD_PUSH_UPDATE':
        autoPushUpdateCount++;
        break;
      case 'FAST_FORWARD_PUSH_DELETE':
        autoPushDeleteCount++;
        break;
      case 'CONFLICT':
        conflicts.push({
          conflictKey: rs.syncUid,
          lang: rs.lang,
          pairGroupId: matchedLocal.pair_group_id ?? rs.pairGroupId ?? null,
          pairOrder: (Number(matchedLocal.pair_order) === 2 ? 2 : 1) as 1 | 2,
          kind: classified.conflictKind ?? 'edit_vs_edit',
          local: buildLocalConflictSnapshot(
            matchedLocal,
            localPhrasesById.get(Number(matchedLocal.id)) ?? []
          ),
          remote: buildRemoteConflictSnapshot(rs),
        });
        break;
    }
  }

  // Sắp xếp xung đột để các câu thuộc cùng pair_group_id nằm liền kề (pair_order 1 -> 2)
  conflicts.sort((a, b) => {
    const ga = a.pairGroupId ?? a.conflictKey;
    const gb = b.pairGroupId ?? b.conflictKey;
    if (ga !== gb) return ga.localeCompare(gb);
    return a.pairOrder - b.pairOrder;
  });

  let outgoingNewCount = 0;
  for (const row of localRows) {
    if (!matchedLocalIds.has(Number(row.id)) && !row.deleted_at) {
      outgoingNewCount++;
    }
  }

  const allLocalLogUids = new Set(
    (
      db
        .prepare('SELECT log_uid FROM review_logs WHERE log_uid IS NOT NULL')
        .all() as Array<{ log_uid: string }>
    ).map((r) => r.log_uid)
  );
  let incomingReviewLogsCount = 0;
  for (const rl of remote.reviewLogs) {
    if (!allLocalLogUids.has(rl.logUid)) {
      incomingReviewLogsCount++;
    }
  }

  return {
    hasRemoteData: true,
    remoteMeta,
    remoteRevision: remoteMeta?.revision ?? null,
    localDeviceName: settings.deviceName,
    remoteDeviceName: remote.deviceName ?? remoteMeta?.deviceName ?? null,
    incomingNewCount,
    outgoingNewCount,
    autoPullUpdateCount,
    autoPushUpdateCount,
    autoPullDeleteCount,
    autoPushDeleteCount,
    incomingReviewLogsCount,
    conflicts,
  };
}

export interface MergeBackupOptions {
  mode?: 'merge' | 'replace';
  resolutions?: Record<string, SyncConflictChoice>;
  /**
   * Nếu `true`, tự động cập nhật `synced_content_hash` cho các câu đã hợp nhất khớp với remote
   * (dùng khi Pull hoặc Push hoàn tất).
   */
  updateSyncedBaseline?: boolean;
}

/**
 * Hợp nhất hoặc khôi phục gói Backup/Sync vào SQLite trong **1 Transaction duy nhất**.
 */
export function mergeBackupIntoDb(
  db: SqlDatabasePort,
  remoteInput: SyncBackupPayload,
  options: MergeBackupOptions = {},
  now: Date = new Date()
): SyncMergeResultDTO {
  const remote = validateBackupPayload(remoteInput);
  const mode = options.mode ?? 'merge';
  const nowIso = now.toISOString();

  return withTransaction(db, () => {
    const result: SyncMergeResultDTO = {
      mode,
      settingsFieldsUpdated: 0,
      vocabInserted: 0,
      sentencesInserted: 0,
      sentencesUpdated: 0,
      sentencesSoftDeleted: 0,
      reviewLogsInserted: 0,
      srsReplayedCount: 0,
    };

    if (mode === 'replace') {
      db.exec('DELETE FROM review_logs;');
      db.exec('DELETE FROM sentence_phrases;');
      db.exec('DELETE FROM sentences;');
      db.exec('DELETE FROM vocab_items;');

      // Cập nhật cài đặt syncable (giữ nguyên device_id, device_name, sync_folder_path, auto_sync_enabled)
      const s = remote.settings;
      db.prepare(
        `UPDATE app_settings
         SET display_name = ?,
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
             settings_updated_at_json = ?,
             updated_at = ?
         WHERE id = 1`
      ).run(
        s.displayName ?? 'Bạn',
        s.defaultLang === 'fr' ? 'fr' : 'en',
        s.studyGoalNote ?? null,
        Number(s.dailyNewLimitEn ?? 15),
        Number(s.dailyNewLimitFr ?? 15),
        Number(s.dailyReviewLimitEn ?? 0),
        Number(s.dailyReviewLimitFr ?? 0),
        s.requireDueBeforeNew === false ? 0 : 1,
        s.requeueMode === 'before_new_cards' ? 'before_new_cards' : 'end_of_session',
        Number(s.dayResetHour ?? 4),
        Number(s.ttsRate ?? 1.0),
        JSON.stringify(s.settingsUpdatedAt ?? {}),
        nowIso
      );
      result.settingsFieldsUpdated = Object.keys(SYNCABLE_KEY_TO_COLUMN).length;
    } else {
      result.settingsFieldsUpdated = mergeSettingsLww(db, remote, nowIso);
    }

    // 1. Upsert vocab_items
    const vocabIdMap = new Map<string, number>();
    const existingVocab = db
      .prepare('SELECT id, lang, base_target_norm FROM vocab_items')
      .all() as Array<{ id: number; lang: Language; base_target_norm: string }>;
    for (const v of existingVocab) {
      vocabIdMap.set(`${v.lang}::${v.base_target_norm}`, Number(v.id));
    }

    const insertVocabStmt = db.prepare(
      `INSERT INTO vocab_items (lang, item_type, base_target, base_target_norm, base_vi, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const v of remote.vocabItems) {
      const key = `${v.lang}::${v.baseTargetNorm}`;
      if (!vocabIdMap.has(key)) {
        const res = insertVocabStmt.run(
          v.lang,
          v.itemType === 'WORD' ? 'WORD' : 'PHRASE',
          v.baseTarget,
          v.baseTargetNorm,
          v.baseVi,
          v.createdAt || nowIso
        );
        vocabIdMap.set(key, Number(res.lastInsertRowid));
        result.vocabInserted++;
      }
    }

    // 2. Match & merge sentences
    const localRows = db
      .prepare('SELECT * FROM sentences')
      .all() as unknown as DbSentenceRow[];

    const localBySyncUid = new Map<string, DbSentenceRow>();
    const localByTargetDedupActive = new Map<string, DbSentenceRow>();

    for (const row of localRows) {
      if (row.sync_uid) localBySyncUid.set(row.sync_uid, row);
      if (!row.deleted_at && !localByTargetDedupActive.has(row.target_dedup_key)) {
        localByTargetDedupActive.set(row.target_dedup_key, row);
      }
    }

    // Maps remote sentenceSyncUid -> local sentenceId
    const syncUidToLocalId = new Map<string, number>();
    const remoteSentenceMap = new Map<string, SyncBackupSentence>();
    const localSentenceCreatedAt = new Map<number, string>();
    const localSentenceLastReviewed = new Map<number, string | null>();
    const affectedPairGroups = new Set<string>();
    const syncedBaselineIds: number[] = [];

    // Track local existing log_uids per sentence before inserting remote logs
    const existingLogUidsBySentence = new Map<number, Set<string>>();
    const allLocalLogs = db
      .prepare('SELECT sentence_id, log_uid FROM review_logs WHERE log_uid IS NOT NULL')
      .all() as Array<{ sentence_id: number; log_uid: string }>;
    const allLocalLogUidSet = new Set<string>();
    for (const l of allLocalLogs) {
      const sid = Number(l.sentence_id);
      const set = existingLogUidsBySentence.get(sid) ?? new Set<string>();
      set.add(l.log_uid);
      existingLogUidsBySentence.set(sid, set);
      allLocalLogUidSet.add(l.log_uid);
    }

    const insertSentenceStmt = db.prepare(
      `INSERT INTO sentences (
         sync_uid, external_id, lang, sentence_role, has_answer, pair_group_id, pair_order,
         vi_text, target_text, tokens_json, target_dedup_key, vi_dedup_key,
         content_hash, search_norm, note,
         status, memory_level, repetition_count, interval_days, ease_factor, lapse_count,
         created_at, last_reviewed_at, next_review_at,
         content_updated_at, deleted_at, synced_content_hash, synced_deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const insertedRemoteOnlySentenceIds = new Set<number>();

    for (const rs of remote.sentences) {
      remoteSentenceMap.set(rs.syncUid, rs);

      // Khớp bằng `sync_uid` là chính, chỉ fallback `target_dedup_key` (còn sống). Bỏ hẳn fallback `external_id`!
      const matchedLocal =
        localBySyncUid.get(rs.syncUid) ??
        (!rs.deletedAt ? localByTargetDedupActive.get(rs.targetDedupKey) : undefined);

      if (!matchedLocal) {
        const res = insertSentenceStmt.run(
          rs.syncUid,
          rs.externalId,
          rs.lang,
          rs.sentenceRole,
          rs.hasAnswer ? 1 : 0,
          rs.pairGroupId,
          rs.pairOrder,
          rs.viText,
          rs.targetText,
          JSON.stringify(rs.tokens),
          rs.targetDedupKey,
          rs.viDedupKey,
          rs.contentHash,
          rs.searchNorm,
          rs.note,
          rs.status,
          rs.memoryLevel,
          rs.repetitionCount,
          rs.intervalDays,
          rs.easeFactor,
          rs.lapseCount,
          rs.createdAt || nowIso,
          rs.lastReviewedAt,
          rs.nextReviewAt || nowIso,
          rs.contentUpdatedAt ?? rs.createdAt ?? nowIso,
          rs.deletedAt ?? null,
          options.updateSyncedBaseline ? rs.contentHash : null,
          options.updateSyncedBaseline ? (rs.deletedAt ?? null) : null
        );
        const newId = Number(res.lastInsertRowid);
        replacePhrasesForSentence(db, newId, rs.lang, rs.phrases ?? [], vocabIdMap);
        syncUidToLocalId.set(rs.syncUid, newId);
        localSentenceCreatedAt.set(newId, rs.createdAt || nowIso);
        localSentenceLastReviewed.set(newId, rs.lastReviewedAt ?? null);
        insertedRemoteOnlySentenceIds.add(newId);
        if (rs.pairGroupId) affectedPairGroups.add(rs.pairGroupId);
        result.sentencesInserted++;
        continue;
      }

      const localId = Number(matchedLocal.id);
      syncUidToLocalId.set(rs.syncUid, localId);
      localSentenceCreatedAt.set(localId, matchedLocal.created_at);
      localSentenceLastReviewed.set(localId, matchedLocal.last_reviewed_at ?? null);

      if (matchedLocal.pair_group_id) affectedPairGroups.add(matchedLocal.pair_group_id);
      if (rs.pairGroupId) affectedPairGroups.add(rs.pairGroupId);

      const resolutionChoice = options.resolutions?.[rs.syncUid];
      const classified = classifyThreeWaySentence(matchedLocal, rs);
      const remoteContentTime = rs.contentUpdatedAt ?? rs.createdAt;
      const localContentTime = matchedLocal.content_updated_at ?? matchedLocal.created_at;

      const applyRemoteContent = (effectiveUpdatedAt: string, applyDeletedState: boolean) => {
        db.prepare(
          `UPDATE sentences
           SET external_id = COALESCE(?, external_id),
               sentence_role = ?,
               has_answer = ?,
               pair_group_id = ?,
               pair_order = ?,
               vi_text = ?,
               target_text = ?,
               tokens_json = ?,
               target_dedup_key = ?,
               vi_dedup_key = ?,
               content_hash = ?,
               search_norm = ?,
               note = ?,
               content_updated_at = ?,
               deleted_at = CASE WHEN ? = 1 THEN ? ELSE deleted_at END
           WHERE id = ?`
        ).run(
          rs.externalId,
          rs.sentenceRole,
          rs.hasAnswer ? 1 : 0,
          rs.pairGroupId,
          rs.pairOrder,
          rs.viText,
          rs.targetText,
          JSON.stringify(rs.tokens),
          rs.targetDedupKey,
          rs.viDedupKey,
          rs.contentHash,
          rs.searchNorm,
          rs.note,
          effectiveUpdatedAt,
          applyDeletedState ? 1 : 0,
          rs.deletedAt ?? null,
          localId
        );
        replacePhrasesForSentence(db, localId, rs.lang, rs.phrases ?? [], vocabIdMap);
        result.sentencesUpdated++;
        if (applyDeletedState && rs.deletedAt && !matchedLocal.deleted_at) {
          result.sentencesSoftDeleted++;
        }
      };

      if (resolutionChoice === 'keep_local') {
        // Người dùng chọn giữ bản trên máy: nâng timestamp mới nhất để thắng khi push lên Drive
        db.prepare(
          `UPDATE sentences
           SET content_updated_at = ?,
               deleted_at = CASE WHEN deleted_at IS NOT NULL THEN ? ELSE NULL END
           WHERE id = ?`
        ).run(nowIso, nowIso, localId);
      } else if (resolutionChoice === 'use_remote') {
        // Người dùng chọn lấy bản trên Drive (bao gồm cả trạng thái xóa hoặc khôi phục nếu đang bị xóa ở Local)
        const nextTs =
          compareIso(remoteContentTime, nowIso) > 0 ? remoteContentTime : nowIso;
        applyRemoteContent(nextTs, true);
        syncedBaselineIds.push(localId);
      } else if (classified.status === 'FAST_FORWARD_PULL_UPDATE') {
        applyRemoteContent(remoteContentTime, true);
        syncedBaselineIds.push(localId);
      } else if (classified.status === 'FAST_FORWARD_PULL_DELETE') {
        applyRemoteContent(remoteContentTime, true);
        syncedBaselineIds.push(localId);
      } else if (
        classified.status === 'FAST_FORWARD_PUSH_UPDATE' ||
        classified.status === 'FAST_FORWARD_PUSH_DELETE'
      ) {
        // Chỉ Local thay đổi so với lần sync trước -> giữ nguyên Local để đẩy lên Drive
      } else if (classified.status === 'UNCHANGED') {
        syncedBaselineIds.push(localId);
      } else {
        // Fallback LWW (khi gọi merge thủ công từ Import JSON Backup mà không truyền resolutions)
        if (compareIso(remoteContentTime, localContentTime) > 0) {
          applyRemoteContent(remoteContentTime, false);
        }
        if (rs.deletedAt && !matchedLocal.deleted_at) {
          if (compareIso(rs.deletedAt, localContentTime) >= 0) {
            db.prepare('UPDATE sentences SET deleted_at = ? WHERE id = ?').run(
              rs.deletedAt,
              localId
            );
            result.sentencesSoftDeleted++;
          }
        }
      }
    }

    // 3. Append-only union review_logs theo log_uid
    const remoteLogUidsByLocalSentence = new Map<number, Set<string>>();
    const sentencesWithNewRemoteLogs = new Set<number>();

    const insertLogStmt = db.prepare(
      `INSERT OR IGNORE INTO review_logs (
         sentence_id, reviewed_at, grade, hints_used_count, wrong_words_json, duration_ms,
         log_uid, device_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const rl of remote.reviewLogs) {
      const localSid = syncUidToLocalId.get(rl.sentenceSyncUid);
      if (localSid === undefined) continue;

      const rSet = remoteLogUidsByLocalSentence.get(localSid) ?? new Set<string>();
      rSet.add(rl.logUid);
      remoteLogUidsByLocalSentence.set(localSid, rSet);

      if (!allLocalLogUidSet.has(rl.logUid)) {
        insertLogStmt.run(
          localSid,
          rl.reviewedAt,
          rl.grade,
          Math.max(0, rl.hintsUsedCount),
          JSON.stringify(rl.wrongWords ?? []),
          Math.max(0, rl.durationMs),
          rl.logUid,
          rl.deviceId ?? remote.deviceId ?? null
        );
        allLocalLogUidSet.add(rl.logUid);
        sentencesWithNewRemoteLogs.add(localSid);
        result.reviewLogsInserted++;
      }
    }

    // 4. Resolution trạng thái SRS
    for (const [remoteSyncUid, rs] of remoteSentenceMap.entries()) {
      const localSid = syncUidToLocalId.get(remoteSyncUid);
      if (localSid === undefined) continue;
      if (insertedRemoteOnlySentenceIds.has(localSid)) continue;

      const localLogSet = existingLogUidsBySentence.get(localSid) ?? new Set<string>();
      const remoteLogSet = remoteLogUidsByLocalSentence.get(localSid) ?? new Set<string>();

      let hasLocalOnlyLog = false;
      for (const uid of localLogSet) {
        if (!remoteLogSet.has(uid)) {
          hasLocalOnlyLog = true;
          break;
        }
      }
      const hasNewRemoteLog = sentencesWithNewRemoteLogs.has(localSid);

      if (hasLocalOnlyLog && hasNewRemoteLog) {
        // Cả 2 máy đều có log mới -> Replay hàm thuần `calculateNextSrsState` để đạt trạng thái tất định
        const createdAt = localSentenceCreatedAt.get(localSid) ?? nowIso;
        replaySrsForSentence(db, localSid, createdAt);
        result.srsReplayedCount++;
      } else if (hasNewRemoteLog) {
        const localLast = localSentenceLastReviewed.get(localSid) ?? null;
        if (compareIso(rs.lastReviewedAt, localLast) >= 0) {
          applySrsToSentence(db, localSid, {
            status: rs.status,
            memoryLevel: rs.memoryLevel,
            repetitionCount: rs.repetitionCount,
            intervalDays: rs.intervalDays,
            easeFactor: rs.easeFactor,
            lapseCount: rs.lapseCount,
            lastReviewedAt: rs.lastReviewedAt,
            nextReviewAt: rs.nextReviewAt,
          });
        }
      }
    }

    // 5. Đồng bộ lại next_review_at = MIN cho các cặp Hỏi-Đáp bị ảnh hưởng
    for (const pairGroupId of affectedPairGroups) {
      syncPairNextReviewAt(db, pairGroupId);
    }

    if (options.updateSyncedBaseline && syncedBaselineIds.length > 0) {
      snapshotSyncedHashes(db, syncedBaselineIds);
    }

    return result;
  });
}

export function isLocalOnlySettingField(field: string): boolean {
  return [
    'deviceId',
    'deviceName',
    'syncProvider',
    'googleAccountEmail',
    'syncFolderPath',
    'autoSyncEnabled',
    'autoSyncIntervalMinutes',
  ].includes(field);
}

export type _Unused = AppSettingsDTO;
