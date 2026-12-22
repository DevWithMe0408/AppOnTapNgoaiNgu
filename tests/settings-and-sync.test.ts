import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { getStudyDayStartIso } from '../src/shared/srs';
import {
  countRemainingByStage,
  insertRequeuedCards,
  resolveCardStudyStage,
} from '../src/shared/study-stage';
import type { SyncBackupPayload } from '../src/shared/types';
import { openDatabase } from '../src/server/db';
import { createApp } from '../src/server/index';
import {
  createSentences,
  deleteSentence,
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
} from '../src/server/services/sync-merge';
import {
  LocalFolderSyncAdapter,
  SYNC_DATA_FILENAME,
  SYNC_META_FILENAME,
} from '../src/server/services/sync-storage';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'apphoc-sync-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
});

describe('Personalization Settings & Local-First Sync', () => {
  it('computes study day start correctly for day_reset_hour = 4 (before & after 4 AM)', () => {
    const before4Am = new Date(2026, 11, 19, 3, 59, 0, 0);
    const expectedPrev = new Date(2026, 11, 18, 4, 0, 0, 0);
    expect(getStudyDayStartIso(before4Am, 4)).toBe(expectedPrev.toISOString());

    const at4Am = new Date(2026, 11, 19, 4, 0, 0, 0);
    const expectedToday = new Date(2026, 11, 19, 4, 0, 0, 0);
    expect(getStudyDayStartIso(at4Am, 4)).toBe(expectedToday.toISOString());

    const after4Am = new Date(2026, 11, 19, 22, 30, 0, 0);
    expect(getStudyDayStartIso(after4Am, 4)).toBe(expectedToday.toISOString());
  });

  it('runs idempotent migration on legacy DB without losing existing sentences or review_logs', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'legacy.db');

    // Create old-style schema without app_settings or sync columns
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE sentences (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        external_id TEXT NULL,
        lang TEXT NOT NULL,
        sentence_role TEXT NOT NULL DEFAULT 'STANDALONE',
        has_answer INTEGER NOT NULL DEFAULT 0,
        pair_group_id TEXT NULL,
        pair_order INTEGER NOT NULL DEFAULT 1,
        vi_text TEXT NOT NULL,
        target_text TEXT NOT NULL,
        tokens_json TEXT NOT NULL,
        target_dedup_key TEXT NOT NULL,
        vi_dedup_key TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        search_norm TEXT NOT NULL,
        note TEXT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        memory_level INTEGER NOT NULL DEFAULT 0,
        repetition_count INTEGER NOT NULL DEFAULT 0,
        interval_days REAL NOT NULL DEFAULT 0,
        ease_factor REAL NOT NULL DEFAULT 2.5,
        lapse_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_reviewed_at TEXT NULL,
        next_review_at TEXT NOT NULL
      );
      CREATE TABLE vocab_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lang TEXT NOT NULL,
        item_type TEXT NOT NULL DEFAULT 'PHRASE',
        base_target TEXT NOT NULL,
        base_target_norm TEXT NOT NULL,
        base_vi TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(lang, base_target_norm)
      );
      CREATE TABLE sentence_phrases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
        vocab_id INTEGER NULL REFERENCES vocab_items(id) ON DELETE SET NULL,
        color_slot INTEGER NOT NULL DEFAULT 1,
        vi_highlight_text TEXT NOT NULL,
        vi_start_idx INTEGER NOT NULL,
        vi_end_idx INTEGER NOT NULL,
        target_phrase_text TEXT NOT NULL,
        target_word_indices_json TEXT NOT NULL
      );
      CREATE TABLE review_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
        reviewed_at TEXT NOT NULL,
        grade INTEGER NOT NULL,
        hints_used_count INTEGER NOT NULL DEFAULT 0,
        wrong_words_json TEXT NOT NULL DEFAULT '[]',
        duration_ms INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO sentences (
        lang, vi_text, target_text, tokens_json, target_dedup_key, vi_dedup_key,
        content_hash, search_norm, created_at, next_review_at
      ) VALUES (
        'en', 'Xin chào', 'Hello', '[]', 'en::STANDALONE::hello', 'en::STANDALONE::xinchao',
        'h1', 'xin chao hello', '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z'
      );
      INSERT INTO review_logs (sentence_id, reviewed_at, grade)
      VALUES (1, '2026-12-01T09:00:00.000Z', 3);
    `);
    legacyDb.close();

    // Open twice to verify idempotency
    const db1 = openDatabase(dbPath);
    const settings1 = getSettings(db1);
    const sRow = db1
      .prepare('SELECT sync_uid, content_updated_at, deleted_at FROM sentences WHERE id = 1')
      .get() as { sync_uid: string; content_updated_at: string; deleted_at: string | null };
    const lRow = db1
      .prepare('SELECT log_uid, device_id FROM review_logs WHERE id = 1')
      .get() as { log_uid: string; device_id: string };

    expect(settings1.profileId).toBeTruthy();
    expect(sRow.sync_uid).toBeTruthy();
    expect(sRow.content_updated_at).toBe('2026-12-01T08:00:00.000Z');
    expect(sRow.deleted_at).toBeNull();
    expect(lRow.log_uid).toBeTruthy();
    expect(lRow.device_id).toBe(settings1.deviceId);
    db1.close();

    const db2 = openDatabase(dbPath);
    const sRow2 = db2
      .prepare('SELECT sync_uid FROM sentences WHERE id = 1')
      .get() as { sync_uid: string };
    expect(sRow2.sync_uid).toBe(sRow.sync_uid);
    db2.close();
  });

  it('enforces daily_new_limit_en/fr from review_logs, supports 0 (unlimited), and hides soft-deleted cards', () => {
    const db = openDatabase(':memory:');
    const now = new Date(2026, 11, 19, 10, 0, 0, 0);

    for (let i = 1; i <= 5; i++) {
      createSentences(
        db,
        {
          lang: 'en',
          mode: 'STANDALONE',
          viText: `Câu tiếng Anh số ${i}`,
          targetText: `English sentence number ${i}.`,
        },
        now
      );
    }
    for (let i = 1; i <= 3; i++) {
      createSentences(
        db,
        {
          lang: 'fr',
          mode: 'STANDALONE',
          viText: `Câu tiếng Pháp số ${i}`,
          targetText: `Phrase française numéro ${i}.`,
        },
        now
      );
    }

    updateSettings(db, { dailyNewLimitEn: 2, dailyNewLimitFr: 0, dayResetHour: 4 }, now);

    // EN capped at 2; FR unlimited (3)
    const enQueue1 = getStudyQueue(db, 'en', undefined, now);
    expect(enQueue1).toHaveLength(2);
    const frQueue1 = getStudyQueue(db, 'fr', undefined, now);
    expect(frQueue1).toHaveLength(3);

    // Learn 2 EN cards today
    recordReview(
      db,
      { sentenceId: enQueue1[0].id, grade: 3, hintsUsedCount: 0, wrongWords: [], durationMs: 1000 },
      now
    );
    recordReview(
      db,
      { sentenceId: enQueue1[1].id, grade: 3, hintsUsedCount: 0, wrongWords: [], durationMs: 1000 },
      now
    );

    // Reloading queue on the same study day returns 0 new EN cards
    const enQueueAfter = getStudyQueue(db, 'en', undefined, now);
    expect(enQueueAfter).toHaveLength(0);

    const progress = getTodayProgress(db, undefined, now);
    expect(progress.en.learnedNewToday).toBe(2);
    expect(progress.en.remainingNew).toBe(0);
    expect(progress.fr.remainingNew).toBeNull();

    // Soft-delete 1 FR card -> hidden from stats, queue, listSentences
    deleteSentence(db, frQueue1[0].id, false, now);
    expect(getLanguageStats(db, now).fr.totalCount).toBe(2);
    expect(listSentences(db, { lang: 'fr' }, now).total).toBe(2);
    expect(getStudyQueue(db, 'fr', undefined, now)).toHaveLength(2);

    // Next study day (after 4 AM tomorrow) -> remaining EN new cards unlock again
    const tomorrow = new Date(2026, 11, 20, 5, 0, 0, 0);
    const enQueueTomorrow = getStudyQueue(db, 'en', undefined, tomorrow);
    expect(enQueueTomorrow.some((c) => c.status === 'new')).toBe(true);

    db.close();
  });

  it('merges concurrent device updates deterministically (LWW settings, union review_logs, replay SRS, soft-delete)', () => {
    const dbA = openDatabase(':memory:');
    const dbB = openDatabase(':memory:');
    const t0 = new Date('2026-12-19T08:00:00.000Z');
    const t1 = new Date('2026-12-19T09:00:00.000Z');
    const t2 = new Date('2026-12-19T10:00:00.000Z');
    const t3 = new Date('2026-12-19T11:00:00.000Z');

    updateSettings(
      dbA,
      { deviceName: 'Device-A', syncFolderPath: 'C:\\SyncA', dailyNewLimitEn: 10 },
      t0
    );
    const [cardA] = createSentences(
      dbA,
      {
        lang: 'en',
        mode: 'STANDALONE',
        externalId: 'SYNC-01',
        viText: 'Tôi thích [đi bộ].',
        targetText: 'I like to [go walking].',
      },
      t0
    );
    const [cardToDeleteA] = createSentences(
      dbA,
      {
        lang: 'en',
        mode: 'STANDALONE',
        externalId: 'SYNC-DEL',
        viText: 'Câu sẽ bị xóa',
        targetText: 'This sentence will be deleted.',
      },
      t0
    );

    // Clone A -> B
    const initialBackup = buildBackupPayload(dbA, t0);
    mergeBackupIntoDb(dbB, initialBackup, { mode: 'replace' }, t0);
    updateSettings(
      dbB,
      { deviceName: 'Device-B', syncFolderPath: 'C:\\SyncB' },
      t0
    );
    const cardB = listSentences(dbB, { lang: 'en', search: 'walking' }, t0).items[0];
    const cardToDeleteB = listSentences(dbB, { lang: 'en', search: 'deleted' }, t0).items[0];

    // Concurrent changes:
    // - A updates dailyNewLimitEn at t1, edits card content at t2, reviews card at t1 (grade 3)
    updateSettings(dbA, { dailyNewLimitEn: 25 }, t1);
    updateSentenceContent(
      dbA,
      cardA.id,
      {
        viText: 'Tôi rất thích [đi bộ mỗi sáng].',
        targetText: 'I really like to [go walking every morning].',
      },
      t2
    );
    recordReview(
      dbA,
      { sentenceId: cardA.id, grade: 3, hintsUsedCount: 0, wrongWords: [], durationMs: 1200 },
      t1
    );

    // - B updates ttsRate at t2, reviews the SAME card at t2 (grade 4), deletes SYNC-DEL at t3
    updateSettings(dbB, { ttsRate: 1.25 }, t2);
    recordReview(
      dbB,
      { sentenceId: cardB.id, grade: 4, hintsUsedCount: 0, wrongWords: [], durationMs: 900 },
      t2
    );
    deleteSentence(dbB, cardToDeleteB.id, false, t3);

    // Merge B -> A and A -> B
    const payloadA1 = buildBackupPayload(dbA, t3);
    const payloadB1 = buildBackupPayload(dbB, t3);

    const mergeIntoA = mergeBackupIntoDb(dbA, payloadB1, { mode: 'merge' }, t3);
    const mergeIntoB = mergeBackupIntoDb(dbB, payloadA1, { mode: 'merge' }, t3);

    expect(mergeIntoA.srsReplayedCount).toBe(1);
    expect(mergeIntoB.srsReplayedCount).toBe(1);

    // Verify field-level LWW settings + local-only fields preserved
    const settingsA = getSettings(dbA);
    const settingsB = getSettings(dbB);
    expect(settingsA.dailyNewLimitEn).toBe(25);
    expect(settingsA.ttsRate).toBe(1.25);
    expect(settingsA.deviceName).toBe('Device-A');
    expect(settingsA.syncFolderPath).toBe('C:\\SyncA');

    expect(settingsB.dailyNewLimitEn).toBe(25);
    expect(settingsB.ttsRate).toBe(1.25);
    expect(settingsB.deviceName).toBe('Device-B');
    expect(settingsB.syncFolderPath).toBe('C:\\SyncB');

    // Verify deterministic identical SRS state on both A and B after replay
    const finalCardA = getSentenceById(dbA, cardA.id)!;
    const finalCardB = getSentenceById(dbB, cardB.id)!;
    expect(finalCardA.targetText).toBe('I really like to go walking every morning.');
    expect(finalCardB.targetText).toBe('I really like to go walking every morning.');
    expect(finalCardA.repetitionCount).toBe(2);
    expect(finalCardB.repetitionCount).toBe(2);
    expect(finalCardA.intervalDays).toBe(finalCardB.intervalDays);
    expect(finalCardA.easeFactor).toBe(finalCardB.easeFactor);
    expect(finalCardA.memoryLevel).toBe(finalCardB.memoryLevel);
    expect(finalCardA.nextReviewAt).toBe(finalCardB.nextReviewAt);

    // Verify review_logs union count (2 unique logs, no duplicates)
    const countLogsA = dbA
      .prepare('SELECT COUNT(*) AS cnt FROM review_logs WHERE sentence_id = ?')
      .get(cardA.id) as { cnt: number };
    const countLogsB = dbB
      .prepare('SELECT COUNT(*) AS cnt FROM review_logs WHERE sentence_id = ?')
      .get(cardB.id) as { cnt: number };
    expect(Number(countLogsA.cnt)).toBe(2);
    expect(Number(countLogsB.cnt)).toBe(2);

    // Verify soft-delete propagated & not resurrected
    expect(getSentenceById(dbA, cardToDeleteA.id)).toBeNull();
    expect(getSentenceById(dbB, cardToDeleteB.id)).toBeNull();

    dbA.close();
    dbB.close();
  });

  it('supports REST API /api/settings, export/import backup, and LocalFolderSyncAdapter optimistic lock', async () => {
    const syncDir = makeTempDir('apphoc-gdrive-sync-');
    const db1 = openDatabase(':memory:');
    const db2 = openDatabase(':memory:');
    const app1 = createApp({ getDb: () => db1 });
    const app2 = createApp({ getDb: () => db2 });

    // GET & PUT /api/settings + validation
    const badRes = await app1.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dayResetHour: 99 }),
    });
    expect(badRes.status).toBe(400);

    const putRes = await app1.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Minh',
        dailyNewLimitEn: 20,
        ttsRate: 1.1,
        syncFolderPath: syncDir,
        autoSyncEnabled: true,
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      settings: ReturnType<typeof getSettings>;
    };
    expect(putJson.settings.displayName).toBe('Minh');
    expect(putJson.settings.settingsUpdatedAt.dailyNewLimitEn).toBeTruthy();

    // Add sentence on app1 and export backup
    createSentences(db1, {
      lang: 'fr',
      mode: 'STANDALONE',
      viText: 'Tôi học tiếng Pháp.',
      targetText: "J'apprends le français.",
    });

    const exportRes = await app1.request('/api/sync/export');
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-disposition')).toContain(
      'backup-apphocngoaingu-'
    );
    const backup = (await exportRes.json()) as SyncBackupPayload;
    expect(backup.schemaVersion).toBe(1);

    // Import (replace) into app2
    const importRes = await app2.request('/api/sync/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'replace', data: backup }),
    });
    expect(importRes.status).toBe(200);
    expect(getLanguageStats(db2).fr.totalCount).toBe(1);

    // Push app1 -> LocalFolderSyncAdapter
    const push1 = await app1.request('/api/sync/push', { method: 'POST' });
    expect(push1.status).toBe(200);
    const push1Json = (await push1.json()) as { remoteMeta: { revision: number } };
    expect(push1Json.remoteMeta.revision).toBe(1);
    expect(fs.existsSync(path.join(syncDir, SYNC_META_FILENAME))).toBe(true);
    expect(fs.existsSync(path.join(syncDir, SYNC_DATA_FILENAME))).toBe(true);

    // Verify no leftover .tmp files
    const leftoverTmp = fs.readdirSync(syncDir).filter((f) => f.endsWith('.tmp'));
    expect(leftoverTmp).toHaveLength(0);

    // Configure app2 to point to same sync folder, add a new EN sentence on app2, and push
    // app2 has lastSyncedRevision = 0 < remote revision = 1 -> optimistic lock must pull+merge first!
    await app2.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ syncFolderPath: syncDir }),
    });
    createSentences(db2, {
      lang: 'en',
      mode: 'STANDALONE',
      viText: 'Chào buổi sáng.',
      targetText: 'Good morning.',
    });

    const statusBefore = await app2.request('/api/sync/status');
    const statusJson = (await statusBefore.json()) as { hasRemoteUpdate: boolean };
    expect(statusJson.hasRemoteUpdate).toBe(true);

    const push2 = await app2.request('/api/sync/push', { method: 'POST' });
    expect(push2.status).toBe(200);
    const push2Json = (await push2.json()) as {
      pulledBeforePush: boolean;
      remoteMeta: { revision: number };
    };
    expect(push2Json.pulledBeforePush).toBe(true);
    expect(push2Json.remoteMeta.revision).toBe(2);

    // Pull on app1 -> receives app2's EN sentence
    const pull1 = await app1.request('/api/sync/pull', { method: 'POST' });
    expect(pull1.status).toBe(200);
    expect(getLanguageStats(db1).en.totalCount).toBe(1);
    expect(getLanguageStats(db1).fr.totalCount).toBe(1);

    // Verify LocalFolderSyncAdapter directly
    const adapter = new LocalFolderSyncAdapter(syncDir);
    const meta = await adapter.readMeta();
    expect(meta?.revision).toBe(2);

    db1.close();
    db2.close();
  });

  it('respects requireDueBeforeNew setting in getStudyQueue', () => {
    const db = openDatabase(':memory:');
    const past = new Date('2026-12-10T08:00:00.000Z');
    const now = new Date('2026-12-19T10:00:00.000Z');

    const [dueCard] = createSentences(
      db,
      {
        lang: 'en',
        mode: 'STANDALONE',
        viText: 'Câu ôn đến hạn.',
        targetText: 'Due review card.',
      },
      past
    );
    recordReview(
      db,
      {
        sentenceId: dueCard.id,
        grade: 3,
        hintsUsedCount: 0,
        wrongWords: [],
        durationMs: 800,
      },
      past
    );
    // Force due in the past
    db.prepare('UPDATE sentences SET next_review_at = ? WHERE id = ?').run(
      '2026-12-15T08:00:00.000Z',
      dueCard.id
    );

    const [newCard] = createSentences(
      db,
      {
        lang: 'en',
        mode: 'STANDALONE',
        viText: 'Câu mới hoàn toàn.',
        targetText: 'Brand new card.',
      },
      now
    );

    // Default: requireDueBeforeNew = true -> due first
    updateSettings(db, { requireDueBeforeNew: true }, now);
    const dueFirst = getStudyQueue(db, 'en', undefined, now);
    expect(dueFirst.map((c) => c.id)).toEqual([dueCard.id, newCard.id]);

    // requireDueBeforeNew = false -> new first
    updateSettings(db, { requireDueBeforeNew: false }, now);
    const newFirst = getStudyQueue(db, 'en', undefined, now);
    expect(newFirst.map((c) => c.id)).toEqual([newCard.id, dueCard.id]);

    db.close();
  });

  it('classifies 4 card study stages, counts remaining queue groups, and inserts requeued cards correctly', () => {
    const cards = [
      { id: 1, status: 'review' as const, intervalDays: 6 },
      { id: 2, status: 'learning' as const, intervalDays: 1 },
      { id: 3, status: 'new' as const, intervalDays: 0 },
      { id: 4, status: 'new' as const, intervalDays: 0 },
    ];
    const requeued = new Set<number>([2]);

    expect(resolveCardStudyStage(cards[0], new Set()).kind).toBe('REVIEW');
    expect(resolveCardStudyStage(cards[0], new Set()).label).toContain('6 ngày');
    expect(resolveCardStudyStage(cards[1], new Set()).kind).toBe('LEARNING');
    expect(resolveCardStudyStage(cards[1], requeued).kind).toBe('REQUEUED');
    expect(resolveCardStudyStage(cards[2], new Set()).kind).toBe('NEW');

    expect(countRemainingByStage(cards, 0, requeued)).toEqual({
      reviewCount: 1,
      newCount: 2,
      requeuedCount: 1,
    });

    // before_new_cards: failed OLD card inserts before first new card
    const afterOldFail = insertRequeuedCards(
      cards,
      0,
      [{ id: 1, status: 'learning' as const, intervalDays: 0 }],
      'before_new_cards',
      false
    );
    expect(afterOldFail.map((c) => c.id)).toEqual([1, 2, 1, 3, 4]);

    // before_new_cards: failed NEW card always pushes to end of session
    const afterNewFail = insertRequeuedCards(
      cards,
      2,
      [{ id: 3, status: 'learning' as const, intervalDays: 0 }],
      'before_new_cards',
      true
    );
    expect(afterNewFail.map((c) => c.id)).toEqual([1, 2, 3, 4, 3]);
  });

  it('detects 3-way true conflicts (edit_vs_edit & edit_vs_delete), enforces 409 optimistic lock, preserves SRS on resolution, and never merges unrelated same external_id', async () => {
    const syncDir = makeTempDir('apphoc-3way-sync-');
    const dbA = openDatabase(':memory:');
    const dbB = openDatabase(':memory:');
    const appA = createApp({ getDb: () => dbA });
    const appB = createApp({ getDb: () => dbB });

    // Configure both devices to the same sync folder
    await appA.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceName: 'Windows-PC', syncFolderPath: syncDir }),
    });
    await appB.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceName: 'Galaxy-A56', syncFolderPath: syncDir }),
    });

    // Seed 3 cards on Device A and push rev #1
    const [card1] = createSentences(dbA, {
      lang: 'en',
      mode: 'STANDALONE',
      externalId: 'C-1',
      viText: 'Bản gốc câu 1',
      targetText: 'Original sentence one.',
    });
    const [card2] = createSentences(dbA, {
      lang: 'en',
      mode: 'STANDALONE',
      externalId: 'C-2',
      viText: 'Bản gốc câu 2',
      targetText: 'Original sentence two.',
    });
    const [card3] = createSentences(dbA, {
      lang: 'en',
      mode: 'STANDALONE',
      externalId: 'C-3',
      viText: 'Bản gốc câu 3',
      targetText: 'Original sentence three.',
    });

    const push1 = await (await appA.request('/api/sync/push', { method: 'POST' })).json();
    expect(push1.pushed).toBe(true);
    expect(push1.remoteMeta.revision).toBe(1);

    // Device B pulls rev #1 -> both now share synced_content_hash baseline!
    const pullB1 = await (await appB.request('/api/sync/pull', { method: 'POST' })).json();
    expect(pullB1.pulled).toBe(true);
    expect(pullB1.needsResolution).toBe(false);

    const bCard1 = listSentences(dbB, { lang: 'en', search: 'one' }).items[0];
    const bCard2 = listSentences(dbB, { lang: 'en', search: 'two' }).items[0];
    const bCard3 = listSentences(dbB, { lang: 'en', search: 'three' }).items[0];

    // 1. One-sided edit on A only (card3) -> fast-forward with ZERO conflicts!
    updateSentenceContent(dbA, card3.id, {
      viText: 'Câu 3 sửa 1 chiều từ PC',
      targetText: 'Sentence three edited on PC.',
    });
    const push2 = await (await appA.request('/api/sync/push', { method: 'POST' })).json();
    expect(push2.pushed).toBe(true);
    expect(push2.remoteMeta.revision).toBe(2);

    const pullB2 = await (await appB.request('/api/sync/pull', { method: 'POST' })).json();
    expect(pullB2.pulled).toBe(true);
    expect(pullB2.needsResolution).toBe(false);
    expect(getSentenceById(dbB, bCard3.id)!.targetText).toBe('Sentence three edited on PC.');

    // 2. Concurrent TRUE CONFLICTS + Concurrent SRS reviews + Same external_id collision offline:
    // - Both A & B edit card1 differently AND both review card1 (different review logs!)
    // - A edits card2 while B deletes card2 (edit_vs_delete)
    // - Both A & B independently create different FR sentences using the SAME external_id "FR-SHARED-1"
    const t1 = new Date('2026-12-20T09:00:00.000Z');
    const t2 = new Date('2026-12-20T10:00:00.000Z');

    updateSentenceContent(
      dbA,
      card1.id,
      { viText: 'Câu 1 sửa trên PC', targetText: 'Sentence one edited on PC.' },
      t1
    );
    recordReview(
      dbA,
      { sentenceId: card1.id, grade: 3, hintsUsedCount: 0, wrongWords: [], durationMs: 1000 },
      t1
    );
    updateSentenceContent(
      dbA,
      card2.id,
      { viText: 'Câu 2 sửa trên PC', targetText: 'Sentence two edited on PC.' },
      t1
    );
    createSentences(dbA, {
      lang: 'fr',
      mode: 'STANDALONE',
      externalId: 'FR-SHARED-1',
      viText: 'Câu Pháp máy PC',
      targetText: 'Bonjour depuis le PC.',
    });

    // Push A -> rev #3
    const push3 = await (await appA.request('/api/sync/push', { method: 'POST' })).json();
    expect(push3.pushed).toBe(true);
    expect(push3.remoteMeta.revision).toBe(3);

    // Offline changes on B (still at rev #2)
    updateSentenceContent(
      dbB,
      bCard1.id,
      { viText: 'Câu 1 sửa trên Android', targetText: 'Sentence one edited on Android.' },
      t2
    );
    recordReview(
      dbB,
      { sentenceId: bCard1.id, grade: 4, hintsUsedCount: 0, wrongWords: [], durationMs: 800 },
      t2
    );
    deleteSentence(dbB, bCard2.id, false, t2);
    createSentences(dbB, {
      lang: 'fr',
      mode: 'STANDALONE',
      externalId: 'FR-SHARED-1',
      viText: 'Câu Pháp máy Android',
      targetText: 'Salut depuis Android.',
    });

    // Preview & Push on B MUST pause and return needsResolution = true with 2 true conflicts!
    const previewB = await (await appB.request('/api/sync/preview', { method: 'POST' })).json();
    expect(previewB.remoteRevision).toBe(3);
    expect(previewB.conflicts).toHaveLength(2);
    expect(previewB.incomingNewCount).toBe(1); // FR sentence from PC
    expect(previewB.outgoingNewCount).toBe(1); // FR sentence from Android

    const pushBBlocked = await (await appB.request('/api/sync/push', { method: 'POST' })).json();
    expect(pushBBlocked.pushed).toBe(false);
    expect(pushBBlocked.needsResolution).toBe(true);
    expect(pushBBlocked.preview.conflicts).toHaveLength(2);

    const c1Conflict = previewB.conflicts.find((c: any) => c.conflictKey === bCard1.syncUid);
    const c2Conflict = previewB.conflicts.find((c: any) => c.conflictKey === bCard2.syncUid);
    expect(c1Conflict.kind).toBe('edit_vs_edit');
    expect(c2Conflict.kind).toBe('delete_vs_edit');

    // Optimistic lock test: wrong expectedRevision -> 409 Conflict!
    const staleRes = await appB.request('/api/sync/resolve-and-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: 999,
        resolutions: {
          [c1Conflict.conflictKey]: 'keep_local',
          [c2Conflict.conflictKey]: 'use_remote',
        },
        pushAfterMerge: true,
      }),
    });
    expect(staleRes.status).toBe(409);

    // Resolve properly on B:
    // - card1: keep_local (Android's text wins)
    // - card2: use_remote (restore PC's edited card2 instead of B's delete!)
    const resolveOk = await appB.request('/api/sync/resolve-and-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: 3,
        resolutions: {
          [c1Conflict.conflictKey]: 'keep_local',
          [c2Conflict.conflictKey]: 'use_remote',
        },
        pushAfterMerge: true,
      }),
    });
    expect(resolveOk.status).toBe(200);
    const resolveJson = await resolveOk.json();
    expect(resolveJson.pushed).toBe(true);
    expect(resolveJson.remoteMeta.revision).toBe(4);

    // Verify B's state: card1 kept Android text AND replayed BOTH review logs (repetitionCount = 2)!
    const bCard1After = getSentenceById(dbB, bCard1.id)!;
    expect(bCard1After.targetText).toBe('Sentence one edited on Android.');
    expect(bCard1After.repetitionCount).toBe(2);

    // card2 was restored from PC!
    const bCard2After = getSentenceById(dbB, bCard2.id)!;
    expect(bCard2After).toBeTruthy();
    expect(bCard2After.targetText).toBe('Sentence two edited on PC.');

    // BOTH unrelated FR sentences with the same external_id "FR-SHARED-1" coexist cleanly!
    const frListB = listSentences(dbB, { lang: 'fr' });
    expect(frListB.total).toBe(2);

    // Device A pulls rev #4 cleanly with 0 conflicts and matches B!
    const pullA = await (await appA.request('/api/sync/pull', { method: 'POST' })).json();
    expect(pullA.pulled).toBe(true);
    expect(pullA.needsResolution).toBe(false);
    expect(getSentenceById(dbA, card1.id)!.targetText).toBe('Sentence one edited on Android.');
    expect(getSentenceById(dbA, card1.id)!.repetitionCount).toBe(2);
    expect(listSentences(dbA, { lang: 'fr' }).total).toBe(2);

    // analyzeSyncDiff should now report 0 conflicts
    const finalDiffA = analyzeSyncDiff(dbA, buildBackupPayload(dbB));
    expect(finalDiffA.conflicts).toHaveLength(0);

    dbA.close();
    dbB.close();
  });
});
