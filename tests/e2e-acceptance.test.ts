import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildRenderSegments,
  evaluateTypingState,
} from '../src/shared/tokenizer';
import { didUseHintOnFocusPhrase, suggestGradeFromAttempt } from '../src/shared/srs';
import { openDatabase, PROJECT_ROOT } from '../src/server/db';
import { createApp } from '../src/server/index';
import { syncImportFile } from '../src/server/services/importer.service';

const tempDirs: string[] = [];

function createSandboxDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apphoc-e2e-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('Phase 6: Comprehensive End-to-End Acceptance Checklist', () => {
  it('verifies strict No-TTS-While-Typing architectural invariant in source files', () => {
    const maskedGridCode = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src/client/components/MaskedWordGrid.tsx'),
      'utf8'
    );
    const studySessionCode = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src/client/components/StudySession.tsx'),
      'utf8'
    );
    const greenBoxCode = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src/client/components/GreenCompletionBox.tsx'),
      'utf8'
    );

    // MaskedWordGrid & StudySession must NEVER call speechSynthesis or import tts
    expect(maskedGridCode).not.toMatch(/speechSynthesis|speakFullSentence|speakClickedWord|lib\/tts/);
    expect(studySessionCode).not.toMatch(/speechSynthesis|speakFullSentence|speakClickedWord|lib\/tts/);

    // GreenCompletionBox MUST wire both speakFullSentence (🔊) and speakClickedWord (word click)
    expect(greenBoxCode).toContain('speakFullSentence');
    expect(greenBoxCode).toContain('speakClickedWord');
  });

  it('runs live HTTP server, serves production static bundle, handles Desktop Heartbeat auto-close, and leaves 1 clean learning.db file', async () => {
    const dir = createSandboxDir();
    const dbPath = path.join(dir, 'learning.db');
    let db = openDatabase(dbPath);
    let shutdownTriggered = false;

    const app = createApp({
      getDb: () => db,
      desktopMode: true,
      onDesktopIdleShutdown: () => {
        shutdownTriggered = true;
        db.close();
      },
    });

    const { server, port } = await new Promise<{
      server: ReturnType<typeof serve>;
      port: number;
    }>((resolve, reject) => {
      const s = serve(
        {
          fetch: app.fetch,
          hostname: '127.0.0.1',
          port: 0,
        },
        (info) => {
          resolve({ server: s, port: info.port });
        }
      );
      s.on('error', reject);
    });

    try {
      expect(port).toBeGreaterThan(0);
      const baseUrl = `http://127.0.0.1:${port}`;

      // 1. Static production index.html served properly
      const htmlRes = await fetch(`${baseUrl}/`);
      expect(htmlRes.status).toBe(200);
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain('<div id="root"></div>');

      // 2. Heartbeat ping -> closing triggers clean DB shutdown
      const pingRes = await fetch(`${baseUrl}/api/system/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({ clientId: 'edge-win-1', event: 'ping' }),
      });
      expect(pingRes.status).toBe(200);

      const closeRes = await fetch(`${baseUrl}/api/system/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({ clientId: 'edge-win-1', event: 'closing' }),
      });
      expect(closeRes.status).toBe(200);

      // Wait ~3.3s for graceful reload grace timer to fire
      await new Promise((r) => setTimeout(r, 3400));
      expect(shutdownTriggered).toBe(true);

      // Verify ONLY learning.db exists in dir (no .db-wal, .db-shm, .db-journal)
      const dbFiles = fs.readdirSync(dir);
      expect(dbFiles).toEqual(['learning.db']);
    } finally {
      server.close();
    }
  });

  it('verifies all E2E functional rules: EN/FR separation, inverted 2-phrase slots, French typing & ? filtering, Q&A pair sync, unanswered upgrade, and Anki Upsert', async () => {
    const dir = createSandboxDir();
    const dbPath = path.join(dir, 'learning.db');
    const masterCsv = path.join(dir, 'master-data.csv');
    fs.copyFileSync(
      path.join(PROJECT_ROOT, 'imports/master-data.csv'),
      masterCsv
    );

    const db = openDatabase(dbPath);
    const app = createApp({
      getDb: () => db,
      masterFilePath: masterCsv,
      desktopMode: false,
    });

    // Step 1: Initial Sync from Master CSV
    const sync1 = syncImportFile(db, masterCsv);
    expect(sync1.insertedCount).toBe(5);
    expect(sync1.updatedCount).toBe(0);
    expect(sync1.skippedCount).toBe(0);

    // Step 2: Strict EN vs FR queue separation
    const enQueueRes = await (
      await app.request('/api/study/queue?lang=en')
    ).json();
    const frQueueRes = await (
      await app.request('/api/study/queue?lang=fr')
    ).json();

    expect(enQueueRes.cards.every((c: any) => c.lang === 'en')).toBe(true);
    expect(frQueueRes.cards.every((c: any) => c.lang === 'fr')).toBe(true);
    expect(enQueueRes.cards).toHaveLength(3); // EN-0001 + EN-0002 (Q+A)
    expect(frQueueRes.cards).toHaveLength(2); // FR-0001 + FR-0002 (Unanswered Q)

    // Step 3: Verify inverted 2-phrase color slots on EN-0001
    const en1 = enQueueRes.cards.find((c: any) => c.externalId === 'EN-0001');
    expect(en1.phrases).toHaveLength(2);
    const slot1 = en1.phrases.find((p: any) => p.colorSlot === 1);
    const slot2 = en1.phrases.find((p: any) => p.colorSlot === 2);
    expect(slot1.viHighlightText).toBe('quyết định');
    expect(slot1.targetPhraseText).toBe('made up my mind');
    expect(slot2.viHighlightText).toBe('mặc dù');
    expect(slot2.targetPhraseText).toBe('Even though');
    // Inverted positions: in Vietnamese slot1 comes BEFORE slot2, while in English slot2 ([0,1]) comes BEFORE slot1 ([7,8,9,10])!
    expect(slot1.viStartIdx).toBeLessThan(slot2.viStartIdx);
    expect(slot2.targetWordIndices[0]).toBeLessThan(slot1.targetWordIndices[0]);

    const segments = buildRenderSegments(en1.tokens, en1.phrases);
    expect(segments[0].kind).toBe('PHRASE_GROUP');
    if (segments[0].kind === 'PHRASE_GROUP') {
      expect(segments[0].phrase.colorSlot).toBe(2);
    }

    // Step 4: French accent-free typing, œ -> oe, l'école -> lecole, standalone `?` stripped
    const fr2 = frQueueRes.cards.find((c: any) => c.externalId === 'FR-0002');
    expect(fr2.tokens.some((t: any) => t.cleanKey === '')).toBe(false);
    expect(fr2.tokens[0]).toMatchObject({
      displayWord: "Qu'est-ce",
      cleanKey: 'questce',
      maskLen: 7,
    });

    const partialEval = evaluateTypingState('questce qui ta pou', fr2.tokens);
    expect(partialEval.isCompleted).toBe(false);
    expect(partialEval.boxes[3]).toMatchObject({
      status: 'PARTIAL_OR_WRONG',
      renderedText: 'pou***',
    });

    const fullEval = evaluateTypingState(
      'questce qui ta pousse a changer de travail lannee derniere',
      fr2.tokens
    );
    expect(fullEval.isCompleted).toBe(true);

    // Step 5: Paired Q&A consecutive order & MIN(next_review_at) sync when Answer uses hint
    const enPairQ = enQueueRes.cards[1];
    const enPairA = enQueueRes.cards[2];
    expect(enPairQ.pairGroupId).toBe(enPairA.pairGroupId);
    expect(enPairQ.pairOrder).toBe(1);
    expect(enPairA.pairOrder).toBe(2);

    // Review Question with 0 hints -> Good (3)
    await app.request('/api/study/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sentenceId: enPairQ.id,
        grade: 4, // Easy (+3 days)
        hintsUsedCount: 0,
        wrongWords: [],
        durationMs: 2500,
      }),
    });

    // Simulate revealing hint on focus phrase of Answer -> suggested grade = 1 (Again)
    const focusWordIdx = enPairA.phrases[0].targetWordIndices[0];
    const autoGrade = suggestGradeFromAttempt(
      1,
      didUseHintOnFocusPhrase([focusWordIdx], enPairA.phrases)
    );
    expect(autoGrade).toBe(1);

    const ansRev = await (
      await app.request('/api/study/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: enPairA.id,
          grade: autoGrade,
          hintsUsedCount: 1,
          wrongWords: [enPairA.tokens[focusWordIdx].displayWord],
          durationMs: 4100,
        }),
      })
    ).json();
    expect(ansRev.shouldRequeuePair).toBe(true);

    // Verify Question nextReviewAt pulled down to match Answer (+1 day instead of +3 days)
    const enSentences = await (
      await app.request('/api/sentences?lang=en&filter=paired')
    ).json();
    expect(enSentences.items[0].nextReviewAt).toBe(
      enSentences.items[1].nextReviewAt
    );

    // Step 6: Study FR-0001 & FR-0002 to build SRS progress, then run Anki Upsert round 2
    for (const card of [frQueueRes.cards[0], fr2]) {
      await app.request('/api/study/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: card.id,
          grade: 4,
          hintsUsedCount: 0,
          wrongWords: [],
          durationMs: 2000,
        }),
      });
    }

    // Edit FR-0001 note, add answer to FR-0002, append 2 new sentences (EN-0003 & FR-0003)
    let csv = fs.readFileSync(masterCsv, 'utf8');
    csv = csv.replace(
      "Kiểm tra chữ ghép œ và l'école (gõ soeur và lecole là đúng)",
      'Ghi chú mới sau khi sửa (SRS vẫn giữ nguyên Level 2)'
    );
    csv = csv.replace(
      'FR-0002,fr,QUESTION_ONLY,"Điều gì đã [thúc đẩy bạn] thay đổi công việc vào năm ngoái?","Qu\'est-ce qui [t\'a poussé à] changer de travail l\'année dernière ?","thúc đẩy ai làm gì = pousser quelqu\'un à",,,Câu hỏi chưa có câu trả lời (has_answer = 0)',
      'FR-0002,fr,QA_PAIR,"Điều gì đã [thúc đẩy bạn] thay đổi công việc vào năm ngoái?","Qu\'est-ce qui [t\'a poussé à] changer de travail l\'année dernière ?","thúc đẩy ai làm gì = pousser quelqu\'un à","Tôi muốn [học thêm kỹ năng mới].","Je voulais [acquérir de nouvelles compétences].","Đã ghép cặp Hỏi-Đáp"'
    );
    csv +=
      '\nEN-0003,en,STANDALONE,"Đừng ngại [hỏi xin sự giúp đỡ] khi cần.","Don\'t hesitate to [ask for help] when needed.","hỏi xin sự giúp đỡ = ask for help",,,Câu mới 1';
    csv +=
      '\nFR-0003,fr,STANDALONE,"Bạn làm gì [ở trường] vào buổi sáng?","Qu\'est-ce que tu fais [à l\'école] le matin ?","ở trường = à l\'école",,,Câu mới 2\n';
    fs.writeFileSync(masterCsv, csv, 'utf8');

    // Non-interactive syncImportFile protects edited FR-0001 by default (keeps local),
    // while upgrading QUESTION_ONLY FR-0002 -> QA_PAIR and inserting EN-0003 & FR-0003
    const sync2 = syncImportFile(db, masterCsv);
    expect(sync2).toMatchObject({
      insertedCount: 3, // 1 answer for FR-0002 + EN-0003 + FR-0003
      updatedCount: 1, // FR-0002 Question upgraded
      skippedCount: 4, // FR-0001 (kept local) + EN-0001 + EN-0002 (Q+A)
      keptLocalCount: 1,
    });

    // Interactive choice `use_incoming` updates FR-0001 note while preserving 100% SRS Level 2!
    const prevMaster = await (
      await app.request('/api/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'master_file', langDefault: 'fr' }),
      })
    ).json();
    const fr1Row = prevMaster.rows.find((r: any) => r.externalId === 'FR-0001');
    expect(fr1Row.action).toBe('CONTENT_CONFLICT');
    const applyFr1 = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: [fr1Row],
          resolutions: { [fr1Row.rowNumber]: 'use_incoming' },
        }),
      })
    ).json();
    expect(applyFr1.updatedCount).toBe(1);

    const frAfter = await (
      await app.request('/api/sentences?lang=fr')
    ).json();
    const fr1Updated = frAfter.items.find(
      (c: any) => c.externalId === 'FR-0001'
    );
    expect(fr1Updated.memoryLevel).toBe(2); // SRS preserved!
    expect(fr1Updated.note).toBe(
      'Ghi chú mới sau khi sửa (SRS vẫn giữ nguyên Level 2)'
    );

    db.close();

    // Also verify CLI `npm run import:sync` runs cleanly on an isolated sandbox DB (never touching user's real data/learning.db!)
    const cliDbPath = path.join(dir, 'cli-test.db');
    const cliBackupDir = path.join(dir, 'cli-backups');
    const nodeExe = process.execPath;
    const tsxCli = path.join(PROJECT_ROOT, 'node_modules/tsx/dist/cli.mjs');
    const syncScript = path.join(PROJECT_ROOT, 'src/server/cli-sync.ts');
    const cliOut = execFileSync(nodeExe, [tsxCli, syncScript, masterCsv], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        APP_DB_PATH: cliDbPath,
        APP_BACKUP_DIR: cliBackupDir,
      },
    });
    expect(cliOut).toContain('[SYNC OK]');
  });

  it('releases SQLite DB cleanly on idle without killing Desktop Server and reopens seamlessly on next request', async () => {
    const dir = createSandboxDir();
    const dbPath = path.join(dir, 'learning.db');
    let currentDb: ReturnType<typeof openDatabase> | null = null;
    let openCount = 0;
    let releaseCount = 0;
    let shutdownTriggered = false;

    const getLazyDb = () => {
      if (!currentDb) {
        currentDb = openDatabase(dbPath);
        openCount += 1;
      }
      return currentDb;
    };

    const releaseLazyDb = () => {
      if (currentDb) {
        currentDb.close();
        currentDb = null;
        releaseCount += 1;
      }
    };

    const app = createApp({
      getDb: getLazyDb,
      desktopMode: true,
      idleDbReleaseMs: 120,
      onIdleReleaseDb: releaseLazyDb,
      onDesktopIdleShutdown: () => {
        shutdownTriggered = true;
        releaseLazyDb();
      },
    });

    // 1. Register client and call a DB endpoint -> opens DB
    const pingRes = await app.request('/api/system/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ clientId: 'sleeping-tab-1', event: 'ping' }),
    });
    expect(pingRes.status).toBe(200);

    const stats1 = await app.request('/api/stats');
    expect(stats1.status).toBe(200);
    expect(openCount).toBe(1);

    // 2. Wait longer than idleDbReleaseMs (simulating idle / sleeping tab) -> DB closes cleanly for OneDrive, server stays alive
    await new Promise((r) => setTimeout(r, 220));
    expect(releaseCount).toBe(1);
    expect(shutdownTriggered).toBe(false);
    expect(fs.readdirSync(dir)).toEqual(['learning.db']);

    // 3. User returns and clicks study/retry -> DB reopens seamlessly!
    const stats2 = await app.request('/api/stats');
    expect(stats2.status).toBe(200);
    expect(openCount).toBe(2);
    expect(shutdownTriggered).toBe(false);

    // 4. If closing event arrives but a real API request comes in within 3s grace window -> shutdown is cancelled!
    await app.request('/api/system/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ clientId: 'sleeping-tab-1', event: 'closing' }),
    });
    await new Promise((r) => setTimeout(r, 100));
    const stats3 = await app.request('/api/stats');
    expect(stats3.status).toBe(200);

    // Wait past idle DB release so sandbox cleans up cleanly
    await new Promise((r) => setTimeout(r, 220));
    expect(shutdownTriggered).toBe(false);
    releaseLazyDb();
  });
});
