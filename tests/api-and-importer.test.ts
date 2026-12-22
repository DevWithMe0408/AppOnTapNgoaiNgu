import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { createApp } from '../src/server/index';
import { MASTER_CSV_PATH } from '../src/server/services/importer.service';

const tempDirs: string[] = [];

function makeTempMasterCopy(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apphoc-import-test-'));
  tempDirs.push(dir);
  const copyPath = path.join(dir, 'master-data.csv');
  fs.copyFileSync(MASTER_CSV_PATH, copyPath);
  return copyPath;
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

describe('Phase 3: Hono REST API & Anki-Style Upsert Importer', () => {
  it('executes full Anki Upsert lifecycle (NEW -> UNCHANGED -> UPDATED preserving SRS -> QUESTION upgrade to QA_PAIR)', async () => {
    const db = openDatabase(':memory:');
    const tempMaster = makeTempMasterCopy();
    const app = createApp({
      getDb: () => db,
      masterFilePath: tempMaster,
      desktopMode: false,
    });

    // 1. Preview initial master-data.csv (4 rows -> 4 NEW rows)
    const prev1 = await (
      await app.request('/api/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'master_file', langDefault: 'en' }),
      })
    ).json();
    expect(prev1.newCount).toBe(4);
    expect(prev1.updatedCount).toBe(0);
    expect(prev1.unchangedCount).toBe(0);
    expect(prev1.errorCount).toBe(0);

    // 2. Sync Master 1st time -> 5 cards inserted (EN-0001, EN-0002 Q+A, FR-0001, FR-0002)
    const sync1 = await (
      await app.request('/api/import/sync-master', { method: 'POST' })
    ).json();
    expect(sync1).toMatchObject({
      insertedCount: 5,
      updatedCount: 0,
      skippedCount: 0,
    });

    // 3. Sync Master 2nd time immediately -> 100% UNCHANGED (5 cards skipped)
    const sync2 = await (
      await app.request('/api/import/sync-master', { method: 'POST' })
    ).json();
    expect(sync2).toMatchObject({
      insertedCount: 0,
      updatedCount: 0,
      skippedCount: 5,
    });

    // 4. Study EN-0001 and FR-0002 so they reach memoryLevel = 2, intervalDays = 3
    const enQueue = await (
      await app.request('/api/study/queue?lang=en')
    ).json();
    expect(enQueue.cards).toHaveLength(3);
    const en0001 = enQueue.cards.find((c: any) => c.externalId === 'EN-0001');
    expect(en0001).toBeTruthy();

    const frQueue = await (
      await app.request('/api/study/queue?lang=fr')
    ).json();
    expect(frQueue.cards).toHaveLength(2);
    const fr0002 = frQueue.cards.find((c: any) => c.externalId === 'FR-0002');
    expect(fr0002.hasAnswer).toBe(false);

    await app.request('/api/study/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sentenceId: en0001.id,
        grade: 4,
        hintsUsedCount: 0,
        wrongWords: [],
        durationMs: 3000,
      }),
    });

    await app.request('/api/study/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sentenceId: fr0002.id,
        grade: 4,
        hintsUsedCount: 0,
        wrongWords: [],
        durationMs: 2800,
      }),
    });

    // 5. Modify temp master-data.csv:
    // - Update note on EN-0001
    // - Upgrade FR-0002 from QUESTION_ONLY to QA_PAIR with answer
    // - Append new FR-0003
    let csvContent = fs.readFileSync(tempMaster, 'utf8');
    csvContent = csvContent.replace(
      'Ví dụ câu đơn có 2 cụm đảo vị trí giữa Việt và Anh',
      'Đã chỉnh sửa ghi chú nhưng giữ nguyên SRS'
    );
    csvContent = csvContent.replace(
      'FR-0002,fr,QUESTION_ONLY,"Điều gì đã [thúc đẩy bạn] thay đổi công việc vào năm ngoái?","Qu\'est-ce qui [t\'a poussé à] changer de travail l\'année dernière ?","thúc đẩy ai làm gì = pousser quelqu\'un à",,,Câu hỏi chưa có câu trả lời (has_answer = 0)',
      'FR-0002,fr,QA_PAIR,"Điều gì đã [thúc đẩy bạn] thay đổi công việc vào năm ngoái?","Qu\'est-ce qui [t\'a poussé à] changer de travail l\'année dernière ?","thúc đẩy ai làm gì = pousser quelqu\'un à","Tôi muốn [tìm kiếm thử thách mới].","Je voulais [relever de nouveaux défis].","Đã bổ sung câu trả lời từ file Master"'
    );
    csvContent +=
      '\nFR-0003,fr,STANDALONE,"Tôi [không đồng ý] với ý kiến đó.","Je [ne suis pas d\'accord] avec cette opinion.","đồng ý = être d\'accord",,,Câu mới nối thêm\n';
    fs.writeFileSync(tempMaster, csvContent, 'utf8');

    // 6. Sync Master 3rd time (non-interactive safe mode: does NOT auto-overwrite EN-0001 conflict,
    //    only upgrades QUESTION_ONLY FR-0002 -> QA_PAIR and inserts new FR-0003)
    const sync3 = await (
      await app.request('/api/import/sync-master', { method: 'POST' })
    ).json();
    expect(sync3).toMatchObject({
      insertedCount: 2, // 1 answer for FR-0002 + 1 new FR-0003
      updatedCount: 1, // FR-0002 question upgraded
      skippedCount: 4, // EN-0001 (kept local) + EN-0002 (Q+A = 2) + FR-0001 (1)
      keptLocalCount: 1,
    });
    expect(sync3.warningDetails?.length).toBe(1);

    // 7. Interactive preview & explicit user choice `use_incoming` on EN-0001 updates note while preserving 100% SRS
    const prevAfter = await (
      await app.request('/api/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'master_file', langDefault: 'en' }),
      })
    ).json();
    const en0001Preview = prevAfter.rows.find((r: any) => r.externalId === 'EN-0001');
    expect(en0001Preview.action).toBe('CONTENT_CONFLICT');
    expect(en0001Preview.defaultResolution).toBe('keep_local');
    expect(en0001Preview.existingCard.memoryLevel).toBe(2);

    const commitExplicit = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: [en0001Preview],
          resolutions: { [en0001Preview.rowNumber]: 'use_incoming' },
        }),
      })
    ).json();
    expect(commitExplicit.updatedCount).toBe(1);

    // Verify SRS was 100% preserved on EN-0001 and FR-0002!
    const enList = await (
      await app.request('/api/sentences?lang=en')
    ).json();
    const updatedEn0001 = enList.items.find(
      (c: any) => c.externalId === 'EN-0001'
    );
    expect(updatedEn0001.memoryLevel).toBe(2);
    expect(updatedEn0001.intervalDays).toBe(3);
    expect(updatedEn0001.note).toBe(
      'Đã chỉnh sửa ghi chú nhưng giữ nguyên SRS'
    );

    const frList = await (
      await app.request('/api/sentences?lang=fr')
    ).json();
    expect(frList.total).toBe(4); // FR-0001, FR-0002 (Q+A), FR-0003
    const upgradedFr0002Q = frList.items.find(
      (c: any) => c.externalId === 'FR-0002' && c.sentenceRole === 'QUESTION'
    );
    const newFr0002A = frList.items.find(
      (c: any) => c.externalId === 'FR-0002' && c.sentenceRole === 'ANSWER'
    );
    expect(upgradedFr0002Q.hasAnswer).toBe(true);
    expect(upgradedFr0002Q.memoryLevel).toBe(2); // SRS preserved!
    expect(newFr0002A).toBeTruthy();
    expect(upgradedFr0002Q.pairGroupId).toBe(newFr0002A.pairGroupId);

    db.close();
  });

  it('deduplicates by target_dedup_key when external_id is omitted and handles sentence CRUD endpoints', async () => {
    const db = openDatabase(':memory:');
    const app = createApp({ getDb: () => db, desktopMode: false });

    // Paste without external_id, missing French accents & brackets
    const commit1 = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          langDefault: 'fr',
          rawContent: "Bạn làm gì ở trường? | Qu'est-ce que tu fais a l'ecole ?",
        }),
      })
    ).json();
    expect(commit1.insertedCount).toBe(1);

    // Later paste with proper French accents and [à l'école] highlight -> matches same target_dedup_key!
    // Default keeps local safely; explicit `use_incoming` updates content preserving SRS.
    const commit2KeepLocal = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          langDefault: 'fr',
          rawContent:
            "Bạn làm gì [ở trường]? | Qu'est-ce que tu fais [à l'école] ?",
        }),
      })
    ).json();
    expect(commit2KeepLocal.insertedCount).toBe(0);
    expect(commit2KeepLocal.updatedCount).toBe(0);
    expect(commit2KeepLocal.keptLocalCount).toBe(1);

    const commit2UseIncoming = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          langDefault: 'fr',
          rawContent:
            "Bạn làm gì [ở trường]? | Qu'est-ce que tu fais [à l'école] ?",
          resolutions: { 1: 'use_incoming' },
        }),
      })
    ).json();
    expect(commit2UseIncoming.insertedCount).toBe(0);
    expect(commit2UseIncoming.updatedCount).toBe(1);

    // Create unanswered question via POST /api/sentences, then attach answer via POST /api/sentences/:id/answer
    const createRes = await (
      await app.request('/api/sentences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lang: 'en',
          mode: 'QUESTION_ONLY',
          viText: 'Khi nào bạn [bắt đầu dự án]?',
          targetText: 'When will you [start the project]?',
        }),
      })
    ).json();
    expect(createRes.created).toHaveLength(1);
    const qId = createRes.created[0].id;

    const statsBefore = await (await app.request('/api/stats')).json();
    expect(statsBefore.en.unansweredQuestionCount).toBe(1);

    const attachRes = await (
      await app.request(`/api/sentences/${qId}/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answerViText: 'Tôi sẽ bắt đầu [vào tuần tới].',
          answerTargetText: 'I will start [next week].',
        }),
      })
    ).json();
    expect(attachRes.questionCard.hasAnswer).toBe(true);
    expect(attachRes.answerCard.pairOrder).toBe(2);

    const statsAfter = await (await app.request('/api/stats')).json();
    expect(statsAfter.en.unansweredQuestionCount).toBe(0);
    expect(statsAfter.en.totalCount).toBe(2);

    // Heartbeat endpoint check
    const hb = await (
      await app.request('/api/system/heartbeat', {
        method: 'POST',
        body: JSON.stringify({ clientId: 'test-win', event: 'ping' }),
      })
    ).json();
    expect(hb.ok).toBe(true);

    db.close();
  });

  it('catches CSV & bracket syntax errors with exact row numbers and actionable fix descriptions', async () => {
    const db = openDatabase(':memory:');
    const app = createApp({ getDb: () => db, desktopMode: false });

    // 1. Unclosed CSV double quote -> returns 400 with exact line number & hint
    const unclosedQuoteRes = await app.request('/api/import/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        langDefault: 'fr',
        source: 'raw',
        rawContent:
          'external_id,lang,type,vi_text,target_text,phrases,answer_vi_text,answer_target_text,note\nFR-01,fr,STANDALONE,"Câu mở ngoặc kép nhưng quên đóng,Bonjour,,,',
      }),
    });
    expect(unclosedQuoteRes.status).toBe(400);
    const unclosedJson = await unclosedQuoteRes.json();
    expect(unclosedJson.error).toContain('dòng 2');
    expect(unclosedJson.hint).toBeTruthy();

    // 2. Row-level errors: extra comma (10/9 cols), missing comma (8/9 cols), unclosed '[' bracket, mismatched [1:] vs [2:] slots, invalid lang
    const rowErrorsCsv = [
      'external_id,lang,type,vi_text,target_text,phrases,answer_vi_text,answer_target_text,note',
      'FR-E1,fr,STANDALONE,Hôm nay trời mưa, nên mình ở nhà.,Il pleut.,mưa = pleuvoir,,,Dư dấu phẩy không bọc ngoặc kép',
      'FR-E2,fr,STANDALONE,"Xin chào.","Bonjour.",,,Thiếu 1 dấu phẩy làm còn 8 cột',
      'FR-E3,fr,STANDALONE,"Mình [quên đóng ngoặc vuông.","Je [suis prêt].",,,,Thiếu dấu ]',
      'FR-E4,fr,STANDALONE,"Mình [1:ăn sáng] và [2:uống cà phê].","Je [1:prends le petit-déjeuner].",,,,Thiếu cụm #2 ở câu Pháp',
      'FR-E5,vn,STANDALONE,"Xin chào.","Bonjour.",,,,Sai mã lang vn',
    ].join('\n');

    const prevRes = await (
      await app.request('/api/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          langDefault: 'fr',
          source: 'raw',
          rawContent: rowErrorsCsv,
        }),
      })
    ).json();

    expect(prevRes.errorCount).toBe(5);
    expect(prevRes.rows[0].errorMessage).toContain('Bị dư cột');
    expect(prevRes.rows[1].errorMessage).toContain('Bị thiếu cột');
    expect(prevRes.rows[2].errorMessage).toContain("thiếu dấu đóng ngoặc ']'");
    expect(prevRes.rows[3].errorMessage).toContain('Lệch số thứ tự cụm');
    expect(prevRes.rows[4].errorMessage).toContain('không hợp lệ');

    db.close();
  });

  it('handles Content-First dedup: ID_COLLISION, VI_SIMILAR, CONTENT_CONFLICT (keep_local/use_incoming/keep_both), QA_PAIR, and soft-deleted rows', async () => {
    const db = openDatabase(':memory:');
    const app = createApp({ getDb: () => db, desktopMode: false });

    // Seed initial sentences: FR-0001, EN-0001, and a QA_PAIR EN-QA1
    const seedCsv = [
      'external_id,lang,type,vi_text,target_text,phrases,answer_vi_text,answer_target_text,note',
      'FR-0001,fr,STANDALONE,"Xin chào.","Bonjour.",,,,Ghi chú gốc',
      'EN-0001,en,STANDALONE,"Tôi mệt rồi.","I am tired.",,,,',
      'EN-QA1,en,QA_PAIR,"Bạn khỏe không?","How are you?",,"Tôi khỏe.","I am fine.",',
    ].join('\n');

    const seedCommit = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: seedCsv, langDefault: 'en' }),
      })
    ).json();
    expect(seedCommit.insertedCount).toBe(4);

    // Import a shared file containing:
    // Row 1: ID_COLLISION (same external_id FR-0001, completely different content)
    // Row 2: VI_SIMILAR (same Vietnamese "Tôi mệt rồi.", different English "I am exhausted.")
    // Row 3: CONTENT_CONFLICT (same English "I am tired.", edited Vietnamese "Tôi rất mệt.")
    // Row 4: CONTENT_CONFLICT on QA_PAIR (same Q/A English, edited Vietnamese) -> test keep_both creates independent pair!
    const incomingCsv = [
      'external_id,lang,type,vi_text,target_text,phrases,answer_vi_text,answer_target_text,note',
      'FR-0001,fr,STANDALONE,"Tôi đi học.","Je vais à l\'école.",,,,File của bạn bè share trùng mã FR-0001',
      'EN-0099,en,STANDALONE,"Tôi mệt rồi.","I am exhausted.",,,,Cách diễn đạt khác cùng nghĩa Việt',
      'EN-0001,en,STANDALONE,"Tôi rất mệt.","I am tired.",,,,Sửa nghĩa Việt',
      'EN-QA1,en,QA_PAIR,"Hôm nay bạn khỏe không?","How are you?",,"Tôi rất ổn.","I am fine.",Bản cặp mới',
    ].join('\n');

    const preview = await (
      await app.request('/api/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'raw', rawContent: incomingCsv, langDefault: 'en' }),
      })
    ).json();

    expect(preview.conflictCount).toBe(4);
    expect(preview.rows[0].action).toBe('ID_COLLISION');
    expect(preview.rows[0].defaultResolution).toBe('keep_both');
    expect(preview.rows[0].existingCard.targetText).toBe('Bonjour.');

    expect(preview.rows[1].action).toBe('VI_SIMILAR');
    expect(preview.rows[1].defaultResolution).toBe('keep_both');

    expect(preview.rows[2].action).toBe('CONTENT_CONFLICT');
    expect(preview.rows[2].defaultResolution).toBe('keep_local');

    expect(preview.rows[3].action).toBe('CONTENT_CONFLICT');
    expect(preview.rows[3].defaultResolution).toBe('keep_local');
    expect(preview.rows[3].existingCard).toBeTruthy();
    expect(preview.rows[3].existingAnswerCard).toBeTruthy();

    // Commit with explicit mixed choices:
    // Row 1 (ID_COLLISION): keep_both -> inserted with new sync_uid & externalId=null (no UNIQUE crash, Bonjour preserved!)
    // Row 2 (VI_SIMILAR): keep_both -> inserted alongside "I am tired."
    // Row 3 (CONTENT_CONFLICT): keep_local -> skipped, original "Tôi mệt rồi." preserved
    // Row 4 (QA_PAIR conflict): keep_both -> creates a brand-new pair_group_id with 2 new cards
    const commitRes = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: preview.rows,
          resolutions: {
            1: 'keep_both',
            2: 'keep_both',
            3: 'keep_local',
            4: 'keep_both',
          },
        }),
      })
    ).json();

    expect(commitRes.insertedCount).toBe(4); // Row1(1) + Row2(1) + Row4(2)
    expect(commitRes.duplicatedCount).toBe(4);
    expect(commitRes.keptLocalCount).toBe(1);
    expect(commitRes.updatedCount).toBe(0);

    const frList = await (await app.request('/api/sentences?lang=fr')).json();
    expect(frList.total).toBe(2);
    expect(frList.items.some((c: any) => c.targetText === 'Bonjour.')).toBe(true);
    const sharedFr = frList.items.find((c: any) => c.targetText === "Je vais à l'école.");
    expect(sharedFr).toBeTruthy();
    expect(sharedFr.externalId).toBeNull(); // Collision external_id stripped cleanly

    const enList = await (await app.request('/api/sentences?lang=en')).json();
    expect(enList.total).toBe(6); // EN-0001 + EN-0099 + 2 QA pairs (4 cards)
    const qaPairGroups = new Set(
      enList.items.filter((c: any) => c.pairGroupId).map((c: any) => c.pairGroupId)
    );
    expect(qaPairGroups.size).toBe(2); // Two independent Q&A pairs

    // Soft-deleted sentence must NOT be matched as ghost update; re-importing inserts a fresh active row
    const bonjourCard = frList.items.find((c: any) => c.targetText === 'Bonjour.');
    await app.request(`/api/sentences/${bonjourCard.id}`, { method: 'DELETE' });

    const reimportPrev = await (
      await app.request('/api/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'raw',
          langDefault: 'fr',
          rawContent:
            'external_id,lang,type,vi_text,target_text,phrases,answer_vi_text,answer_target_text,note\nFR-0001,fr,STANDALONE,"Xin chào.","Bonjour.",,,,Nhập lại sau khi xóa',
        }),
      })
    ).json();
    expect(reimportPrev.newCount).toBe(1);
    expect(reimportPrev.rows[0].action).toBe('NEW');

    const reimportCommit = await (
      await app.request('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: reimportPrev.rows }),
      })
    ).json();
    expect(reimportCommit.insertedCount).toBe(1);

    const frListFinal = await (await app.request('/api/sentences?lang=fr')).json();
    expect(frListFinal.total).toBe(2);

    db.close();
  });
});
