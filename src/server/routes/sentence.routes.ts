import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { Language, SentenceFilterMode } from '../../shared/types';
import {
  attachAnswerToQuestion,
  createSentences,
  deleteSentence,
  listSentences,
  updateSentenceContent,
} from '../repositories/sentence.repo';

export function createSentenceRoutes(getDb: () => DatabaseSync): Hono {
  const router = new Hono();

  router.get('/sentences', (c) => {
    const langParam = c.req.query('lang');
    if (langParam !== 'en' && langParam !== 'fr') {
      return c.json(
        { error: "Tham số 'lang' bắt buộc là 'en' hoặc 'fr'." },
        400
      );
    }
    const lang: Language = langParam;
    const rawFilter = c.req.query('filter') ?? 'all';
    const validFilters: SentenceFilterMode[] = [
      'all',
      'due',
      'unanswered_questions',
      'paired',
    ];
    const filter: SentenceFilterMode = validFilters.includes(
      rawFilter as SentenceFilterMode
    )
      ? (rawFilter as SentenceFilterMode)
      : 'all';

    const search = c.req.query('q') ?? c.req.query('search') ?? '';
    const limit = Number.parseInt(c.req.query('limit') ?? '200', 10);
    const offset = Number.parseInt(c.req.query('offset') ?? '0', 10);

    const result = listSentences(getDb(), {
      lang,
      filter,
      search,
      limit: Number.isFinite(limit) ? limit : 200,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return c.json(result);
  });

  router.post('/sentences', async (c) => {
    const body = await c.req.json<{
      lang?: Language;
      mode?: 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR';
      externalId?: string | null;
      viText?: string;
      targetText?: string;
      phrasesText?: string | null;
      answerViText?: string | null;
      answerTargetText?: string | null;
      answerPhrasesText?: string | null;
      note?: string | null;
    }>();

    if (body.lang !== 'en' && body.lang !== 'fr') {
      return c.json({ error: "Ngôn ngữ phải là 'en' hoặc 'fr'." }, 400);
    }
    if (!body.viText?.trim() || !body.targetText?.trim()) {
      return c.json(
        { error: 'Vui lòng nhập đủ câu Tiếng Việt và câu Ngoại ngữ.' },
        400
      );
    }

    try {
      const created = createSentences(getDb(), {
        lang: body.lang,
        mode: body.mode ?? 'STANDALONE',
        externalId: body.externalId,
        viText: body.viText,
        targetText: body.targetText,
        phrasesText: body.phrasesText,
        answerViText: body.answerViText,
        answerTargetText: body.answerTargetText,
        answerPhrasesText: body.answerPhrasesText,
        note: body.note,
      });
      return c.json({ created }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Không thể tạo câu.' },
        400
      );
    }
  });

  router.put('/sentences/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (!Number.isFinite(id)) {
      return c.json({ error: 'ID câu không hợp lệ.' }, 400);
    }

    const body = await c.req.json<{
      viText?: string;
      targetText?: string;
      phrasesText?: string | null;
      note?: string | null;
    }>();

    if (!body.viText?.trim() || !body.targetText?.trim()) {
      return c.json(
        { error: 'Vui lòng nhập đủ câu Tiếng Việt và câu Ngoại ngữ.' },
        400
      );
    }

    try {
      const updated = updateSentenceContent(getDb(), id, {
        viText: body.viText,
        targetText: body.targetText,
        phrasesText: body.phrasesText,
        note: body.note,
      });
      return c.json({ updated });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Không thể cập nhật câu.' },
        400
      );
    }
  });

  router.post('/sentences/:id/answer', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (!Number.isFinite(id)) {
      return c.json({ error: 'ID câu hỏi không hợp lệ.' }, 400);
    }

    const body = await c.req.json<{
      answerViText?: string;
      answerTargetText?: string;
      answerPhrasesText?: string | null;
      note?: string | null;
    }>();

    if (!body.answerViText?.trim() || !body.answerTargetText?.trim()) {
      return c.json(
        { error: 'Vui lòng nhập đủ câu trả lời Tiếng Việt và Ngoại ngữ.' },
        400
      );
    }

    try {
      const res = attachAnswerToQuestion(getDb(), id, {
        answerViText: body.answerViText,
        answerTargetText: body.answerTargetText,
        answerPhrasesText: body.answerPhrasesText,
        note: body.note,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Không thể đính kèm câu trả lời.',
        },
        400
      );
    }
  });

  router.delete('/sentences/:id', (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (!Number.isFinite(id)) {
      return c.json({ error: 'ID câu không hợp lệ.' }, 400);
    }
    const deleteWholePair = c.req.query('deletePair') === 'true';
    const deleted = deleteSentence(getDb(), id, deleteWholePair);
    if (!deleted) {
      return c.json({ error: 'Không tìm thấy câu cần xóa.' }, 404);
    }
    return c.json({ ok: true });
  });

  return router;
}
