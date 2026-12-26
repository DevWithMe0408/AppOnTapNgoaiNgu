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
import {
  CompactStickyVietnamesePrompt,
  VietnamesePrompt,
} from './VietnamesePrompt';

// Ký tự dấu đặc trưng Tiếng Việt (không có trong chuẩn EN/FR) để nhắc nhở tắt Telex khi cần trên mobile
const VIETNAMESE_TELEX_REGEX =
  /[ăđơưáảãạắằẳẵặấầẩẫậẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúủũụứừửữựýỳỷỹỵ]/i;

interface StudySessionProps {
  lang: Language;
  requeueMode?: RequeueMode;
  refreshQueueSignal?: number;
  isMobile?: boolean;
  mobileHeaderHidden?: boolean;
  onMobileHeaderHiddenChange?: (hidden: boolean) => void;
  onExitToHome: () => void;
  onOpenManager: () => void;
  onStatsChanged: () => void;
}

export const StudySession: React.FC<StudySessionProps> = ({
  lang,
  requeueMode = 'end_of_session',
  refreshQueueSignal = 0,
  isMobile = false,
  mobileHeaderHidden = false,
  onMobileHeaderHiddenChange,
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

  // State & Ref riêng cho tối ưu giao diện Mobile (Desktop hoàn toàn không dùng)
  const [showStickyPrompt, setShowStickyPrompt] = useState(false);
  const [stickyPromptExpanded, setStickyPromptExpanded] = useState(false);
  const [telexHintDismissed, setTelexHintDismissed] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const promptSectionRef = useRef<HTMLDivElement | null>(null);
  const stickyPromptRef = useRef<HTMLDivElement | null>(null);
  const completionBoxRef = useRef<HTMLDivElement | null>(null);
  const mobileTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastScrollTopRef = useRef(0);
  const scrollAccumRef = useRef(0);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticScrollTimerRef = useRef<number | null>(null);
  const mobileHeaderHiddenRef = useRef(mobileHeaderHidden);
  mobileHeaderHiddenRef.current = mobileHeaderHidden;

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
    setTelexHintDismissed(false);
    setStickyPromptExpanded(false);
    cardStartTimeRef.current = Date.now();
  };

  const focusMobileInput = useCallback(() => {
    mobileTextareaRef.current?.focus({ preventScroll: true });
  }, []);

  const markProgrammaticScroll = useCallback((durationMs = 420) => {
    isProgrammaticScrollRef.current = true;
    if (programmaticScrollTimerRef.current !== null) {
      window.clearTimeout(programmaticScrollTimerRef.current);
    }
    programmaticScrollTimerRef.current = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
      programmaticScrollTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (programmaticScrollTimerRef.current !== null) {
        window.clearTimeout(programmaticScrollTimerRef.current);
      }
    };
  }, []);

  // Mobile: khi chuyển thẻ mới → cuộn về đỉnh, hiện lại header, thu gọn sticky prompt
  useEffect(() => {
    if (!isMobile) return;
    markProgrammaticScroll(200);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    lastScrollTopRef.current = 0;
    scrollAccumRef.current = 0;
    setShowStickyPrompt(false);
    setStickyPromptExpanded(false);
    setTelexHintDismissed(false);
    onMobileHeaderHiddenChange?.(false);
  }, [isMobile, currentCard?.id, currentIndex, markProgrammaticScroll, onMobileHeaderHiddenChange]);

  // Mobile: tự co giãn chiều cao textarea trong thanh nhập ghim đáy (1 → tối đa ~3 dòng)
  useEffect(() => {
    if (!isMobile || evaluation.isCompleted) return;
    const el = mobileTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 84)}px`;
  }, [isMobile, typedText, evaluation.isCompleted, currentCard?.id]);

  const scrollActiveWordIntoView = useCallback(
    (wordIndex: number) => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const activeCell = container.querySelector<HTMLElement>(
        `[data-word-index="${wordIndex}"]`
      );
      if (!activeCell) return;

      const containerRect = container.getBoundingClientRect();
      const cellRect = activeCell.getBoundingClientRect();
      const headerInset = mobileHeaderHiddenRef.current ? 0 : 56;
      const stickyHeight = stickyPromptRef.current?.offsetHeight ?? 0;
      const topSafe = headerInset + stickyHeight + 12;
      const bottomSafe = 16;

      const relTop = cellRect.top - containerRect.top;
      const relBottom = cellRect.bottom - containerRect.top;

      if (relTop < topSafe) {
        markProgrammaticScroll(420);
        const nextTop = Math.max(0, container.scrollTop + relTop - topSafe);
        container.scrollTo({ top: nextTop, behavior: 'smooth' });
      } else if (relBottom > containerRect.height - bottomSafe) {
        markProgrammaticScroll(420);
        const nextTop =
          container.scrollTop + (relBottom - (containerRect.height - bottomSafe));
        container.scrollTo({ top: nextTop, behavior: 'smooth' });
      }
    },
    [markProgrammaticScroll]
  );

  // Mobile: tự cuộn mượt để ô từ đang gõ luôn nằm trong vùng nhìn thấy phía trên thanh nhập
  const hasTypedText = typedText.length > 0;
  useEffect(() => {
    if (!isMobile || !currentCard || evaluation.isCompleted || !hasTypedText) {
      return;
    }
    scrollActiveWordIntoView(evaluation.activeWordIndex);
  }, [
    isMobile,
    currentCard,
    evaluation.isCompleted,
    evaluation.activeWordIndex,
    hasTypedText,
    scrollActiveWordIntoView,
  ]);

  // Mobile: khi gõ đúng 100% câu → hạ bàn phím, hiện lại header và cuộn tới Khung Xanh hoàn thành
  useEffect(() => {
    if (!isMobile || !evaluation.isCompleted) return;
    mobileTextareaRef.current?.blur();
    setShowStickyPrompt(false);
    setStickyPromptExpanded(false);
    onMobileHeaderHiddenChange?.(false);

    const timer = window.setTimeout(() => {
      const container = scrollContainerRef.current;
      const box = completionBoxRef.current;
      if (!container || !box) return;
      const containerRect = container.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      const targetTop = Math.max(
        0,
        container.scrollTop + (boxRect.top - containerRect.top) - 64
      );
      markProgrammaticScroll(420);
      container.scrollTo({ top: targetTop, behavior: 'smooth' });
    }, 140);

    return () => window.clearTimeout(timer);
  }, [isMobile, evaluation.isCompleted, markProgrammaticScroll, onMobileHeaderHiddenChange]);

  const handleMobileScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const scrollTop = Math.max(0, container.scrollTop);

    // 1. Quyết định hiện/ẩn Thanh Đề bài Tiếng Việt thu gọn (Phương án A) dựa trên offset cố định để không bị nhấp nháy
    const promptEl = promptSectionRef.current;
    if (promptEl && !evaluation.isCompleted) {
      const promptBottomInContent = promptEl.offsetTop + promptEl.offsetHeight;
      const shouldShow = scrollTop > Math.max(80, promptBottomInContent - 64);
      setShowStickyPrompt((prev) => {
        if (prev && !shouldShow) {
          setStickyPromptExpanded(false);
        }
        return shouldShow;
      });
    } else {
      setShowStickyPrompt(false);
    }

    // 2. Ẩn/hiện Header kiểu chuẩn Android (vuốt xuống ẩn, vuốt lên hiện)
    const delta = scrollTop - lastScrollTopRef.current;
    lastScrollTopRef.current = scrollTop;

    if (isProgrammaticScrollRef.current) {
      scrollAccumRef.current = 0;
      return;
    }

    if (scrollTop <= 12) {
      scrollAccumRef.current = 0;
      onMobileHeaderHiddenChange?.(false);
      return;
    }

    if (delta === 0) return;

    if (
      (delta > 0 && scrollAccumRef.current < 0) ||
      (delta < 0 && scrollAccumRef.current > 0)
    ) {
      scrollAccumRef.current = 0;
    }
    scrollAccumRef.current += delta;

    const THRESHOLD = 16;
    if (scrollAccumRef.current > THRESHOLD) {
      onMobileHeaderHiddenChange?.(true);
      scrollAccumRef.current = 0;
    } else if (scrollAccumRef.current < -THRESHOLD) {
      onMobileHeaderHiddenChange?.(false);
      scrollAccumRef.current = 0;
    }
  }, [evaluation.isCompleted, onMobileHeaderHiddenChange]);

  const handleMobileTextareaKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>
  ) => {
    if (evaluation.isCompleted) return;
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      handleRevealWord(evaluation.activeWordIndex);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
    }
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
      <div
        className={`max-w-3xl mx-auto px-4 py-16 text-center text-slate-500 ${
          isMobile ? 'pt-28 flex-1 overflow-y-auto' : ''
        }`}
      >
        Đang chuẩn bị thẻ ôn tập {langBadge}...
      </div>
    );
  }

  if (error) {
    return (
      <div
        className={`max-w-2xl mx-auto px-4 py-12 text-center space-y-4 ${
          isMobile ? 'pt-24 flex-1 overflow-y-auto' : ''
        }`}
      >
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
      <div
        className={`max-w-xl mx-auto px-4 py-14 text-center ${
          isMobile ? 'pt-24 flex-1 overflow-y-auto' : ''
        }`}
      >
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
  const showTelexHint =
    !telexHintDismissed && VIETNAMESE_TELEX_REGEX.test(typedText);

  const modalElement = modalMode && (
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
  );

  // ======================== GIAO DIỆN TỐI ƯU RIÊNG CHO MOBILE (< 640px) ========================
  if (isMobile) {
    return (
      <div className="flex-1 min-h-0 flex flex-col relative overflow-hidden">
        {/* Phương án A: Thanh Đề bài Tiếng Việt thu gọn tự hiện ghim trên cùng khi cuộn qua đề bài */}
        {showStickyPrompt && !evaluation.isCompleted && (
          <CompactStickyVietnamesePrompt
            card={currentCard}
            previousQuestionCard={previousQuestionCard}
            highlightedColorSlot={highlightedColorSlot}
            headerHidden={mobileHeaderHidden}
            expanded={stickyPromptExpanded}
            onToggleExpand={() => setStickyPromptExpanded((v) => !v)}
            barRef={stickyPromptRef}
          />
        )}

        {/* Vùng cuộn độc lập ở giữa: Đề bài + Dãy ô dấu * + Khung hoàn thành */}
        <div
          ref={scrollContainerRef}
          onScroll={handleMobileScroll}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain pt-14"
        >
          <div className="px-2.5 pt-2 pb-4 space-y-2.5">
            {/* Thanh trạng thái phiên học gọn cho Mobile */}
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 text-[10px] font-semibold flex-wrap">
                <span className="px-1.5 py-0.5 rounded-full bg-violet-50 text-violet-800 border border-violet-200">
                  🔄 {remainingCounts.reviewCount}
                </span>
                <span className="px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200">
                  🌱 {remainingCounts.newCount}
                </span>
                {remainingCounts.requeuedCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200">
                    🔁 {remainingCounts.requeuedCount}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-semibold text-slate-600">
                  Thẻ <strong>{currentIndex + 1}</strong>/{queue.length}
                </span>
                <div className="w-20 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            </div>

            {requeueNotice && (
              <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-medium flex items-center justify-between">
                <span>{requeueNotice}</span>
                <button
                  type="button"
                  onClick={() => setRequeueNotice(null)}
                  className="text-amber-700 font-bold ml-2 px-1"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Thẻ học trung tâm */}
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-3 space-y-3">
              <div ref={promptSectionRef}>
                <VietnamesePrompt
                  card={currentCard}
                  studyStage={currentStudyStage}
                  previousQuestionCard={previousQuestionCard}
                  highlightedColorSlot={highlightedColorSlot}
                  onHoverPhraseSlot={setHoveredPhraseSlot}
                />
              </div>

              <MaskedWordGrid
                lang={lang}
                cardId={currentCard.id}
                stepKey={currentIndex}
                tokens={currentCard.tokens}
                phrases={currentCard.phrases}
                typedText={typedText}
                evaluation={evaluation}
                highlightedColorSlot={highlightedColorSlot}
                hideInputArea
                onFocusInput={focusMobileInput}
                onChangeTypedText={setTypedText}
                onRevealWord={handleRevealWord}
                onHoverPhraseSlot={setHoveredPhraseSlot}
              />

              {!evaluation.isCompleted && (
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                  <span>
                    Chạm <Eye className="w-3 h-3 inline mx-0.5" /> xem 1 từ · 💡 gợi ý từ đang gõ
                  </span>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleRevealAllWords}
                    className="shrink-0 text-slate-500 active:text-rose-700 font-medium underline underline-offset-2"
                  >
                    Mở cả câu
                  </button>
                </div>
              )}

              {evaluation.isCompleted && (
                <div ref={completionBoxRef}>
                  <GreenCompletionBox
                    card={currentCard}
                    suggestedGrade={suggestedGrade}
                    hintsUsedCount={revealedIndices.size}
                    submitting={submitting}
                    disableShortcuts={modalMode !== null}
                    onConfirmGrade={handleConfirmGrade}
                    onRetryTyping={() => {
                      setTypedText('');
                      window.setTimeout(() => focusMobileInput(), 60);
                    }}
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
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Thanh nhập cố định nằm ngay phía trên hàng số bàn phím ảo (Đề xuất Ảnh 4) */}
        {!evaluation.isCompleted && (
          <div className="shrink-0 bg-white border-t border-slate-200 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] px-2.5 py-2 z-20">
            {showTelexHint && (
              <div className="mb-1.5 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                <span>
                  ⌨ Đang bật Telex? Chuyển bàn phím sang{' '}
                  <strong>{lang.toUpperCase()}</strong>
                </span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setTelexHintDismissed(true)}
                  className="font-bold text-amber-700 px-1"
                  aria-label="Đóng nhắc nhở Telex"
                >
                  ✕
                </button>
              </div>
            )}

            <div className="flex items-end gap-2">
              <textarea
                id="sentence-typing-input"
                ref={mobileTextareaRef}
                rows={1}
                lang={lang}
                inputMode="text"
                enterKeyHint="done"
                value={typedText}
                onFocus={() => {
                  if (hasTypedText && !evaluation.isCompleted) {
                    window.setTimeout(() => {
                      scrollActiveWordIntoView(evaluation.activeWordIndex);
                    }, 220);
                  }
                }}
                onChange={(e) => setTypedText(e.target.value)}
                onKeyDown={handleMobileTextareaKeyDown}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                placeholder={
                  lang === 'fr'
                    ? 'Nhập câu Tiếng Pháp...'
                    : 'Nhập câu Tiếng Anh...'
                }
                className="flex-1 min-w-0 min-h-[40px] max-h-[84px] overflow-y-auto resize-none rounded-xl border-2 border-indigo-400/80 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-100 bg-slate-50/50 focus:bg-white px-3 py-2 text-[15px] leading-snug font-medium text-slate-900 focus:outline-none transition"
              />

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  handleRevealWord(evaluation.activeWordIndex);
                  focusMobileInput();
                }}
                className="shrink-0 h-10 px-2.5 rounded-xl bg-amber-100 active:bg-amber-200 border border-amber-300 text-amber-950 text-xs font-bold inline-flex items-center gap-1 touch-manipulation"
                title="Gợi ý từ đang gõ"
                aria-label="Gợi ý từ đang gõ"
              >
                <span>💡</span>
                <span>Gợi ý</span>
              </button>
            </div>
          </div>
        )}

        {modalElement}
      </div>
    );
  }

  // ======================== GIAO DIỆN DESKTOP (>= 640px — GIỮ NGUYÊN 100%) ========================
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

      {modalElement}

      <div className="flex items-center justify-center gap-2 text-[11px] text-slate-400">
        <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
        <span>
          Chế độ không phát âm lúc đang gõ để giữ tập trung tối đa · Phát âm chỉ mở trong Khung Xanh hoàn thành.
        </span>
      </div>
    </div>
  );
};
