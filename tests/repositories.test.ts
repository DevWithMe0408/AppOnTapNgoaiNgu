import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openDatabase,
  performDailyBackupIfNeeded,
} from '../src/server/db';
import {
  attachAnswerToQuestion,
  createSentences,
  deleteSentence,
  getLanguageStats,
  getSentenceById,
  getStudyQueue,
  listSentences,
  recordReview,
  updateSentenceContent,
} from '../src/server/repositories/sentence.repo';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apphoc-sqlite-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on Windows temp
    }
  }
});

describe('Phase 2: SQLite OneDrive Safety, Backup & Repositories', () => {
  it('enforces journal_mode = DELETE on file DB and leaves no WAL/SHM files after close', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'learning.db');
    const backupDir = path.join(dir, 'backups');

    const db = openDatabase(dbPath);
    const journalRow = db.prepare('PRAGMA journal_mode;').get() as {
      journal_mode: string;
    };
    const fkRow = db.prepare('PRAGMA foreign_keys;').get() as {
      foreign_keys: number;
    };
    expect(journalRow.journal_mode.toLowerCase()).toBe('delete');
    expect(Number(fkRow.foreign_keys)).toBe(1);

    createSentences(db, {
      lang: 'fr',
      mode: 'STANDALONE',
      viText: 'Em gái tôi học [ở cạnh trường].',
      targetText: "Ma sœur étudie [à côté de l'école].",
      phrasesText: "ở cạnh trường = à côté de l'école",
    });

    // Test auto-backup rotation (keep max 7)
    fs.mkdirSync(backupDir, { recursive: true });
    for (let day = 1; day <= 8; day++) {
      const fakeDate = new Date(2026, 10, day, 9, 0, 0);
      performDailyBackupIfNeeded(db, dbPath, backupDir, fakeDate, 7);
    }
    const backups = fs.readdirSync(backupDir).sort();
    expect(backups).toHaveLength(7);
    expect(backups[0]).toBe('learning-2026-11-02.db');
    expect(backups[6]).toBe('learning-2026-11-08.db');

    db.close();

    const filesAfterClose = fs.readdirSync(dir).filter((f) => f.startsWith('learning.db'));
    expect(filesAfterClose).toEqual(['learning.db']);
  });

  it('isolates EN/FR stats & queues, performs Q&A Pair Expansion, and syncs MIN(next_review_at)', () => {
    const db = openDatabase(':memory:');
    const t0 = new Date('2026-12-17T08:00:00.000Z');

    // Create 1 EN Q&A Pair + 1 FR Unanswered Question
    const enPair = createSentences(
      db,
      {
        lang: 'en',
        mode: 'QA_PAIR',
        externalId: 'EN-0002',
        viText: 'Bạn [giải quyết căng thẳng] thế nào?',
        targetText: 'How do you [deal with stress]?',
        answerViText: 'Tôi thường [đi dạo] một vòng.',
        answerTargetText: 'I usually [take a walk].',
      },
      t0
    );
    expect(enPair).toHaveLength(2);
    expect(enPair[0].sentenceRole).toBe('QUESTION');
    expect(enPair[0].hasAnswer).toBe(true);
    expect(enPair[1].sentenceRole).toBe('ANSWER');
    expect(enPair[0].pairGroupId).toBe(enPair[1].pairGroupId);

    const [frQuestion] = createSentences(
      db,
      {
        lang: 'fr',
        mode: 'QUESTION_ONLY',
        externalId: 'FR-0002',
        viText: 'Điều gì đã [thúc đẩy bạn]?',
        targetText: "Qu'est-ce qui [t'a poussé] ?",
      },
      t0
    );
    expect(frQuestion.hasAnswer).toBe(false);
    expect(frQuestion.pairGroupId).toBeNull();

    const stats = getLanguageStats(db, t0);
    expect(stats.en).toEqual({
      totalCount: 2,
      newCount: 2,
      dueCount: 0,
      unansweredQuestionCount: 0,
    });
    expect(stats.fr).toEqual({
      totalCount: 1,
      newCount: 1,
      dueCount: 0,
      unansweredQuestionCount: 1,
    });

    // Even if newLimit=1, Pair Expansion must pull BOTH Question (1/2) & Answer (2/2)!
    const enQueue = getStudyQueue(db, 'en', 1, t0);
    expect(enQueue).toHaveLength(2);
    expect(enQueue[0].pairOrder).toBe(1);
    expect(enQueue[1].pairOrder).toBe(2);

    // Review Question as Easy (4 -> +3 days) and Answer as Again (1 -> +1 day)
    const r1 = recordReview(
      db,
      {
        sentenceId: enPair[0].id,
        grade: 4,
        hintsUsedCount: 0,
        wrongWords: [],
        durationMs: 3500,
      },
      t0
    );
    expect(r1.shouldRequeuePair).toBe(false);

    const r2 = recordReview(
      db,
      {
        sentenceId: enPair[1].id,
        grade: 1,
        hintsUsedCount: 2,
        wrongWords: ['take', 'walk'],
        durationMs: 5200,
      },
      t0
    );
    expect(r2.shouldRequeuePair).toBe(true);

    // Verify both Question and Answer synchronized to MIN(next_review_at) (+1 day)
    const qReloaded = getSentenceById(db, enPair[0].id)!;
    const aReloaded = getSentenceById(db, enPair[1].id)!;
    expect(qReloaded.nextReviewAt).toBe('2026-12-18T08:00:00.000Z');
    expect(aReloaded.nextReviewAt).toBe('2026-12-18T08:00:00.000Z');

    // Next day (+1 day): both cards appear together in EN queue!
    const tNextDay = new Date('2026-12-18T09:00:00.000Z');
    const dueQueue = getStudyQueue(db, 'en', 20, tNextDay);
    expect(dueQueue.map((c) => c.id)).toEqual([enPair[0].id, enPair[1].id]);

    db.close();
  });

  it('attaches answer to unanswered question preserving SRS, searches accent-free, and cleans up on delete', () => {
    const db = openDatabase(':memory:');
    const t0 = new Date('2026-12-17T08:00:00.000Z');

    const [qCard] = createSentences(
      db,
      {
        lang: 'fr',
        mode: 'QUESTION_ONLY',
        externalId: 'FR-0010',
        viText: 'Bạn làm gì [ở trường]?',
        targetText: "Qu'est-ce que tu fais [à l'école] ?",
      },
      t0
    );

    // Study the question first so it gains memoryLevel = 2 (Easy)
    recordReview(
      db,
      {
        sentenceId: qCard.id,
        grade: 4,
        hintsUsedCount: 0,
        wrongWords: [],
        durationMs: 2500,
      },
      t0
    );

    // Attach answer later
    const attached = attachAnswerToQuestion(
      db,
      qCard.id,
      {
        answerViText: 'Tôi học tiếng Pháp [với bạn bè].',
        answerTargetText: "J'étudie le français [avec mes amis].",
      },
      t0
    );

    expect(attached.questionCard.hasAnswer).toBe(true);
    expect(attached.questionCard.memoryLevel).toBe(2); // SRS preserved!
    expect(attached.questionCard.pairGroupId).toBeTruthy();
    expect(attached.answerCard.pairGroupId).toBe(attached.questionCard.pairGroupId);
    expect(attached.answerCard.pairOrder).toBe(2);
    // Synchronized nextReviewAt to MIN (which is t0 since Answer is new!)
    expect(attached.questionCard.nextReviewAt).toBe(t0.toISOString());

    // Update content preserving SRS
    const edited = updateSentenceContent(
      db,
      qCard.id,
      {
        viText: 'Bạn thường làm gì [ở trường học]?',
        targetText: "Qu'est-ce que tu fais [à l'école] le matin ?",
      },
      t0
    );
    expect(edited.memoryLevel).toBe(2);
    expect(edited.tokens).toHaveLength(8);

    // Accent-free search
    const searchRes = listSentences(db, { lang: 'fr', search: 'lecole matin' }, t0);
    expect(searchRes.total).toBe(1);
    expect(searchRes.items[0].id).toBe(qCard.id);

    // Delete Answer -> Question reverts cleanly to unanswered (hasAnswer=false, pairGroupId=null)
    deleteSentence(db, attached.answerCard.id);
    const revertedQ = getSentenceById(db, qCard.id)!;
    expect(revertedQ.hasAnswer).toBe(false);
    expect(revertedQ.pairGroupId).toBeNull();
    expect(revertedQ.memoryLevel).toBe(2);

    const unansweredList = listSentences(
      db,
      { lang: 'fr', filter: 'unanswered_questions' },
      t0
    );
    expect(unansweredList.total).toBe(1);

    db.close();
  });
});
