import React from 'react';
import { HelpCircle, MessageCircle, MessageSquareQuote } from 'lucide-react';
import type { PhraseHighlight, SentenceCardDTO } from '../../shared/types';
import type { CardStudyStage, CardStudyStageTone } from '../../shared/study-stage';
import { getPhraseColorTheme } from '../lib/phrase-colors';

interface VietnamesePromptProps {
  card: SentenceCardDTO;
  studyStage?: CardStudyStage;
  previousQuestionCard?: SentenceCardDTO | null;
  highlightedColorSlot: number | null;
  onHoverPhraseSlot?: (slot: number | null) => void;
}

const STAGE_BADGE_CLASSES: Record<CardStudyStageTone, string> = {
  rose: 'bg-rose-100 text-rose-900 border-rose-300',
  sky: 'bg-sky-100 text-sky-900 border-sky-300',
  amber: 'bg-amber-100 text-amber-900 border-amber-300',
  violet: 'bg-violet-100 text-violet-900 border-violet-300',
};

interface ViTextSlice {
  text: string;
  phrase: PhraseHighlight | null;
}

function buildVietnameseSlices(
  viText: string,
  phrases: PhraseHighlight[]
): ViTextSlice[] {
  if (!phrases || phrases.length === 0) {
    return [{ text: viText, phrase: null }];
  }

  const valid = [...phrases]
    .filter(
      (p) =>
        p.viStartIdx >= 0 &&
        p.viEndIdx <= viText.length &&
        p.viStartIdx < p.viEndIdx
    )
    .sort((a, b) => a.viStartIdx - b.viStartIdx);

  if (valid.length === 0) {
    return [{ text: viText, phrase: null }];
  }

  const slices: ViTextSlice[] = [];
  let cursor = 0;

  for (const p of valid) {
    if (p.viStartIdx < cursor) continue;
    if (p.viStartIdx > cursor) {
      slices.push({
        text: viText.slice(cursor, p.viStartIdx),
        phrase: null,
      });
    }
    slices.push({
      text: viText.slice(p.viStartIdx, p.viEndIdx),
      phrase: p,
    });
    cursor = p.viEndIdx;
  }

  if (cursor < viText.length) {
    slices.push({
      text: viText.slice(cursor),
      phrase: null,
    });
  }

  return slices;
}

export const VietnamesePrompt: React.FC<VietnamesePromptProps> = ({
  card,
  studyStage,
  previousQuestionCard,
  highlightedColorSlot,
  onHoverPhraseSlot,
}) => {
  const slices = buildVietnameseSlices(card.viText, card.phrases);

  const renderRoleBadge = () => {
    if (card.sentenceRole === 'QUESTION' && !card.hasAnswer) {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-300">
          <HelpCircle className="w-3.5 h-3.5" />
          Câu hỏi (Chưa có trả lời)
        </span>
      );
    }
    if (card.sentenceRole === 'QUESTION' && card.hasAnswer) {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-900 border border-indigo-300">
          <MessageCircle className="w-3.5 h-3.5" />
          Cặp Hỏi–Đáp · Câu hỏi (1/2)
        </span>
      );
    }
    if (card.sentenceRole === 'ANSWER') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-teal-100 text-teal-900 border border-teal-300">
          <MessageSquareQuote className="w-3.5 h-3.5" />
          Cặp Hỏi–Đáp · Câu trả lời (2/2)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-300">
        Câu ví dụ
      </span>
    );
  };

  return (
    <div className="space-y-3">
      {/* Nếu đây là thẻ Trả lời (2/2), nhắc lại Câu hỏi (1/2) vừa làm ngay phía trên để giữ mạch hội thoại */}
      {card.sentenceRole === 'ANSWER' && previousQuestionCard && (
        <div className="rounded-xl bg-slate-100/90 border border-slate-200 px-4 py-2.5 text-xs text-slate-600 flex flex-col gap-0.5">
          <div className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
            Ngữ cảnh Câu hỏi (1/2):
          </div>
          <div className="font-semibold text-slate-800 text-sm">
            {previousQuestionCard.targetText}
          </div>
          <div className="text-slate-600 italic">
            {previousQuestionCard.viText}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Đề bài Tiếng Việt
          </span>
          {card.externalId && (
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200">
              {card.externalId}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {studyStage && (
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${STAGE_BADGE_CLASSES[studyStage.tone]}`}
            >
              {studyStage.label}
            </span>
          )}
          <span className="text-xs font-medium text-slate-500">
            Level {card.memoryLevel}/7
          </span>
          {renderRoleBadge()}
        </div>
      </div>

      <div className="text-lg sm:text-2xl font-medium text-slate-900 leading-relaxed bg-slate-50/80 border border-slate-200/90 rounded-2xl px-3.5 py-3 sm:px-5 sm:py-4">
        {slices.map((slice, idx) => {
          if (!slice.phrase) {
            return <React.Fragment key={idx}>{slice.text}</React.Fragment>;
          }

          const theme = getPhraseColorTheme(slice.phrase.colorSlot);
          const isActive = highlightedColorSlot === slice.phrase.colorSlot;

          return (
            <span
              key={idx}
              role="button"
              tabIndex={-1}
              onMouseEnter={() => onHoverPhraseSlot?.(slice.phrase!.colorSlot)}
              onMouseLeave={() => onHoverPhraseSlot?.(null)}
              onClick={() =>
                onHoverPhraseSlot?.(isActive ? null : slice.phrase!.colorSlot)
              }
              className={`cursor-pointer touch-manipulation ${
                isActive ? theme.viHighlightActive : theme.viHighlight
              }`}
              title={`Cụm trọng tâm #${slice.phrase.colorSlot} (Chạm hoặc di chuột để làm sáng khung cụm lớp 2)`}
            >
              {slice.text}
            </span>
          );
        })}
      </div>
    </div>
  );
};
