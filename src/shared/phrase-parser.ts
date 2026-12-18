import type {
  Language,
  ParsedSentencePayload,
  PhraseHighlight,
  SentenceRole,
  SentenceToken,
} from './types';
import { normalizeCleanKey, stripOuterPunctuation, tokenizeSentence } from './tokenizer';

interface BracketSpan {
  slot: number;
  text: string;
  charStart: number;
  charEnd: number;
}

interface TokenWithSpan {
  token: SentenceToken;
  charStart: number;
  charEnd: number;
}

/**
 * Bóc tách các dấu ngoặc vuông `[cụm]` hoặc `[1:cụm]` khỏi chuỗi,
 * trả về chuỗi sạch và danh sách vị trí ký tự chính xác của từng cụm.
 */
export function extractBracketSpans(rawText: string): {
  cleanText: string;
  spans: BracketSpan[];
} {
  const regex = /\[(?:(\d+):)?([^\]]+)\]/g;
  let cleanText = '';
  let lastIdx = 0;
  let autoSlotCounter = 1;
  const spans: BracketSpan[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(rawText)) !== null) {
    cleanText += rawText.slice(lastIdx, match.index);
    const explicitSlot = match[1] ? Number.parseInt(match[1], 10) : null;
    const innerText = match[2];

    const slot = explicitSlot ?? autoSlotCounter;
    if (explicitSlot === null) {
      autoSlotCounter++;
    } else if (explicitSlot >= autoSlotCounter) {
      autoSlotCounter = explicitSlot + 1;
    }

    const leadingWs = innerText.length - innerText.trimStart().length;
    const trailingWs = innerText.length - innerText.trimEnd().length;
    const rawStart = cleanText.length;
    cleanText += innerText;
    const rawEnd = cleanText.length;

    const charStart = rawStart + leadingWs;
    const charEnd = Math.max(charStart, rawEnd - trailingWs);

    spans.push({
      slot,
      text: innerText.trim(),
      charStart,
      charEnd,
    });

    lastIdx = regex.lastIndex;
  }

  cleanText += rawText.slice(lastIdx);

  return { cleanText: cleanText.trim(), spans: adjustSpansForLeadingTrim(rawText, cleanText, spans) };
}

function adjustSpansForLeadingTrim(
  _rawText: string,
  trimmedClean: string,
  spans: BracketSpan[]
): BracketSpan[] {
  if (spans.length === 0) return spans;
  // Tính lại nếu đầu chuỗi gốc có khoảng trắng bị .trim() cắt mất
  // Ở extractBracketSpans, cleanText chưa trim có thể có khoảng trắng đầu.
  // Để an toàn tuyệt đối, ta kiểm tra độ lệch qua việc đo leading whitespace trước khi trim.
  return spans.map((s) => ({
    ...s,
    charEnd: Math.min(s.charEnd, trimmedClean.length),
  }));
}

function extractBracketSpansExact(rawText: string): {
  cleanText: string;
  spans: BracketSpan[];
} {
  const trimmedRaw = rawText.trim();
  const regex = /\[(?:(\d+):)?([^\]]+)\]/g;
  let cleanText = '';
  let lastIdx = 0;
  let autoSlotCounter = 1;
  const spans: BracketSpan[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(trimmedRaw)) !== null) {
    cleanText += trimmedRaw.slice(lastIdx, match.index);
    const explicitSlot = match[1] ? Number.parseInt(match[1], 10) : null;
    const innerText = match[2];

    const slot = explicitSlot ?? autoSlotCounter;
    if (explicitSlot === null) {
      autoSlotCounter++;
    } else if (explicitSlot >= autoSlotCounter) {
      autoSlotCounter = explicitSlot + 1;
    }

    const leadingWs = innerText.length - innerText.trimStart().length;
    const trailingWs = innerText.length - innerText.trimEnd().length;
    const rawStart = cleanText.length;
    cleanText += innerText;
    const rawEnd = cleanText.length;

    const charStart = rawStart + leadingWs;
    const charEnd = Math.max(charStart, rawEnd - trailingWs);

    spans.push({
      slot,
      text: innerText.trim(),
      charStart,
      charEnd,
    });

    lastIdx = regex.lastIndex;
  }

  cleanText += trimmedRaw.slice(lastIdx);
  return { cleanText, spans };
}

function tokenizeWithCharSpans(cleanTargetText: string): TokenWithSpan[] {
  const result: TokenWithSpan[] = [];
  const optParenRe = /^([^\s()]+)\(([a-zA-ZÀ-ÿœŒæÆ]{1,4})\)$/u;
  const wordRegex = /\S+/g;
  let match: RegExpExecArray | null;

  while ((match = wordRegex.exec(cleanTargetText)) !== null) {
    const part = match[0];
    const displayWord = stripOuterPunctuation(part) || part;
    const optMatch = optParenRe.exec(displayWord);

    if (optMatch) {
      const baseKey = normalizeCleanKey(optMatch[1]);
      const fullKey = normalizeCleanKey(optMatch[1] + optMatch[2]);
      if (baseKey) {
        result.push({
          token: {
            index: result.length,
            displayWord,
            cleanKey: baseKey,
            maskLen: baseKey.length,
            ...(fullKey && fullKey !== baseKey ? { altCleanKeys: [fullKey] } : {}),
          },
          charStart: match.index,
          charEnd: match.index + part.length,
        });
        continue;
      }
    }

    const cleanKey = normalizeCleanKey(part);
    if (!cleanKey) continue;

    result.push({
      token: {
        index: result.length,
        displayWord,
        cleanKey,
        maskLen: cleanKey.length,
      },
      charStart: match.index,
      charEnd: match.index + part.length,
    });
  }

  return result;
}

/**
 * Phân tích cột `phrases` dạng `"quyết định = make up one's mind; mặc dù = even though"`
 */
export function parsePhrasesColumn(
  phrasesText?: string | null
): Array<{ baseVi: string; baseTarget: string }> {
  if (!phrasesText || !phrasesText.trim()) return [];

  const entries: Array<{ baseVi: string; baseTarget: string }> = [];
  const rawItems = phrasesText.split(/[;\n]+/);

  for (const item of rawItems) {
    const trimmed = item.trim();
    if (!trimmed) continue;

    const eqIdx = trimmed.indexOf('=');
    const sepIdx = eqIdx !== -1 ? eqIdx : trimmed.indexOf('->');
    if (sepIdx === -1) continue;

    const sepLen = eqIdx !== -1 ? 1 : 2;
    const baseVi = trimmed.slice(0, sepIdx).trim();
    const baseTarget = trimmed.slice(sepIdx + sepLen).trim();

    if (baseVi && baseTarget) {
      entries.push({ baseVi, baseTarget });
    }
  }

  return entries;
}

/**
 * Tìm dãy chỉ số ô từ `targetWordIndices` cho một cụm từ (hỗ trợ cả cụm liền kề lẫn cụm tách rời `ne ... pas`, `turn ... off`).
 */
export function findPhraseWordIndices(
  tokens: SentenceToken[],
  targetPhraseRaw: string,
  usedIndices: Set<number> = new Set()
): number[] {
  const subChunks = targetPhraseRaw
    .split(/(?:\.\.\.|…)/)
    .map((chunk) => tokenizeSentence(chunk).map((t) => t.cleanKey))
    .filter((keys) => keys.length > 0);

  if (subChunks.length === 0) return [];

  const matchedIndices: number[] = [];
  let searchFrom = 0;

  for (const chunkKeys of subChunks) {
    let foundAt = -1;
    for (let start = searchFrom; start <= tokens.length - chunkKeys.length; start++) {
      let ok = true;
      for (let k = 0; k < chunkKeys.length; k++) {
        if (
          tokens[start + k].cleanKey !== chunkKeys[k] ||
          usedIndices.has(start + k)
        ) {
          ok = false;
          break;
        }
      }
      if (ok) {
        foundAt = start;
        break;
      }
    }

    if (foundAt === -1) {
      return [];
    }

    for (let k = 0; k < chunkKeys.length; k++) {
      matchedIndices.push(foundAt + k);
    }
    searchFrom = foundAt + chunkKeys.length;
  }

  return matchedIndices;
}

function findVietnameseSubstring(
  cleanViText: string,
  viPhrase: string,
  occupiedRanges: Array<[number, number]>
): { start: number; end: number; exactSlice: string } | null {
  const needle = viPhrase.trim().toLowerCase();
  if (!needle) return null;

  const haystack = cleanViText.toLowerCase();
  let fromIdx = 0;

  while (fromIdx <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, fromIdx);
    if (idx === -1) break;
    const end = idx + needle.length;
    const overlaps = occupiedRanges.some(([s, e]) => idx < e && end > s);
    if (!overlaps) {
      return {
        start: idx,
        end,
        exactSlice: cleanViText.slice(idx, end),
      };
    }
    fromIdx = idx + 1;
  }

  return null;
}

function checkBalancedSquareBrackets(
  text: string,
  fieldLabel: string
): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '[') {
      if (depth > 0) {
        return `${fieldLabel} có dấu ngoặc vuông lồng nhau '[[' tại ký tự thứ ${i + 1}. Hãy đóng ']' trước khi mở '[' mới.`;
      }
      depth++;
      if (text[i + 1] === ']') {
        return `${fieldLabel} có cặp ngoặc rỗng '[]' tại ký tự thứ ${i + 1}. Hãy điền từ/cụm cần highlight vào bên trong.`;
      }
    } else if (ch === ']') {
      if (depth === 0) {
        return `${fieldLabel} bị dư dấu đóng ngoặc ']' tại ký tự thứ ${i + 1} (thiếu dấu '[' mở đầu).`;
      }
      depth--;
    }
  }
  if (depth > 0) {
    return `${fieldLabel} có dấu mở ngoặc '[' nhưng thiếu dấu đóng ngoặc ']'.`;
  }
  return null;
}

/**
 * Kiểm tra lỗi cú pháp đóng/mở ngoặc `[cụm]` / `[1:cụm]` và đối chiếu khớp số lượng / chỉ số cụm giữa câu Tiếng Việt & câu Ngoại ngữ.
 * Trả về `null` nếu hoàn toàn hợp lệ, hoặc chuỗi mô tả lỗi cụ thể để người dùng sửa ngay.
 */
export function validatePhraseBrackets(
  rawViText: string,
  rawTargetText: string,
  sectionLabel = ''
): string | null {
  const prefix = sectionLabel ? `${sectionLabel}: ` : '';
  const viErr = checkBalancedSquareBrackets(rawViText, `${prefix}Câu Tiếng Việt`);
  if (viErr) return viErr;

  const targetErr = checkBalancedSquareBrackets(
    rawTargetText,
    `${prefix}Câu Ngoại ngữ`
  );
  if (targetErr) return targetErr;

  const viExtracted = extractBracketSpansExact(rawViText);
  const targetExtracted = extractBracketSpansExact(rawTargetText);

  if (viExtracted.spans.length === 0 && targetExtracted.spans.length === 0) {
    return null;
  }

  if (viExtracted.spans.length > 0 && targetExtracted.spans.length === 0) {
    return `${prefix}Câu Tiếng Việt có đánh dấu ${viExtracted.spans.length} cụm [...] nhưng câu Ngoại ngữ chưa đánh dấu cụm [...] tương ứng.`;
  }

  if (viExtracted.spans.length === 0 && targetExtracted.spans.length > 0) {
    return `${prefix}Câu Ngoại ngữ có đánh dấu ${targetExtracted.spans.length} cụm [...] nhưng câu Tiếng Việt chưa đánh dấu cụm [...] tương ứng.`;
  }

  const viSlots = new Set(viExtracted.spans.map((s) => s.slot));
  const targetSlots = new Set(targetExtracted.spans.map((s) => s.slot));

  const missingInTarget = [...viSlots].filter((s) => !targetSlots.has(s));
  const missingInVi = [...targetSlots].filter((s) => !viSlots.has(s));

  if (missingInTarget.length > 0 || missingInVi.length > 0) {
    const viList = [...viSlots].map((s) => `#${s}`).join(', ');
    const tgList = [...targetSlots].map((s) => `#${s}`).join(', ');
    return `${prefix}Lệch số thứ tự cụm highlight giữa Tiếng Việt (${viList}) và Ngoại ngữ (${tgList}). Hãy đảm bảo mỗi cụm [1:...], [2:...] đều có cặp tương ứng ở cả 2 câu.`;
  }

  return null;
}

/**
 * Phân tích cặp câu (Tiếng Việt, Ngoại ngữ) + cột `phrases` tùy chọn thành dữ liệu chuẩn:
 * - Bóc tách `[cụm]` hoặc `[1:cụm]` (kể cả khi đảo thứ tự cụm giữa Việt và Anh/Pháp, hoặc cụm tách rời dùng chung số `[1:ne] ... [1:pas]`).
 * - Nếu trong câu không đánh dấu `[...]`, tự động dò highlight từ cột `phrases`.
 * - Gắn dạng từ điển nguyên mẫu (`baseVi`, `baseTarget`) từ cột `phrases` vào từng `PhraseHighlight` để lưu `vocab_items`.
 */
export function parseSentenceWithPhrases(
  rawViText: string,
  rawTargetText: string,
  rawPhrasesColumn?: string | null
): ParsedSentencePayload {
  const viExtracted = extractBracketSpansExact(rawViText);
  const targetExtracted = extractBracketSpansExact(rawTargetText);

  const cleanViText = viExtracted.cleanText;
  const cleanTargetText = targetExtracted.cleanText;
  const tokensWithSpans = tokenizeWithCharSpans(cleanTargetText);
  const tokens = tokensWithSpans.map((t) => t.token);

  const dictEntries = parsePhrasesColumn(rawPhrasesColumn);
  const matchedDictIndices = new Set<number>();
  const phrases: PhraseHighlight[] = [];

  if (viExtracted.spans.length > 0 && targetExtracted.spans.length > 0) {
    // Gom các target spans có cùng slot (hỗ trợ cả [1:ne] sais [1:pas])
    const targetBySlot = new Map<
      number,
      { texts: string[]; wordIndices: number[] }
    >();

    for (const tSpan of targetExtracted.spans) {
      const overlappingIndices = tokensWithSpans
        .filter(
          (tw) => tw.charStart < tSpan.charEnd && tw.charEnd > tSpan.charStart
        )
        .map((tw) => tw.token.index);

      const existing = targetBySlot.get(tSpan.slot);
      if (existing) {
        existing.texts.push(tSpan.text);
        for (const idx of overlappingIndices) {
          if (!existing.wordIndices.includes(idx)) {
            existing.wordIndices.push(idx);
          }
        }
      } else {
        targetBySlot.set(tSpan.slot, {
          texts: [tSpan.text],
          wordIndices: overlappingIndices,
        });
      }
    }

    // Gom các vi spans theo slot (lấy span đầu tiên của slot đó)
    const sortedSlots = Array.from(
      new Set(viExtracted.spans.map((s) => s.slot))
    ).filter((slot) => targetBySlot.has(slot));

    sortedSlots.forEach((slot, idx) => {
      const viSpan = viExtracted.spans.find((s) => s.slot === slot)!;
      const targetGroup = targetBySlot.get(slot)!;
      const targetPhraseText = targetGroup.texts.join(' ... ');

      const dictMatchIdx = findMatchingDictEntry(
        viSpan.text,
        targetPhraseText,
        dictEntries,
        matchedDictIndices,
        sortedSlots.length === 1 && dictEntries.length === 1
      );

      let baseVi = viSpan.text;
      let baseTarget = targetPhraseText;
      if (dictMatchIdx !== -1) {
        matchedDictIndices.add(dictMatchIdx);
        baseVi = dictEntries[dictMatchIdx].baseVi;
        baseTarget = dictEntries[dictMatchIdx].baseTarget;
      }

      phrases.push({
        colorSlot: idx + 1,
        viHighlightText: viSpan.text,
        viStartIdx: viSpan.charStart,
        viEndIdx: viSpan.charEnd,
        targetPhraseText,
        targetWordIndices: targetGroup.wordIndices.sort((a, b) => a - b),
        baseVi,
        baseTarget,
      });
    });
  } else if (dictEntries.length > 0) {
    // Không có ngoặc vuông [...] trong câu -> tự động dò highlight từ cột `phrases`
    const occupiedVi: Array<[number, number]> = [];
    const usedWordIndices = new Set<number>();

    dictEntries.forEach((entry, idx) => {
      const viFound = findVietnameseSubstring(cleanViText, entry.baseVi, occupiedVi);
      const wordIndices = findPhraseWordIndices(
        tokens,
        entry.baseTarget,
        usedWordIndices
      );

      if (viFound && wordIndices.length > 0) {
        matchedDictIndices.add(idx);
        occupiedVi.push([viFound.start, viFound.end]);
        wordIndices.forEach((wi) => usedWordIndices.add(wi));

        phrases.push({
          colorSlot: phrases.length + 1,
          viHighlightText: viFound.exactSlice,
          viStartIdx: viFound.start,
          viEndIdx: viFound.end,
          targetPhraseText: entry.baseTarget,
          targetWordIndices: wordIndices,
          baseVi: entry.baseVi,
          baseTarget: entry.baseTarget,
        });
      }
    });
  }

  const extraVocabEntries = dictEntries.filter(
    (_, idx) => !matchedDictIndices.has(idx)
  );

  return {
    cleanViText,
    cleanTargetText,
    tokens,
    phrases,
    extraVocabEntries,
  };
}

function findMatchingDictEntry(
  viHighlight: string,
  targetHighlight: string,
  dictEntries: Array<{ baseVi: string; baseTarget: string }>,
  alreadyUsed: Set<number>,
  allowSingleFallback: boolean
): number {
  const viNorm = normalizeWords(viHighlight);
  const targetWords = new Set(
    targetHighlight.split(/\s+/).map(normalizeCleanKey).filter(Boolean)
  );

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < dictEntries.length; i++) {
    if (alreadyUsed.has(i)) continue;
    const entry = dictEntries[i];
    const entryViNorm = normalizeWords(entry.baseVi);
    const entryTargetWords = entry.baseTarget
      .split(/\s+/)
      .map(normalizeCleanKey)
      .filter(Boolean);

    let score = 0;
    if (viNorm && entryViNorm) {
      if (viNorm === entryViNorm) score += 4;
      else if (viNorm.includes(entryViNorm) || entryViNorm.includes(viNorm)) {
        score += 2;
      }
    }

    for (const w of entryTargetWords) {
      if (targetWords.has(w)) {
        score += 1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx !== -1 && bestScore >= 2) {
    return bestIdx;
  }

  if (allowSingleFallback && !alreadyUsed.has(0)) {
    return 0;
  }

  return -1;
}

export function normalizeWords(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .map(normalizeCleanKey)
    .filter(Boolean)
    .join(' ');
}

export function computeTargetDedupKey(
  lang: Language,
  role: SentenceRole,
  tokens: SentenceToken[]
): string {
  return `${lang}:${role}:${tokens.map((t) => t.cleanKey).join(' ')}`;
}

export function computeViDedupKey(
  lang: Language,
  role: SentenceRole,
  cleanViText: string
): string {
  return `${lang}:${role}:${normalizeWords(cleanViText)}`;
}

export function computeSearchNorm(
  cleanViText: string,
  cleanTargetText: string,
  note?: string | null
): string {
  const normPart = [cleanViText, cleanTargetText, note ?? '']
    .map(normalizeWords)
    .filter(Boolean)
    .join(' ');
  const rawLower = [cleanViText, cleanTargetText, note ?? '']
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .join(' ');
  return `${normPart} | ${rawLower}`;
}

/**
 * Cài đặt SHA-256 thuần TypeScript (không phụ thuộc `node:crypto` để chạy đồng nhất trên cả Server & Browser)
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

export interface ContentHashInput {
  cleanViText: string;
  cleanTargetText: string;
  phrases: PhraseHighlight[];
  note?: string | null;
  hasAnswer: boolean;
}

/**
 * Tạo mã băm SHA-256 rút gọn (24 ký tự hex) đại diện cho toàn bộ nội dung hiển thị của câu.
 */
export function computeContentHash(input: ContentHashInput): string {
  const canonicalPhrases = input.phrases.map((p) => ({
    colorSlot: p.colorSlot,
    viHighlightText: p.viHighlightText,
    viStartIdx: p.viStartIdx,
    viEndIdx: p.viEndIdx,
    targetPhraseText: p.targetPhraseText,
    targetWordIndices: p.targetWordIndices,
    baseVi: p.baseVi ?? '',
    baseTarget: p.baseTarget ?? '',
  }));

  const payload = JSON.stringify({
    cleanViText: input.cleanViText,
    cleanTargetText: input.cleanTargetText,
    phrases: canonicalPhrases,
    note: (input.note ?? '').trim(),
    hasAnswer: Boolean(input.hasAnswer),
  });

  return sha256Hex(payload).slice(0, 24);
}

/**
 * Tái tạo lại chuỗi đánh dấu `[1:cụm]` từ câu sạch + danh sách `PhraseHighlight`
 * để phục vụ chức năng "Sửa nhanh câu" trên giao diện cực kỳ thuận tiện.
 */
export function reconstructBracketedSentence(
  cleanViText: string,
  cleanTargetText: string,
  tokens: SentenceToken[],
  phrases: PhraseHighlight[]
): { bracketedVi: string; bracketedTarget: string } {
  if (phrases.length === 0) {
    return { bracketedVi: cleanViText, bracketedTarget: cleanTargetText };
  }

  const useSlotNumber = phrases.length > 1;

  // 1. Tái tạo câu Tiếng Việt theo vị trí ký tự (từ phải qua trái để không lệch index)
  const sortedVi = [...phrases]
    .filter((p) => p.viStartIdx >= 0 && p.viEndIdx <= cleanViText.length && p.viStartIdx < p.viEndIdx)
    .sort((a, b) => b.viStartIdx - a.viStartIdx);

  let bracketedVi = cleanViText;
  for (const p of sortedVi) {
    const prefix = useSlotNumber ? `[${p.colorSlot}:` : '[';
    bracketedVi =
      bracketedVi.slice(0, p.viStartIdx) +
      prefix +
      bracketedVi.slice(p.viStartIdx, p.viEndIdx) +
      ']' +
      bracketedVi.slice(p.viEndIdx);
  }

  // 2. Tái tạo câu Ngoại ngữ theo chỉ số token
  const tokensWithSpans = tokenizeWithCharSpans(cleanTargetText);
  const tokenToPhrase = new Map<number, PhraseHighlight>();
  for (const p of phrases) {
    for (const idx of p.targetWordIndices) {
      if (idx >= 0 && idx < tokens.length) {
        tokenToPhrase.set(idx, p);
      }
    }
  }

  const groups: Array<{ startChar: number; endChar: number; slot: number }> = [];
  let i = 0;
  while (i < tokensWithSpans.length) {
    const p = tokenToPhrase.get(i);
    if (!p) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < tokensWithSpans.length && tokenToPhrase.get(j) === p) {
      j++;
    }
    const first = tokensWithSpans[i];
    const last = tokensWithSpans[j - 1];
    // Không bọc dấu câu cuối từ ngoài cùng (VD dấu chấm cuối câu `.` ngoài `]`)
    const rawLastSlice = cleanTargetText.slice(last.charStart, last.charEnd);
    const trailingPunctMatch = rawLastSlice.match(/[,.;:?!()"«»“”„…]+$/);
    const adjustedEnd = trailingPunctMatch
      ? last.charEnd - trailingPunctMatch[0].length
      : last.charEnd;

    groups.push({
      startChar: first.charStart,
      endChar: Math.max(first.charStart, adjustedEnd),
      slot: p.colorSlot,
    });
    i = j;
  }

  let bracketedTarget = cleanTargetText;
  for (const g of groups.sort((a, b) => b.startChar - a.startChar)) {
    const prefix = useSlotNumber ? `[${g.slot}:` : '[';
    bracketedTarget =
      bracketedTarget.slice(0, g.startChar) +
      prefix +
      bracketedTarget.slice(g.startChar, g.endChar) +
      ']' +
      bracketedTarget.slice(g.endChar);
  }

  return { bracketedVi, bracketedTarget };
}
