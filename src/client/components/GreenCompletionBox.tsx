import React, { useEffect } from 'react';
import {
  CheckCircle2,
  CornerDownLeft,
  Edit3,
  PlusCircle,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import type { ReviewGrade, SentenceCardDTO } from '../../shared/types';
import { normalizeCleanKey } from '../../shared/tokenizer';
import { speakClickedWord, speakFullSentence } from '../lib/tts';

interface GreenCompletionBoxProps {
  card: SentenceCardDTO;
  suggestedGrade: ReviewGrade;
  hintsUsedCount: number;
  submitting: boolean;
  disableShortcuts?: boolean;
  onConfirmGrade: (grade: ReviewGrade) => void;
  onRetryTyping: () => void;
  onQuickEdit: () => void;
  onAttachAnswer?: () => void;
}

const GRADE_OPTIONS: Array<{
  grade: ReviewGrade;
  label: string;
  sub: string;
  btnClass: string;
  activeRing: string;
}> = [
  {
    grade: 1,
    label: '1 · Chưa thuộc',
    sub: 'Ôn lại cuối buổi',
    btnClass:
      'bg-white hover:bg-rose-50 text-rose-800 border-rose-300',
    activeRing: 'ring-2 ring-rose-500 bg-rose-50 font-bold',
  },
  {
    grade: 2,
    label: '2 · Hơi khó',
    sub: 'Nhắc sớm',
    btnClass:
      'bg-white hover:bg-amber-50 text-amber-900 border-amber-300',
    activeRing: 'ring-2 ring-amber-500 bg-amber-50 font-bold',
  },
  {
    grade: 3,
    label: '3 · Thuộc tốt',
    sub: 'Lịch chuẩn',
    btnClass:
      'bg-white hover:bg-emerald-100/70 text-emerald-900 border-emerald-400',
    activeRing: 'ring-2 ring-emerald-600 bg-emerald-100/80 font-bold',
  },
  {
    grade: 4,
    label: '4 · Rất dễ',
    sub: 'Giãn xa',
    btnClass:
      'bg-white hover:bg-sky-50 text-sky-900 border-sky-300',
    activeRing: 'ring-2 ring-sky-500 bg-sky-50 font-bold',
  },
];

export const GreenCompletionBox: React.FC<GreenCompletionBoxProps> = ({
  card,
  suggestedGrade,
  hintsUsedCount,
  submitting,
  disableShortcuts = false,
  onConfirmGrade,
  onRetryTyping,
  onQuickEdit,
  onAttachAnswer,
}) => {
  useEffect(() => {
    if (disableShortcuts || submitting) return;

    const handleGlobalKey = (e: KeyboardEvent) => {
      // `Alt + S`: Nghe phát âm toàn bộ câu
      if (e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        speakFullSentence(card.targetText, card.lang);
        return;
      }

      if (e.ctrlKey || e.altKey || e.metaKey) return;

      if (e.key === 'Enter') {
        e.preventDefault();
        onConfirmGrade(suggestedGrade);
        return;
      }

      if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
        e.preventDefault();
        onConfirmGrade(Number(e.key) as ReviewGrade);
      }
    };

    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, [card, suggestedGrade, disableShortcuts, submitting, onConfirmGrade]);

  const rawSegments = card.targetText.split(/(\s+)/);

  return (
    <div className="bg-emerald-50 border-2 border-emerald-500 rounded-2xl p-5 shadow-sm space-y-4 transition-all">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-2 text-emerald-900">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span className="text-sm font-bold">
            Câu hoàn chỉnh chuẩn xác — Bấm 🔊 nghe cả câu hoặc bấm trực tiếp vào từng từ để nghe riêng từ đó:
          </span>
        </div>

        <button
          type="button"
          onClick={() => speakFullSentence(card.targetText, card.lang)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-sm font-semibold shadow-xs transition cursor-pointer shrink-0"
          title="Phát âm toàn bộ câu hoàn chỉnh (Phím tắt: Alt + S)"
        >
          <Volume2 className="w-4 h-4" />
          Nghe cả câu (Alt+S)
        </button>
      </div>

      {/* Câu chuẩn 100% đầy đủ dấu từ & dấu câu, cho phép click trực tiếp vào từng từ */}
      <div className="bg-white/90 border border-emerald-300 rounded-xl px-4 py-3.5 text-xl sm:text-2xl font-bold text-emerald-950 leading-relaxed">
        {rawSegments.map((part, idx) => {
          if (!part) return null;
          if (/^\s+$/.test(part)) {
            return <span key={idx}>{part}</span>;
          }
          const hasLetters = normalizeCleanKey(part).length > 0;
          if (!hasLetters) {
            return (
              <span key={idx} className="text-emerald-900">
                {part}
              </span>
            );
          }

          return (
            <button
              key={idx}
              type="button"
              onClick={() => speakClickedWord(part, card.lang)}
              className="hover:bg-emerald-200/80 active:bg-emerald-300 text-emerald-950 rounded-md px-1 py-0.5 -mx-0.5 transition cursor-pointer"
              title={`Bấm để nghe phát âm từ "${part}"`}
            >
              {part}
            </button>
          );
        })}
      </div>

      {/* Hiển thị cụm từ gốc & ghi chú ngữ pháp (nếu có) */}
      {(card.phrases.length > 0 || card.note) && (
        <div className="flex flex-col gap-1.5 text-xs text-emerald-900 bg-emerald-100/60 border border-emerald-200 rounded-xl px-3.5 py-2.5">
          {card.phrases.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold uppercase tracking-wider text-[10px] text-emerald-800">
                Cụm từ trọng tâm:
              </span>
              {card.phrases.map((p, idx) => (
                <span
                  key={idx}
                  className="px-2 py-0.5 rounded-md bg-white border border-emerald-300 font-medium"
                >
                  <span className="text-slate-600">
                    {p.baseVi || p.viHighlightText}
                  </span>{' '}
                  ={' '}
                  <strong className="text-emerald-950">
                    {p.baseTarget || p.targetPhraseText}
                  </strong>
                </span>
              ))}
            </div>
          )}
          {card.note && (
            <div className="text-emerald-900">
              <strong className="font-semibold">Ghi chú:</strong> {card.note}
            </div>
          )}
        </div>
      )}

      {/* Thanh chấm điểm SRS & Điều hướng nhanh */}
      <div className="pt-2 border-t border-emerald-200/80 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
          <span>
            Gợi ý đã dùng: <strong>{hintsUsedCount}</strong> lần · Đề xuất tự động:{' '}
            <strong>
              {
                GRADE_OPTIONS.find((g) => g.grade === suggestedGrade)
                  ?.label
              }
            </strong>
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRetryTyping}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/80 hover:bg-white border border-emerald-300 text-emerald-900 font-medium transition cursor-pointer"
              title="Xóa ô nhập để tự gõ nháp lại câu này một lần nữa"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Gõ lại thử
            </button>

            {card.sentenceRole === 'QUESTION' &&
              !card.hasAnswer &&
              onAttachAnswer && (
                <button
                  type="button"
                  onClick={onAttachAnswer}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 border border-amber-400 text-amber-950 font-semibold transition cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  + Thêm câu trả lời
                </button>
              )}

            <button
              type="button"
              onClick={onQuickEdit}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/80 hover:bg-white border border-emerald-300 text-emerald-900 font-medium transition cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Sửa nhanh
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {GRADE_OPTIONS.map((opt) => {
            const isSuggested = opt.grade === suggestedGrade;
            return (
              <button
                key={opt.grade}
                type="button"
                disabled={submitting}
                onClick={() => onConfirmGrade(opt.grade)}
                className={`px-3 py-2 rounded-xl border text-left transition cursor-pointer disabled:opacity-50 ${
                  opt.btnClass
                } ${isSuggested ? opt.activeRing : ''}`}
              >
                <div className="text-xs font-semibold">{opt.label}</div>
                <div className="text-[10px] opacity-75">{opt.sub}</div>
              </button>
            );
          })}

          <button
            type="button"
            disabled={submitting}
            onClick={() => onConfirmGrade(suggestedGrade)}
            className="col-span-2 sm:col-span-1 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition cursor-pointer disabled:opacity-50"
          >
            <span>Tiếp tục (Enter)</span>
            <CornerDownLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
