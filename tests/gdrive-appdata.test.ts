import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DRIVE_DATA_GZ_FILENAME,
  DRIVE_DATA_JSON_FILENAME,
  DRIVE_META_FILENAME,
  GoogleDriveAppDataAdapter,
  webGzipCodec,
} from '../src/shared/gdrive-appdata';
import { openDatabase } from '../src/server/db';
import { createSentences } from '../src/server/repositories/sentence.repo';
import { getSettings, updateSettings } from '../src/server/repositories/settings.repo';
import { buildBackupPayload } from '../src/server/services/sync-merge';
import {
  refreshGoogleAccessToken,
  writeStoredGoogleOAuthToken,
} from '../src/server/services/google-oauth';
import type { SyncMeta } from '../src/shared/types';

interface MockDriveFile {
  id: string;
  name: string;
  modifiedTime: string;
  bytes: Uint8Array;
  mimeType: string;
}

function createMockDriveServer() {
  const files = new Map<string, MockDriveFile>();
  const ops: string[] = [];
  let seq = 1;

  const mockFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();

    // GET list files
    if (method === 'GET' && url.pathname === '/drive/v3/files') {
      const q = decodeURIComponent(url.searchParams.get('q') ?? '');
      const nameMatch = /name = '([^']+)'/.exec(q);
      const targetName = nameMatch?.[1] ?? '';
      const matched = Array.from(files.values())
        .filter((f) => f.name === targetName)
        .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))
        .map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime }));
      ops.push(`LIST:${targetName}`);
      return new Response(JSON.stringify({ files: matched }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // GET download media
    const getFileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (method === 'GET' && getFileMatch && url.searchParams.get('alt') === 'media') {
      const id = decodeURIComponent(getFileMatch[1]);
      const file = files.get(id);
      if (!file) return new Response('Not found', { status: 404 });
      ops.push(`DOWNLOAD:${file.name}:${id}`);
      const copy = new Uint8Array(file.bytes.byteLength);
      copy.set(file.bytes);
      return new Response(copy, { status: 200 });
    }

    // DELETE file
    if (method === 'DELETE' && getFileMatch) {
      const id = decodeURIComponent(getFileMatch[1]);
      files.delete(id);
      ops.push(`DELETE:${id}`);
      return new Response(null, { status: 204 });
    }

    // POST multipart create
    if (
      method === 'POST' &&
      url.pathname === '/upload/drive/v3/files' &&
      url.searchParams.get('uploadType') === 'multipart'
    ) {
      const contentType =
        (init?.headers as Record<string, string>)?.['Content-Type'] ?? '';
      const boundaryMatch = /boundary=([^\s;]+)/.exec(contentType);
      const boundary = boundaryMatch?.[1] ?? '';
      const bodyBytes = init?.body as Uint8Array;
      const bodyText = new TextDecoder('latin1').decode(bodyBytes);
      const parts = bodyText.split(`--${boundary}`);
      const metaRaw = parts[1].split('\r\n\r\n').slice(1).join('\r\n\r\n').trim();
      const meta = JSON.parse(metaRaw) as { name: string; mimeType: string };

      const contentHeaderMarker = `\r\nContent-Type: ${meta.mimeType}\r\n\r\n`;
      const contentIdx = bodyText.indexOf(contentHeaderMarker);
      const dataStart = contentIdx + contentHeaderMarker.length;
      const dataEnd = bodyText.lastIndexOf(`\r\n--${boundary}--`);
      const fileBytes = bodyBytes.slice(dataStart, dataEnd);

      const id = `file_${seq++}`;
      files.set(id, {
        id,
        name: meta.name,
        modifiedTime: new Date(Date.now() + seq * 1000).toISOString(),
        bytes: new Uint8Array(fileBytes),
        mimeType: meta.mimeType,
      });
      ops.push(`CREATE:${meta.name}:${id}`);
      return new Response(JSON.stringify({ id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // PATCH update media
    const patchMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (method === 'PATCH' && patchMatch) {
      const id = decodeURIComponent(patchMatch[1]);
      const file = files.get(id);
      if (!file) return new Response('Not found', { status: 404 });
      const bytes = init?.body as Uint8Array;
      file.bytes = new Uint8Array(bytes);
      file.modifiedTime = new Date(Date.now() + seq++ * 1000).toISOString();
      ops.push(`PATCH:${file.name}:${id}`);
      return new Response(JSON.stringify({ id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(`Unexpected ${method} ${url.toString()}`, { status: 500 });
  };

  return { files, ops, mockFetch: mockFetch as typeof fetch };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 3: GoogleDriveAppDataAdapter & Token Refresh', () => {
  it('writes gzipped data before meta, patches on update, and reads back identically', async () => {
    const db = openDatabase(':memory:');
    createSentences(db, {
      lang: 'fr',
      mode: 'STANDALONE',
      viText: 'Tôi sẵn sàng rồi.',
      targetText: 'Je suis prêt(e).',
    });
    const payload = buildBackupPayload(db);
    const mockDrive = createMockDriveServer();
    const adapter = new GoogleDriveAppDataAdapter({
      getAccessToken: async () => 'test-token',
      fetchImpl: mockDrive.mockFetch,
    });

    const meta1: SyncMeta = {
      schemaVersion: 1,
      profileId: payload.profileId,
      revision: 1,
      updatedAt: '2026-12-21T08:00:00.000Z',
      deviceId: payload.deviceId,
      deviceName: 'Desktop',
      contentHash: 'hash1',
    };

    await adapter.write(meta1, payload);

    // Ensure data was created BEFORE meta
    const createDataIdx = mockDrive.ops.findIndex((o) =>
      o.startsWith(`CREATE:${DRIVE_DATA_GZ_FILENAME}:`)
    );
    const createMetaIdx = mockDrive.ops.findIndex((o) =>
      o.startsWith(`CREATE:${DRIVE_META_FILENAME}:`)
    );
    expect(createDataIdx).toBeGreaterThanOrEqual(0);
    expect(createMetaIdx).toBeGreaterThan(createDataIdx);

    // Verify stored data is actually gzipped
    const storedData = Array.from(mockDrive.files.values()).find(
      (f) => f.name === DRIVE_DATA_GZ_FILENAME
    )!;
    expect(storedData.bytes[0]).toBe(0x1f);
    expect(storedData.bytes[1]).toBe(0x8b);

    // Second write uses PATCH, NOT CREATE
    mockDrive.ops.length = 0;
    const meta2: SyncMeta = { ...meta1, revision: 2 };
    await adapter.write(meta2, payload);
    expect(
      mockDrive.ops.some((o) => o.startsWith(`PATCH:${DRIVE_DATA_GZ_FILENAME}:`))
    ).toBe(true);
    expect(
      mockDrive.ops.some((o) => o.startsWith(`PATCH:${DRIVE_META_FILENAME}:`))
    ).toBe(true);

    // Read back matches
    expect(await adapter.readMeta()).toEqual(meta2);
    const readBack = await adapter.readData();
    expect(readBack?.sentences[0].targetText).toBe('Je suis prêt(e).');

    db.close();
  });

  it('deduplicates multiple sync-meta.json files picking highest revision and deletes stale ones', async () => {
    const mockDrive = createMockDriveServer();
    const enc = new TextEncoder();
    const metaOld: SyncMeta = {
      schemaVersion: 1,
      profileId: 'p1',
      revision: 3,
      updatedAt: '2026-12-21T07:00:00.000Z',
      deviceId: 'd1',
      deviceName: 'Desktop',
      contentHash: 'h3',
    };
    const metaNew: SyncMeta = {
      schemaVersion: 1,
      profileId: 'p1',
      revision: 5,
      updatedAt: '2026-12-21T08:00:00.000Z',
      deviceId: 'd2',
      deviceName: 'Galaxy-A56',
      contentHash: 'h5',
    };
    mockDrive.files.set('old_id', {
      id: 'old_id',
      name: DRIVE_META_FILENAME,
      modifiedTime: '2026-12-21T09:00:00.000Z', // newer modifiedTime, lower revision!
      bytes: enc.encode(JSON.stringify(metaOld)),
      mimeType: 'application/json',
    });
    mockDrive.files.set('new_id', {
      id: 'new_id',
      name: DRIVE_META_FILENAME,
      modifiedTime: '2026-12-21T08:00:00.000Z',
      bytes: enc.encode(JSON.stringify(metaNew)),
      mimeType: 'application/json',
    });

    const adapter = new GoogleDriveAppDataAdapter({
      getAccessToken: async () => 'test-token',
      fetchImpl: mockDrive.mockFetch,
    });
    const winner = await adapter.readMeta();
    expect(winner?.revision).toBe(5);
    expect(mockDrive.files.has('old_id')).toBe(false);
    expect(mockDrive.files.has('new_id')).toBe(true);
  });

  it('supports backward-compatible reading of uncompressed sync-data.json and gzip round-trip', async () => {
    const db = openDatabase(':memory:');
    const payload = buildBackupPayload(db);
    const mockDrive = createMockDriveServer();
    mockDrive.files.set('legacy_json', {
      id: 'legacy_json',
      name: DRIVE_DATA_JSON_FILENAME,
      modifiedTime: '2026-12-21T08:00:00.000Z',
      bytes: new TextEncoder().encode(JSON.stringify(payload)),
      mimeType: 'application/json',
    });

    const adapter = new GoogleDriveAppDataAdapter({
      getAccessToken: async () => 'test-token',
      fetchImpl: mockDrive.mockFetch,
    });
    const read = await adapter.readData();
    expect(read?.profileId).toBe(payload.profileId);

    const gz = await webGzipCodec.compress('bonjour prêt(e) '.repeat(50));
    const unzipped = await webGzipCodec.decompress(gz);
    expect(unzipped).toBe('bonjour prêt(e) '.repeat(50));
    expect(gz.byteLength).toBeLessThan(unzipped.length / 2);

    // Regression test: large high-entropy payload (> 100KB, compressed > 32KB) must NEVER deadlock CompressionStream/DecompressionStream!
    const largeItems = Array.from({ length: 150 }, (_, i) => ({
      id: i,
      syncUid: `uid-${i}-${(i * 2654435761).toString(16)}`,
      vi: `Câu mẫu tiếng Việt số ${i}: Khi học ngoại ngữ mỗi ngày ta nên luyện đặt câu tự nhiên ${i * 31}.`,
      target: `Exemple de phrase française numéro ${i}: Qu'est-ce que tu fais à l'école le matin avec ta sœur ${i * 97} ?`,
      note: `Note ${i} ${Math.sin(i + 1).toString().repeat(3)}`,
    }));
    const largeJson = JSON.stringify(largeItems);
    expect(largeJson.length).toBeGreaterThan(35000);
    const largeGz = await webGzipCodec.compress(largeJson);
    const largeUnzipped = await webGzipCodec.decompress(largeGz);
    expect(largeUnzipped).toBe(largeJson);

    db.close();
  });

  it('refreshes expired Google OAuth token stored outside OneDrive and updates sync_provider migration safely', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apphoc-oauth-'));
    tempDirs.push(dir);
    const tokenPath = path.join(dir, 'google-oauth.json');

    writeStoredGoogleOAuthToken(
      {
        accessToken: 'expired-token',
        refreshToken: 'refresh-123',
        expiresAt: Date.now() - 5000,
        email: 'user@example.com',
        clientId: 'client-id',
      },
      tokenPath
    );

    const refreshed = await refreshGoogleAccessToken(tokenPath, async () => {
      return new Response(
        JSON.stringify({ access_token: 'fresh-token', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    expect(refreshed).toBe('fresh-token');

    // Also verify sync_provider never stores tokens in SQLite
    const db = openDatabase(':memory:');
    updateSettings(db, {
      syncProvider: 'google_drive_appdata',
      googleAccountEmail: 'user@example.com',
    });
    const s = getSettings(db);
    expect(s.syncProvider).toBe('google_drive_appdata');
    expect(s.googleAccountEmail).toBe('user@example.com');
    const rawCols = db
      .prepare('PRAGMA table_info(app_settings)')
      .all() as Array<{ name: string }>;
    const colNames = rawCols.map((c) => c.name);
    expect(colNames).not.toContain('access_token');
    expect(colNames).not.toContain('refresh_token');
    db.close();
  });
});
