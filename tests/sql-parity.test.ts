import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import {
  attachAnswerToQuestion,
  createSentences,
  getLanguageStats,
  getSentenceById,
  getStudyQueue,
  listSentences,
  recordReview,
  updateSentenceContent,
} from '../src/server/repositories/sentence.repo';
import {
  getSettings,
  getTodayProgress,
  updateSettings,
} from '../src/server/repositories/settings.repo';
import {
  analyzeSyncDiff,
  buildBackupPayload,
  mergeBackupIntoDb,
  snapshotSyncedHashes,
} from '../src/server/services/sync-merge';
import {
  initializeSqlJsSchema,
  SqlJsDatabaseAdapter,
} from '../src/client/lib/sql-js-adapter';
import type { SqlDatabasePort } from '../src/shared/sql-port';

function runIdenticalScenario(db: SqlDatabasePort) {
  const t0 = new Date('2026-12-19T08:00:00.000Z');
  const t1 = new Date('2026-12-19T09:00:00.000Z');

  updateSettings(
    db,
    {
      displayName: 'ParityUser',
      dailyNewLimitEn: 2,
      dailyNewLimitFr: 0,
      requireDueBeforeNew: true,
      ttsRate: 1.05,
    },
    t0
  );

  // 1. Standalone EN
  const [en1] = createSentences(
    db,
    {
      lang: 'en',
      mode: 'STANDALONE',
      externalId: 'P-EN-1',
      viText: 'Tôi muốn [trì hoãn] cuộc họp.',
      targetText: 'I want to [put off] the meeting.',
    },
    t0
  );

  // 2. French unanswered question -> upgrade to Q&A pair
  const [frQ] = createSentences(
    db,
    {
      lang: 'fr',
      mode: 'QUESTION_ONLY',
      externalId: 'P-FR-1',
      viText: 'Bạn có sẵn sàng không?',
      targetText: 'Tu es prêt(e) ?',
    },
    t0
  );
  const { questionCard, answerCard } = attachAnswerToQuestion(
    db,
    frQ.id,
    {
      answerViText: 'Vâng, tôi sẵn sàng.',
      answerTargetText: 'Oui, je suis prêt(e).',
    },
    t0
  );

  // 3. Edit content preserving SRS
  updateSentenceContent(
    db,
    en1.id,
    {
      viText: 'Tôi phải [trì hoãn] cuộc họp.',
      targetText: 'I have to [put off] the meeting.',
    },
    t1
  );

  // 4. Review EN card & FR pair
  recordReview(
    db,
    {
      sentenceId: en1.id,
      grade: 3,
      hintsUsedCount: 0,
      wrongWords: [],
      durationMs: 1200,
    },
    t1
  );
  recordReview(
    db,
    {
      sentenceId: questionCard.id,
      grade: 4,
      hintsUsedCount: 0,
      wrongWords: [],
      durationMs: 900,
    },
    t1
  );
  recordReview(
    db,
    {
      sentenceId: answerCard.id,
      grade: 1,
      hintsUsedCount: 1,
      wrongWords: ['prêt(e)'],
      durationMs: 1500,
    },
    t1
  );

  const stats = getLanguageStats(db, t1);
  const enQueue = getStudyQueue(db, 'en', undefined, t1);
  const frQueue = getStudyQueue(db, 'fr', undefined, t1);
  const enList = listSentences(db, { lang: 'en', search: 'meeting' }, t1);
  const progress = getTodayProgress(db, undefined, t1);
  const updatedEn = getSentenceById(db, en1.id)!;
  const updatedQ = getSentenceById(db, questionCard.id)!;
  const updatedA = getSentenceById(db, answerCard.id)!;

  return {
    settings: {
      displayName: getSettings(db).displayName,
      dailyNewLimitEn: getSettings(db).dailyNewLimitEn,
      dailyNewLimitFr: getSettings(db).dailyNewLimitFr,
      ttsRate: getSettings(db).ttsRate,
      syncProvider: getSettings(db).syncProvider,
    },
    stats,
    enQueueLen: enQueue.length,
    frQueueRoles: frQueue.map((c) => c.sentenceRole),
    enSearchTotal: enList.total,
    progress,
    updatedEnSrs: {
      status: updatedEn.status,
      memoryLevel: updatedEn.memoryLevel,
      repetitionCount: updatedEn.repetitionCount,
      intervalDays: updatedEn.intervalDays,
      easeFactor: updatedEn.easeFactor,
      nextReviewAt: updatedEn.nextReviewAt,
      targetText: updatedEn.targetText,
    },
    pairSyncedNextReviewAtEqual: updatedQ.nextReviewAt === updatedA.nextReviewAt,
    pairNextReviewAt: updatedQ.nextReviewAt,
  };
}

describe('Phase 2: SqlDatabasePort Parity (node:sqlite vs sql.js WASM)', () => {
  it('produces 100% identical state, stats, queues, and SRS across node:sqlite and sql.js', async () => {
    const nodeDb = openDatabase(':memory:');
    const SQL = await initSqlJs();
    const wasmDb = new SqlJsDatabaseAdapter(new SQL.Database());
    initializeSqlJsSchema(wasmDb, 'Galaxy-A56');

    const nodeResult = runIdenticalScenario(nodeDb);
    const wasmResult = runIdenticalScenario(wasmDb);

    expect(wasmResult).toEqual(nodeResult);
    expect(getSettings(wasmDb).deviceName).toBe('Galaxy-A56');

    // Also test cross-engine backup & merge (Windows node:sqlite -> Android sql.js)
    const now = new Date('2026-12-19T12:00:00.000Z');
    const [extraNodeCard] = createSentences(
      nodeDb,
      {
        lang: 'en',
        mode: 'STANDALONE',
        viText: 'Từ máy tính Windows.',
        targetText: 'From Windows Desktop.',
      },
      now
    );
    const nodePayload = buildBackupPayload(nodeDb, now);
    const mergeRes = mergeBackupIntoDb(wasmDb, nodePayload, { mode: 'merge' }, now);
    expect(mergeRes.sentencesInserted).toBe(1);
    expect(
      listSentences(wasmDb, { lang: 'en', search: 'windows' }, now).items[0]
        .targetText
    ).toBe(extraNodeCard.targetText);

    // Verify persistence byte round-trip + dropped UNIQUE on external_id + 3-way analyzeSyncDiff parity
    createSentences(
      wasmDb,
      {
        lang: 'fr',
        mode: 'STANDALONE',
        externalId: 'P-FR-1', // Same external_id allowed without UNIQUE crash!
        viText: 'Một câu khác dùng chung mã cũ.',
        targetText: 'Une autre phrase avec le même code.',
      },
      now
    );
    snapshotSyncedHashes(nodeDb);
    snapshotSyncedHashes(wasmDb);
    const diffWasm = analyzeSyncDiff(wasmDb, buildBackupPayload(nodeDb, now));
    expect(diffWasm.conflicts).toHaveLength(0);

    const exportedBytes = wasmDb.exportBytes();
    expect(exportedBytes.byteLength).toBeGreaterThan(0);
    const reloaded = new SqlJsDatabaseAdapter(new SQL.Database(exportedBytes));
    expect(getLanguageStats(reloaded, now)).toEqual(getLanguageStats(wasmDb, now));

    nodeDb.close();
    wasmDb.close();
    reloaded.close();
  });
});
