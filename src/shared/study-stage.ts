import type { RequeueMode, SentenceCardDTO } from './types';

export type CardStudyStageKind = 'REQUEUED' | 'NEW' | 'LEARNING' | 'REVIEW';

export type CardStudyStageTone = 'rose' | 'sky' | 'amber' | 'violet';

export interface CardStudyStage {
  kind: CardStudyStageKind;
  label: string;
  shortLabel: string;
  tone: CardStudyStageTone;
}

export interface RemainingQueueCounts {
  reviewCount: number;
  newCount: number;
  requeuedCount: number;
}

/**
 * Xác định nhãn trạng thái hiển thị trên đầu thẻ học theo thứ tự ưu tiên:
 * 1. REQUEUED: bị chấm 1 (Again) và đẩy lại trong phiên hiện tại.
 * 2. NEW: thẻ mới chưa từng học (status === 'new').
 * 3. LEARNING: thẻ đang ôn củng cố từ phiên/ngày trước (status === 'learning').
 * 4. REVIEW: thẻ ôn bài cũ theo chu kỳ SRS.
 */
export function resolveCardStudyStage(
  card: Pick<SentenceCardDTO, 'id' | 'status' | 'intervalDays'>,
  requeuedCardIds: ReadonlySet<number>
): CardStudyStage {
  if (requeuedCardIds.has(card.id)) {
    return {
      kind: 'REQUEUED',
      label: '🔁 Làm lại cuối buổi',
      shortLabel: 'Làm lại',
      tone: 'rose',
    };
  }

  if (card.status === 'new') {
    return {
      kind: 'NEW',
      label: '🌱 Thẻ mới · Học lần đầu',
      shortLabel: 'Thẻ mới',
      tone: 'sky',
    };
  }

  if (card.status === 'learning') {
    return {
      kind: 'LEARNING',
      label: '🟠 Ôn củng cố · Từng quên',
      shortLabel: 'Ôn củng cố',
      tone: 'amber',
    };
  }

  const days = Math.max(1, Math.round(card.intervalDays));
  return {
    kind: 'REVIEW',
    label: `🔄 Ôn bài cũ · Chu kỳ ${days} ngày`,
    shortLabel: 'Ôn bài cũ',
    tone: 'violet',
  };
}

/**
 * Đếm số lượng 3 nhóm thẻ còn lại từ `currentIndex` đến hết hàng đợi.
 * Nhóm "Ôn cũ" gồm cả REVIEW và LEARNING (chưa bị requeue trong phiên).
 */
export function countRemainingByStage(
  queue: ReadonlyArray<Pick<SentenceCardDTO, 'id' | 'status' | 'intervalDays'>>,
  currentIndex: number,
  requeuedCardIds: ReadonlySet<number>
): RemainingQueueCounts {
  let reviewCount = 0;
  let newCount = 0;
  let requeuedCount = 0;

  for (let i = Math.max(0, currentIndex); i < queue.length; i++) {
    const stage = resolveCardStudyStage(queue[i], requeuedCardIds);
    if (stage.kind === 'REQUEUED') {
      requeuedCount++;
    } else if (stage.kind === 'NEW') {
      newCount++;
    } else {
      reviewCount++;
    }
  }

  return { reviewCount, newCount, requeuedCount };
}

/**
 * Chèn thẻ/cặp bị chấm 1 vào lại hàng đợi:
 * - Nếu `requeueMode === 'before_new_cards'` VÀ không phải thẻ mới vừa học lần đầu:
 *   chèn ngay trước thẻ `new` đầu tiên còn lại trong hàng đợi.
 * - Ngược lại: đẩy xuống cuối buổi học.
 */
export function insertRequeuedCards<T extends Pick<SentenceCardDTO, 'id' | 'status'>>(
  queue: T[],
  currentIndex: number,
  appendedCards: T[],
  requeueMode: RequeueMode,
  wasOriginallyNew: boolean
): T[] {
  const next = [...queue];
  if (appendedCards.length === 0) return next;

  if (requeueMode === 'before_new_cards' && !wasOriginallyNew) {
    const firstNewIdx = next.findIndex(
      (card, idx) => idx > currentIndex && card.status === 'new'
    );
    if (firstNewIdx !== -1) {
      next.splice(firstNewIdx, 0, ...appendedCards);
      return next;
    }
  }

  next.push(...appendedCards);
  return next;
}
