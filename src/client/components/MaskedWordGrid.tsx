import React, { useEffect, useMemo, useRef } from 'react';
import { Eye } from 'lucide-react';
import type {
  Language,
  PhraseHighlight,
  SentenceToken,
  TypingEvaluationResult,
  WordBoxEval,
} from '../../shared/types';
import { buildRenderSegments } from '../../shared/tokenizer';
import { getPhraseColorTheme } from '../lib/phrase-colors';

interface MaskedWordGridProps {
  lang: Language;
  cardId: number;
  stepKey?: number;
  tokens: SentenceToken[];
  phrases: PhraseHighlight[];
  typedText: string;
  evaluation: TypingEvaluationResult;
  highlightedColorSlot: number | null;
  hideInputArea?: boolean;
  onChangeTypedText: (nextText: string) => void;
  onRevealWord: (tokenIndex: number) => void;
  onHoverPhraseSlot?: (slot: number | null) => void;
}

export const MaskedWordGrid: React.FC<MaskedWordGridProps> = ({
  lang,
  cardId,
  stepKey = 0,
  tokens,
  phrases,
  typedText,
  evaluation,
  highlightedColorSlot,
  hideInputArea = false,
  onChangeTypedText,
  onRevealWord,
  onHoverPhraseSlot,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!hideInputArea && !evaluation.isCompleted) {
      textareaRef.current?.focus();
    }
  }, [hideInputArea, cardId, stepKey, evaluation.isCompleted]);

  const segments = useMemo(
    () => buildRenderSegments(tokens, phrases),
    [tokens, phrases]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (evaluation.isCompleted) {
      return;
    }

    // Phím tắt `Ctrl + Space`: mở con mắt gợi ý của từ đang gõ hiện tại
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      onRevealWord(evaluation.activeWordIndex);
      return;
    }

    // Tránh xuống dòng trong ô nhập câu đơn
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
    }
  };

  const handleEyeClick = (tokenIndex: number) => {
    onRevealWord(tokenIndex);
    // Trên Desktop tự focus lại ô gõ cho tiện; trên Mobile giữ nguyên trạng thái bàn phím (không ép bật bàn phím)
    if (!hideInputArea) {
      textareaRef.current?.focus();
    }
  };

  const renderWordCell = (token: SentenceToken, box: WordBoxEval) => {
    const isActiveCursor =
      !evaluation.isCompleted && evaluation.activeWordIndex === token.index;

    let boxClasses =
      'bg-white border-slate-300 text-slate-500 font-mono tracking-widest';

    if (box.status === 'MATCHED') {
      boxClasses = box.usedHint
        ? 'bg-emerald-50 border-amber-400 text-emerald-950 font-semibold tracking-normal'
        : 'bg-emerald-50 border-emerald-400 text-emerald-900 font-semibold tracking-normal';
    } else if (box.status === 'HINT_REVEALED') {
      boxClasses =
        'bg-amber-50 border-amber-400 text-amber-950 font-semibold tracking-normal';
    } else if (box.status === 'PARTIAL_OR_WRONG') {
      // Nền hồng nhạt (#fee2e2) + chữ đỏ đậm hiển thị tiền tố đúng + dấu `*` (VD: `t**`, `ca****`)
      boxClasses =
        'bg-[#fee2e2] border-rose-400 text-rose-800 font-mono font-bold tracking-wider';
    } else if (isActiveCursor) {
      boxClasses =
        'bg-white border-indigo-400 ring-2 ring-indigo-100 text-slate-500 font-mono tracking-widest';
    }

    return (
      <div
        key={token.index}
        data-word-index={token.index}
        className="inline-flex flex-col items-center gap-0.5 sm:gap-1"
      >
        <button
          type="button"
          onMouseDown={(e) => {
            if (hideInputArea) e.preventDefault();
          }}
          onClick={() => handleEyeClick(token.index)}
          tabIndex={-1}
          className={`px-2 py-1 sm:p-1 rounded-lg sm:rounded-md transition cursor-pointer touch-manipulation ${
            box.usedHint
              ? 'text-amber-600 bg-amber-100/80 hover:bg-amber-200/80'
              : 'text-slate-400 hover:text-indigo-600 hover:bg-slate-100'
          }`}
          title={`Xem gợi ý riêng từ #${token.index + 1} (Ctrl + Space khi đang ở ô này)`}
          aria-label={`Xem gợi ý từ số ${token.index + 1}`}
        >
          <Eye className="w-3.5 h-3.5 sm:w-3.5 sm:h-3.5" />
        </button>

        <div
          className={`min-w-[2rem] sm:min-w-[2.4rem] px-2 py-1 sm:px-3 sm:py-2 rounded-lg border text-sm sm:text-base text-center select-none transition-all ${boxClasses}`}
        >
          {box.renderedText}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3 sm:space-y-5">
      {/* 1 ô Textarea duy nhất (trên Desktop hiển thị tại đây; trên Mobile chuyển xuống thanh nhập ghim sát bàn phím) */}
      {!hideInputArea && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-1 mb-1.5">
            <label
              htmlFor="sentence-typing-input"
              className="text-xs font-bold uppercase tracking-wider text-slate-500"
            >
              {lang === 'fr'
                ? 'Nhập câu Tiếng Pháp:'
                : 'Nhập câu Tiếng Anh:'}
            </label>
            <span className="hidden sm:inline text-[11px] text-slate-400">
              {lang === 'fr'
                ? "Không cần gõ dấu phụ hay dấu nháy (VD: l'école → lecole, Qu'est-ce → questce)"
                : "Không cần gõ dấu câu hay dấu nháy (VD: didn't → didnt)"}
            </span>
          </div>

          <textarea
            id="sentence-typing-input"
            ref={textareaRef}
            rows={2}
            lang={lang}
            inputMode="text"
            enterKeyHint="done"
            value={typedText}
            readOnly={evaluation.isCompleted}
            onChange={(e) => onChangeTypedText(e.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            placeholder={
              lang === 'fr'
                ? 'Gõ tự do câu Tiếng Pháp vào đây...'
                : 'Gõ tự do câu Tiếng Anh vào đây...'
            }
            className={`w-full rounded-2xl border-2 px-3.5 py-2.5 sm:px-4 sm:py-3 text-base sm:text-lg font-medium resize-none focus:outline-none transition ${
              evaluation.isCompleted
                ? 'bg-emerald-50/50 border-emerald-400 text-emerald-950'
                : 'bg-white border-slate-300 focus:border-indigo-500 focus:ring-3 focus:ring-indigo-100 text-slate-900'
            }`}
          />

          {!evaluation.isCompleted && (
            <div className="sm:hidden mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
                ⌨ Chuyển bàn phím sang <strong>{lang.toUpperCase()}</strong> (tránh Telex)
              </span>
              <button
                type="button"
                onClick={() => handleEyeClick(evaluation.activeWordIndex)}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-100 active:bg-amber-200 border border-amber-300 text-amber-950 text-xs font-semibold touch-manipulation"
              >
                💡 Gợi ý từ đang gõ
              </button>
            </div>
          )}
        </div>
      )}

      {/* Dãy ô từ dấu `*` + Nút con mắt `👁` + Khung chữ nhật lớn lớp thứ 2 bọc cụm trọng tâm */}
      <div className="flex flex-wrap items-end gap-x-1.5 sm:gap-x-2.5 gap-y-2 sm:gap-y-4 pt-0.5 sm:pt-1">
        {segments.map((seg, segIdx) => {
          if (seg.kind === 'SINGLE_WORD') {
            return renderWordCell(
              seg.token,
              evaluation.boxes[seg.token.index]
            );
          }

          const theme = getPhraseColorTheme(seg.phrase.colorSlot);
          const isHighlighted =
            highlightedColorSlot === seg.phrase.colorSlot;

          return (
            <div
              key={`phrase-${segIdx}-${seg.phrase.colorSlot}`}
              onMouseEnter={() => onHoverPhraseSlot?.(seg.phrase.colorSlot)}
              onMouseLeave={() => onHoverPhraseSlot?.(null)}
              className={`relative inline-flex flex-col gap-1 ${
                isHighlighted ? theme.outerFrameActive : theme.outerFrame
              }`}
            >
              <div className="flex items-center justify-between gap-2 -mt-0.5 mb-0.5">
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded ${theme.badge}`}
                >
                  {phrases.length > 1
                    ? `Cụm #${seg.phrase.colorSlot}`
                    : 'Cụm từ'}
                </span>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                {seg.tokens.map((tok) =>
                  renderWordCell(tok, evaluation.boxes[tok.index])
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
