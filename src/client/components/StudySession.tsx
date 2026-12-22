import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle,
  Eye,
  Layers,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type {
  Language,
  RequeueMode,
  ReviewGrade,
  SentenceCardDTO,
} from '../../shared/types';
import { evaluateTypingState } from '../../shared/tokenizer';
import {
  didUseHintOnFocusPhrase,
  suggestGradeFromAttempt,
} from '../../shared/srs';
import {
  countRemainingByStage,
  insertRequeuedCards,
  resolveCardStudyStage,
} from '../../shared/study-stage';
import { api, ApiRequestError, pingDesktopServer } from '../lib/api';
import { toast } from '../lib/toast';
import { GreenCompletionBox } from './GreenCompletionBox';
import { MaskedWordGrid } from './MaskedWordGrid';
import { QuickEditModal, type QuickModalMode } from './QuickEditModal';
import { VietnamesePrompt } from './VietnamesePrompt';

interface StudySessionProps {
  lang: Language;
  requeueMode?: RequeueMode;
  refreshQueueSignal?: number;
  onExitToHome: () => void;
  onOpenManager: () => void;
  onStatsChanged: () => void;
}

export const StudySession: React.FC<StudySessionProps> = ({
  lang,
  requeueMode = 'end_of_session',
  refreshQueueSignal = 0,
  onExitToHome,
  onOpenManager,
  onStatsChanged,
}) => {
  const [queue, setQueue] = useState<SentenceCardDTO[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isConnectionError, setIsConnectionError] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const [typedText, setTypedText] = useState('');
  const [revealedIndices, setRevealedIndices] = useState<Set<number>>(
    () => new Set()
  );
  const [hoveredPhraseSlot, setHoveredPhraseSlot] = useState<number | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);
  const [requeueNotice, setRequeueNotice] = useState<string | null>(null);
  const [modalMode, setModalMode] = useState<QuickModalMode | null>(null);
  const [requeuedCardIds, setRequeuedCardIds] = useState<Set<number>>(
    () => new Set()
  );

  const cardStartTimeRef = useRef<number>(Date.now());
  const initialNewCardIdsRef = useRef<Set<number>>(new Set());
  // Lưu kết quả tạm của Câu hỏi (1/2) trong cặp Q&A để đánh giá ràng buộc cặp ở thẻ Trả lời (2/2)
  const pairFirstAttemptRef = useRef<
    Map<string, { questionCard: SentenceCardDTO; grade: ReviewGrade }>
  >(new Map());

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    setIsConnectionError(false);
    try {
      const res = await api.getStudyQueue(lang);
      initialNewCardIdsRef.current = new Set(
        res.cards.filter((c) => c.status === 'new').map((c) => c.id)
      );
      setRequeuedCardIds(new Set());
      setQueue(res.cards);
      setCurrentIndex(0);
      setTypedText('');
      setRevealedIndices(new Set());
      pairFirstAttemptRef.current.clear();
      cardStartTimeRef.current = Date.now();
    } catch (err) {
      setIsConnectionError(
        err instanceof ApiRequestError && err.isConnectionError
      );
      setError(
        err instanceof Error ? err.message : 'Không thể tải hàng đợi ôn tập.'
      );
    } finally {
      setLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue, refreshQueueSignal]);

  const handleRetry = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      const alive = (await pingDesktopServer()) || (await api.checkHealth());
      if (alive) {
        toast.clearAll();
      }
      await loadQueue();
      if (alive) {
        onStatsChanged();
      }
    } finally {
      setRetrying(false);
    }
  }, [retrying, loadQueue, onStatsChanged]);

  // Nếu đang mất kết nối Local Server, tự động kiểm tra lại ngầm mỗi 4 giây hoặc khi quay lại cửa sổ để tự kết nối lại ngay khi Server bật
  useEffect(() => {
    if (!error || !isConnectionError) return;
    let cancelled = false;
    let checking = false;

    const tryAutoReconnect = async () => {
      if (cancelled || checking) return;
      checking = true;
      try {
        const alive = await api.checkHealth();
        if (!alive || cancelled) return;
        await pingDesktopServer();
        toast.clearAll();
        await loadQueue();
        if (!cancelled) {
          onStatsChanged();
          toast.success('Đã kết nối lại Local Server!');
        }
      } finally {
        checking = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void tryAutoReconnect();
    }, 4000);

    const handleWake = () => {
      if (document.visibilityState === 'visible') {
        void tryAutoReconnect();
      }
    };

    window.addEventListener('focus', handleWake);
    window.addEventListener('online', handleWake);
    document.addEventListener('visibilitychange', handleWake);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleWake);
      window.removeEventListener('online', handleWake);
      document.removeEventListener('visibilitychange', handleWake);
    };
  }, [error, isConnectionError, loadQueue, onStatsChanged]);

  const currentCard = queue[currentIndex] ?? null;

  const previousQuestionCard = useMemo(() => {
    if (!currentCard || currentCard.sentenceRole !== 'ANSWER') return null;
    if (currentCard.pairGroupId) {
      const tracked = pairFirstAttemptRef.current.get(currentCard.pairGroupId);
      if (tracked) return tracked.questionCard;
    }
    const prev = queue[currentIndex - 1];
    if (prev && prev.pairGroupId === currentCard.pairGroupId) {
      return prev;
    }
    return null;
  }, [currentCard, currentIndex, queue]);

  const evaluation = useMemo(() => {
    if (!currentCard) {
      return { boxes: [], activeWordIndex: 0, isCompleted: false };
    }
    return evaluateTypingState(typedText, currentCard.tokens, revealedIndices);
  }, [currentCard, typedText, revealedIndices]);

  // Đồng bộ sáng cụm Tiếng Việt theo ô từ đang gõ hoặc khung cụm đang di chuột
  const activeTypingPhraseSlot = useMemo(() => {
    if (!currentCard || evaluation.isCompleted) return null;
    const found = currentCard.phrases.find((p) =>
      p.targetWordIndices.includes(evaluation.activeWordIndex)
    );
    return found ? found.colorSlot : null;
  }, [currentCard, evaluation.activeWordIndex, evaluation.isCompleted]);

  const highlightedColorSlot = hoveredPhraseSlot ?? activeTypingPhraseSlot;

  const suggestedGrade = useMemo<ReviewGrade>(() => {
    if (!currentCard) return 3;
    const usedOnFocus = didUseHintOnFocusPhrase(
      revealedIndices,
      currentCard.phrases
    );
    return suggestGradeFromAttempt(revealedIndices.size, usedOnFocus);
  }, [currentCard, revealedIndices]);

  const resetCardInteraction = () => {
    setTypedText('');
    setRevealedIndices(new Set());
    setHoveredPhraseSlot(null);
    cardStartTimeRef.current = Date.now();
  };

  const handleRevealWord = (tokenIndex: number) => {
    if (!currentCard || tokenIndex < 0 || tokenIndex >= currentCard.tokens.length) {
      return;
    }
    setRevealedIndices((prev) => {
      if (prev.has(tokenIndex)) return prev;
      const next = new Set(prev);
      next.add(tokenIndex);
      return next;
    });
  };

  const handleRevealAllWords = () => {
    if (!currentCard) return;
    setRevealedIndices(new Set(currentCard.tokens.map((t) => t.index)));
  };

  const handleConfirmGrade = async (grade: ReviewGrade) => {
    if (!currentCard || submitting) return;
    setSubmitting(true);
    setRequeueNotice(null);

    const durationMs = Math.max(200, Date.now() - cardStartTimeRef.current);
    const wrongWords = Array.from(revealedIndices)
      .map((idx) => currentCard.tokens[idx]?.displayWord)
      .filter((w): w is string => Boolean(w));

    try {
      const res = await api.submitReview({
        sentenceId: currentCard.id,
        grade,
        hintsUsedCount: revealedIndices.size,
        wrongWords,
        durationMs,
      });

      const updatedCard = res.updatedCard;
      let appendedCards: SentenceCardDTO[] = [];

      // Quy tắc bất biến số 7: Cặp Câu hỏi – Câu trả lời
      // Nếu 1 trong 2 câu nhận mức 1 (Again - Chưa thuộc) -> Đẩy NGUYÊN CẶP [Câu hỏi, Câu trả lời] xuống cuối buổi học!
      if (updatedCard.pairGroupId) {
        if (updatedCard.pairOrder === 1) {
          pairFirstAttemptRef.current.set(updatedCard.pairGroupId, {
            questionCard: updatedCard,
            grade,
          });
        } else {
          const qAttempt = pairFirstAttemptRef.current.get(
            updatedCard.pairGroupId
          );
          const qGrade = qAttempt?.grade ?? 3;
          if (qGrade === 1 || grade === 1) {
            const qCardToRequeue =
              qAttempt?.questionCard ??
              queue.find(
                (c) =>
                  c.pairGroupId === updatedCard.pairGroupId && c.pairOrder === 1
              );
            if (qCardToRequeue) {
              appendedCards = [qCardToRequeue, updatedCard];
              setRequeueNotice(
                '🔄 Chưa thuộc trọn cặp Hỏi–Đáp: Đã xếp cả Câu hỏi (1/2) & Câu trả lời (2/2) xuống cuối buổi để ôn lại.'
              );
            } else {
              appendedCards = [updatedCard];
            }
          }
          pairFirstAttemptRef.current.delete(updatedCard.pairGroupId);
        }
      } else if (grade === 1) {
        appendedCards = [updatedCard];
        setRequeueNotice(
          '🔄 Đã đưa thẻ chưa thuộc xuống cuối buổi học hôm nay để tự gõ lại.'
        );
      }

      const wasOriginallyNew =
        appendedCards.length > 0 &&
        appendedCards.some((c) => initialNewCardIdsRef.current.has(c.id));

      if (appendedCards.length > 0) {
        setRequeuedCardIds((prev) => {
          const next = new Set(prev);
          for (const c of appendedCards) {
            next.add(c.id);
          }
          return next;
        });
      }

      setQueue((prev) => {
        const next = [...prev];
        next[currentIndex] = updatedCard;
        return insertRequeuedCards(
          next,
          currentIndex,
          appendedCards,
          requeueMode,
          wasOriginallyNew
        );
      });

      setCurrentIndex((prev) => prev + 1);
      resetCardInteraction();
      onStatsChanged();
    } catch (err) {
      setIsConnectionError(
        err instanceof ApiRequestError && err.isConnectionError
      );
      setError(
        err instanceof Error ? err.message : 'Lỗi khi lưu kết quả ôn tập.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const langBadge =
    lang === 'fr' ? '🇫🇷 Tiếng Pháp (Français)' : '🇬🇧 Tiếng Anh (English)';

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center text-slate-500">
        Đang chuẩn bị thẻ ôn tập {langBadge}...
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center space-y-4">
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-800 text-sm space-y-1.5">
          <div className="font-semibold">{error}</div>
          {isConnectionError && (
            <p className="text-xs text-rose-700">
              Ứng dụng đang tự động chờ kết nối lại. Bạn có thể bấm{' '}
              <strong>Thử lại</strong>, hoặc chạy lại{' '}
              <code>AppOnTapNgoaiNgu.exe</code> /{' '}
              <code>Start-App-Silent.vbs</code> — màn hình này sẽ tự khôi phục
              ngay khi Server sẵn sàng.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={handleRetry}
          disabled={retrying}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold transition cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
          {retrying ? 'Đang kết nối lại...' : 'Thử lại'}
        </button>
      </div>
    );
  }

  const isSessionFinished = queue.length === 0 || currentIndex >= queue.length;

  if (isSessionFinished) {
    return (
      <div className="max-w-xl mx-auto px-4 py-14 text-center">
        <div className="bg-white rounded-3xl border border-slate-200 p-8 shadow-xs space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
            <Sparkles className="w-7 h-7" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900">
            {queue.length === 0
              ? `Không còn câu đến hạn cho ${langBadge}!`
              : `Hoàn thành xuất sắc phiên ôn tập ${langBadge}!`}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            {queue.length === 0
              ? 'Toàn bộ các câu trong ngôn ngữ này đều chưa tới ngày hẹn ôn tiếp theo. Bạn có thể thêm câu mới hoặc chuyển sang ngôn ngữ còn lại.'
              : `Bạn đã hoàn thành trọn vẹn ${queue.length} lượt thẻ ôn tập trong buổi hôm nay.`}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onExitToHome}
              className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition cursor-pointer"
            >
              Về màn hình chọn ngôn ngữ
            </button>
            <button
              type="button"
              onClick={onOpenManager}
              className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <Layers className="w-4 h-4" />
              Xem kho câu
            </button>
            <button
              type="button"
              onClick={loadQueue}
              className="px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-medium flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Kiểm tra lại hàng đợi
            </button>
          </div>
        </div>
      </div>
    );
  }

  const progressPct = Math.round(((currentIndex) / queue.length) * 100);
  const currentStudyStage = resolveCardStudyStage(currentCard, requeuedCardIds);
  const remainingCounts = countRemainingByStage(
    queue,
    currentIndex,
    requeuedCardIds
  );

  return (
    <div className="max-w-4xl mx-auto px-3 py-3 sm:px-4 sm:py-6 space-y-3 sm:space-y-4">
      {/* Thanh trạng thái phiên học */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onExitToHome}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Đổi ngôn ngữ / Trang chủ
        </button>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
            <span className="px-2 py-0.5 rounded-full bg-violet-50 text-violet-800 border border-violet-200">
              🔄 Ôn cũ: {remainingCounts.reviewCount}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200">
              🌱 Mới: {remainingCounts.newCount}
            </span>
            {remainingCounts.requeuedCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200">
                🔁 Làm lại: {remainingCounts.requeuedCount}
              </span>
            )}
          </div>
          <span className="text-xs font-semibold text-slate-600">
            Thẻ <strong>{currentIndex + 1}</strong> / {queue.length}
          </span>
          <div className="w-28 sm:w-44 h-2 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-indigo-600 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {requeueNotice && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-medium flex items-center justify-between">
          <span>{requeueNotice}</span>
          <button
            type="button"
            onClick={() => setRequeueNotice(null)}
            className="text-amber-700 hover:text-amber-950 font-bold ml-3 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Thẻ học trung tâm */}
      <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/90 shadow-xs p-4 sm:p-7 space-y-4 sm:space-y-6">
        <VietnamesePrompt
          card={currentCard}
          studyStage={currentStudyStage}
          previousQuestionCard={previousQuestionCard}
          highlightedColorSlot={highlightedColorSlot}
          onHoverPhraseSlot={setHoveredPhraseSlot}
        />

        <MaskedWordGrid
          lang={lang}
          cardId={currentCard.id}
          stepKey={currentIndex}
          tokens={currentCard.tokens}
          phrases={currentCard.phrases}
          typedText={typedText}
          evaluation={evaluation}
          highlightedColorSlot={highlightedColorSlot}
          onChangeTypedText={setTypedText}
          onRevealWord={handleRevealWord}
          onHoverPhraseSlot={setHoveredPhraseSlot}
        />

        {!evaluation.isCompleted && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-500">
            <span>
              Mẹo: Bấm biểu tượng <Eye className="w-3.5 h-3.5 inline mx-0.5" /> trên đầu ô từ bị quên (hoặc nhấn{' '}
              <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-300 rounded font-mono text-[11px]">
                Ctrl + Space
              </kbd>
              ).
            </span>
            <button
              type="button"
              onClick={handleRevealAllWords}
              className="text-slate-500 hover:text-rose-700 font-medium underline underline-offset-2 cursor-pointer"
            >
              Mở gợi ý cả câu (Tính chưa thuộc)
            </button>
          </div>
        )}

        {evaluation.isCompleted && (
          <GreenCompletionBox
            card={currentCard}
            suggestedGrade={suggestedGrade}
            hintsUsedCount={revealedIndices.size}
            submitting={submitting}
            disableShortcuts={modalMode !== null}
            onConfirmGrade={handleConfirmGrade}
            onRetryTyping={() => setTypedText('')}
            onQuickEdit={() =>
              setModalMode({ type: 'EDIT', card: currentCard })
            }
            onAttachAnswer={() =>
              setModalMode({
                type: 'ATTACH_ANSWER',
                questionCard: currentCard,
              })
            }
          />
        )}
      </div>

      {modalMode && (
        <QuickEditModal
          modal={modalMode}
          onClose={() => setModalMode(null)}
          onSaved={(res) => {
            setModalMode(null);
            if (res.updatedCard) {
              setQueue((prev) =>
                prev.map((c, idx) =>
                  idx === currentIndex ? res.updatedCard! : c
                )
              );
              setTypedText(res.updatedCard.targetText);
            } else if (res.questionCard && res.answerCard) {
              // Vừa bổ sung câu trả lời cho câu hỏi đang học -> chèn ngay thẻ Trả lời (2/2) vào vị trí kế tiếp!
              setQueue((prev) => {
                const next = [...prev];
                next[currentIndex] = res.questionCard!;
                next.splice(currentIndex + 1, 0, res.answerCard!);
                return next;
              });
              onStatsChanged();
            }
          }}
        />
      )}

      <div className="flex items-center justify-center gap-2 text-[11px] text-slate-400">
        <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
        <span>
          Chế độ không phát âm lúc đang gõ để giữ tập trung tối đa · Phát âm chỉ mở trong Khung Xanh hoàn thành.
        </span>
      </div>
    </div>
  );
};
