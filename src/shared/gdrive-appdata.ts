import type { SyncBackupPayload, SyncMeta } from './types';

export const DRIVE_META_FILENAME = 'sync-meta.json';
export const DRIVE_DATA_GZ_FILENAME = 'sync-data.json.gz';
export const DRIVE_DATA_JSON_FILENAME = 'sync-data.json';

export const GOOGLE_DRIVE_APPDATA_SCOPE =
  'https://www.googleapis.com/auth/drive.appdata';
export const GOOGLE_OAUTH_SCOPES = `${GOOGLE_DRIVE_APPDATA_SCOPE} email profile openid`;

export interface DriveFileItem {
  id: string;
  name: string;
  modifiedTime?: string;
}

export interface GzipCodec {
  compress(text: string): Promise<Uint8Array>;
  decompress(bytes: Uint8Array): Promise<string>;
}

/**
 * Gzip codec mặc định dùng Web Streams API (`CompressionStream` / `DecompressionStream`),
 * hoạt động sẵn trên cả Node.js 22+ và Android WebView (One UI 7 / Chrome).
 */
export const webGzipCodec: GzipCodec = {
  async compress(text: string): Promise<Uint8Array> {
    const encoder = new TextEncoder();
    const input = encoder.encode(text);
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    await writer.write(input);
    await writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  },

  async decompress(bytes: Uint8Array): Promise<string> {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    await writer.write(copy);
    await writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new TextDecoder('utf-8').decode(buf);
  },
};

function isGzipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export interface GoogleDriveAppDataAdapterOptions {
  getAccessToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  gzip?: GzipCodec;
  apiBaseUrl?: string;
}

/**
 * Adapter đồng bộ dùng chung cho Windows Desktop & Android Galaxy A56
 * thông qua vùng dữ liệu ẩn riêng của ứng dụng trên Google Drive (`spaces=appDataFolder`).
 *
 * Bảo đảm:
 * - Chống trùng tên file: luôn chọn file có `revision` cao nhất và tự gọi `DELETE` dọn `fileId` thừa.
 * - Cập nhật nguyên tử qua `PATCH /upload/drive/v3/files/{fileId}?uploadType=media`.
 * - Nén Gzip (`sync-data.json.gz`), tương thích đọc ngược file `.json` không nén.
 * - Luôn ghi file dữ liệu chính (`sync-data.json.gz`) thành công 100% trước khi ghi `sync-meta.json`.
 */
export class GoogleDriveAppDataAdapter {
  private readonly getAccessToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly gzip: GzipCodec;
  private readonly apiBaseUrl: string;

  constructor(options: GoogleDriveAppDataAdapterOptions) {
    this.getAccessToken = options.getAccessToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.gzip = options.gzip ?? webGzipCodec;
    this.apiBaseUrl = (
      options.apiBaseUrl ?? 'https://www.googleapis.com'
    ).replace(/\/$/, '');
  }

  private async authHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
    const token = await this.getAccessToken();
    if (!token) {
      throw new Error('Chưa đăng nhập Google Drive (thiếu access token).');
    }
    return {
      Authorization: `Bearer ${token}`,
      ...(extra ?? {}),
    };
  }

  private async listFilesByName(name: string): Promise<DriveFileItem[]> {
    const q = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and trashed = false`);
    const url = `${this.apiBaseUrl}/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)&pageSize=20`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: await this.authHeaders(),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `Google Drive API lỗi khi tìm file ${name} (HTTP ${res.status}): ${body.slice(0, 200)}`
      );
    }
    const json = (await res.json()) as { files?: DriveFileItem[] };
    return Array.isArray(json.files) ? json.files : [];
  }

  private async downloadFileBytes(fileId: string): Promise<Uint8Array> {
    const url = `${this.apiBaseUrl}/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: await this.authHeaders(),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `Google Drive API lỗi khi tải file ${fileId} (HTTP ${res.status}): ${body.slice(0, 200)}`
      );
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  private async deleteFile(fileId: string): Promise<void> {
    const url = `${this.apiBaseUrl}/drive/v3/files/${encodeURIComponent(fileId)}`;
    await this.fetchImpl(url, {
      method: 'DELETE',
      headers: await this.authHeaders(),
    }).catch(() => undefined);
  }

  private async uploadMultipartCreate(
    fileName: string,
    mimeType: string,
    content: Uint8Array
  ): Promise<string> {
    const boundary = `apphoc_${Date.now().toString(36)}`;
    const metadataJson = JSON.stringify({
      name: fileName,
      parents: ['appDataFolder'],
      mimeType,
    });
    const encoder = new TextEncoder();
    const head = encoder.encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
    );
    const tail = encoder.encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(head.length + content.length + tail.length);
    body.set(head, 0);
    body.set(content, head.length);
    body.set(tail, head.length + content.length);

    const url = `${this.apiBaseUrl}/upload/drive/v3/files?uploadType=multipart&fields=id`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: await this.authHeaders({
        'Content-Type': `multipart/related; boundary=${boundary}`,
      }),
      body,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Google Drive API lỗi khi tạo file ${fileName} (HTTP ${res.status}): ${errText.slice(0, 200)}`
      );
    }
    const created = (await res.json()) as { id: string };
    return created.id;
  }

  private async patchFileMedia(
    fileId: string,
    mimeType: string,
    content: Uint8Array
  ): Promise<void> {
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    const url = `${this.apiBaseUrl}/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`;
    const res = await this.fetchImpl(url, {
      method: 'PATCH',
      headers: await this.authHeaders({
        'Content-Type': mimeType,
      }),
      body: copy,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Google Drive API lỗi khi cập nhật file ${fileId} (HTTP ${res.status}): ${errText.slice(0, 200)}`
      );
    }
  }

  private async upsertFileAtomic(
    fileName: string,
    mimeType: string,
    content: Uint8Array
  ): Promise<void> {
    const existing = await this.listFilesByName(fileName);
    if (existing.length === 0) {
      await this.uploadMultipartCreate(fileName, mimeType, content);
      return;
    }

    const primary = existing[0];
    await this.patchFileMedia(primary.id, mimeType, content);

    // Tự động dọn file trùng tên nếu 2 máy từng khởi tạo song song
    for (const duplicate of existing.slice(1)) {
      await this.deleteFile(duplicate.id);
    }
  }

  /**
   * Đọc `sync-meta.json`. Nếu phát hiện nhiều file trùng tên, tự chọn bản có `revision`
   * cao nhất (tie-break theo `updatedAt`) và xóa các `fileId` thừa.
   */
  async readMeta(): Promise<SyncMeta | null> {
    const files = await this.listFilesByName(DRIVE_META_FILENAME);
    if (files.length === 0) return null;

    if (files.length === 1) {
      const bytes = await this.downloadFileBytes(files[0].id);
      const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes)) as SyncMeta;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.revision !== 'number') {
        throw new Error('File sync-meta.json trên Google Drive không hợp lệ.');
      }
      return parsed;
    }

    let winner: { fileId: string; meta: SyncMeta } | null = null;
    for (const file of files) {
      try {
        const bytes = await this.downloadFileBytes(file.id);
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes)) as SyncMeta;
        if (!parsed || typeof parsed.revision !== 'number') continue;
        if (
          !winner ||
          parsed.revision > winner.meta.revision ||
          (parsed.revision === winner.meta.revision &&
            Date.parse(parsed.updatedAt || '0') >
              Date.parse(winner.meta.updatedAt || '0'))
        ) {
          winner = { fileId: file.id, meta: parsed };
        }
      } catch {
        // skip corrupted duplicate
      }
    }

    if (!winner) {
      throw new Error('Không đọc được bản sync-meta.json hợp lệ nào trên Google Drive.');
    }

    for (const file of files) {
      if (file.id !== winner.fileId) {
        await this.deleteFile(file.id);
      }
    }

    return winner.meta;
  }

  /**
   * Đọc `sync-data.json.gz` (ưu tiên) hoặc fallback `sync-data.json` không nén.
   * Tự giải nén nếu phát hiện header gzip `0x1f 0x8b`.
   */
  async readData(): Promise<SyncBackupPayload | null> {
    let files = await this.listFilesByName(DRIVE_DATA_GZ_FILENAME);
    if (files.length === 0) {
      files = await this.listFilesByName(DRIVE_DATA_JSON_FILENAME);
    }
    if (files.length === 0) return null;

    const primary = files[0];
    const bytes = await this.downloadFileBytes(primary.id);
    const jsonText = isGzipHeader(bytes)
      ? await this.gzip.decompress(bytes)
      : new TextDecoder('utf-8').decode(bytes);

    // Dọn file trùng thừa nếu có
    for (const dup of files.slice(1)) {
      await this.deleteFile(dup.id);
    }

    return JSON.parse(jsonText) as SyncBackupPayload;
  }

  /**
   * Luôn ghi `sync-data.json.gz` thành công 100% trước khi ghi `sync-meta.json`.
   */
  async write(meta: SyncMeta, data: SyncBackupPayload): Promise<void> {
    const jsonText = JSON.stringify(data);
    const compressed = await this.gzip.compress(jsonText);
    await this.upsertFileAtomic(
      DRIVE_DATA_GZ_FILENAME,
      'application/gzip',
      compressed
    );

    const metaBytes = new TextEncoder().encode(JSON.stringify(meta, null, 2));
    await this.upsertFileAtomic(
      DRIVE_META_FILENAME,
      'application/json',
      metaBytes
    );
  }
}

/**
 * Tính SHA-256 hex thuần Web Crypto API (chạy được trên cả Node.js 22+ & Android WebView).
 */
export async function computeSyncContentHashWeb(
  data: SyncBackupPayload
): Promise<string> {
  const hashInput = JSON.stringify({
    schemaVersion: data.schemaVersion,
    profileId: data.profileId,
    settings: data.settings,
    vocabItems: data.vocabItems,
    sentences: data.sentences,
    reviewLogs: data.reviewLogs,
  });
  const encoded = new TextEncoder().encode(hashInput);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}
