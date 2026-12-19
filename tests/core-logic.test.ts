import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildRenderSegments,
  evaluateTypingState,
  normalizeCleanKey,
  tokenizeSentence,
} from '../src/shared/tokenizer';
import {
  computeContentHash,
  computeTargetDedupKey,
  computeViDedupKey,
  parseSentenceWithPhrases,
  reconstructBracketedSentence,
  sha256Hex,
} from '../src/shared/phrase-parser';
import {
  calculateNextSrsState,
  createInitialSrsState,
  didUseHintOnFocusPhrase,
  suggestGradeFromAttempt,
} from '../src/shared/srs';

describe('Tokenizer & Live Typing Matcher', () => {
  it('normalizes French & English contractions, ligatures, and accents cleanly', () => {
    expect(normalizeCleanKey('école')).toBe('ecole');
    expect(normalizeCleanKey("l'école")).toBe('lecole');
    expect(normalizeCleanKey('l’école')).toBe('lecole');
    expect(normalizeCleanKey("Qu'est-ce")).toBe('questce');
    expect(normalizeCleanKey('sœur')).toBe('soeur');
    expect(normalizeCleanKey('côté')).toBe('cote');
    expect(normalizeCleanKey("d'ici.")).toBe('dici');
    expect(normalizeCleanKey("didn't")).toBe('didnt');
    expect(normalizeCleanKey('?')).toBe('');
    expect(normalizeCleanKey('!')).toBe('');
  });

  it('tokenizes French sentence and strips standalone trailing question mark', () => {
    const tokens = tokenizeSentence("Qu'est-ce que tu fais à l'école ?");
    expect(tokens).toHaveLength(6);
    expect(tokens.map((t) => t.displayWord)).toEqual([
      "Qu'est-ce",
      'que',
      'tu',
      'fais',
      'à',
      "l'école",
    ]);
    expect(tokens.map((t) => t.cleanKey)).toEqual([
      'questce',
      'que',
      'tu',
      'fais',
      'a',
      'lecole',
    ]);
    expect(tokens.map((t) => t.maskLen)).toEqual([7, 3, 2, 4, 1, 6]);
  });

  it('tokenizes ligature œ and elision in "Ma sœur habite à côté d\'ici."', () => {
    const tokens = tokenizeSentence("Ma sœur habite à côté d'ici.");
    expect(tokens.map((t) => t.cleanKey)).toEqual([
      'ma',
      'soeur',
      'habite',
      'a',
      'cote',
      'dici',
    ]);
    expect(tokens[5].displayWord).toBe("d'ici");
  });

  it('tokenizes English contraction in "I didn\'t make up my mind."', () => {
    const tokens = tokenizeSentence("I didn't make up my mind.");
    expect(tokens.map((t) => t.cleanKey)).toEqual([
      'i',
      'didnt',
      'make',
      'up',
      'my',
      'mind',
    ]);
    expect(tokens[1].displayWord).toBe("didn't");
    expect(tokens[1].maskLen).toBe(5);
  });

  it('evaluates partial/wrong prefix masks like "too ca" -> "t**" and "ca****"', () => {
    const tokens = tokenizeSentence('the camera');
    const evalRes = evaluateTypingState('too ca', tokens, new Set());
    expect(evalRes.isCompleted).toBe(false);
    expect(evalRes.boxes[0]).toMatchObject({
      status: 'PARTIAL_OR_WRONG',
      renderedText: 't**',
    });
    expect(evalRes.boxes[1]).toMatchObject({
      status: 'PARTIAL_OR_WRONG',
      renderedText: 'ca****',
    });
    expect(evalRes.activeWordIndex).toBe(1);
  });

  it('reveals positionally matched letters even when earlier letters are wrong (e.g. "aonc" for "donc" -> "*onc")', () => {
    const tokens = tokenizeSentence('donc');

    const wrongFirst = evaluateTypingState('aonc', tokens, new Set());
    expect(wrongFirst.isCompleted).toBe(false);
    expect(wrongFirst.boxes[0]).toMatchObject({
      status: 'PARTIAL_OR_WRONG',
      renderedText: '*onc',
    });

    const wrongMiddle = evaluateTypingState('doxc', tokens, new Set());
    expect(wrongMiddle.isCompleted).toBe(false);
    expect(wrongMiddle.boxes[0]).toMatchObject({
      status: 'PARTIAL_OR_WRONG',
      renderedText: 'do*c',
    });

    const extraChar = evaluateTypingState('donca', tokens, new Set());
    expect(extraChar.isCompleted).toBe(false);
    expect(extraChar.boxes[0]).toMatchObject({
      status: 'PARTIAL_OR_WRONG',
      renderedText: 'donc',
    });

    const exact = evaluateTypingState('donc', tokens, new Set());
    expect(exact.isCompleted).toBe(true);
    expect(exact.boxes[0]).toMatchObject({
      status: 'MATCHED',
      renderedText: 'donc',
    });
  });

  it('matches 100% when typing accent-free without apostrophes or with trailing French punctuation', () => {
    const tokens = tokenizeSentence("Qu'est-ce que tu fais à l'école ?");
    const res1 = evaluateTypingState('questce que tu fais a lecole', tokens);
    expect(res1.isCompleted).toBe(true);
    expect(res1.boxes.map((b) => b.renderedText)).toEqual([
      "Qu'est-ce",
      'que',
      'tu',
      'fais',
      'à',
      "l'école",
    ]);

    const res2 = evaluateTypingState("Qu'est-ce que tu fais à l'école ?", tokens);
    expect(res2.isCompleted).toBe(true);
  });

  it('handles hint reveal icon (👁) properly until word is typed accurately', () => {
    const tokens = tokenizeSentence("Ma sœur étudie l'été.");
    const revealed = new Set([1]);
    const beforeTyping = evaluateTypingState('ma ', tokens, revealed);
    expect(beforeTyping.boxes[0].status).toBe('MATCHED');
    expect(beforeTyping.boxes[1]).toMatchObject({
      status: 'HINT_REVEALED',
      renderedText: 'sœur',
      usedHint: true,
    });
    expect(beforeTyping.boxes[2]).toMatchObject({
      status: 'UNTOUCHED',
      renderedText: '******',
    });

    const afterTyping = evaluateTypingState('ma soeur etudie lete', tokens, revealed);
    expect(afterTyping.isCompleted).toBe(true);
    expect(afterTyping.boxes[1].usedHint).toBe(true);
  });

  it('handles French optional gender suffix like prêt(e) and un(e) ami(e) smoothly for both masculine and feminine typing', () => {
    const tokens = tokenizeSentence(
      "Qu'est-ce que tu peux faire pour te sentir plus prêt(e) avec un(e) ami(e) ?"
    );
    const preteTok = tokens.find((t) => t.displayWord === 'prêt(e)')!;
    expect(preteTok).toBeTruthy();
    expect(preteTok.cleanKey).toBe('pret');
    expect(preteTok.altCleanKeys).toEqual(['prete']);

    // Masculine typing matches 100%
    const mascEval = evaluateTypingState(
      'questce que tu peux faire pour te sentir plus pret avec un ami',
      tokens
    );
    expect(mascEval.isCompleted).toBe(true);

    // Feminine typing also matches 100%
    const femEval = evaluateTypingState(
      'questce que tu peux faire pour te sentir plus prete avec une amie',
      tokens
    );
    expect(femEval.isCompleted).toBe(true);
  });
});

describe('Phrase Parser, Render Segments & Content Hash', () => {
  it('parses inverted numbered brackets [1:...] [2:...] accurately', () => {
    const parsed = parseSentenceWithPhrases(
      'Hôm qua tôi đã [1:quyết định] ở nhà đọc sách [2:mặc dù] trời không mưa.',
      "[2:Even though] it didn't rain yesterday, I [1:made up my mind] to stay home and read.",
      "quyết định = make up one's mind; mặc dù = even though"
    );

    expect(parsed.cleanViText).toBe(
      'Hôm qua tôi đã quyết định ở nhà đọc sách mặc dù trời không mưa.'
    );
    expect(parsed.cleanTargetText).toBe(
      "Even though it didn't rain yesterday, I made up my mind to stay home and read."
    );
    expect(parsed.phrases).toHaveLength(2);

    const p1 = parsed.phrases[0];
    expect(p1.colorSlot).toBe(1);
    expect(p1.viHighlightText).toBe('quyết định');
    expect(parsed.cleanViText.slice(p1.viStartIdx, p1.viEndIdx)).toBe('quyết định');
    expect(p1.targetPhraseText).toBe('made up my mind');
    expect(p1.targetWordIndices).toEqual([7, 8, 9, 10]);
    expect(p1.baseTarget).toBe("make up one's mind");

    const p2 = parsed.phrases[1];
    expect(p2.colorSlot).toBe(2);
    expect(p2.viHighlightText).toBe('mặc dù');
    expect(p2.targetPhraseText).toBe('Even though');
    expect(p2.targetWordIndices).toEqual([0, 1]);
    expect(p2.baseTarget).toBe('even though');

    const segments = buildRenderSegments(parsed.tokens, parsed.phrases);
    expect(segments[0].kind).toBe('PHRASE_GROUP');
    if (segments[0].kind === 'PHRASE_GROUP') {
      expect(segments[0].phrase.colorSlot).toBe(2);
      expect(segments[0].tokens.map((t) => t.displayWord)).toEqual(['Even', 'though']);
    }
  });

  it('auto-detects discontinuous phrases like "ne ... pas" and "turn ... off" from phrases column', () => {
    const frParsed = parseSentenceWithPhrases(
      'Tôi không biết câu trả lời.',
      'Je ne sais pas la réponse.',
      'không = ne ... pas'
    );
    expect(frParsed.phrases).toHaveLength(1);
    expect(frParsed.phrases[0].targetWordIndices).toEqual([1, 3]);

    const segments = buildRenderSegments(frParsed.tokens, frParsed.phrases);
    expect(segments.map((s) => s.kind)).toEqual([
      'SINGLE_WORD',
      'PHRASE_GROUP',
      'SINGLE_WORD',
      'PHRASE_GROUP',
      'SINGLE_WORD',
      'SINGLE_WORD',
    ]);

    const enParsed = parseSentenceWithPhrases(
      'Làm ơn tắt đèn trước khi ngủ.',
      'Please turn the light off before sleeping.',
      'tắt = turn ... off'
    );
    expect(enParsed.phrases).toHaveLength(1);
    expect(enParsed.phrases[0].targetWordIndices).toEqual([1, 4]);
  });

  it('computes identical dedup key regardless of brackets, casing, or missing accents', () => {
    const raw1 = parseSentenceWithPhrases(
      'Bạn làm gì ở trường?',
      "Qu'est-ce que tu fais a l'ecole ?"
    );
    const raw2 = parseSentenceWithPhrases(
      'Bạn làm gì [ở trường]?',
      "Qu'est-ce que tu fais [à l'école] ?"
    );

    expect(computeTargetDedupKey('fr', 'QUESTION', raw1.tokens)).toBe(
      'fr:QUESTION:questce que tu fais a lecole'
    );
    expect(computeTargetDedupKey('fr', 'QUESTION', raw2.tokens)).toBe(
      computeTargetDedupKey('fr', 'QUESTION', raw1.tokens)
    );
    expect(computeViDedupKey('fr', 'QUESTION', raw1.cleanViText)).toBe(
      computeViDedupKey('fr', 'QUESTION', raw2.cleanViText)
    );

    const h1 = computeContentHash({
      cleanViText: raw1.cleanViText,
      cleanTargetText: raw1.cleanTargetText,
      phrases: raw1.phrases,
      hasAnswer: false,
    });
    const h2 = computeContentHash({
      cleanViText: raw2.cleanViText,
      cleanTargetText: raw2.cleanTargetText,
      phrases: raw2.phrases,
      hasAnswer: false,
    });
    expect(h1).not.toBe(h2);
  });

  it('matches Node.js native SHA-256 hex digest exactly and round-trips bracket reconstruction', () => {
    const sample = 'Ma sœur étudie le français à côté de l\'école. Tiếng Việt 123!';
    const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
    expect(sha256Hex(sample)).toBe(expected);

    const parsed = parseSentenceWithPhrases(
      'Em gái tôi học [ở cạnh trường học].',
      "Ma sœur étudie [à côté de l'école]."
    );
    const rebuilt = reconstructBracketedSentence(
      parsed.cleanViText,
      parsed.cleanTargetText,
      parsed.tokens,
      parsed.phrases
    );
    expect(rebuilt.bracketedVi).toBe('Em gái tôi học [ở cạnh trường học].');
    expect(rebuilt.bracketedTarget).toBe("Ma sœur étudie [à côté de l'école].");
  });
});

describe('SM-2 SRS Scheduler & Hint Grading', () => {
  it('suggests objective SRS grade from hint count and focus phrase usage', () => {
    const phrases = [
      {
        colorSlot: 1,
        viHighlightText: 'ở trường',
        viStartIdx: 0,
        viEndIdx: 8,
        targetPhraseText: "à l'école",
        targetWordIndices: [4, 5],
      },
    ];

    expect(suggestGradeFromAttempt(0, false)).toBe(3);
    expect(
      suggestGradeFromAttempt(1, didUseHintOnFocusPhrase([1], phrases))
    ).toBe(2);
    expect(
      suggestGradeFromAttempt(1, didUseHintOnFocusPhrase([5], phrases))
    ).toBe(1);
    expect(suggestGradeFromAttempt(2, false)).toBe(1);
  });

  it('transitions SRS state properly across Good, Easy, Hard, and Again (lapse)', () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    let state = createInitialSrsState(now);

    // 1st review: Good (3) -> interval 1 day, level 1
    state = calculateNextSrsState(state, 3, now);
    expect(state.status).toBe('review');
    expect(state.intervalDays).toBe(1);
    expect(state.memoryLevel).toBe(1);
    expect(state.repetitionCount).toBe(1);

    // 2nd review: Good (3) -> interval 3 days, level 2
    state = calculateNextSrsState(state, 3, now);
    expect(state.intervalDays).toBe(3);
    expect(state.memoryLevel).toBe(2);

    // 3rd review: Easy (4) -> interval round(3 * 2.5 * 1.3) = 10 days, level 4, ease 2.65
    state = calculateNextSrsState(state, 4, now);
    expect(state.intervalDays).toBe(10);
    expect(state.memoryLevel).toBe(4);
    expect(state.easeFactor).toBe(2.65);

    // 4th review: Again (1) -> lapse! learning, interval 1 day, level 2, ease 2.45
    state = calculateNextSrsState(state, 1, now);
    expect(state.status).toBe('learning');
    expect(state.lapseCount).toBe(1);
    expect(state.repetitionCount).toBe(0);
    expect(state.intervalDays).toBe(1);
    expect(state.memoryLevel).toBe(2);
    expect(state.easeFactor).toBe(2.45);
  });
});
