export type Language = 'en' | 'fr';

export type SentenceRole = 'STANDALONE' | 'QUESTION' | 'ANSWER';

export type StudyStatus = 'new' | 'learning' | 'review' | 'suspended';

export type ReviewGrade = 1 | 2 | 3 | 4;

export type ImportRowType = 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR';

export type UpsertAction =
  | 'NEW'
  | 'UPDATED'
  | 'UNCHANGED'
  | 'CONTENT_CONFLICT'
  | 'ID_COLLISION'
  | 'VI_SIMILAR'
  | 'ERROR';

export type ImportResolutionChoice = 'keep_local' | 'use_incoming' | 'keep_both';

export type ImportMatchType =
  | 'NONE'
  | 'SYNC_UID'
  | 'TARGET_DEDUP'
  | 'EXTERNAL_ID'
  | 'VI_DEDUP';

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
  syncUid?: string | null;
  contentUpdatedAt?: string | null;
  deletedAt?: string | null;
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
  syncUid?: string | null;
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

export interface ImportExistingCardSummary {
  id: number;
  externalId: string | null;
  syncUid: string | null;
  sentenceRole: SentenceRole;
  hasAnswer: boolean;
  viText: string;
  targetText: string;
  phrases: PhraseHighlight[];
  note: string | null;
  status: StudyStatus;
  memoryLevel: number;
  repetitionCount: number;
  contentUpdatedAt: string | null;
}

export interface ImportRowPreviewDTO extends ImportRowInputDTO {
  action: UpsertAction;
  actionReason?: string;
  errorMessage?: string;
  matchType?: ImportMatchType;
  defaultResolution?: ImportResolutionChoice;
  existingSentenceId?: number | null;
  existingAnswerSentenceId?: number | null;
  existingCard?: ImportExistingCardSummary | null;
  existingAnswerCard?: ImportExistingCardSummary | null;
  primaryParsed?: ParsedSentencePayload;
  answerParsed?: ParsedSentencePayload | null;
}

export interface ImportPreviewResponseDTO {
  rows: ImportRowPreviewDTO[];
  newCount: number;
  updatedCount: number;
  conflictCount: number;
  unchangedCount: number;
  errorCount: number;
}

export interface ImportCommitResultDTO {
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  keptLocalCount?: number;
  duplicatedCount?: number;
  conflictCount?: number;
  vocabUpsertedCount: number;
  errorCount?: number;
  errorDetails?: string[];
  warningDetails?: string[];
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

export type RequeueMode = 'end_of_session' | 'before_new_cards';

export type SyncProvider = 'none' | 'local_folder' | 'google_drive_appdata';

export type SyncableSettingKey =
  | 'displayName'
  | 'defaultLang'
  | 'studyGoalNote'
  | 'dailyNewLimitEn'
  | 'dailyNewLimitFr'
  | 'dailyReviewLimitEn'
  | 'dailyReviewLimitFr'
  | 'requireDueBeforeNew'
  | 'requeueMode'
  | 'dayResetHour'
  | 'ttsRate';

export interface AppSettingsDTO {
  profileId: string;
  deviceId: string;
  deviceName: string;
  displayName: string;
  defaultLang: Language;
  studyGoalNote: string | null;

  dailyNewLimitEn: number;
  dailyNewLimitFr: number;
  dailyReviewLimitEn: number;
  dailyReviewLimitFr: number;

  requireDueBeforeNew: boolean;
  requeueMode: RequeueMode;
  dayResetHour: number;
  ttsRate: number;

  syncProvider: SyncProvider;
  googleAccountEmail: string | null;
  syncFolderPath: string | null;
  autoSyncEnabled: boolean;
  autoSyncIntervalMinutes: number;
  lastSyncedRevision: number;
  lastSyncedAt: string | null;
  hasPendingChanges: boolean;

  settingsUpdatedAt: Partial<Record<SyncableSettingKey, string>>;
  updatedAt: string;
}

export interface UpdateSettingsRequestDTO {
  deviceName?: string;
  displayName?: string;
  defaultLang?: Language;
  studyGoalNote?: string | null;
  dailyNewLimitEn?: number;
  dailyNewLimitFr?: number;
  dailyReviewLimitEn?: number;
  dailyReviewLimitFr?: number;
  requireDueBeforeNew?: boolean;
  requeueMode?: RequeueMode;
  dayResetHour?: number;
  ttsRate?: number;
  syncProvider?: SyncProvider;
  googleAccountEmail?: string | null;
  syncFolderPath?: string | null;
  autoSyncEnabled?: boolean;
  autoSyncIntervalMinutes?: number;
}

export interface TodayLangProgressDTO {
  learnedNewToday: number;
  dailyNewLimit: number;
  remainingNew: number | null;
  reviewedToday: number;
  dailyReviewLimit: number;
}

export interface TodayProgressDTO {
  en: TodayLangProgressDTO;
  fr: TodayLangProgressDTO;
}

export interface SettingsResponseDTO {
  settings: AppSettingsDTO;
  todayProgress: TodayProgressDTO;
}

export interface SyncMeta {
  schemaVersion: number;
  profileId: string;
  revision: number;
  updatedAt: string;
  deviceId: string;
  deviceName: string;
  contentHash: string;
}

export interface SyncBackupSettings {
  displayName: string;
  defaultLang: Language;
  studyGoalNote: string | null;
  dailyNewLimitEn: number;
  dailyNewLimitFr: number;
  dailyReviewLimitEn: number;
  dailyReviewLimitFr: number;
  requireDueBeforeNew: boolean;
  requeueMode: RequeueMode;
  dayResetHour: number;
  ttsRate: number;
  settingsUpdatedAt: Partial<Record<SyncableSettingKey, string>>;
}

export interface SyncBackupVocabItem {
  lang: Language;
  itemType: 'WORD' | 'PHRASE';
  baseTarget: string;
  baseTargetNorm: string;
  baseVi: string;
  createdAt: string;
}

export interface SyncBackupPhrase {
  vocabLang?: Language;
  vocabBaseTargetNorm?: string | null;
  colorSlot: number;
  viHighlightText: string;
  viStartIdx: number;
  viEndIdx: number;
  targetPhraseText: string;
  targetWordIndices: number[];
}

export interface SyncBackupSentence {
  syncUid: string;
  externalId: string | null;
  lang: Language;
  sentenceRole: SentenceRole;
  hasAnswer: boolean;
  pairGroupId: string | null;
  pairOrder: 1 | 2;
  viText: string;
  targetText: string;
  tokens: SentenceToken[];
  targetDedupKey: string;
  viDedupKey: string;
  contentHash: string;
  searchNorm: string;
  note: string | null;
  phrases: SyncBackupPhrase[];
  status: StudyStatus;
  memoryLevel: number;
  repetitionCount: number;
  intervalDays: number;
  easeFactor: number;
  lapseCount: number;
  createdAt: string;
  lastReviewedAt: string | null;
  nextReviewAt: string;
  contentUpdatedAt: string | null;
  deletedAt: string | null;
}

export interface SyncBackupReviewLog {
  logUid: string;
  sentenceSyncUid: string;
  reviewedAt: string;
  grade: ReviewGrade;
  hintsUsedCount: number;
  wrongWords: string[];
  durationMs: number;
  deviceId: string | null;
}

export interface SyncBackupPayload {
  schemaVersion: number;
  exportedAt: string;
  profileId: string;
  deviceId: string;
  deviceName: string;
  settings: SyncBackupSettings;
  vocabItems: SyncBackupVocabItem[];
  sentences: SyncBackupSentence[];
  reviewLogs: SyncBackupReviewLog[];
}

export interface SyncMergeResultDTO {
  mode: 'merge' | 'replace';
  settingsFieldsUpdated: number;
  vocabInserted: number;
  sentencesInserted: number;
  sentencesUpdated: number;
  sentencesSoftDeleted: number;
  reviewLogsInserted: number;
  srsReplayedCount: number;
}

export interface SyncStatusDTO {
  configured: boolean;
  syncProvider?: SyncProvider;
  googleAccountEmail?: string | null;
  syncFolderPath: string | null;
  reachable: boolean;
  hasRemoteData: boolean;
  remoteMeta: SyncMeta | null;
  localLastSyncedRevision: number;
  localLastSyncedAt: string | null;
  hasPendingChanges: boolean;
  hasRemoteUpdate: boolean;
  error?: string;
}

export type SyncConflictChoice = 'keep_local' | 'use_remote';

export type SyncConflictKind =
  | 'edit_vs_edit'
  | 'edit_vs_delete'
  | 'delete_vs_edit'
  | 'first_sync_mismatch';

export interface SyncConflictCardSnapshot {
  viText: string;
  targetText: string;
  phrases: PhraseHighlight[];
  note: string | null;
  sentenceRole: SentenceRole;
  hasAnswer: boolean;
  deletedAt: string | null;
  contentUpdatedAt: string | null;
  status: StudyStatus;
  memoryLevel: number;
  repetitionCount: number;
}

export interface SyncConflictItemDTO {
  conflictKey: string;
  lang: Language;
  pairGroupId: string | null;
  pairOrder: 1 | 2;
  kind: SyncConflictKind;
  local: SyncConflictCardSnapshot;
  remote: SyncConflictCardSnapshot;
}

export interface SyncPreviewDTO {
  hasRemoteData: boolean;
  remoteMeta: SyncMeta | null;
  remoteRevision: number | null;
  localDeviceName: string;
  remoteDeviceName: string | null;
  incomingNewCount: number;
  outgoingNewCount: number;
  autoPullUpdateCount: number;
  autoPushUpdateCount: number;
  autoPullDeleteCount: number;
  autoPushDeleteCount: number;
  incomingReviewLogsCount: number;
  conflicts: SyncConflictItemDTO[];
}

export interface SyncResolveRequestDTO {
  expectedRevision: number | null;
  resolutions: Record<string, SyncConflictChoice>;
  pushAfterMerge?: boolean;
}

export interface SyncResolveResponseDTO {
  ok: boolean;
  pushed: boolean;
  remoteMeta: SyncMeta | null;
  mergeResult: SyncMergeResultDTO;
  settings: AppSettingsDTO;
  todayProgress: TodayProgressDTO;
}

export interface SyncPullResponseDTO {
  pulled: boolean;
  needsResolution?: boolean;
  preview?: SyncPreviewDTO | null;
  remoteMeta: SyncMeta | null;
  mergeResult: SyncMergeResultDTO | null;
  settings: AppSettingsDTO;
  todayProgress: TodayProgressDTO;
}

export interface SyncPushResponseDTO {
  pushed: boolean;
  pulledBeforePush: boolean;
  needsResolution?: boolean;
  preview?: SyncPreviewDTO | null;
  remoteMeta: SyncMeta | null;
  mergeResult: SyncMergeResultDTO | null;
  settings: AppSettingsDTO;
}
