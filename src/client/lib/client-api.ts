import type {
  ImportCommitResultDTO,
  ImportPreviewResponseDTO,
  ImportRowInputDTO,
  Language,
  LanguageStatsDTO,
  ReviewSubmitRequestDTO,
  ReviewSubmitResponseDTO,
  SentenceCardDTO,
  SentenceFilterMode,
  SettingsResponseDTO,
  SyncBackupPayload,
  SyncMergeResultDTO,
  SyncMeta,
  SyncPullResponseDTO,
  SyncPushResponseDTO,
  SyncStatusDTO,
  UpdateSettingsRequestDTO,
} from '../../shared/types';
import { formatLocalDateYYYYMMDD } from '../../shared/sql-port';
import {
  computeSyncContentHashWeb,
  GoogleDriveAppDataAdapter,
} from '../../shared/gdrive-appdata';
import {
  attachAnswerToQuestion,
  createSentences,
  deleteSentence,
  getLanguageStats,
  getStudyQueue,
  listSentences,
  recordReview,
  updateSentenceContent,
} from '../../server/repositories/sentence.repo';
import {
  getSettings,
  getTodayProgress,
  markPendingChanges,
  markSynced,
  updateSettings,
} from '../../server/repositories/settings.repo';
import {
  buildBackupPayload,
  mergeBackupIntoDb,
  SYNC_SCHEMA_VERSION,
  validateBackupPayload,
} from '../../server/services/sync-merge';
import { createCapacitorDbPersistence } from './capacitor-persistence';
import { ClientSqliteEngine } from './sql-js-adapter';

const ANDROID_TOKEN_STORAGE_KEY = 'apphocngoaingu_android_google_token';

interface StoredAndroidToken {
  accessToken: string;
  email: string | null;
  expiresAt?: number;
}

export function getStoredAndroidGoogleToken(): StoredAndroidToken | null {
  try {
    const raw = localStorage.getItem(ANDROID_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredAndroidToken;
    if (!parsed?.accessToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredAndroidGoogleToken(token: StoredAndroidToken | null): void {
  if (!token) {
    localStorage.removeItem(ANDROID_TOKEN_STORAGE_KEY);
  } else {
    localStorage.setItem(ANDROID_TOKEN_STORAGE_KEY, JSON.stringify(token));
  }
}

let engineInstance: ClientSqliteEngine | null = null;

export function getAndroidEngine(): ClientSqliteEngine {
  if (!engineInstance) {
    engineInstance = new ClientSqliteEngine(
      createCapacitorDbPersistence(),
      'Galaxy-A56'
    );
  }
  return engineInstance;
}

function getDriveAdapter(): GoogleDriveAppDataAdapter {
  return new GoogleDriveAppDataAdapter({
    getAccessToken: async () => {
      const stored = getStoredAndroidGoogleToken();
      if (!stored?.accessToken) {
        throw new Error(
          'Chưa kết nối tài khoản Google trên Android. Hãy vào Cài đặt để đăng nhập Google.'
        );
      }
      return stored.accessToken;
    },
  });
}

/**
 * Triển khai toàn bộ API chạy 100% Offline trên Android APK thông qua `ClientSqliteEngine` (`sql.js`).
 */
export const androidClientApi = {
  async getStats(): Promise<LanguageStatsDTO> {
    return getAndroidEngine().runQuery((db) => getLanguageStats(db));
  },

  async getStudyQueue(
    lang: Language,
    newLimit?: number
  ): Promise<{ cards: SentenceCardDTO[] }> {
    const cards = await getAndroidEngine().runQuery((db) =>
      getStudyQueue(db, lang, newLimit)
    );
    return { cards };
  },

  async submitReview(
    payload: ReviewSubmitRequestDTO
  ): Promise<ReviewSubmitResponseDTO> {
    return getAndroidEngine().runMutation((db) => recordReview(db, payload));
  },

  async listSentences(params: {
    lang: Language;
    filter?: SentenceFilterMode;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: SentenceCardDTO[]; total: number }> {
    return getAndroidEngine().runQuery((db) =>
      listSentences(db, {
        lang: params.lang,
        filter: params.filter,
        search: params.q,
        limit: params.limit,
        offset: params.offset,
      })
    );
  },

  async createSentence(payload: {
    lang: Language;
    mode: 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR';
    externalId?: string | null;
    viText: string;
    targetText: string;
    phrasesText?: string | null;
    answerViText?: string | null;
    answerTargetText?: string | null;
    answerPhrasesText?: string | null;
    note?: string | null;
  }): Promise<{ created: SentenceCardDTO[] }> {
    const created = await getAndroidEngine().runMutation((db) =>
      createSentences(db, payload)
    );
    return { created };
  },

  async updateSentence(
    id: number,
    payload: {
      viText: string;
      targetText: string;
      phrasesText?: string | null;
      note?: string | null;
    }
  ): Promise<{ updated: SentenceCardDTO }> {
    const updated = await getAndroidEngine().runMutation((db) =>
      updateSentenceContent(db, id, payload)
    );
    return { updated };
  },

  async attachAnswer(
    questionId: number,
    payload: {
      answerViText: string;
      answerTargetText: string;
      answerPhrasesText?: string | null;
      note?: string | null;
    }
  ): Promise<{ questionCard: SentenceCardDTO; answerCard: SentenceCardDTO }> {
    return getAndroidEngine().runMutation((db) =>
      attachAnswerToQuestion(db, questionId, payload)
    );
  },

  async deleteSentence(id: number, deletePair = false): Promise<{ ok: boolean }> {
    const ok = await getAndroidEngine().runMutation((db) =>
      deleteSentence(db, id, deletePair)
    );
    return { ok };
  },

  async previewImport(_payload: {
    langDefault: Language;
    source: 'raw' | 'master_file';
    rawContent?: string;
  }): Promise<ImportPreviewResponseDTO> {
    throw new Error(
      'Trên Android, hãy dùng Đồng bộ Google Drive AppData hoặc Nhập file Backup .json.'
    );
  },

  async commitImport(_payload: {
    rows?: ImportRowInputDTO[];
    rawContent?: string;
    langDefault?: Language;
  }): Promise<ImportCommitResultDTO> {
    throw new Error(
      'Trên Android, hãy dùng Đồng bộ Google Drive AppData hoặc Nhập file Backup .json.'
    );
  },

  async syncMasterFile(): Promise<
    ImportCommitResultDTO & { totalRows: number; filePath: string }
  > {
    throw new Error(
      'File imports/master-data.csv chỉ dùng trên Windows Desktop. Trên điện thoại hãy dùng Đồng bộ Google Drive.'
    );
  },

  async getSettings(): Promise<SettingsResponseDTO> {
    return getAndroidEngine().runQuery((db) => {
      const settings = getSettings(db);
      const todayProgress = getTodayProgress(db, settings);
      return { settings, todayProgress };
    });
  },

  async updateSettings(
    patch: UpdateSettingsRequestDTO
  ): Promise<SettingsResponseDTO> {
    return getAndroidEngine().runMutation((db) => {
      const settings = updateSettings(db, patch);
      const todayProgress = getTodayProgress(db, settings);
      return { settings, todayProgress };
    });
  },

  async exportBackup(): Promise<{ filename: string; blob: Blob }> {
    const now = new Date();
    const payload = await getAndroidEngine().runQuery((db) =>
      buildBackupPayload(db, now)
    );
    const filename = `backup-apphocngoaingu-${formatLocalDateYYYYMMDD(now)}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    return { filename, blob };
  },

  async importBackup(
    data: SyncBackupPayload,
    mode: 'merge' | 'replace'
  ): Promise<
    { ok: boolean; mergeResult: SyncMergeResultDTO } & SettingsResponseDTO
  > {
    const validated = validateBackupPayload(data);
    return getAndroidEngine().runMutation((db) => {
      const mergeResult = mergeBackupIntoDb(db, validated, { mode });
      markPendingChanges(db);
      const settings = getSettings(db);
      const todayProgress = getTodayProgress(db, settings);
      return { ok: true, mergeResult, settings, todayProgress };
    });
  },

  async getSyncStatus(): Promise<SyncStatusDTO> {
    const { settings } = await this.getSettings();
    const hasToken = Boolean(getStoredAndroidGoogleToken()?.accessToken);

    if (settings.syncProvider !== 'google_drive_appdata' || !hasToken) {
      return {
        configured: false,
        syncProvider: settings.syncProvider,
        googleAccountEmail: settings.googleAccountEmail,
        syncFolderPath: settings.syncFolderPath,
        reachable: false,
        hasRemoteData: false,
        remoteMeta: null,
        localLastSyncedRevision: settings.lastSyncedRevision,
        localLastSyncedAt: settings.lastSyncedAt,
        hasPendingChanges: settings.hasPendingChanges,
        hasRemoteUpdate: false,
      };
    }

    try {
      const adapter = getDriveAdapter();
      const remoteMeta = await adapter.readMeta();
      return {
        configured: true,
        syncProvider: settings.syncProvider,
        googleAccountEmail: settings.googleAccountEmail,
        syncFolderPath: null,
        reachable: true,
        hasRemoteData: Boolean(remoteMeta),
        remoteMeta,
        localLastSyncedRevision: settings.lastSyncedRevision,
        localLastSyncedAt: settings.lastSyncedAt,
        hasPendingChanges: settings.hasPendingChanges,
        hasRemoteUpdate: Boolean(
          remoteMeta && remoteMeta.revision > settings.lastSyncedRevision
        ),
      };
    } catch (err) {
      return {
        configured: true,
        syncProvider: settings.syncProvider,
        googleAccountEmail: settings.googleAccountEmail,
        syncFolderPath: null,
        reachable: false,
        hasRemoteData: false,
        remoteMeta: null,
        localLastSyncedRevision: settings.lastSyncedRevision,
        localLastSyncedAt: settings.lastSyncedAt,
        hasPendingChanges: settings.hasPendingChanges,
        hasRemoteUpdate: false,
        error:
          err instanceof Error
            ? err.message
            : 'Không kết nối được Google Drive.',
      };
    }
  },

  async pullSync(): Promise<SyncPullResponseDTO> {
    const adapter = getDriveAdapter();
    const [remoteMeta, remoteData] = await Promise.all([
      adapter.readMeta(),
      adapter.readData(),
    ]);

    if (!remoteData) {
      const { settings, todayProgress } = await this.getSettings();
      return {
        pulled: false,
        remoteMeta,
        mergeResult: null,
        settings,
        todayProgress,
      };
    }

    return getAndroidEngine().runMutation((db) => {
      const currentSettings = getSettings(db);
      const mergeResult = mergeBackupIntoDb(db, remoteData, { mode: 'merge' });
      const nowIso = new Date().toISOString();
      if (remoteMeta) {
        markSynced(
          db,
          Math.max(currentSettings.lastSyncedRevision, remoteMeta.revision),
          nowIso,
          !currentSettings.hasPendingChanges
        );
      }
      const settings = getSettings(db);
      const todayProgress = getTodayProgress(db, settings);
      return {
        pulled: true,
        remoteMeta,
        mergeResult,
        settings,
        todayProgress,
      };
    });
  },

  async pushSync(): Promise<SyncPushResponseDTO> {
    const adapter = getDriveAdapter();
    const existingRemoteMeta = await adapter.readMeta();
    const currentSettings = await getAndroidEngine().runQuery((db) =>
      getSettings(db)
    );

    let pulledBeforePush = false;
    let mergeResult: SyncMergeResultDTO | null = null;
    let baseRevision = currentSettings.lastSyncedRevision;

    if (existingRemoteMeta) {
      baseRevision = Math.max(baseRevision, existingRemoteMeta.revision);
      if (existingRemoteMeta.revision > currentSettings.lastSyncedRevision) {
        const remoteData = await adapter.readData();
        if (remoteData) {
          mergeResult = await getAndroidEngine().runMutation((db) =>
            mergeBackupIntoDb(db, remoteData, { mode: 'merge' })
          );
          pulledBeforePush = true;
        }
      }
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const payload = await getAndroidEngine().runQuery((db) =>
      buildBackupPayload(db, now)
    );
    const contentHash = await computeSyncContentHashWeb(payload);
    const nextRevision = baseRevision + 1;
    const latestSettings = await getAndroidEngine().runQuery((db) =>
      getSettings(db)
    );

    const newMeta: SyncMeta = {
      schemaVersion: SYNC_SCHEMA_VERSION,
      profileId: latestSettings.profileId,
      revision: nextRevision,
      updatedAt: nowIso,
      deviceId: latestSettings.deviceId,
      deviceName: latestSettings.deviceName,
      contentHash,
    };

    await adapter.write(newMeta, payload);
    const updatedSettings = await getAndroidEngine().runMutation((db) => {
      markSynced(db, nextRevision, nowIso, true);
      return getSettings(db);
    });

    return {
      pushed: true,
      pulledBeforePush,
      remoteMeta: newMeta,
      mergeResult,
      settings: updatedSettings,
    };
  },

  async downloadCloudBackup(): Promise<{ filename: string; blob: Blob }> {
    const adapter = getDriveAdapter();
    const data = await adapter.readData();
    if (!data) {
      throw new Error('Chưa có bản sao dữ liệu nào trên Google Drive.');
    }
    const filename = `cloud-backup-apphocngoaingu-${formatLocalDateYYYYMMDD(new Date())}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    return { filename, blob };
  },
};
