import type {
  ImportCommitResultDTO,
  ImportPreviewResponseDTO,
  ImportResolutionChoice,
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
  SyncPreviewDTO,
  SyncPullResponseDTO,
  SyncPushResponseDTO,
  SyncResolveRequestDTO,
  SyncResolveResponseDTO,
  SyncStatusDTO,
  UpdateSettingsRequestDTO,
} from '../../shared/types';
import { formatLocalDateYYYYMMDD } from '../../shared/sql-port';
import {
  computeSyncContentHashWeb,
  GOOGLE_OAUTH_SCOPES,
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
  analyzeSyncDiff,
  buildBackupPayload,
  mergeBackupIntoDb,
  snapshotSyncedHashes,
  SYNC_SCHEMA_VERSION,
  validateBackupPayload,
} from '../../server/services/sync-merge';
import { createCapacitorDbPersistence } from './capacitor-persistence';
import { ClientSqliteEngine } from './sql-js-adapter';

const ANDROID_TOKEN_STORAGE_KEY = 'apphocngoaingu_android_google_token';

interface StoredAndroidToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  email: string | null;
  clientId?: string;
  clientSecret?: string;
}

interface AndroidOAuthBridgeGlobal {
  AndroidOAuthBridge?: {
    startOAuthFlow(
      clientId: string,
      clientSecret: string,
      codeVerifier: string,
      expectedState: string,
      callbackName: string
    ): number;
    isExchangingToken?(): boolean;
    getStoredTokenJson(): string;
    clearStoredToken(): void;
    consumePendingAuthResult(): string;
    refreshAccessToken(): string;
    openBrowser(url: string): void;
    cancel(): void;
  };
}

function getNativeOAuthBridge() {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as AndroidOAuthBridgeGlobal).AndroidOAuthBridge;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function refreshAndroidGoogleAccessToken(): Promise<string> {
  const bridge = getNativeOAuthBridge();
  if (bridge && typeof bridge.refreshAccessToken === 'function') {
    const rawRes = bridge.refreshAccessToken();
    const parsed = JSON.parse(rawRes) as {
      ok?: boolean;
      accessToken?: string;
      error?: string;
    };
    if (parsed.ok && parsed.accessToken) {
      return parsed.accessToken;
    }
    throw new Error(
      parsed.error ||
        'Chưa kết nối tài khoản Google trên Android. Hãy vào Cài đặt để đăng nhập Google.'
    );
  }

  const stored = getStoredAndroidGoogleToken();
  if (!stored) {
    throw new Error(
      'Chưa kết nối tài khoản Google trên Android. Hãy vào Cài đặt để đăng nhập Google.'
    );
  }
  if (
    stored.accessToken &&
    (!stored.expiresAt || stored.expiresAt > Date.now() + 60_000)
  ) {
    return stored.accessToken;
  }
  throw new Error(
    'Phiên đăng nhập Google đã hết hạn. Vui lòng kết nối lại Google trong Cài đặt.'
  );
}

export function getStoredAndroidGoogleToken(): StoredAndroidToken | null {
  try {
    const bridge = getNativeOAuthBridge();
    if (bridge && typeof bridge.getStoredTokenJson === 'function') {
      const nativeRaw = bridge.getStoredTokenJson();
      if (nativeRaw) {
        const parsed = JSON.parse(nativeRaw) as StoredAndroidToken;
        if (parsed?.accessToken || parsed?.refreshToken) {
          return parsed;
        }
      }
    }
    const raw = localStorage.getItem(ANDROID_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredAndroidToken;
    if (!parsed?.accessToken && !parsed?.refreshToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredAndroidGoogleToken(token: StoredAndroidToken | null): void {
  const bridge = getNativeOAuthBridge();
  if (!token) {
    localStorage.removeItem(ANDROID_TOKEN_STORAGE_KEY);
    try {
      bridge?.clearStoredToken();
    } catch {
      // ignore
    }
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
    getAccessToken: () => refreshAndroidGoogleAccessToken(),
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
    resolutions?: Record<number, ImportResolutionChoice>;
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
    const storedToken = getStoredAndroidGoogleToken();
    const hasToken = Boolean(storedToken?.accessToken || storedToken?.refreshToken);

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

  async previewSync(): Promise<SyncPreviewDTO> {
    const adapter = getDriveAdapter();
    const [remoteMeta, remoteData] = await Promise.all([
      adapter.readMeta(),
      adapter.readData(),
    ]);
    return getAndroidEngine().runQuery((db) =>
      analyzeSyncDiff(db, remoteData, remoteMeta)
    );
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
        needsResolution: false,
        preview: null,
        remoteMeta,
        mergeResult: null,
        settings,
        todayProgress,
      };
    }

    const preview = await getAndroidEngine().runQuery((db) =>
      analyzeSyncDiff(db, remoteData, remoteMeta)
    );
    if (preview.conflicts.length > 0) {
      const { settings, todayProgress } = await this.getSettings();
      return {
        pulled: false,
        needsResolution: true,
        preview,
        remoteMeta,
        mergeResult: null,
        settings,
        todayProgress,
      };
    }

    return getAndroidEngine().runMutation((db) => {
      const currentSettings = getSettings(db);
      const mergeResult = mergeBackupIntoDb(db, remoteData, {
        mode: 'merge',
        updateSyncedBaseline: true,
      });
      const nowIso = new Date().toISOString();
      if (remoteMeta) {
        const noLocalPending =
          !currentSettings.hasPendingChanges &&
          preview.outgoingNewCount === 0 &&
          preview.autoPushUpdateCount === 0 &&
          preview.autoPushDeleteCount === 0;
        if (noLocalPending) {
          snapshotSyncedHashes(db);
        }
        markSynced(
          db,
          Math.max(currentSettings.lastSyncedRevision, remoteMeta.revision),
          nowIso,
          noLocalPending
        );
      }
      const settings = getSettings(db);
      const todayProgress = getTodayProgress(db, settings);
      return {
        pulled: true,
        needsResolution: false,
        preview,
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
          const preview = await getAndroidEngine().runQuery((db) =>
            analyzeSyncDiff(db, remoteData, existingRemoteMeta)
          );
          if (preview.conflicts.length > 0) {
            return {
              pushed: false,
              pulledBeforePush: false,
              needsResolution: true,
              preview,
              remoteMeta: existingRemoteMeta,
              mergeResult: null,
              settings: currentSettings,
            };
          }
          mergeResult = await getAndroidEngine().runMutation((db) =>
            mergeBackupIntoDb(db, remoteData, {
              mode: 'merge',
              updateSyncedBaseline: true,
            })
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
      snapshotSyncedHashes(db);
      markSynced(db, nextRevision, nowIso, true);
      return getSettings(db);
    });

    return {
      pushed: true,
      pulledBeforePush,
      needsResolution: false,
      preview: null,
      remoteMeta: newMeta,
      mergeResult,
      settings: updatedSettings,
    };
  },

  async resolveAndSync(
    payload: SyncResolveRequestDTO
  ): Promise<SyncResolveResponseDTO> {
    const adapter = getDriveAdapter();
    const currentRemoteMeta = await adapter.readMeta();
    const currentRev = currentRemoteMeta?.revision ?? null;

    if (currentRev !== payload.expectedRevision) {
      throw new Error(
        'Dữ liệu trên Cloud vừa được thiết bị khác cập nhật mới hơn trong lúc bạn chọn. Vui lòng tải lại danh sách thay đổi trước khi xác nhận.'
      );
    }

    const remoteData = currentRemoteMeta ? await adapter.readData() : null;
    const now = new Date();
    const nowIso = now.toISOString();

    const mergeResult: SyncMergeResultDTO = remoteData
      ? await getAndroidEngine().runMutation((db) =>
          mergeBackupIntoDb(
            db,
            remoteData,
            {
              mode: 'merge',
              resolutions: payload.resolutions ?? {},
              updateSyncedBaseline: true,
            },
            now
          )
        )
      : {
          mode: 'merge',
          settingsFieldsUpdated: 0,
          vocabInserted: 0,
          sentencesInserted: 0,
          sentencesUpdated: 0,
          sentencesSoftDeleted: 0,
          reviewLogsInserted: 0,
          srsReplayedCount: 0,
        };

    const pushAfterMerge = payload.pushAfterMerge !== false;
    let finalMeta: SyncMeta | null = currentRemoteMeta;

    if (pushAfterMerge) {
      const latestSettings = await getAndroidEngine().runQuery((db) =>
        getSettings(db)
      );
      const baseRevision = Math.max(
        latestSettings.lastSyncedRevision,
        currentRemoteMeta?.revision ?? 0
      );
      const nextRevision = baseRevision + 1;
      const backupPayload = await getAndroidEngine().runQuery((db) =>
        buildBackupPayload(db, now)
      );
      const contentHash = await computeSyncContentHashWeb(backupPayload);
      const newMeta: SyncMeta = {
        schemaVersion: SYNC_SCHEMA_VERSION,
        profileId: latestSettings.profileId,
        revision: nextRevision,
        updatedAt: nowIso,
        deviceId: latestSettings.deviceId,
        deviceName: latestSettings.deviceName,
        contentHash,
      };
      await adapter.write(newMeta, backupPayload);
      await getAndroidEngine().runMutation((db) => {
        snapshotSyncedHashes(db);
        markSynced(db, nextRevision, nowIso, true);
      });
      finalMeta = newMeta;
    } else if (currentRemoteMeta) {
      await getAndroidEngine().runMutation((db) => {
        const cur = getSettings(db);
        markSynced(
          db,
          Math.max(cur.lastSyncedRevision, currentRemoteMeta.revision),
          nowIso,
          false
        );
      });
    }

    const { settings, todayProgress } = await this.getSettings();
    return {
      ok: true,
      pushed: pushAfterMerge,
      remoteMeta: finalMeta,
      mergeResult,
      settings,
      todayProgress,
    };
  },

  async connectGoogleAndroid(payload: {
    clientId: string;
    clientSecret?: string;
  }): Promise<{ connected: boolean; email: string | null } & SettingsResponseDTO> {
    const clientId = payload.clientId.trim();
    if (!clientId) {
      throw new Error('Vui lòng nhập Google OAuth Desktop Client ID.');
    }
    const clientSecret = payload.clientSecret?.trim() || '';
    const bridge = getNativeOAuthBridge();
    if (!bridge || typeof bridge.startOAuthFlow !== 'function') {
      throw new Error(
        'Bản APK này chưa có cầu nối đăng nhập Google mới nhất. Hãy cập nhật bản APK mới.'
      );
    }

    const verifierBytes = new Uint8Array(32);
    crypto.getRandomValues(verifierBytes);
    const verifier = base64UrlEncodeBytes(verifierBytes);

    const challengeHash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(verifier)
    );
    const challenge = base64UrlEncodeBytes(new Uint8Array(challengeHash));

    const stateBytes = new Uint8Array(16);
    crypto.getRandomValues(stateBytes);
    const state = base64UrlEncodeBytes(stateBytes);

    const callbackName = `__onAndroidOAuth_${Date.now()}`;
    const resultPromise = new Promise<{
      ok?: boolean;
      email?: string | null;
      token?: StoredAndroidToken;
      error?: string;
    }>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timer);
        delete (window as unknown as Record<string, unknown>)[callbackName];
        document.removeEventListener('visibilitychange', checkPendingOnReturn);
        window.removeEventListener('focus', checkPendingOnReturn);
      };

      const finishFromJson = (rawJson: string) => {
        if (settled || !rawJson) return;
        settled = true;
        cleanup();
        try {
          resolve(JSON.parse(rawJson));
        } catch {
          reject(new Error('Phản hồi OAuth từ Android không hợp lệ.'));
        }
      };

      const checkPendingOnReturn = () => {
        if (settled || document.visibilityState === 'hidden') return;
        try {
          const pending = bridge.consumePendingAuthResult();
          if (pending) {
            finishFromJson(pending);
            return;
          }
          // Nếu Java đang chạy nhịp 2 đổi token ở foreground -> cứ chờ callback trả về
          if (bridge.isExchangingToken?.()) {
            return;
          }
          // Fallback: nếu SharedPreferences đã có token mới lưu bởi Java
          const storedRaw = bridge.getStoredTokenJson();
          if (storedRaw) {
            const parsedToken = JSON.parse(storedRaw) as StoredAndroidToken;
            if (parsedToken?.accessToken) {
              settled = true;
              cleanup();
              resolve({
                ok: true,
                token: parsedToken,
                email: parsedToken.email ?? null,
              });
            }
          }
        } catch {
          // ignore
        }
      };

      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        bridge.cancel();
        reject(new Error('Hết thời gian chờ đăng nhập Google (2 phút).'));
      }, 125_000);

      (window as unknown as Record<string, unknown>)[callbackName] = (
        rawJson: string
      ) => {
        bridge.consumePendingAuthResult();
        finishFromJson(rawJson);
      };

      document.addEventListener('visibilitychange', checkPendingOnReturn);
      window.addEventListener('focus', checkPendingOnReturn);
    });

    const port = bridge.startOAuthFlow(
      clientId,
      clientSecret,
      verifier,
      state,
      callbackName
    );
    if (port <= 0) {
      delete (window as unknown as Record<string, unknown>)[callbackName];
      throw new Error('Không khởi tạo được cổng loopback OAuth trên Android.');
    }

    const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', GOOGLE_OAUTH_SCOPES);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);

    bridge.openBrowser(authUrl.toString());

    const oauthRes = await resultPromise;
    if (!oauthRes.ok) {
      throw new Error(oauthRes.error || 'Đăng nhập Google thất bại.');
    }

    const email = oauthRes.email ?? oauthRes.token?.email ?? null;
    if (oauthRes.token) {
      saveStoredAndroidGoogleToken(oauthRes.token);
    }

    const updated = await this.updateSettings({
      syncProvider: 'google_drive_appdata',
      googleAccountEmail: email,
    });

    return {
      connected: true,
      email,
      ...updated,
    };
  },

  async disconnectGoogleAndroid(): Promise<
    { connected: boolean } & SettingsResponseDTO
  > {
    saveStoredAndroidGoogleToken(null);
    const updated = await this.updateSettings({
      googleAccountEmail: null,
      syncProvider: 'none',
    });
    return {
      connected: false,
      ...updated,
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
