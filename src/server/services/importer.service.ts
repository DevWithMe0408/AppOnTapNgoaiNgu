import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ImportCommitResultDTO,
  ImportPreviewResponseDTO,
  ImportRowInputDTO,
  ImportRowPreviewDTO,
  ImportRowType,
  Language,
  ParsedSentencePayload,
  SentenceRole,
} from '../../shared/types';
import {
  computeContentHash,
  computeSearchNorm,
  computeTargetDedupKey,
  computeViDedupKey,
  parseSentenceWithPhrases,
  validatePhraseBrackets,
} from '../../shared/phrase-parser';
import { createInitialSrsState } from '../../shared/srs';
import { PROJECT_ROOT, withTransaction } from '../db';
import {
  generatePairGroupId,
  insertPhrasesAndVocab,
  syncPairNextReviewAt,
} from '../repositories/sentence.repo';
import { markPendingChanges } from '../repositories/settings.repo';

export const MASTER_CSV_PATH = path.join(
  PROJECT_ROOT,
  'imports',
  'master-data.csv'
);

interface ExistingSentenceMeta {
  id: number;
  external_id: string | null;
  lang: Language;
  sentence_role: SentenceRole;
  has_answer: number;
  pair_group_id: string | null;
  pair_order: number;
  content_hash: string;
}

/**
 * Bộ phân tích CSV/TSV chuẩn RFC 4180 (hỗ trợ trường bọc trong dấu `"..."`, nhân đôi `""`, xuống dòng trong ô).
 * Phát hiện chính xác lỗi quên đóng dấu ngoặc kép `"` kèm số dòng mở ngoặc.
 */
export function parseDelimitedRecords(
  content: string,
  delimiter: ',' | '\t'
): string[][] {
  const clean = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let lineNum = 1;
  let quoteOpenLine = 1;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') lineNum++;
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
      quoteOpenLine = lineNum;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
      continue;
    }

    if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      lineNum++;
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.some((cell) => cell.trim().length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      continue;
    }

    if (ch === '\n') {
      lineNum++;
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.some((cell) => cell.trim().length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      continue;
    }

    currentField += ch;
  }

  if (inQuotes) {
    throw new Error(
      `Lỗi cú pháp CSV tại dòng ${quoteOpenLine}: Có dấu ngoặc kép (") mở đầu ô nhưng chưa được đóng lại cho đến cuối file. Hãy thêm dấu " đóng ở cuối câu (hoặc nhân đôi "" nếu muốn viết dấu nháy kép bên trong câu).`
    );
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim().length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

function detectDelimiter(content: string): ',' | '\t' | '|' {
  const firstLine =
    content
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .find((l) => l.trim().length > 0) ?? '';
  if (firstLine.includes('\t')) return '\t';
  if (!firstLine.includes(',') && firstLine.includes('|')) return '|';
  return ',';
}

function normalizeHeaderName(h: string): string {
  return h.trim().toLowerCase().replace(/[\s\-]+/g, '_');
}

function normalizeRowType(
  rawType: string,
  hasAnswerFields: boolean
): ImportRowType {
  const upper = rawType.trim().toUpperCase();
  if (upper === 'QA_PAIR' || upper === 'PAIR' || upper === 'QA') {
    return 'QA_PAIR';
  }
  if (
    upper === 'QUESTION_ONLY' ||
    upper === 'QUESTION' ||
    upper === 'UNANSWERED_QUESTION'
  ) {
    return hasAnswerFields ? 'QA_PAIR' : 'QUESTION_ONLY';
  }
  if (hasAnswerFields) {
    return 'QA_PAIR';
  }
  return 'STANDALONE';
}

/**
 * Chuyển đổi nội dung CSV / TSV / Text dán nhanh thành danh sách `ImportRowInputDTO[]`.
 */
export function parseRawImportText(
  rawContent: string,
  langDefault: Language = 'en'
): ImportRowInputDTO[] {
  const trimmed = rawContent.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return [];

  const delim = detectDelimiter(trimmed);

  // Định dạng dán nhanh phân cách bằng dấu `|`: `Câu Việt | Target sentence | cụm = phrase`
  if (delim === '|') {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    return lines.map((line, idx) => {
      const parts = line.split('|').map((p) => p.trim());
      return {
        rowNumber: idx + 1,
        externalId: null,
        lang: langDefault,
        type: 'STANDALONE',
        rawViText: parts[0] ?? '',
        rawTargetText: parts[1] ?? '',
        rawPhrases: parts[2] ?? '',
        rawAnswerViText: '',
        rawAnswerTargetText: '',
        note: parts[3] || null,
      };
    });
  }

  const records = parseDelimitedRecords(trimmed, delim);
  if (records.length === 0) return [];

  const firstHeader = records[0].map(normalizeHeaderName);
  const knownHeaders = new Set([
    'external_id',
    'id',
    'code',
    'lang',
    'language',
    'type',
    'role',
    'vi_text',
    'vi',
    'vietnamese',
    'target_text',
    'target',
    'foreign_text',
    'phrases',
    'answer_vi_text',
    'answer_vi',
    'answer_target_text',
    'answer_target',
    'note',
  ]);

  const hasHeader = firstHeader.some((h) => knownHeaders.has(h));

  if (!hasHeader) {
    // Không có dòng tiêu đề: hỗ trợ 2 cột (vi, target) hoặc 3 cột (vi, target, phrases)
    return records.map((cols, idx) => ({
      rowNumber: idx + 1,
      externalId: null,
      lang: langDefault,
      type: 'STANDALONE',
      rawViText: (cols[0] ?? '').trim(),
      rawTargetText: (cols[1] ?? '').trim(),
      rawPhrases: (cols[2] ?? '').trim(),
      rawAnswerViText: '',
      rawAnswerTargetText: '',
      note: (cols[3] ?? '').trim() || null,
    }));
  }

  const colIdx = (aliases: string[]): number => {
    for (const alias of aliases) {
      const i = firstHeader.indexOf(alias);
      if (i !== -1) return i;
    }
    return -1;
  };

  const idxExtId = colIdx(['external_id', 'id', 'code']);
  const idxLang = colIdx(['lang', 'language']);
  const idxType = colIdx(['type', 'role']);
  const idxVi = colIdx(['vi_text', 'vi', 'vietnamese']);
  const idxTarget = colIdx(['target_text', 'target', 'foreign_text']);
  const idxPhrases = colIdx(['phrases', 'phrase']);
  const idxAnsVi = colIdx(['answer_vi_text', 'answer_vi']);
  const idxAnsTarget = colIdx(['answer_target_text', 'answer_target']);
  const idxNote = colIdx(['note', 'notes']);

  const VALID_TYPES = new Set([
    '',
    'STANDALONE',
    'QUESTION_ONLY',
    'QUESTION',
    'UNANSWERED_QUESTION',
    'QA_PAIR',
    'PAIR',
    'QA',
  ]);
  const headerColCount = firstHeader.length;
  const result: ImportRowInputDTO[] = [];

  for (let r = 1; r < records.length; r++) {
    const row = records[r];
    const getCol = (i: number): string => (i >= 0 ? (row[i] ?? '').trim() : '');

    let formatError: string | null = null;
    if (delim === ',' && row.length > headerColCount) {
      formatError = `Bị dư cột (${row.length}/${headerColCount} cột) do trong câu có dấu phẩy ',' chưa được bọc trong cặp ngoặc kép "...".`;
    } else if (delim === ',' && row.length < headerColCount) {
      formatError = `Bị thiếu cột (${row.length}/${headerColCount} cột) — hãy kiểm tra lại số lượng dấu phẩy ',' ngăn cách cho đủ ${headerColCount} cột theo dòng tiêu đề.`;
    }

    const rawLang = getCol(idxLang).toLowerCase();
    if (!formatError && idxLang >= 0 && rawLang && rawLang !== 'en' && rawLang !== 'fr') {
      formatError = `Cột 'lang' có giá trị "${rawLang}" không hợp lệ (chỉ chấp nhận "en" hoặc "fr").`;
    }

    const lang: Language =
      rawLang === 'fr' ? 'fr' : rawLang === 'en' ? 'en' : langDefault;

    const rawTypeStr = getCol(idxType);
    if (!formatError && idxType >= 0 && !VALID_TYPES.has(rawTypeStr.toUpperCase())) {
      formatError = `Cột 'type' có giá trị "${rawTypeStr}" không hợp lệ (chỉ dùng STANDALONE, QUESTION_ONLY hoặc QA_PAIR).`;
    }

    const rawAnsVi = getCol(idxAnsVi);
    const rawAnsTarget = getCol(idxAnsTarget);
    const rawPhrasesVal = getCol(idxPhrases);

    if (
      !formatError &&
      rawPhrasesVal.length > 0 &&
      !rawPhrasesVal.includes('=') &&
      !rawPhrasesVal.includes('->')
    ) {
      formatError = `Cột 'phrases' ("${rawPhrasesVal}") không đúng cú pháp "nghĩa Việt = cụm ngoại ngữ" (hoặc câu phía trước có dấu phẩy ',' chưa bọc trong ngoặc kép "..." làm bị lệch cột).`;
    }

    if (
      !formatError &&
      ((rawAnsVi.length > 0 && rawAnsTarget.length === 0) ||
        (rawAnsVi.length === 0 && rawAnsTarget.length > 0))
    ) {
      formatError =
        'Cặp câu trả lời bị thiếu 1 vế: Cần điền đủ cả 2 cột answer_vi_text và answer_target_text (hoặc để trống cả 2 nếu chưa có câu trả lời).';
    }

    const hasAnswerFields =
      rawAnsVi.length > 0 && rawAnsTarget.length > 0;
    const type = normalizeRowType(rawTypeStr, hasAnswerFields);

    result.push({
      rowNumber: r,
      externalId: getCol(idxExtId) || null,
      lang,
      type,
      rawViText: getCol(idxVi),
      rawTargetText: getCol(idxTarget),
      rawPhrases: getCol(idxPhrases),
      rawAnswerViText: rawAnsVi,
      rawAnswerTargetText: rawAnsTarget,
      note: getCol(idxNote) || null,
      formatError,
    });
  }

  return result;
}

/**
 * Tìm bản ghi câu đã tồn tại trong SQLite theo cơ chế 2 tầng kiểu Anki:
 * 1. `(lang, external_id, sentence_role)` (hỗ trợ cả trường hợp đổi STANDALONE <-> QUESTION cùng external_id)
 * 2. `target_dedup_key`
 * 3. `vi_dedup_key` (chỉ khớp tự động khi có duy nhất 1 bản ghi trùng `vi_dedup_key`)
 */
function findExistingSentence(
  db: DatabaseSync,
  params: {
    lang: Language;
    externalId: string | null;
    sentenceRole: SentenceRole;
    targetDedupKey: string;
    viDedupKey: string;
  }
): ExistingSentenceMeta | null {
  if (params.externalId) {
    const exactRole = db
      .prepare(
        `SELECT id, external_id, lang, sentence_role, has_answer, pair_group_id, pair_order, content_hash
         FROM sentences
         WHERE lang = ? AND external_id = ? AND sentence_role = ?`
      )
      .get(
        params.lang,
        params.externalId,
        params.sentenceRole
      ) as unknown as ExistingSentenceMeta | undefined;
    if (exactRole) return exactRole;

    if (params.sentenceRole !== 'ANSWER') {
      const primaryFallback = db
        .prepare(
          `SELECT id, external_id, lang, sentence_role, has_answer, pair_group_id, pair_order, content_hash
           FROM sentences
           WHERE lang = ? AND external_id = ? AND sentence_role IN ('STANDALONE', 'QUESTION')
           LIMIT 1`
        )
        .get(params.lang, params.externalId) as unknown as
        | ExistingSentenceMeta
        | undefined;
      if (primaryFallback) return primaryFallback;
    }
  }

  const byTarget = db
    .prepare(
      `SELECT id, external_id, lang, sentence_role, has_answer, pair_group_id, pair_order, content_hash
       FROM sentences
       WHERE target_dedup_key = ?
       ORDER BY id ASC
       LIMIT 1`
    )
    .get(params.targetDedupKey) as unknown as ExistingSentenceMeta | undefined;
  if (byTarget) return byTarget;

  const byViRows = db
    .prepare(
      `SELECT id, external_id, lang, sentence_role, has_answer, pair_group_id, pair_order, content_hash
       FROM sentences
       WHERE vi_dedup_key = ?
       LIMIT 2`
    )
    .all(params.viDedupKey) as unknown as ExistingSentenceMeta[];
  if (byViRows.length === 1) {
    return byViRows[0];
  }

  return null;
}

function evaluateSingleImportRow(
  db: DatabaseSync,
  row: ImportRowInputDTO
): ImportRowPreviewDTO {
  if (row.formatError) {
    return {
      ...row,
      action: 'ERROR',
      errorMessage: row.formatError,
    };
  }

  if (!row.rawViText.trim() || !row.rawTargetText.trim()) {
    return {
      ...row,
      action: 'ERROR',
      errorMessage:
        'Thiếu câu Tiếng Việt (vi_text) hoặc câu Ngoại ngữ (target_text). Nếu dùng dấu ngăn cách, hãy kiểm tra lại số cột.',
    };
  }

  if (row.lang !== 'en' && row.lang !== 'fr') {
    return {
      ...row,
      action: 'ERROR',
      errorMessage: `Ngôn ngữ không hợp lệ: "${row.lang}" (chỉ nhận 'en' hoặc 'fr').`,
    };
  }

  const primaryBracketErr = validatePhraseBrackets(
    row.rawViText,
    row.rawTargetText
  );
  if (primaryBracketErr) {
    return {
      ...row,
      action: 'ERROR',
      errorMessage: primaryBracketErr,
    };
  }

  const primaryParsed = parseSentenceWithPhrases(
    row.rawViText,
    row.rawTargetText,
    row.rawPhrases
  );
  if (primaryParsed.tokens.length === 0) {
    return {
      ...row,
      action: 'ERROR',
      errorMessage: 'Câu ngoại ngữ không chứa từ hợp lệ nào sau khi tách token.',
    };
  }

  if (row.type === 'QA_PAIR') {
    if (!row.rawAnswerViText.trim() || !row.rawAnswerTargetText.trim()) {
      return {
        ...row,
        action: 'ERROR',
        errorMessage:
          'Dòng QA_PAIR bắt buộc có đủ answer_vi_text và answer_target_text (nếu chưa có câu trả lời, hãy đổi cột type thành QUESTION_ONLY).',
      };
    }

    const ansBracketErr = validatePhraseBrackets(
      row.rawAnswerViText,
      row.rawAnswerTargetText,
      'Phần Câu trả lời'
    );
    if (ansBracketErr) {
      return {
        ...row,
        action: 'ERROR',
        errorMessage: ansBracketErr,
      };
    }

    const answerParsed = parseSentenceWithPhrases(
      row.rawAnswerViText,
      row.rawAnswerTargetText,
      row.rawPhrases
    );
    if (answerParsed.tokens.length === 0) {
      return {
        ...row,
        action: 'ERROR',
        errorMessage: 'Câu trả lời ngoại ngữ không chứa từ hợp lệ nào.',
      };
    }

    const qTargetDedup = computeTargetDedupKey(
      row.lang,
      'QUESTION',
      primaryParsed.tokens
    );
    const qViDedup = computeViDedupKey(
      row.lang,
      'QUESTION',
      primaryParsed.cleanViText
    );
    const qHash = computeContentHash({
      cleanViText: primaryParsed.cleanViText,
      cleanTargetText: primaryParsed.cleanTargetText,
      phrases: primaryParsed.phrases,
      note: row.note,
      hasAnswer: true,
    });

    const aTargetDedup = computeTargetDedupKey(
      row.lang,
      'ANSWER',
      answerParsed.tokens
    );
    const aViDedup = computeViDedupKey(
      row.lang,
      'ANSWER',
      answerParsed.cleanViText
    );
    const aHash = computeContentHash({
      cleanViText: answerParsed.cleanViText,
      cleanTargetText: answerParsed.cleanTargetText,
      phrases: answerParsed.phrases,
      note: row.note,
      hasAnswer: false,
    });

    const existingQ = findExistingSentence(db, {
      lang: row.lang,
      externalId: row.externalId,
      sentenceRole: 'QUESTION',
      targetDedupKey: qTargetDedup,
      viDedupKey: qViDedup,
    });

    let existingA: ExistingSentenceMeta | null = null;
    if (existingQ?.pair_group_id) {
      const partnerA = db
        .prepare(
          `SELECT id, external_id, lang, sentence_role, has_answer, pair_group_id, pair_order, content_hash
           FROM sentences
           WHERE pair_group_id = ? AND sentence_role = 'ANSWER'
           LIMIT 1`
        )
        .get(existingQ.pair_group_id) as unknown as
        | ExistingSentenceMeta
        | undefined;
      existingA = partnerA ?? null;
    }
    if (!existingA) {
      existingA = findExistingSentence(db, {
        lang: row.lang,
        externalId: row.externalId,
        sentenceRole: 'ANSWER',
        targetDedupKey: aTargetDedup,
        viDedupKey: aViDedup,
      });
    }

    if (!existingQ && !existingA) {
      return {
        ...row,
        action: 'NEW',
        actionReason: 'Thêm mới cặp Câu hỏi & Câu trả lời',
        existingSentenceId: null,
        existingAnswerSentenceId: null,
        primaryParsed,
        answerParsed,
      };
    }

    if (existingQ && !existingA) {
      return {
        ...row,
        action: 'UPDATED',
        actionReason:
          'Nâng cấp Câu hỏi chưa có trả lời thành Cặp Hỏi–Đáp (giữ nguyên 100% SRS câu hỏi)',
        existingSentenceId: Number(existingQ.id),
        existingAnswerSentenceId: null,
        primaryParsed,
        answerParsed,
      };
    }

    if (
      existingQ &&
      existingA &&
      existingQ.content_hash === qHash &&
      existingA.content_hash === aHash &&
      Number(existingQ.has_answer) === 1 &&
      existingQ.pair_group_id !== null &&
      existingQ.pair_group_id === existingA.pair_group_id
    ) {
      return {
        ...row,
        action: 'UNCHANGED',
        actionReason: 'Đã tồn tại & không thay đổi nội dung (Bỏ qua)',
        existingSentenceId: Number(existingQ.id),
        existingAnswerSentenceId: Number(existingA.id),
        primaryParsed,
        answerParsed,
      };
    }

    return {
      ...row,
      action: 'UPDATED',
      actionReason: 'Cập nhật nội dung cặp Hỏi–Đáp (Giữ nguyên 100% SRS)',
      existingSentenceId: existingQ ? Number(existingQ.id) : null,
      existingAnswerSentenceId: existingA ? Number(existingA.id) : null,
      primaryParsed,
      answerParsed,
    };
  }

  // STANDALONE hoặc QUESTION_ONLY
  const role: SentenceRole =
    row.type === 'QUESTION_ONLY' ? 'QUESTION' : 'STANDALONE';
  const targetDedup = computeTargetDedupKey(
    row.lang,
    role,
    primaryParsed.tokens
  );
  const viDedup = computeViDedupKey(
    row.lang,
    role,
    primaryParsed.cleanViText
  );
  const incomingHash = computeContentHash({
    cleanViText: primaryParsed.cleanViText,
    cleanTargetText: primaryParsed.cleanTargetText,
    phrases: primaryParsed.phrases,
    note: row.note,
    hasAnswer: false,
  });

  const existing = findExistingSentence(db, {
    lang: row.lang,
    externalId: row.externalId,
    sentenceRole: role,
    targetDedupKey: targetDedup,
    viDedupKey: viDedup,
  });

  if (!existing) {
    return {
      ...row,
      action: 'NEW',
      actionReason:
        role === 'QUESTION'
          ? 'Thêm mới Câu hỏi (Chưa có trả lời)'
          : 'Thêm mới Câu đơn',
      existingSentenceId: null,
      existingAnswerSentenceId: null,
      primaryParsed,
      answerParsed: null,
    };
  }

  if (
    existing.content_hash === incomingHash &&
    existing.sentence_role === role &&
    Number(existing.has_answer) === 0
  ) {
    return {
      ...row,
      action: 'UNCHANGED',
      actionReason: 'Đã tồn tại & không thay đổi nội dung (Bỏ qua)',
      existingSentenceId: Number(existing.id),
      existingAnswerSentenceId: null,
      primaryParsed,
      answerParsed: null,
    };
  }

  return {
    ...row,
    action: 'UPDATED',
    actionReason: 'Cập nhật nội dung / cụm highlight (Giữ nguyên 100% SRS)',
    existingSentenceId: Number(existing.id),
    existingAnswerSentenceId: null,
    primaryParsed,
    answerParsed: null,
  };
}

/**
 * Xem trước kết quả phân tích & kiểm tra trùng kiểu Anki trước khi ghi vào DB.
 */
export function previewImportRows(
  db: DatabaseSync,
  rawRows: ImportRowInputDTO[]
): ImportPreviewResponseDTO {
  const rows = rawRows.map((r) => evaluateSingleImportRow(db, r));
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let errorCount = 0;

  for (const r of rows) {
    if (r.action === 'NEW') newCount++;
    else if (r.action === 'UPDATED') updatedCount++;
    else if (r.action === 'UNCHANGED') unchangedCount++;
    else errorCount++;
  }

  return {
    rows,
    newCount,
    updatedCount,
    unchangedCount,
    errorCount,
  };
}

function insertNewSentenceInImport(
  db: DatabaseSync,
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
): { id: number; vocabCount: number } {
  const nowIso = params.now.toISOString();
  const srs = createInitialSrsState(params.now);
  const targetDedup = computeTargetDedupKey(
    params.lang,
    params.sentenceRole,
    params.parsed.tokens
  );
  const viDedup = computeViDedupKey(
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

  const syncUid = crypto.randomUUID();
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
      targetDedup,
      viDedup,
      contentHash,
      searchNorm,
      params.note,
      srs.status,
      srs.memoryLevel,
      srs.repetitionCount,
      srs.intervalDays,
      srs.easeFactor,
      srs.lapseCount,
      nowIso,
      srs.lastReviewedAt,
      srs.nextReviewAt,
      syncUid,
      nowIso
    );

  const id = Number(res.lastInsertRowid);
  const vocabCount = insertPhrasesAndVocab(
    db,
    id,
    params.lang,
    params.parsed,
    nowIso
  );
  return { id, vocabCount };
}

function updateExistingSentencePreservingSrs(
  db: DatabaseSync,
  sentenceId: number,
  params: {
    externalId: string | null;
    lang: Language;
    sentenceRole: SentenceRole;
    hasAnswer: boolean;
    pairGroupId: string | null;
    pairOrder: 1 | 2;
    parsed: ParsedSentencePayload;
    note: string | null;
    nowIso: string;
  }
): { vocabCount: number } {
  const targetDedup = computeTargetDedupKey(
    params.lang,
    params.sentenceRole,
    params.parsed.tokens
  );
  const viDedup = computeViDedupKey(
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

  // TUYỆT ĐỐI KHÔNG CẬP NHẬT các cột SRS: status, memory_level, repetition_count, interval_days, ease_factor, lapse_count, created_at, last_reviewed_at, next_review_at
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
         content_updated_at = ?
     WHERE id = ?`
  ).run(
    params.externalId,
    params.sentenceRole,
    params.hasAnswer ? 1 : 0,
    params.pairGroupId,
    params.pairOrder,
    params.parsed.cleanViText,
    params.parsed.cleanTargetText,
    JSON.stringify(params.parsed.tokens),
    targetDedup,
    viDedup,
    contentHash,
    searchNorm,
    params.note,
    params.nowIso,
    sentenceId
  );

  db.prepare('DELETE FROM sentence_phrases WHERE sentence_id = ?').run(
    sentenceId
  );
  const vocabCount = insertPhrasesAndVocab(
    db,
    sentenceId,
    params.lang,
    params.parsed,
    params.nowIso
  );
  return { vocabCount };
}

/**
 * Thực thi Upsert hàng loạt kiểu Anki trong **1 SQLite Transaction duy nhất**.
 */
export function commitImportRows(
  db: DatabaseSync,
  rawRows: ImportRowInputDTO[],
  now: Date = new Date()
): ImportCommitResultDTO {
  const nowIso = now.toISOString();

  return withTransaction(db, () => {
    let insertedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let vocabUpsertedCount = 0;
    let errorCount = 0;
    const errorDetails: string[] = [];

    for (const rawRow of rawRows) {
      const evaluated = evaluateSingleImportRow(db, rawRow);
      if (evaluated.action === 'ERROR' || !evaluated.primaryParsed) {
        errorCount++;
        const label = evaluated.externalId
          ? `Dòng ${evaluated.rowNumber} (${evaluated.externalId})`
          : `Dòng ${evaluated.rowNumber}`;
        errorDetails.push(
          `${label}: ${evaluated.errorMessage ?? 'Dữ liệu không hợp lệ.'}`
        );
        continue;
      }

      const extId = evaluated.externalId?.trim() || null;
      const note = evaluated.note?.trim() || null;

      if (evaluated.action === 'UNCHANGED') {
        if (extId && evaluated.existingSentenceId) {
          db.prepare(
            'UPDATE sentences SET external_id = COALESCE(external_id, ?) WHERE id = ?'
          ).run(extId, evaluated.existingSentenceId);
        }
        if (extId && evaluated.existingAnswerSentenceId) {
          db.prepare(
            'UPDATE sentences SET external_id = COALESCE(external_id, ?) WHERE id = ?'
          ).run(extId, evaluated.existingAnswerSentenceId);
        }
        skippedCount += evaluated.type === 'QA_PAIR' ? 2 : 1;
        continue;
      }

      if (evaluated.type === 'QA_PAIR' && evaluated.answerParsed) {
        const pairGroupId = extId
          ? `QA_${evaluated.lang}_${extId}`
          : generatePairGroupId();

        if (!evaluated.existingSentenceId && !evaluated.existingAnswerSentenceId) {
          // Cả cặp hoàn toàn mới
          const rQ = insertNewSentenceInImport(db, {
            externalId: extId,
            lang: evaluated.lang,
            sentenceRole: 'QUESTION',
            hasAnswer: true,
            pairGroupId,
            pairOrder: 1,
            parsed: evaluated.primaryParsed,
            note,
            now,
          });
          const rA = insertNewSentenceInImport(db, {
            externalId: extId,
            lang: evaluated.lang,
            sentenceRole: 'ANSWER',
            hasAnswer: false,
            pairGroupId,
            pairOrder: 2,
            parsed: evaluated.answerParsed,
            note,
            now,
          });
          insertedCount += 2;
          vocabUpsertedCount += rQ.vocabCount + rA.vocabCount;
          continue;
        }

        if (evaluated.existingSentenceId && !evaluated.existingAnswerSentenceId) {
          // Trường hợp D: Nâng cấp Câu hỏi chưa có trả lời thành Cặp Hỏi–Đáp (Giữ nguyên SRS câu hỏi!)
          const existingQRow = db
            .prepare('SELECT pair_group_id FROM sentences WHERE id = ?')
            .get(evaluated.existingSentenceId) as
            | { pair_group_id: string | null }
            | undefined;
          const effectivePairId = existingQRow?.pair_group_id || pairGroupId;

          const uQ = updateExistingSentencePreservingSrs(
            db,
            evaluated.existingSentenceId,
            {
              externalId: extId,
              lang: evaluated.lang,
              sentenceRole: 'QUESTION',
              hasAnswer: true,
              pairGroupId: effectivePairId,
              pairOrder: 1,
              parsed: evaluated.primaryParsed,
              note,
              nowIso,
            }
          );
          const rA = insertNewSentenceInImport(db, {
            externalId: extId,
            lang: evaluated.lang,
            sentenceRole: 'ANSWER',
            hasAnswer: false,
            pairGroupId: effectivePairId,
            pairOrder: 2,
            parsed: evaluated.answerParsed,
            note,
            now,
          });

          syncPairNextReviewAt(db, effectivePairId);
          updatedCount += 1;
          insertedCount += 1;
          vocabUpsertedCount += uQ.vocabCount + rA.vocabCount;
          continue;
        }

        // Cả Question & Answer đã tồn tại (hoặc chỉ Answer tồn tại)
        let effectivePairId = pairGroupId;
        if (evaluated.existingSentenceId) {
          const r = db
            .prepare('SELECT pair_group_id FROM sentences WHERE id = ?')
            .get(evaluated.existingSentenceId) as
            | { pair_group_id: string | null }
            | undefined;
          if (r?.pair_group_id) effectivePairId = r.pair_group_id;
        }

        if (evaluated.existingSentenceId) {
          const uQ = updateExistingSentencePreservingSrs(
            db,
            evaluated.existingSentenceId,
            {
              externalId: extId,
              lang: evaluated.lang,
              sentenceRole: 'QUESTION',
              hasAnswer: true,
              pairGroupId: effectivePairId,
              pairOrder: 1,
              parsed: evaluated.primaryParsed,
              note,
              nowIso,
            }
          );
          updatedCount += 1;
          vocabUpsertedCount += uQ.vocabCount;
        } else {
          const rQ = insertNewSentenceInImport(db, {
            externalId: extId,
            lang: evaluated.lang,
            sentenceRole: 'QUESTION',
            hasAnswer: true,
            pairGroupId: effectivePairId,
            pairOrder: 1,
            parsed: evaluated.primaryParsed,
            note,
            now,
          });
          insertedCount += 1;
          vocabUpsertedCount += rQ.vocabCount;
        }

        if (evaluated.existingAnswerSentenceId) {
          const uA = updateExistingSentencePreservingSrs(
            db,
            evaluated.existingAnswerSentenceId,
            {
              externalId: extId,
              lang: evaluated.lang,
              sentenceRole: 'ANSWER',
              hasAnswer: false,
              pairGroupId: effectivePairId,
              pairOrder: 2,
              parsed: evaluated.answerParsed,
              note,
              nowIso,
            }
          );
          updatedCount += 1;
          vocabUpsertedCount += uA.vocabCount;
        } else {
          const rA = insertNewSentenceInImport(db, {
            externalId: extId,
            lang: evaluated.lang,
            sentenceRole: 'ANSWER',
            hasAnswer: false,
            pairGroupId: effectivePairId,
            pairOrder: 2,
            parsed: evaluated.answerParsed,
            note,
            now,
          });
          insertedCount += 1;
          vocabUpsertedCount += rA.vocabCount;
        }

        syncPairNextReviewAt(db, effectivePairId);
        continue;
      }

      // STANDALONE hoặc QUESTION_ONLY
      const role: SentenceRole =
        evaluated.type === 'QUESTION_ONLY' ? 'QUESTION' : 'STANDALONE';

      if (evaluated.action === 'NEW' || !evaluated.existingSentenceId) {
        const res = insertNewSentenceInImport(db, {
          externalId: extId,
          lang: evaluated.lang,
          sentenceRole: role,
          hasAnswer: false,
          pairGroupId: null,
          pairOrder: 1,
          parsed: evaluated.primaryParsed,
          note,
          now,
        });
        insertedCount += 1;
        vocabUpsertedCount += res.vocabCount;
      } else if (evaluated.action === 'UPDATED') {
        const res = updateExistingSentencePreservingSrs(
          db,
          evaluated.existingSentenceId,
          {
            externalId: extId,
            lang: evaluated.lang,
            sentenceRole: role,
            hasAnswer: false,
            pairGroupId: null,
            pairOrder: 1,
            parsed: evaluated.primaryParsed,
            note,
            nowIso,
          }
        );
        updatedCount += 1;
        vocabUpsertedCount += res.vocabCount;
      }
    }

    if (insertedCount > 0 || updatedCount > 0) {
      markPendingChanges(db);
    }

    return {
      insertedCount,
      updatedCount,
      skippedCount,
      vocabUpsertedCount,
      errorCount,
      errorDetails,
    };
  });
}

/**
 * Đọc trực tiếp một file CSV/TSV (mặc định `imports/master-data.csv`) và đồng bộ Upsert vào SQLite.
 */
export function syncImportFile(
  db: DatabaseSync,
  filePath: string = MASTER_CSV_PATH,
  now: Date = new Date()
): ImportCommitResultDTO & { totalRows: number; filePath: string } {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Không tìm thấy file nguồn tại: ${filePath}`);
  }
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const parsedRows = parseRawImportText(rawContent, 'en');
  const commitRes = commitImportRows(db, parsedRows, now);
  return {
    ...commitRes,
    totalRows: parsedRows.length,
    filePath,
  };
}
