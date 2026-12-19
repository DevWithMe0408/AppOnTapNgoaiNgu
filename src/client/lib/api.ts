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
  SyncPullResponseDTO,
  SyncPushResponseDTO,
  SyncStatusDTO,
  UpdateSettingsRequestDTO,
} from '../../shared/types';
import { toast } from './toast';

export class ApiRequestError extends Error {
  readonly hint?: string;
  readonly status?: number;
  readonly alreadyToasted: boolean;

  constructor(
    message: string,
    opts: { hint?: string; status?: number; alreadyToasted?: boolean } = {}
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.hint = opts.hint;
    this.status = opts.status;
    this.alreadyToasted = opts.alreadyToasted ?? false;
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
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    const msg = 'Không kết nối được tới Local Server (127.0.0.1:3847)';
    const hint =
      'Tiến trình Server ngầm có thể đã tắt. Hãy đóng cửa sổ này và mở lại ứng dụng qua Start-App-Silent.vbs (hoặc Start-App.bat).';
    if (!options?.silentErrorToast) {
      toast.error(msg, { hint });
    }
    throw new ApiRequestError(msg, {
      hint,
      alreadyToasted: !options?.silentErrorToast,
    });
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

export const api = {
  getStats(): Promise<LanguageStatsDTO> {
    return requestJson<LanguageStatsDTO>('/api/stats');
  },

  getStudyQueue(
    lang: Language,
    newLimit?: number
  ): Promise<{ cards: SentenceCardDTO[] }> {
    const qs = new URLSearchParams({ lang });
    if (typeof newLimit === 'number' && Number.isFinite(newLimit)) {
      qs.set('newLimit', String(newLimit));
    }
    return requestJson<{ cards: SentenceCardDTO[] }>(
      `/api/study/queue?${qs.toString()}`
    );
  },

  submitReview(
    payload: ReviewSubmitRequestDTO
  ): Promise<ReviewSubmitResponseDTO> {
    return requestJson<ReviewSubmitResponseDTO>('/api/study/review', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listSentences(params: {
    lang: Language;
    filter?: SentenceFilterMode;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: SentenceCardDTO[]; total: number }> {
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

  createSentence(payload: {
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
    return requestJson<{ created: SentenceCardDTO[] }>('/api/sentences', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateSentence(
    id: number,
    payload: {
      viText: string;
      targetText: string;
      phrasesText?: string | null;
      note?: string | null;
    }
  ): Promise<{ updated: SentenceCardDTO }> {
    return requestJson<{ updated: SentenceCardDTO }>(`/api/sentences/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  attachAnswer(
    questionId: number,
    payload: {
      answerViText: string;
      answerTargetText: string;
      answerPhrasesText?: string | null;
      note?: string | null;
    }
  ): Promise<{ questionCard: SentenceCardDTO; answerCard: SentenceCardDTO }> {
    return requestJson<{
      questionCard: SentenceCardDTO;
      answerCard: SentenceCardDTO;
    }>(`/api/sentences/${questionId}/answer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteSentence(id: number, deletePair = false): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/sentences/${id}?deletePair=${deletePair ? 'true' : 'false'}`,
      { method: 'DELETE' }
    );
  },

  previewImport(payload: {
    langDefault: Language;
    source: 'raw' | 'master_file';
    rawContent?: string;
  }): Promise<ImportPreviewResponseDTO> {
    return requestJson<ImportPreviewResponseDTO>('/api/import/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  commitImport(payload: {
    rows?: ImportRowInputDTO[];
    rawContent?: string;
    langDefault?: Language;
  }): Promise<ImportCommitResultDTO> {
    return requestJson<ImportCommitResultDTO>('/api/import/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  syncMasterFile(): Promise<
    ImportCommitResultDTO & { totalRows: number; filePath: string }
  > {
    return requestJson<
      ImportCommitResultDTO & { totalRows: number; filePath: string }
    >('/api/import/sync-master', {
      method: 'POST',
    });
  },

  getSettings(options?: { silentErrorToast?: boolean }): Promise<SettingsResponseDTO> {
    return requestJson<SettingsResponseDTO>('/api/settings', undefined, options);
  },

  updateSettings(patch: UpdateSettingsRequestDTO): Promise<SettingsResponseDTO> {
    return requestJson<SettingsResponseDTO>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  async exportBackup(): Promise<{ filename: string; blob: Blob }> {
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

  importBackup(
    data: SyncBackupPayload,
    mode: 'merge' | 'replace'
  ): Promise<
    { ok: boolean; mergeResult: SyncMergeResultDTO } & SettingsResponseDTO
  > {
    return requestJson<
      { ok: boolean; mergeResult: SyncMergeResultDTO } & SettingsResponseDTO
    >('/api/sync/import', {
      method: 'POST',
      body: JSON.stringify({ mode, data }),
    });
  },

  getSyncStatus(options?: { silentErrorToast?: boolean }): Promise<SyncStatusDTO> {
    return requestJson<SyncStatusDTO>('/api/sync/status', undefined, options);
  },

  pullSync(options?: { silentErrorToast?: boolean }): Promise<SyncPullResponseDTO> {
    return requestJson<SyncPullResponseDTO>(
      '/api/sync/pull',
      { method: 'POST' },
      options
    );
  },

  pushSync(options?: { silentErrorToast?: boolean }): Promise<SyncPushResponseDTO> {
    return requestJson<SyncPushResponseDTO>(
      '/api/sync/push',
      { method: 'POST' },
      options
    );
  },
};

/**
 * Duy trì tín hiệu Heartbeat với Backend khi mở qua Microsoft Edge Desktop App Mode.
 * Khi người dùng tắt cửa sổ ứng dụng, gửi `sendBeacon('closing')` để Node đóng `learning.db` ngay lập tức cho OneDrive.
 */
export function startDesktopHeartbeat(): () => void {
  const clientId = `win_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const sendPing = () => {
    fetch('/api/system/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, event: 'ping' }),
      keepalive: true,
    }).catch(() => {
      // ignore offline/dev reload transient errors
    });
  };

  sendPing();
  const intervalId = window.setInterval(sendPing, 10000);

  const handleVisibilityOrFocus = () => {
    if (document.visibilityState === 'visible') {
      sendPing();
    }
  };

  const handlePageHide = () => {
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
  document.addEventListener('visibilitychange', handleVisibilityOrFocus);
  window.addEventListener('pagehide', handlePageHide);

  return () => {
    window.clearInterval(intervalId);
    window.removeEventListener('focus', handleVisibilityOrFocus);
    document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    window.removeEventListener('pagehide', handlePageHide);
  };
}
