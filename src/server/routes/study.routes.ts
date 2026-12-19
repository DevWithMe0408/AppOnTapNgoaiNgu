import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { Language, ReviewGrade } from '../../shared/types';
import {
  getLanguageStats,
  getStudyQueue,
  recordReview,
} from '../repositories/sentence.repo';

export function createStudyRoutes(getDb: () => DatabaseSync): Hono {
  const router = new Hono();

  router.get('/stats', (c) => {
    const stats = getLanguageStats(getDb());
    return c.json(stats);
  });

  router.get('/study/queue', (c) => {
    const langParam = c.req.query('lang');
    if (langParam !== 'en' && langParam !== 'fr') {
      return c.json(
        { error: "Tham số 'lang' bắt buộc là 'en' hoặc 'fr'." },
        400
      );
    }
    const lang: Language = langParam;
    const limitStr = c.req.query('newLimit') ?? c.req.query('limit');
    const parsedLimit =
      limitStr !== undefined ? Number.parseInt(limitStr, 10) : undefined;
    const cards = getStudyQueue(
      getDb(),
      lang,
      parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? parsedLimit
        : undefined
    );
    return c.json({ cards });
  });

  router.post('/study/review', async (c) => {
    const body = await c.req.json<{
      sentenceId?: number;
      grade?: number;
      hintsUsedCount?: number;
      wrongWords?: string[];
      durationMs?: number;
    }>();

    if (
      typeof body.sentenceId !== 'number' ||
      ![1, 2, 3, 4].includes(Number(body.grade))
    ) {
      return c.json(
        { error: 'Dữ liệu chấm điểm không hợp lệ (sentenceId, grade 1..4).' },
        400
      );
    }

    try {
      const result = recordReview(getDb(), {
        sentenceId: body.sentenceId,
        grade: Number(body.grade) as ReviewGrade,
        hintsUsedCount: Number(body.hintsUsedCount ?? 0),
        wrongWords: Array.isArray(body.wrongWords) ? body.wrongWords : [],
        durationMs: Number(body.durationMs ?? 0),
      });
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Lỗi lưu kết quả ôn tập.' },
        404
      );
    }
  });

  return router;
}
