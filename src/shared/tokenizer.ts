import type {
  PhraseHighlight,
  RenderSegment,
  SentenceToken,
  TypingEvaluationResult,
  WordBoxEval,
} from './types';

/**
 * Chuẩn hóa chuỗi về dạng chữ thường chỉ gồm [a-z0-9] không dấu:
 * - "école"     -> "ecole"
 * - "l'école"   -> "lecole"
 * - "Qu'est-ce" -> "questce"
 * - "sœur"      -> "soeur"
 */
export function normalizeCleanKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Gọt dấu câu bao quanh mép ngoài của từ nhưng giữ dấu nháy/gạch nối bên trong từ
 * và giữ nguyên hậu tố giới tính/số nhiều trong ngoặc đơn kiểu Tiếng Pháp như `prêt(e)`, `un(e)`, `ami(e)`:
 * - '"Hello,"'   -> 'Hello'
 * - "l'école."   -> "l'école"
 * - "«Bonjour»"  -> "Bonjour"
 * - "(ou"        -> "ou"
 * - "prêt(e),"   -> "prêt(e)"
 */
export function stripOuterPunctuation(rawToken: string): string {
  // Bước 1: Gọt dấu câu không phải ngoặc đơn ở hai đầu + dấu '(' mở ở đầu từ
  let s = rawToken.replace(
    /^[,.;:?!()"«»“”„…—–\-[\]]+|[,.;:?!…"«»“”„—–\-[\]]+$/g,
    ''
  );
  // Bước 2: Chỉ gọt dấu ')' ở cuối nếu bên trong từ KHÔNG có dấu '(' mở hậu tố như `prêt(e)`
  while (s.endsWith(')')) {
    const openCount = (s.match(/\(/g) || []).length;
    const closeCount = (s.match(/\)/g) || []).length;
    if (openCount > 0 && openCount >= closeCount) {
      break;
    }
    s = s.slice(0, -1).replace(/[,.;:?!…"«»“”„—–\-[\]]+$/g, '');
  }
  return s;
}

const OPTIONAL_PAREN_SUFFIX_RE =
  /^([^\s()]+)\(([a-zA-ZÀ-ÿœŒæÆ]{1,4})\)$/u;

/**
 * Tách câu ngoại ngữ thành mảng các ô từ cần điền (loại bỏ hoàn toàn dấu câu đứng rời như `?`, `!` cuối câu Tiếng Pháp).
 * Hỗ trợ hậu tố tùy chọn `prêt(e)`, `un(e)`, `ami(e)`: mặc định khớp cả dạng gốc (`pret`, `un`, `ami`) lẫn dạng đầy đủ (`prete`, `une`, `amie`).
 */
export function tokenizeSentence(targetText: string): SentenceToken[] {
  const trimmed = targetText.trim();
  if (!trimmed) return [];

  const rawParts = trimmed.split(/\s+/);
  const tokens: SentenceToken[] = [];

  for (const part of rawParts) {
    const displayWord = stripOuterPunctuation(part) || part;
    const optMatch = OPTIONAL_PAREN_SUFFIX_RE.exec(displayWord);

    if (optMatch) {
      const baseKey = normalizeCleanKey(optMatch[1]);
      const fullKey = normalizeCleanKey(optMatch[1] + optMatch[2]);
      if (baseKey) {
        tokens.push({
          index: tokens.length,
          displayWord,
          cleanKey: baseKey,
          maskLen: baseKey.length,
          ...(fullKey && fullKey !== baseKey ? { altCleanKeys: [fullKey] } : {}),
        });
        continue;
      }
    }

    const cleanKey = normalizeCleanKey(part);
    if (!cleanKey) {
      continue;
    }
    tokens.push({
      index: tokens.length,
      displayWord,
      cleanKey,
      maskLen: cleanKey.length,
    });
  }

  return tokens;
}

/**
 * So khớp chuỗi đang gõ trong Textarea với từng ô từ theo thời gian thực:
 * - Chưa gõ tới: "******" (UNTOUCHED)
 * - Đang gõ dở/sai: "ca****", "t**" (PARTIAL_OR_WRONG)
 * - Bấm con mắt gợi ý: mở từ gốc với trạng thái HINT_REVEALED cho tới khi gõ đúng
 * - Đã gõ khớp cleanKey: mở từ gốc với trạng thái MATCHED
 */
export function evaluateTypingState(
  typedText: string,
  tokens: SentenceToken[],
  revealedIndices: ReadonlySet<number> | Iterable<number> = new Set()
): TypingEvaluationResult {
  const revealedSet =
    revealedIndices instanceof Set ? revealedIndices : new Set(revealedIndices);

  const trimmedStart = typedText.replace(/^\s+/, '');
  const hasTrailingSpace = /\s$/.test(trimmedStart);
  const rawParts = trimmedStart.length > 0 ? trimmedStart.trim().split(/\s+/) : [];
  // Lọc bỏ các token thuần dấu câu đứng rời (VD người học lỡ gõ thêm " ?" ở cuối câu Tiếng Pháp)
  const typedParts = rawParts.filter((part) => normalizeCleanKey(part).length > 0);

  const boxes: WordBoxEval[] = tokens.map((token, idx) => {
    const usedHint = revealedSet.has(idx);
    const rawTyped = typedParts[idx];

    if (rawTyped === undefined) {
      return {
        tokenIndex: idx,
        status: usedHint ? 'HINT_REVEALED' : 'UNTOUCHED',
        renderedText: usedHint ? token.displayWord : '*'.repeat(token.maskLen),
        usedHint,
      };
    }

    const typedClean = normalizeCleanKey(rawTyped);
    const isExactMatch =
      typedClean === token.cleanKey ||
      (token.altCleanKeys !== undefined &&
        token.altCleanKeys.includes(typedClean));

    if (isExactMatch) {
      return {
        tokenIndex: idx,
        status: 'MATCHED',
        renderedText: token.displayWord,
        usedHint,
      };
    }

    if (usedHint) {
      return {
        tokenIndex: idx,
        status: 'HINT_REVEALED',
        renderedText: token.displayWord,
        usedHint: true,
      };
    }

    const candidateKeys = [token.cleanKey, ...(token.altCleanKeys ?? [])];
    let bestKey = token.cleanKey;
    let bestPrefixLen = -1;

    for (const cand of candidateKeys) {
      let pLen = 0;
      const maxCheck = Math.min(typedClean.length, cand.length);
      while (pLen < maxCheck && typedClean[pLen] === cand[pLen]) {
        pLen++;
      }
      if (pLen > bestPrefixLen) {
        bestPrefixLen = pLen;
        bestKey = cand;
      }
    }

    const prefixLen = Math.max(0, bestPrefixLen);
    const targetMaskLen = bestKey.length;
    const renderedText =
      bestKey.slice(0, prefixLen) +
      '*'.repeat(Math.max(0, targetMaskLen - prefixLen));

    return {
      tokenIndex: idx,
      status: 'PARTIAL_OR_WRONG',
      renderedText,
      usedHint: false,
    };
  });

  const activeWordIndex =
    tokens.length === 0 || typedParts.length === 0
      ? 0
      : Math.min(
          tokens.length - 1,
          hasTrailingSpace ? typedParts.length : typedParts.length - 1
        );

  const isCompleted =
    tokens.length > 0 &&
    typedParts.length === tokens.length &&
    boxes.every((b) => b.status === 'MATCHED');

  return {
    boxes,
    activeWordIndex,
    isCompleted,
  };
}

/**
 * Gom các ô từ liên tiếp thuộc cùng 1 cụm trọng tâm vào `PHRASE_GROUP` (vẽ khung chữ nhật lớp thứ 2)
 * và giữ các từ ngoài cụm là `SINGLE_WORD`. Hỗ trợ cả cụm tách rời (VD: ne ... pas).
 */
export function buildRenderSegments(
  tokens: SentenceToken[],
  phrases: PhraseHighlight[]
): RenderSegment[] {
  const tokenToPhrase = new Map<number, PhraseHighlight>();
  for (const phrase of phrases) {
    for (const wordIdx of phrase.targetWordIndices) {
      if (!tokenToPhrase.has(wordIdx)) {
        tokenToPhrase.set(wordIdx, phrase);
      }
    }
  }

  const segments: RenderSegment[] = [];
  let i = 0;

  while (i < tokens.length) {
    const matchedPhrase = tokenToPhrase.get(i);
    if (!matchedPhrase) {
      segments.push({
        kind: 'SINGLE_WORD',
        token: tokens[i],
      });
      i++;
      continue;
    }

    const groupTokens: SentenceToken[] = [tokens[i]];
    let j = i + 1;
    while (j < tokens.length && tokenToPhrase.get(j) === matchedPhrase) {
      groupTokens.push(tokens[j]);
      j++;
    }

    segments.push({
      kind: 'PHRASE_GROUP',
      phrase: matchedPhrase,
      tokens: groupTokens,
    });
    i = j;
  }

  return segments;
}
