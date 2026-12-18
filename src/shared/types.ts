export type Language = 'en' | 'fr';

export type SentenceRole = 'STANDALONE' | 'QUESTION' | 'ANSWER';

export type StudyStatus = 'new' | 'learning' | 'review' | 'suspended';

export type ReviewGrade = 1 | 2 | 3 | 4;

export type ImportRowType = 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR';

export type UpsertAction = 'NEW' | 'UPDATED' | 'UNCHANGED' | 'ERROR';

export interface SentenceToken {
  index: number;
  displayWord: string;
  cleanKey: string;
  maskLen: number;
  altCleanKeys?: string[];
}

export interface PhraseHighlight {
  id?: number;
  vocabId?: number | null;
  colorSlot: number;
  viHighlightText: string;
  viStartIdx: number;
  viEndIdx: number;
  targetPhraseText: string;
  targetWordIndices: number[];
  baseVi?: string;
  baseTarget?: string;
}

export type WordBoxStatus =
  | 'UNTOUCHED'
  | 'PARTIAL_OR_WRONG'
  | 'HINT_REVEALED'
  | 'MATCHED';

export interface WordBoxEval {
  tokenIndex: number;
  status: WordBoxStatus;
  renderedText: string;
  usedHint: boolean;
}

export type TokenEvalState = WordBoxEval;

export interface TypingEvaluationResult {
  boxes: WordBoxEval[];
  activeWordIndex: number;
  isCompleted: boolean;
}

export type RenderSegment =
  | {
      kind: 'SINGLE_WORD';
      token: SentenceToken;
    }
  | {
      kind: 'PHRASE_GROUP';
      phrase: PhraseHighlight;
      tokens: SentenceToken[];
    };

export interface SrsState {
  status: StudyStatus;
  memoryLevel: number;
  repetitionCount: number;
  intervalDays: number;
  easeFactor: number;
  lapseCount: number;
  lastReviewedAt: string | null;
  nextReviewAt: string;
}

export interface SentenceCardDTO {
  id: number;
  externalId: string | null;
  lang: Language;
  sentenceRole: SentenceRole;
  hasAnswer: boolean;
  pairGroupId: string | null;
  pairOrder: 1 | 2;
  viText: string;
  targetText: string;
  tokens: SentenceToken[];
  phrases: PhraseHighlight[];
  note: string | null;
  status: StudyStatus;
  memoryLevel: number;
  repetitionCount: number;
  intervalDays: number;
  easeFactor: number;
  lapseCount: number;
  createdAt: string;
  lastReviewedAt: string | null;
  nextReviewAt: string;
}

export interface LanguageStatsItem {
  dueCount: number;
  newCount: number;
  totalCount: number;
  unansweredQuestionCount: number;
}

export interface LanguageStatsDTO {
  en: LanguageStatsItem;
  fr: LanguageStatsItem;
}

export interface ParsedSentencePayload {
  cleanViText: string;
  cleanTargetText: string;
  tokens: SentenceToken[];
  phrases: PhraseHighlight[];
  extraVocabEntries: Array<{ baseVi: string; baseTarget: string }>;
}

export interface ImportRowInputDTO {
  rowNumber: number;
  externalId: string | null;
  lang: Language;
  type: ImportRowType;
  rawViText: string;
  rawTargetText: string;
  rawPhrases: string;
  rawAnswerViText: string;
  rawAnswerTargetText: string;
  note: string | null;
  formatError?: string | null;
}

export interface ImportRowPreviewDTO extends ImportRowInputDTO {
  action: UpsertAction;
  actionReason?: string;
  errorMessage?: string;
  existingSentenceId?: number | null;
  existingAnswerSentenceId?: number | null;
  primaryParsed?: ParsedSentencePayload;
  answerParsed?: ParsedSentencePayload | null;
}

export interface ImportPreviewResponseDTO {
  rows: ImportRowPreviewDTO[];
  newCount: number;
  updatedCount: number;
  unchangedCount: number;
  errorCount: number;
}

export interface ImportCommitResultDTO {
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  vocabUpsertedCount: number;
  errorCount?: number;
  errorDetails?: string[];
}

export interface ReviewSubmitRequestDTO {
  sentenceId: number;
  grade: ReviewGrade;
  hintsUsedCount: number;
  wrongWords: string[];
  durationMs: number;
}

export interface ReviewSubmitResponseDTO {
  updatedCard: SentenceCardDTO;
  pairNextReviewAt: string | null;
  shouldRequeuePair: boolean;
}

export type SentenceFilterMode = 'all' | 'due' | 'unanswered_questions' | 'paired';
