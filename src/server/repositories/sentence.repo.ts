import {
  generateShortHex,
  generateUuid,
  type SqlDatabasePort,
  withTransaction,
} from '../../shared/sql-port';
import type {
  Language,
  LanguageStatsDTO,
  LanguageStatsItem,
  ParsedSentencePayload,
  PhraseHighlight,
  ReviewGrade,
  ReviewSubmitRequestDTO,
  ReviewSubmitResponseDTO,
  SentenceCardDTO,
  SentenceFilterMode,
  SentenceRole,
  SentenceToken,
  SrsState,
  StudyStatus,
} from '../../shared/types';
import {
  computeContentHash,
  computeSearchNorm,
  computeTargetDedupKey,
  computeViDedupKey,
  normalizeWords,
  parseSentenceWithPhrases,
  validatePhraseBrackets,
} from '../../shared/phrase-parser';
import {
  calculateNextSrsState,
  createInitialSrsState,
  getStudyDayStartIso,
} from '../../shared/srs';
import {
  countLearnedNewToday,
  countReviewedToday,
  getSettings,
  markPendingChanges,
} from './settings.repo';
import { upsertVocabItem } from './vocab.repo';

interface SentenceRow {
  id: number;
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
  sync_uid?: string | null;
  content_updated_at?: string | null;
  deleted_at?: string | null;
}

interface PhraseRow {
  id: number;
  sentence_id: number;
  vocab_id: number | null;
  color_slot: number;
  vi_highlight_text: string;
  vi_start_idx: number;
  vi_end_idx: number;
  target_phrase_text: string;
  target_word_indices_json: string;
  base_vi?: string | null;
  base_target?: string | null;
}

export function generatePairGroupId(prefix = 'QA'): string {
  return `${prefix}_${Date.now().toString(36)}_${generateShortHex(3)}`;
}

export function insertPhrasesAndVocab(
  db: SqlDatabasePort,
  sentenceId: number,
  lang: Language,
  parsed: ParsedSentencePayload,
  nowIso: string
): number {
  let vocabUpserted = 0;

  const insertPhraseStmt = db.prepare(
    `INSERT INTO sentence_phrases (
       sentence_id, vocab_id, color_slot,
       vi_highlight_text, vi_start_idx, vi_end_idx,
       target_phrase_text, target_word_indices_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const phrase of parsed.phrases) {
    const baseTarget = (phrase.baseTarget || phrase.targetPhraseText).trim();
    const baseVi = (phrase.baseVi || phrase.viHighlightText).trim();
    let vocabId: number | null = null;

    if (baseTarget && baseVi) {
      const upserted = upsertVocabItem(
        db,
        { lang, baseTarget, baseVi },
        nowIso
      );
      vocabId = upserted.id;
      vocabUpserted++;
    }

    insertPhraseStmt.run(
      sentenceId,
      vocabId,
      phrase.colorSlot,
      phrase.viHighlightText,
      phrase.viStartIdx,
      phrase.viEndIdx,
      phrase.targetPhraseText,
      JSON.stringify(phrase.targetWordIndices)
    );
  }

  for (const extra of parsed.extraVocabEntries) {
    upsertVocabItem(
      db,
      { lang, baseTarget: extra.baseTarget, baseVi: extra.baseVi },
      nowIso
    );
    vocabUpserted++;
  }

  return vocabUpserted;
}

export function hydrateSentenceCards(
  db: SqlDatabasePort,
  rows: SentenceRow[]
): SentenceCardDTO[] {
  if (rows.length === 0) return [];

  const ids = rows.map((r) => Number(r.id));
  const placeholders = ids.map(() => '?').join(',');
  const phraseRows = db
    .prepare(
      `SELECT sp.*, v.base_vi, v.base_target
       FROM sentence_phrases sp
       LEFT JOIN vocab_items v ON v.id = sp.vocab_id
       WHERE sp.sentence_id IN (${placeholders})
       ORDER BY sp.sentence_id ASC, sp.color_slot ASC, sp.id ASC`
    )
    .all(...ids) as unknown as PhraseRow[];

  const phrasesBySid = new Map<number, PhraseHighlight[]>();
  for (const pr of phraseRows) {
    const sid = Number(pr.sentence_id);
    const list = phrasesBySid.get(sid) ?? [];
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
    phrasesBySid.set(sid, list);
  }

  return rows.map((r) => ({
    id: Number(r.id),
    externalId: r.external_id ?? null,
    lang: r.lang,
    sentenceRole: r.sentence_role,
    hasAnswer: Number(r.has_answer) === 1,
    pairGroupId: r.pair_group_id ?? null,
    pairOrder: (Number(r.pair_order) === 2 ? 2 : 1) as 1 | 2,
    viText: r.vi_text,
    targetText: r.target_text,
    tokens: JSON.parse(r.tokens_json) as SentenceToken[],
    phrases: phrasesBySid.get(Number(r.id)) ?? [],
    note: r.note ?? null,
    status: r.status,
    memoryLevel: Number(r.memory_level),
    repetitionCount: Number(r.repetition_count),
    intervalDays: Number(r.interval_days),
    easeFactor: Number(r.ease_factor),
    lapseCount: Number(r.lapse_count),
    createdAt: r.created_at,
    lastReviewedAt: r.last_reviewed_at ?? null,
    nextReviewAt: r.next_review_at,
    syncUid: r.sync_uid ?? null,
    contentUpdatedAt: r.content_updated_at ?? r.created_at,
    deletedAt: r.deleted_at ?? null,
  }));
}

export function getSentenceById(
  db: SqlDatabasePort,
  id: number,
  includeDeleted: boolean = false
): SentenceCardDTO | null {
  const sql = includeDeleted
    ? 'SELECT * FROM sentences WHERE id = ?'
    : 'SELECT * FROM sentences WHERE id = ? AND deleted_at IS NULL';
  const row = db.prepare(sql).get(id) as unknown as SentenceRow | undefined;
  if (!row) return null;
  return hydrateSentenceCards(db, [row])[0];
}

export interface CreateSentenceInput {
  lang: Language;
  mode: 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR';
  externalId?: string | null;
  viText: string;
  targetText: string;
  phrasesText?: string | null;
  answerViText?: string | null;
  answerTargetText?: string | null;
  answerPhrasesText?: string | null;
  note?: string | null;
}

function insertSingleCardRecord(
  db: SqlDatabasePort,
  params: {
    externalId: string | null;
    lang: Language;
    sentenceRole: SentenceRole;
    hasAnswer: boolean;
    pairGroupId: string | null;
    pairOrder: 1 | 2;
    parsed: ParsedSentencePayload;
    note: string | null;
    now: Date;
  }
): number {
  const nowIso = params.now.toISOString();
  const initialSrs = createInitialSrsState(params.now);
  const targetDedupKey = computeTargetDedupKey(
    params.lang,
    params.sentenceRole,
    params.parsed.tokens
  );
  const viDedupKey = computeViDedupKey(
    params.lang,
    params.sentenceRole,
    params.parsed.cleanViText
  );
  const contentHash = computeContentHash({
    cleanViText: params.parsed.cleanViText,
    cleanTargetText: params.parsed.cleanTargetText,
    phrases: params.parsed.phrases,
    note: params.note,
    hasAnswer: params.hasAnswer,
  });
  const searchNorm = computeSearchNorm(
    params.parsed.cleanViText,
    params.parsed.cleanTargetText,
    params.note
  );

  const syncUid = generateUuid();
  const res = db
    .prepare(
      `INSERT INTO sentences (
         external_id, lang, sentence_role, has_answer, pair_group_id, pair_order,
         vi_text, target_text, tokens_json, target_dedup_key, vi_dedup_key,
         content_hash, search_norm, note,
         status, memory_level, repetition_count, interval_days, ease_factor, lapse_count,
         created_at, last_reviewed_at, next_review_at,
         sync_uid, content_updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    )
    .run(
      params.externalId,
      params.lang,
      params.sentenceRole,
      params.hasAnswer ? 1 : 0,
      params.pairGroupId,
      params.pairOrder,
      params.parsed.cleanViText,
      params.parsed.cleanTargetText,
      JSON.stringify(params.parsed.tokens),
      targetDedupKey,
      viDedupKey,
      contentHash,
      searchNorm,
      params.note ? params.note.trim() : null,
      initialSrs.status,
      initialSrs.memoryLevel,
      initialSrs.repetitionCount,
      initialSrs.intervalDays,
      initialSrs.easeFactor,
      initialSrs.lapseCount,
      nowIso,
      initialSrs.lastReviewedAt,
      initialSrs.nextReviewAt,
      syncUid,
      nowIso
    );

  const sentenceId = Number(res.lastInsertRowid);
  insertPhrasesAndVocab(db, sentenceId, params.lang, params.parsed, nowIso);
  return sentenceId;
}

/**
 * Tạo mới câu đơn (`STANDALONE`), câu hỏi chưa có câu trả lời (`QUESTION_ONLY`), hoặc cặp Hỏi–Đáp (`QA_PAIR`).
 */
export function createSentences(
  db: SqlDatabasePort,
  input: CreateSentenceInput,
  now: Date = new Date()
): SentenceCardDTO[] {
  return withTransaction(db, () => {
    const extId = input.externalId?.trim() || null;
    const note = input.note?.trim() || null;
    const bracketErr = validatePhraseBrackets(input.viText, input.targetText);
    if (bracketErr) {
      throw new Error(bracketErr);
    }

    const primaryParsed = parseSentenceWithPhrases(
      input.viText,
      input.targetText,
      input.phrasesText
    );
    if (primaryParsed.tokens.length === 0) {
      throw new Error('Câu ngoại ngữ không có từ hợp lệ nào.');
    }

    if (input.mode === 'STANDALONE') {
      const id = insertSingleCardRecord(db, {
        externalId: extId,
        lang: input.lang,
        sentenceRole: 'STANDALONE',
        hasAnswer: false,
        pairGroupId: null,
        pairOrder: 1,
        parsed: primaryParsed,
        note,
        now,
      });
      markPendingChanges(db);
      return [getSentenceById(db, id)!];
    }

    if (input.mode === 'QUESTION_ONLY') {
      const id = insertSingleCardRecord(db, {
        externalId: extId,
        lang: input.lang,
        sentenceRole: 'QUESTION',
        hasAnswer: false,
        pairGroupId: null,
        pairOrder: 1,
        parsed: primaryParsed,
        note,
        now,
      });
      markPendingChanges(db);
      return [getSentenceById(db, id)!];
    }

    // QA_PAIR
    if (!input.answerViText?.trim() || !input.answerTargetText?.trim()) {
      throw new Error('Cặp Hỏi - Đáp bắt buộc có đủ Câu trả lời Tiếng Việt và Ngoại ngữ.');
    }
    const ansBracketErr = validatePhraseBrackets(
      input.answerViText,
      input.answerTargetText,
      'Phần Câu trả lời'
    );
    if (ansBracketErr) {
      throw new Error(ansBracketErr);
    }
    const answerParsed = parseSentenceWithPhrases(
      input.answerViText,
      input.answerTargetText,
      input.answerPhrasesText ?? input.phrasesText
    );
    if (answerParsed.tokens.length === 0) {
      throw new Error('Câu trả lời ngoại ngữ không có từ hợp lệ nào.');
    }

    const pairGroupId = extId ? `QA_${input.lang}_${extId}` : generatePairGroupId();
    const qId = insertSingleCardRecord(db, {
      externalId: extId,
      lang: input.lang,
      sentenceRole: 'QUESTION',
      hasAnswer: true,
      pairGroupId,
      pairOrder: 1,
      parsed: primaryParsed,
      note,
      now,
    });
    const aId = insertSingleCardRecord(db, {
      externalId: extId,
      lang: input.lang,
      sentenceRole: 'ANSWER',
      hasAnswer: false,
      pairGroupId,
      pairOrder: 2,
      parsed: answerParsed,
      note,
      now,
    });

    markPendingChanges(db);
    return [getSentenceById(db, qId)!, getSentenceById(db, aId)!];
  });
}

/**
 * Thống kê độc lập cho Tiếng Anh (`en`) và Tiếng Pháp (`fr`).
 */
export function getLanguageStats(
  db: SqlDatabasePort,
  now: Date = new Date()
): LanguageStatsDTO {
  const nowIso = now.toISOString();

  const queryForLang = (lang: Language): LanguageStatsItem => {
    const row = db
      .prepare(
        `SELECT
           COUNT(*) AS totalCount,
           SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS newCount,
           SUM(CASE WHEN status IN ('learning', 'review') AND next_review_at <= ? THEN 1 ELSE 0 END) AS dueCount,
           SUM(CASE WHEN sentence_role = 'QUESTION' AND has_answer = 0 THEN 1 ELSE 0 END) AS unansweredQuestionCount
         FROM sentences
         WHERE lang = ? AND status != 'suspended' AND deleted_at IS NULL`
      )
      .get(nowIso, lang) as {
      totalCount: number | null;
      newCount: number | null;
      dueCount: number | null;
      unansweredQuestionCount: number | null;
    };

    return {
      totalCount: Number(row?.totalCount ?? 0),
      newCount: Number(row?.newCount ?? 0),
      dueCount: Number(row?.dueCount ?? 0),
      unansweredQuestionCount: Number(row?.unansweredQuestionCount ?? 0),
    };
  };

  return {
    en: queryForLang('en'),
    fr: queryForLang('fr'),
  };
}

/**
 * Truy vấn hàng đợi ôn tập theo ngôn ngữ (`en` hoặc `fr`):
 * - Lấy thẻ đến hạn (`learning`/`review`, `next_review_at <= now`) + thẻ mới (`new`, giới hạn `newLimit`).
 * - Thực hiện **Pair Expansion**: Hễ chạm 1 thẻ có `pair_group_id`, tự động kéo đủ cả cặp
 *   `[Câu hỏi (pair_order = 1), Câu trả lời (pair_order = 2)]` xếp liền kề nhau, không bao giờ tách rời.
 */
export function getStudyQueue(
  db: SqlDatabasePort,
  lang: Language,
  newLimit?: number,
  now: Date = new Date()
): SentenceCardDTO[] {
  const nowIso = now.toISOString();
  const settings = getSettings(db);
  const studyDayStartIso = getStudyDayStartIso(now, settings.dayResetHour);

  const dailyNewLimit =
    lang === 'fr' ? settings.dailyNewLimitFr : settings.dailyNewLimitEn;
  const dailyReviewLimit =
    lang === 'fr' ? settings.dailyReviewLimitFr : settings.dailyReviewLimitEn;

  let effectiveNewLimit: number;
  if (dailyNewLimit === 0) {
    effectiveNewLimit =
      newLimit !== undefined && Number.isFinite(newLimit)
        ? Math.max(0, newLimit)
        : 200;
  } else {
    const learnedNewToday = countLearnedNewToday(db, lang, studyDayStartIso);
    const remainingNew = Math.max(0, dailyNewLimit - learnedNewToday);
    effectiveNewLimit =
      newLimit !== undefined && Number.isFinite(newLimit)
        ? Math.min(remainingNew, Math.max(0, newLimit))
        : remainingNew;
  }

  let dueCandidates = db
    .prepare(
      `SELECT id, pair_group_id
       FROM sentences
       WHERE lang = ?
         AND deleted_at IS NULL
         AND status IN ('learning', 'review')
         AND next_review_at <= ?
       ORDER BY next_review_at ASC, pair_order ASC, id ASC`
    )
    .all(lang, nowIso) as Array<{ id: number; pair_group_id: string | null }>;

  if (dailyReviewLimit > 0) {
    const reviewedToday = countReviewedToday(db, lang, studyDayStartIso);
    const remainingReview = Math.max(0, dailyReviewLimit - reviewedToday);
    dueCandidates = dueCandidates.slice(0, remainingReview);
  }

  const newCandidates =
    effectiveNewLimit > 0
      ? (db
          .prepare(
            `SELECT id, pair_group_id
             FROM sentences
             WHERE lang = ?
               AND deleted_at IS NULL
               AND status = 'new'
             ORDER BY id ASC
             LIMIT ?`
          )
          .all(lang, effectiveNewLimit) as Array<{
          id: number;
          pair_group_id: string | null;
        }>)
      : [];

  const combined = settings.requireDueBeforeNew
    ? [...dueCandidates, ...newCandidates]
    : [...newCandidates, ...dueCandidates];
  if (combined.length === 0) return [];

  const orderedRows: SentenceRow[] = [];
  const seenIds = new Set<number>();
  const seenPairGroups = new Set<string>();

  const getByIdStmt = db.prepare(
    'SELECT * FROM sentences WHERE id = ? AND deleted_at IS NULL'
  );
  const getByPairStmt = db.prepare(
    `SELECT * FROM sentences
     WHERE lang = ? AND pair_group_id = ? AND status != 'suspended' AND deleted_at IS NULL
     ORDER BY pair_order ASC, id ASC`
  );

  for (const cand of combined) {
    const cid = Number(cand.id);
    if (seenIds.has(cid)) continue;

    if (cand.pair_group_id) {
      if (seenPairGroups.has(cand.pair_group_id)) continue;
      seenPairGroups.add(cand.pair_group_id);

      const pairRows = getByPairStmt.all(
        lang,
        cand.pair_group_id
      ) as unknown as SentenceRow[];
      for (const pr of pairRows) {
        const pid = Number(pr.id);
        if (!seenIds.has(pid)) {
          seenIds.add(pid);
          orderedRows.push(pr);
        }
      }
    } else {
      const row = getByIdStmt.get(cid) as unknown as SentenceRow | undefined;
      if (row) {
        seenIds.add(cid);
        orderedRows.push(row);
      }
    }
  }

  return hydrateSentenceCards(db, orderedRows);
}

export function syncPairNextReviewAt(
  db: SqlDatabasePort,
  pairGroupId: string
): string | null {
  db.prepare(
    `UPDATE sentences
     SET next_review_at = (
       SELECT MIN(next_review_at) FROM sentences WHERE pair_group_id = ? AND deleted_at IS NULL
     )
     WHERE pair_group_id = ? AND deleted_at IS NULL`
  ).run(pairGroupId, pairGroupId);

  const minRow = db
    .prepare(
      'SELECT MIN(next_review_at) AS minNext FROM sentences WHERE pair_group_id = ? AND deleted_at IS NULL'
    )
    .get(pairGroupId) as { minNext: string | null } | undefined;

  return minRow?.minNext ?? null;
}

/**
 * Ghi nhận kết quả hoàn thành 1 thẻ ôn tập trong 1 Transaction:
 * - Lưu `review_logs`
 * - Cập nhật SRS của thẻ
 * - Nếu thẻ thuộc `pair_group_id`, đồng bộ `next_review_at = MIN(next_review_at)` cho toàn bộ cặp.
 */
export function recordReview(
  db: SqlDatabasePort,
  payload: ReviewSubmitRequestDTO,
  now: Date = new Date()
): ReviewSubmitResponseDTO {
  return withTransaction(db, () => {
    const row = db
      .prepare('SELECT * FROM sentences WHERE id = ?')
      .get(payload.sentenceId) as unknown as SentenceRow | undefined;
    if (!row) {
      throw new Error(`Không tìm thấy câu id=${payload.sentenceId}`);
    }

    const currentSrs: SrsState = {
      status: row.status,
      memoryLevel: Number(row.memory_level),
      repetitionCount: Number(row.repetition_count),
      intervalDays: Number(row.interval_days),
      easeFactor: Number(row.ease_factor),
      lapseCount: Number(row.lapse_count),
      lastReviewedAt: row.last_reviewed_at,
      nextReviewAt: row.next_review_at,
    };

    const grade = payload.grade as ReviewGrade;
    const nextSrs = calculateNextSrsState(currentSrs, grade, now);
    const settings = getSettings(db);
    const logUid = generateUuid();

    db.prepare(
      `INSERT INTO review_logs (
         sentence_id, reviewed_at, grade, hints_used_count, wrong_words_json, duration_ms,
         log_uid, device_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      payload.sentenceId,
      now.toISOString(),
      grade,
      Math.max(0, payload.hintsUsedCount),
      JSON.stringify(payload.wrongWords ?? []),
      Math.max(0, payload.durationMs),
      logUid,
      settings.deviceId
    );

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
      nextSrs.status,
      nextSrs.memoryLevel,
      nextSrs.repetitionCount,
      nextSrs.intervalDays,
      nextSrs.easeFactor,
      nextSrs.lapseCount,
      nextSrs.lastReviewedAt,
      nextSrs.nextReviewAt,
      payload.sentenceId
    );

    let pairNextReviewAt: string | null = null;
    if (row.pair_group_id) {
      if (Number(row.pair_order) === 2) {
        pairNextReviewAt = syncPairNextReviewAt(db, row.pair_group_id);
      } else {
        pairNextReviewAt = nextSrs.nextReviewAt;
      }
    }

    markPendingChanges(db);
    const updatedCard = getSentenceById(db, payload.sentenceId)!;
    return {
      updatedCard,
      pairNextReviewAt,
      shouldRequeuePair: grade === 1,
    };
  });
}

/**
 * Bổ sung câu trả lời mới cho một Câu hỏi đang ở trạng thái `has_answer = 0`,
 * nâng cấp thành Cặp Hỏi–Đáp hoàn chỉnh mà giữ nguyên 100% lịch sử SRS đã học của câu hỏi.
 */
export function attachAnswerToQuestion(
  db: SqlDatabasePort,
  questionId: number,
  answerInput: {
    answerViText: string;
    answerTargetText: string;
    answerPhrasesText?: string | null;
    note?: string | null;
  },
  now: Date = new Date()
): { questionCard: SentenceCardDTO; answerCard: SentenceCardDTO } {
  return withTransaction(db, () => {
    const qCard = getSentenceById(db, questionId);
    if (!qCard) {
      throw new Error(`Không tìm thấy câu hỏi id=${questionId}`);
    }
    if (qCard.sentenceRole !== 'QUESTION') {
      throw new Error('Chỉ có thể đính kèm câu trả lời cho thẻ loại Câu hỏi (QUESTION).');
    }
    if (qCard.hasAnswer || qCard.pairGroupId) {
      throw new Error('Câu hỏi này đã có câu trả lời đi kèm.');
    }

    const ansBracketErr = validatePhraseBrackets(
      answerInput.answerViText,
      answerInput.answerTargetText,
      'Phần Câu trả lời'
    );
    if (ansBracketErr) {
      throw new Error(ansBracketErr);
    }

    const answerParsed = parseSentenceWithPhrases(
      answerInput.answerViText,
      answerInput.answerTargetText,
      answerInput.answerPhrasesText
    );
    if (answerParsed.tokens.length === 0) {
      throw new Error('Câu trả lời ngoại ngữ không có từ hợp lệ nào.');
    }

    const pairGroupId = qCard.externalId
      ? `QA_${qCard.lang}_${qCard.externalId}`
      : generatePairGroupId();

    const newQuestionHash = computeContentHash({
      cleanViText: qCard.viText,
      cleanTargetText: qCard.targetText,
      phrases: qCard.phrases,
      note: qCard.note,
      hasAnswer: true,
    });

    const nowIso = now.toISOString();
    db.prepare(
      `UPDATE sentences
       SET has_answer = 1,
           pair_group_id = ?,
           pair_order = 1,
           content_hash = ?,
           content_updated_at = ?
       WHERE id = ?`
    ).run(pairGroupId, newQuestionHash, nowIso, questionId);

    const answerId = insertSingleCardRecord(db, {
      externalId: qCard.externalId,
      lang: qCard.lang,
      sentenceRole: 'ANSWER',
      hasAnswer: false,
      pairGroupId,
      pairOrder: 2,
      parsed: answerParsed,
      note: answerInput.note?.trim() || qCard.note,
      now,
    });

    syncPairNextReviewAt(db, pairGroupId);
    markPendingChanges(db);

    return {
      questionCard: getSentenceById(db, questionId)!,
      answerCard: getSentenceById(db, answerId)!,
    };
  });
}

/**
 * Sửa nhanh nội dung hiển thị / highlight cụm / ghi chú của 1 câu mà bảo toàn 100% tiến độ SRS.
 */
export function updateSentenceContent(
  db: SqlDatabasePort,
  sentenceId: number,
  input: {
    viText: string;
    targetText: string;
    phrasesText?: string | null;
    note?: string | null;
  },
  now: Date = new Date()
): SentenceCardDTO {
  return withTransaction(db, () => {
    const existing = getSentenceById(db, sentenceId);
    if (!existing) {
      throw new Error(`Không tìm thấy câu id=${sentenceId}`);
    }

    const bracketErr = validatePhraseBrackets(input.viText, input.targetText);
    if (bracketErr) {
      throw new Error(bracketErr);
    }

    const parsed = parseSentenceWithPhrases(
      input.viText,
      input.targetText,
      input.phrasesText
    );
    if (parsed.tokens.length === 0) {
      throw new Error('Câu ngoại ngữ không có từ hợp lệ nào.');
    }

    const note =
      input.note !== undefined
        ? input.note?.trim() || null
        : existing.note;

    const targetDedupKey = computeTargetDedupKey(
      existing.lang,
      existing.sentenceRole,
      parsed.tokens
    );
    const viDedupKey = computeViDedupKey(
      existing.lang,
      existing.sentenceRole,
      parsed.cleanViText
    );
    const contentHash = computeContentHash({
      cleanViText: parsed.cleanViText,
      cleanTargetText: parsed.cleanTargetText,
      phrases: parsed.phrases,
      note,
      hasAnswer: existing.hasAnswer,
    });
    const searchNorm = computeSearchNorm(
      parsed.cleanViText,
      parsed.cleanTargetText,
      note
    );

    const nowIso = now.toISOString();
    db.prepare(
      `UPDATE sentences
       SET vi_text = ?,
           target_text = ?,
           tokens_json = ?,
           target_dedup_key = ?,
           vi_dedup_key = ?,
           content_hash = ?,
           search_norm = ?,
           note = ?,
           content_updated_at = ?
       WHERE id = ?`
    ).run(
      parsed.cleanViText,
      parsed.cleanTargetText,
      JSON.stringify(parsed.tokens),
      targetDedupKey,
      viDedupKey,
      contentHash,
      searchNorm,
      note,
      nowIso,
      sentenceId
    );

    db.prepare('DELETE FROM sentence_phrases WHERE sentence_id = ?').run(
      sentenceId
    );
    insertPhrasesAndVocab(
      db,
      sentenceId,
      existing.lang,
      parsed,
      nowIso
    );

    markPendingChanges(db);
    return getSentenceById(db, sentenceId)!;
  });
}

/**
 * Xóa câu an toàn:
 * - Nếu xóa thẻ `ANSWER` của 1 cặp Q&A -> tự hạ thẻ `QUESTION` còn lại về `has_answer = 0, pair_group_id = NULL`.
 * - Nếu xóa thẻ `QUESTION` của 1 cặp Q&A -> nếu `deleteWholePair = true` thì xóa cả cặp, ngược lại gỡ thẻ `ANSWER` còn lại thành `STANDALONE` để không bao giờ để lại `pair_group_id` mồ côi.
 */
export function deleteSentence(
  db: SqlDatabasePort,
  sentenceId: number,
  deleteWholePair: boolean = false,
  now: Date = new Date()
): boolean {
  return withTransaction(db, () => {
    const existing = getSentenceById(db, sentenceId);
    if (!existing) return false;

    const nowIso = now.toISOString();

    if (existing.pairGroupId) {
      if (deleteWholePair) {
        db.prepare(
          'UPDATE sentences SET deleted_at = ?, content_updated_at = ? WHERE pair_group_id = ? AND deleted_at IS NULL'
        ).run(nowIso, nowIso, existing.pairGroupId);
        markPendingChanges(db);
        return true;
      }

      const partners = db
        .prepare(
          'SELECT * FROM sentences WHERE pair_group_id = ? AND id != ? AND deleted_at IS NULL'
        )
        .all(existing.pairGroupId, sentenceId) as unknown as SentenceRow[];

      db.prepare(
        'UPDATE sentences SET deleted_at = ?, content_updated_at = ? WHERE id = ?'
      ).run(nowIso, nowIso, sentenceId);

      for (const partner of partners) {
        const partnerCards = hydrateSentenceCards(db, [partner]);
        const pCard = partnerCards[0];
        const nextRole: SentenceRole =
          pCard.sentenceRole === 'QUESTION' ? 'QUESTION' : 'STANDALONE';
        const refreshedTargetDedup = computeTargetDedupKey(
          pCard.lang,
          nextRole,
          pCard.tokens
        );
        const refreshedViDedup = computeViDedupKey(
          pCard.lang,
          nextRole,
          pCard.viText
        );
        const refreshedHash = computeContentHash({
          cleanViText: pCard.viText,
          cleanTargetText: pCard.targetText,
          phrases: pCard.phrases,
          note: pCard.note,
          hasAnswer: false,
        });

        db.prepare(
          `UPDATE sentences
           SET sentence_role = ?,
               has_answer = 0,
               pair_group_id = NULL,
               pair_order = 1,
               target_dedup_key = ?,
               vi_dedup_key = ?,
               content_hash = ?,
               content_updated_at = ?
           WHERE id = ?`
        ).run(
          nextRole,
          refreshedTargetDedup,
          refreshedViDedup,
          refreshedHash,
          nowIso,
          pCard.id
        );
      }

      markPendingChanges(db);
      return true;
    }

    db.prepare(
      'UPDATE sentences SET deleted_at = ?, content_updated_at = ? WHERE id = ?'
    ).run(nowIso, nowIso, sentenceId);
    markPendingChanges(db);
    return true;
  });
}

export interface ListSentencesQuery {
  lang: Language;
  filter?: SentenceFilterMode;
  search?: string;
  limit?: number;
  offset?: number;
}

/**
 * Tra cứu & lọc kho câu theo ngôn ngữ, hỗ trợ tìm kiếm không dấu cực nhanh
 * và luôn giữ các cặp Hỏi-Đáp hiển thị liền kề nhau (Câu hỏi -> Câu trả lời).
 */
export function listSentences(
  db: SqlDatabasePort,
  query: ListSentencesQuery,
  now: Date = new Date()
): { items: SentenceCardDTO[]; total: number } {
  const conditions: string[] = ['s.lang = ?', 's.deleted_at IS NULL'];
  const params: Array<string | number> = [query.lang];

  const filter = query.filter ?? 'all';
  if (filter === 'unanswered_questions') {
    conditions.push("s.sentence_role = 'QUESTION' AND s.has_answer = 0");
  } else if (filter === 'due') {
    conditions.push(
      "(s.status = 'new' OR (s.status IN ('learning', 'review') AND s.next_review_at <= ?))"
    );
    params.push(now.toISOString());
  } else if (filter === 'paired') {
    conditions.push('s.pair_group_id IS NOT NULL');
  }

  if (query.search && query.search.trim()) {
    const normQuery = normalizeWords(query.search);
    const terms = (normQuery || query.search.trim().toLowerCase())
      .split(/\s+/)
      .filter(Boolean);
    for (const term of terms) {
      conditions.push('s.search_norm LIKE ?');
      params.push(`%${term}%`);
    }
  }

  const whereClause = conditions.join(' AND ');

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sentences s WHERE ${whereClause}`)
    .get(...params) as { cnt: number };
  const total = Number(countRow?.cnt ?? 0);

  const limit = Math.min(500, Math.max(1, query.limit ?? 200));
  const offset = Math.max(0, query.offset ?? 0);

  const rows = db
    .prepare(
      `SELECT s.*,
         COALESCE(
           (SELECT MAX(s2.id) FROM sentences s2 WHERE s2.pair_group_id = s.pair_group_id AND s2.deleted_at IS NULL),
           s.id
         ) AS group_sort_id
       FROM sentences s
       WHERE ${whereClause}
       ORDER BY group_sort_id DESC, s.pair_order ASC, s.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as unknown as SentenceRow[];

  return {
    items: hydrateSentenceCards(db, rows),
    total,
  };
}
