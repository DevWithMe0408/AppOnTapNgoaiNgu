import type { PhraseHighlight, ReviewGrade, SrsState } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDaysIso(baseDate: Date, days: number): string {
  return new Date(baseDate.getTime() + days * DAY_MS).toISOString();
}

/**
 * Tính mốc bắt đầu của "ngày học" hiện tại theo giờ local của máy và `dayResetHour` (0–23, mặc định 4h sáng).
 * - Nếu giờ hiện tại < dayResetHour -> lấy dayResetHour:00 của ngày hôm trước.
 * - Nếu giờ hiện tại >= dayResetHour -> lấy dayResetHour:00 của ngày hôm nay.
 */
export function getStudyDayStartIso(
  now: Date = new Date(),
  dayResetHour: number = 4
): string {
  const clampedHour = Math.min(23, Math.max(0, Math.floor(dayResetHour)));
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    clampedHour,
    0,
    0,
    0
  );
  if (now.getHours() < clampedHour) {
    start.setDate(start.getDate() - 1);
  }
  return start.toISOString();
}

export function didUseHintOnFocusPhrase(
  revealedIndices: Iterable<number>,
  phrases: PhraseHighlight[]
): boolean {
  const focusWordIndices = new Set<number>();
  for (const p of phrases) {
    for (const idx of p.targetWordIndices) {
      focusWordIndices.add(idx);
    }
  }

  for (const idx of revealedIndices) {
    if (focusWordIndices.has(idx)) {
      return true;
    }
  }
  return false;
}

/**
 * Tự động đề xuất mức điểm SRS khách quan dựa trên số lần bấm nút con mắt `👁`:
 * - 0 lần bấm gợi ý -> 3 (Good - Thuộc tốt)
 * - 1 lần bấm gợi ý ở từ phụ ngoài cụm trọng tâm -> 2 (Hard - Hơi khó)
 * - >= 2 lần bấm gợi ý HOẶC bấm gợi ý ngay trong Khung cụm trọng tâm -> 1 (Again - Chưa thuộc)
 */
export function suggestGradeFromAttempt(
  hintsUsedCount: number,
  usedHintOnFocusPhrase: boolean
): ReviewGrade {
  if (hintsUsedCount <= 0 && !usedHintOnFocusPhrase) {
    return 3;
  }
  if (hintsUsedCount === 1 && !usedHintOnFocusPhrase) {
    return 2;
  }
  return 1;
}

export function createInitialSrsState(now: Date = new Date()): SrsState {
  const iso = now.toISOString();
  return {
    status: 'new',
    memoryLevel: 0,
    repetitionCount: 0,
    intervalDays: 0,
    easeFactor: 2.5,
    lapseCount: 0,
    lastReviewedAt: null,
    nextReviewAt: iso,
  };
}

/**
 * Thuật toán SM-2 cải tiến cập nhật trạng thái ghi nhớ cho thẻ câu.
 */
export function calculateNextSrsState(
  currentState: SrsState,
  grade: ReviewGrade,
  now: Date = new Date()
): SrsState {
  const lastReviewedAt = now.toISOString();

  if (grade === 1) {
    const lapseCount =
      currentState.status === 'review'
        ? currentState.lapseCount + 1
        : currentState.lapseCount;
    return {
      status: 'learning',
      memoryLevel: Math.max(0, currentState.memoryLevel - 2),
      repetitionCount: 0,
      intervalDays: 1,
      easeFactor: Math.max(
        1.3,
        Number((currentState.easeFactor - 0.2).toFixed(2))
      ),
      lapseCount,
      lastReviewedAt,
      nextReviewAt: addDaysIso(now, 1),
    };
  }

  if (grade === 2) {
    const repetitionCount = currentState.repetitionCount + 1;
    const intervalDays =
      repetitionCount === 1
        ? 1
        : Math.max(1, Math.round(currentState.intervalDays * 1.2));
    return {
      status: 'review',
      memoryLevel: Math.min(7, Math.max(1, currentState.memoryLevel)),
      repetitionCount,
      intervalDays,
      easeFactor: Math.max(
        1.3,
        Number((currentState.easeFactor - 0.15).toFixed(2))
      ),
      lapseCount: currentState.lapseCount,
      lastReviewedAt,
      nextReviewAt: addDaysIso(now, intervalDays),
    };
  }

  // grade === 3 (Good) hoặc grade === 4 (Easy)
  const isEasy = grade === 4;
  const repetitionCount = currentState.repetitionCount + 1;
  let intervalDays: number;

  if (repetitionCount === 1) {
    intervalDays = isEasy ? 3 : 1;
  } else if (repetitionCount === 2) {
    intervalDays = isEasy ? 6 : 3;
  } else {
    intervalDays = Math.max(
      1,
      Math.round(
        currentState.intervalDays *
          currentState.easeFactor *
          (isEasy ? 1.3 : 1.0)
      )
    );
  }

  const easeFactor = Math.max(
    1.3,
    Number((currentState.easeFactor + (isEasy ? 0.15 : 0)).toFixed(2))
  );
  const memoryLevel = Math.min(
    7,
    currentState.memoryLevel + (isEasy ? 2 : 1)
  );

  return {
    status: 'review',
    memoryLevel,
    repetitionCount,
    intervalDays,
    easeFactor,
    lapseCount: currentState.lapseCount,
    lastReviewedAt,
    nextReviewAt: addDaysIso(now, intervalDays),
  };
}
