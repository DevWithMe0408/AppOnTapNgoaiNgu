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
  SyncPreviewDTO,
  SyncPullResponseDTO,
  SyncPushResponseDTO,
  SyncResolveRequestDTO,
  SyncResolveResponseDTO,
  SyncStatusDTO,
  UpdateSettingsRequestDTO,
} from '../../shared/types';
import { isNativeAndroid, isNativeMobilePlatform } from './platform';
import { toast } from './toast';

async function loadAndroidApi() {
  const mod = await import('./client-api');
  return mod.androidClientApi;
}

export class ApiRequestError extends Error {
  readonly hint?: string;
  readonly status?: number;
  readonly alreadyToasted: boolean;
  readonly isConnectionError: boolean;

  constructor(
    message: string,
    opts: {
      hint?: string;
      status?: number;
      alreadyToasted?: boolean;
      isConnectionError?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.hint = opts.hint;
    this.status = opts.status;
    this.alreadyToasted = opts.alreadyToasted ?? false;
    this.isConnectionError = opts.isConnectionError ?? false;
  }
}

function inferHelpfulHint(errorMsg: string): string | undefined {
  if (/ngoặc vuông|ngoặc '\]'|ngoặc '\['|Lệch số thứ tự cụm|\[\.\.\.\]/i.test(errorMsg)) {
    return 'Kiểm tra các cặp ngoặc [cụm] hoặc [1:cụm] [2:cụm] để đảm bảo đóng mở đủ và khớp số thứ tự giữa câu Tiếng Việt với câu Ngoại ngữ.';
  }
  if (/ngoặc kép|dư cột/i.test(errorMsg)) {
    return 'Trong file CSV, mọi câu có chứa dấu phẩy (,) bắt buộc bọc trong cặp dấu ngoặc kép "..." (và viết "" nếu trong câu có dấu nháy kép).';
  }
  if (/QA_PAIR|answer_vi_text|câu trả lời/i.test(errorMsg)) {
    return 'Dòng QA_PAIR cần điền đủ cả câu trả lời Tiếng Việt và Ngoại ngữ. Nếu chưa có câu trả lời, hãy chọn loại QUESTION_ONLY.';
  }
  if (/lang/i.test(errorMsg)) {
    return 'Cột lang chỉ chấp nhận giá trị "en" (Tiếng Anh) hoặc "fr" (Tiếng Pháp).';
  }
  return undefined;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  options?: { silentErrorToast?: boolean }
): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const canAutoRetry = method === 'GET' || method === 'HEAD';
  const fetchInit: RequestInit = {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  };

  let res: Response;
  try {
    res = await fetch(url, fetchInit);
  } catch {
    if (canAutoRetry) {
      // Thử lại 1 lần sau 350ms để tự vượt qua lỗi ngắt socket tạm thời khi Windows/Edge vừa tỉnh giấc
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      try {
        res = await fetch(url, fetchInit);
      } catch {
        res = undefined as unknown as Response;
      }
    } else {
      res = undefined as unknown as Response;
    }

    if (!res) {
      const msg = 'Không kết nối được tới Local Server (127.0.0.1:3847)';
      const hint =
        'Tiến trình Server ngầm có thể đã bị tắt. Hãy bấm "Thử lại", hoặc mở lại ứng dụng qua AppOnTapNgoaiNgu.exe / Start-App-Silent.vbs (cửa sổ này sẽ tự kết nối lại).';
      if (!options?.silentErrorToast) {
        toast.error(msg, { hint });
      }
      throw new ApiRequestError(msg, {
        hint,
        alreadyToasted: !options?.silentErrorToast,
        isConnectionError: true,
      });
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg =
      (data && typeof data.error === 'string' && data.error) ||
      `Lỗi máy chủ (HTTP ${res.status})`;
    const errHint =
      (data && typeof data.hint === 'string' && data.hint) ||
      inferHelpfulHint(errMsg);

    if (!options?.silentErrorToast) {
      toast.error('Thao tác gặp lỗi', {
        description: errMsg,
        hint: errHint,
      });
    }
    throw new ApiRequestError(errMsg, {
      hint: errHint,
      status: res.status,
      alreadyToasted: !options?.silentErrorToast,
    });
  }
  return data as T;
}

async function runAndroidCall<T>(
  fn: () => Promise<T>,
  options?: { silentErrorToast?: boolean }
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Thao tác gặp lỗi trên thiết bị.';
    if (!options?.silentErrorToast) {
      toast.error('Thao tác gặp lỗi', {
        description: errMsg,
      });
    }
    throw new ApiRequestError(errMsg, {
      alreadyToasted: !options?.silentErrorToast,
    });
  }
}

export const api = {
  async checkHealth(): Promise<boolean> {
    if (isNativeAndroid()) return true;
    try {
      const res = await fetch('/api/system/health', { cache: 'no-store' });
      return res.ok;
    } catch {
      return false;
    }
  },

  async getStats(): Promise<LanguageStatsDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).getStats();
    return requestJson<LanguageStatsDTO>('/api/stats');
  },

  async getStudyQueue(
    lang: Language,
    newLimit?: number
  ): Promise<{ cards: SentenceCardDTO[] }> {
    if (isNativeAndroid()) return (await loadAndroidApi()).getStudyQueue(lang, newLimit);
    const qs = new URLSearchParams({ lang });
    if (typeof newLimit === 'number' && Number.isFinite(newLimit)) {
      qs.set('newLimit', String(newLimit));
    }
    return requestJson<{ cards: SentenceCardDTO[] }>(
      `/api/study/queue?${qs.toString()}`
    );
  },

  async submitReview(
    payload: ReviewSubmitRequestDTO
  ): Promise<ReviewSubmitResponseDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).submitReview(payload);
    return requestJson<ReviewSubmitResponseDTO>('/api/study/review', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listSentences(params: {
    lang: Language;
    filter?: SentenceFilterMode;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: SentenceCardDTO[]; total: number }> {
    if (isNativeAndroid()) return (await loadAndroidApi()).listSentences(params);
    const qs = new URLSearchParams({
      lang: params.lang,
      filter: params.filter ?? 'all',
      q: params.q ?? '',
      limit: String(params.limit ?? 200),
      offset: String(params.offset ?? 0),
    });
    return requestJson<{ items: SentenceCardDTO[]; total: number }>(
      `/api/sentences?${qs.toString()}`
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
    if (isNativeAndroid()) return (await loadAndroidApi()).createSentence(payload);
    return requestJson<{ created: SentenceCardDTO[] }>('/api/sentences', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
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
    if (isNativeAndroid()) return (await loadAndroidApi()).updateSentence(id, payload);
    return requestJson<{ updated: SentenceCardDTO }>(`/api/sentences/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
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
    if (isNativeAndroid()) {
      return (await loadAndroidApi()).attachAnswer(questionId, payload);
    }
    return requestJson<{
      questionCard: SentenceCardDTO;
      answerCard: SentenceCardDTO;
    }>(`/api/sentences/${questionId}/answer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async deleteSentence(id: number, deletePair = false): Promise<{ ok: boolean }> {
    if (isNativeAndroid()) {
      return (await loadAndroidApi()).deleteSentence(id, deletePair);
    }
    return requestJson<{ ok: boolean }>(
      `/api/sentences/${id}?deletePair=${deletePair ? 'true' : 'false'}`,
      { method: 'DELETE' }
    );
  },

  async previewImport(payload: {
    langDefault: Language;
    source: 'raw' | 'master_file';
    rawContent?: string;
  }): Promise<ImportPreviewResponseDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).previewImport(payload);
    return requestJson<ImportPreviewResponseDTO>('/api/import/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async commitImport(payload: {
    rows?: ImportRowInputDTO[];
    rawContent?: string;
    langDefault?: Language;
    resolutions?: Record<number, ImportResolutionChoice>;
  }): Promise<ImportCommitResultDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).commitImport(payload);
    return requestJson<ImportCommitResultDTO>('/api/import/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async syncMasterFile(): Promise<
    ImportCommitResultDTO & { totalRows: number; filePath: string }
  > {
    if (isNativeAndroid()) return (await loadAndroidApi()).syncMasterFile();
    return requestJson<
      ImportCommitResultDTO & { totalRows: number; filePath: string }
    >('/api/import/sync-master', {
      method: 'POST',
    });
  },

  async getSettings(options?: { silentErrorToast?: boolean }): Promise<SettingsResponseDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).getSettings();
    return requestJson<SettingsResponseDTO>('/api/settings', undefined, options);
  },

  async updateSettings(patch: UpdateSettingsRequestDTO): Promise<SettingsResponseDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).updateSettings(patch);
    return requestJson<SettingsResponseDTO>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  async exportBackup(): Promise<{ filename: string; blob: Blob }> {
    if (isNativeAndroid()) return (await loadAndroidApi()).exportBackup();
    const res = await fetch('/api/sync/export');
    if (!res.ok) {
      throw new ApiRequestError(`Không thể xuất file backup (HTTP ${res.status})`);
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] ?? 'backup-apphocngoaingu.json';
    const blob = await res.blob();
    return { filename, blob };
  },

  async downloadCloudBackup(): Promise<{ filename: string; blob: Blob }> {
    if (isNativeAndroid()) return (await loadAndroidApi()).downloadCloudBackup();
    const res = await fetch('/api/sync/cloud-export');
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiRequestError(
        (data && typeof data.error === 'string' && data.error) ||
          `Không thể tải bản sao từ Cloud (HTTP ${res.status})`
      );
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] ?? 'cloud-backup-apphocngoaingu.json';
    const blob = await res.blob();
    return { filename, blob };
  },

  async importBackup(
    data: SyncBackupPayload,
    mode: 'merge' | 'replace'
  ): Promise<
    { ok: boolean; mergeResult: SyncMergeResultDTO } & SettingsResponseDTO
  > {
    if (isNativeAndroid()) return (await loadAndroidApi()).importBackup(data, mode);
    return requestJson<
      { ok: boolean; mergeResult: SyncMergeResultDTO } & SettingsResponseDTO
    >('/api/sync/import', {
      method: 'POST',
      body: JSON.stringify({ mode, data }),
    });
  },

  async getSyncStatus(options?: { silentErrorToast?: boolean }): Promise<SyncStatusDTO> {
    if (isNativeAndroid()) return (await loadAndroidApi()).getSyncStatus();
    return requestJson<SyncStatusDTO>('/api/sync/status', undefined, options);
  },

  async previewSync(options?: { silentErrorToast?: boolean }): Promise<SyncPreviewDTO> {
    if (isNativeAndroid()) {
      return runAndroidCall(async () => (await loadAndroidApi()).previewSync(), options);
    }
    return requestJson<SyncPreviewDTO>('/api/sync/preview', { method: 'POST' }, options);
  },

  async pullSync(options?: { silentErrorToast?: boolean }): Promise<SyncPullResponseDTO> {
    if (isNativeAndroid()) {
      return runAndroidCall(async () => (await loadAndroidApi()).pullSync(), options);
    }
    return requestJson<SyncPullResponseDTO>(
      '/api/sync/pull',
      { method: 'POST' },
      options
    );
  },

  async pushSync(options?: { silentErrorToast?: boolean }): Promise<SyncPushResponseDTO> {
    if (isNativeAndroid()) {
      return runAndroidCall(async () => (await loadAndroidApi()).pushSync(), options);
    }
    return requestJson<SyncPushResponseDTO>(
      '/api/sync/push',
      { method: 'POST' },
      options
    );
  },

  async resolveAndSync(
    payload: SyncResolveRequestDTO,
    options?: { silentErrorToast?: boolean }
  ): Promise<SyncResolveResponseDTO> {
    if (isNativeAndroid()) {
      return runAndroidCall(
        async () => (await loadAndroidApi()).resolveAndSync(payload),
        options
      );
    }
    return requestJson<SyncResolveResponseDTO>(
      '/api/sync/resolve-and-sync',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      options
    );
  },

  getGoogleAuthStatus(): Promise<{
    connected: boolean;
    email: string | null;
    tokenStoredOutsideOneDrive?: boolean;
    tokenPath?: string;
  }> {
    if (isNativeAndroid()) {
      return import('./client-api').then(async (mod) => {
        const stored = mod.getStoredAndroidGoogleToken();
        const connected = Boolean(stored?.accessToken || stored?.refreshToken);
        const res = await mod.androidClientApi.getSettings();
        const email = stored?.email ?? res.settings.googleAccountEmail;
        if (
          connected &&
          (res.settings.syncProvider !== 'google_drive_appdata' ||
            (email && res.settings.googleAccountEmail !== email))
        ) {
          await mod.androidClientApi
            .updateSettings({
              syncProvider: 'google_drive_appdata',
              googleAccountEmail: email,
            })
            .catch(() => undefined);
        }
        return {
          connected,
          email,
        };
      });
    }
    return requestJson('/api/sync/google/status');
  },

  async connectGoogleDesktop(payload: {
    clientId: string;
    clientSecret?: string;
  }): Promise<{ connected: boolean; email: string | null } & SettingsResponseDTO> {
    if (isNativeAndroid()) {
      return (await loadAndroidApi()).connectGoogleAndroid(payload);
    }
    return requestJson('/api/sync/google/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async disconnectGoogle(): Promise<{ connected: boolean } & SettingsResponseDTO> {
    if (isNativeAndroid()) {
      return (await loadAndroidApi()).disconnectGoogleAndroid();
    }
    return requestJson('/api/sync/google/disconnect', { method: 'POST' });
  },
};

const DESKTOP_CLIENT_ID_KEY = 'apphoc_desktop_client_id';
let fallbackDesktopClientId: string | null = null;

function getOrCreateDesktopClientId(): string {
  try {
    const existing = window.sessionStorage.getItem(DESKTOP_CLIENT_ID_KEY);
    if (existing) return existing;
    const generated = `win_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    window.sessionStorage.setItem(DESKTOP_CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    if (!fallbackDesktopClientId) {
      fallbackDesktopClientId = `win_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }
    return fallbackDesktopClientId;
  }
}

export async function pingDesktopServer(): Promise<boolean> {
  if (isNativeMobilePlatform()) {
    return true;
  }
  const clientId = getOrCreateDesktopClientId();
  try {
    const res = await fetch('/api/system/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, event: 'ping' }),
      keepalive: true,
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Duy trì tín hiệu Heartbeat với Backend khi mở qua Microsoft Edge Desktop App Mode.
 * Không chạy khi ở môi trường Native Mobile (Android APK).
 */
export function startDesktopHeartbeat(): () => void {
  if (isNativeMobilePlatform()) {
    return () => {};
  }
  const clientId = getOrCreateDesktopClientId();

  const sendPing = () => {
    void pingDesktopServer();
  };

  sendPing();
  const intervalId = window.setInterval(sendPing, 10000);

  const handleVisibilityOrFocus = () => {
    if (document.visibilityState === 'visible') {
      sendPing();
    }
  };

  const handleResumeOrOnline = () => {
    sendPing();
  };

  const handlePageHide = (event: PageTransitionEvent) => {
    // Không gửi tín hiệu đóng cửa sổ nếu trình duyệt chỉ đưa trang vào BFCache/ngủ tạm
    if (event.persisted) return;
    try {
      navigator.sendBeacon(
        '/api/system/heartbeat',
        JSON.stringify({ clientId, event: 'closing' })
      );
    } catch {
      // ignore
    }
  };

  window.addEventListener('focus', handleVisibilityOrFocus);
  window.addEventListener('pageshow', handleResumeOrOnline);
  window.addEventListener('online', handleResumeOrOnline);
  document.addEventListener('visibilitychange', handleVisibilityOrFocus);
  document.addEventListener('resume', handleResumeOrOnline);
  window.addEventListener('pagehide', handlePageHide);

  return () => {
    window.clearInterval(intervalId);
    window.removeEventListener('focus', handleVisibilityOrFocus);
    window.removeEventListener('pageshow', handleResumeOrOnline);
    window.removeEventListener('online', handleResumeOrOnline);
    document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    document.removeEventListener('resume', handleResumeOrOnline);
    window.removeEventListener('pagehide', handlePageHide);
  };
}
