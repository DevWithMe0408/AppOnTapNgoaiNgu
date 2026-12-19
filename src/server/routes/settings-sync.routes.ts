import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type {
  SyncMeta,
  SyncPullResponseDTO,
  SyncPushResponseDTO,
  SyncStatusDTO,
  UpdateSettingsRequestDTO,
} from '../../shared/types';
import { formatLocalDateYYYYMMDD } from '../db';
import {
  getSettings,
  getTodayProgress,
  markPendingChanges,
  markSynced,
  updateSettings,
} from '../repositories/settings.repo';
import {
  buildBackupPayload,
  mergeBackupIntoDb,
  SYNC_SCHEMA_VERSION,
  validateBackupPayload,
} from '../services/sync-merge';
import {
  computeSyncContentHash,
  LocalFolderSyncAdapter,
  type SyncStorageAdapter,
} from '../services/sync-storage';

const MAX_IMPORT_BYTES = 20 * 1024 * 1024; // 20MB

export interface SettingsSyncRoutesOptions {
  adapterFactory?: (folderPath: string) => SyncStorageAdapter;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Quá thời gian chờ khi truy cập thư mục Sync.')),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createSettingsSyncRoutes(
  getDb: () => DatabaseSync,
  options: SettingsSyncRoutesOptions = {}
): Hono {
  const router = new Hono();
  const makeAdapter =
    options.adapterFactory ?? ((folderPath: string) => new LocalFolderSyncAdapter(folderPath));

  router.get('/settings', (c) => {
    const db = getDb();
    const settings = getSettings(db);
    const todayProgress = getTodayProgress(db, settings);
    return c.json({ settings, todayProgress });
  });

  router.put('/settings', async (c) => {
    try {
      const body = (await c.req.json()) as UpdateSettingsRequestDTO;
      const db = getDb();
      const settings = updateSettings(db, body);
      const todayProgress = getTodayProgress(db, settings);
      return c.json({ settings, todayProgress });
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Không thể cập nhật cài đặt.',
        },
        400
      );
    }
  });

  router.get('/sync/export', (c) => {
    const db = getDb();
    const now = new Date();
    const payload = buildBackupPayload(db, now);
    const dateStr = formatLocalDateYYYYMMDD(now);
    const filename = `backup-apphocngoaingu-${dateStr}.json`;

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  });

  router.post('/sync/import', async (c) => {
    try {
      const contentLength = Number(c.req.header('content-length') ?? 0);
      if (contentLength > MAX_IMPORT_BYTES) {
        return c.json(
          { error: 'File Backup vượt quá giới hạn tối đa 20MB.' },
          413
        );
      }

      const rawText = await c.req.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_IMPORT_BYTES) {
        return c.json(
          { error: 'File Backup vượt quá giới hạn tối đa 20MB.' },
          413
        );
      }

      const parsedBody = JSON.parse(rawText) as {
        mode?: 'merge' | 'replace';
        data?: unknown;
        backup?: unknown;
      };

      const mode: 'merge' | 'replace' =
        parsedBody.mode === 'replace' ? 'replace' : 'merge';
      const candidatePayload = parsedBody.data ?? parsedBody.backup ?? parsedBody;
      const validated = validateBackupPayload(candidatePayload);

      const db = getDb();
      const mergeResult = mergeBackupIntoDb(db, validated, { mode });
      markPendingChanges(db);
      const settings = getSettings(db);
      const todayProgress = getTodayProgress(db, settings);

      return c.json({
        ok: true,
        mergeResult,
        settings,
        todayProgress,
      });
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Không thể nhập gói Backup JSON.',
        },
        400
      );
    }
  });

  router.get('/sync/status', async (c) => {
    const db = getDb();
    const settings = getSettings(db);

    if (!settings.syncFolderPath) {
      const res: SyncStatusDTO = {
        configured: false,
        syncFolderPath: null,
        reachable: false,
        hasRemoteData: false,
        remoteMeta: null,
        localLastSyncedRevision: settings.lastSyncedRevision,
        localLastSyncedAt: settings.lastSyncedAt,
        hasPendingChanges: settings.hasPendingChanges,
        hasRemoteUpdate: false,
      };
      return c.json(res);
    }

    try {
      const adapter = makeAdapter(settings.syncFolderPath);
      const remoteMeta = await withTimeout(adapter.readMeta(), 4000);
      const hasRemoteUpdate = Boolean(
        remoteMeta && remoteMeta.revision > settings.lastSyncedRevision
      );

      const res: SyncStatusDTO = {
        configured: true,
        syncFolderPath: settings.syncFolderPath,
        reachable: true,
        hasRemoteData: Boolean(remoteMeta),
        remoteMeta,
        localLastSyncedRevision: settings.lastSyncedRevision,
        localLastSyncedAt: settings.lastSyncedAt,
        hasPendingChanges: settings.hasPendingChanges,
        hasRemoteUpdate,
      };
      return c.json(res);
    } catch (err) {
      const res: SyncStatusDTO = {
        configured: true,
        syncFolderPath: settings.syncFolderPath,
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
            : 'Không thể truy cập thư mục Sync.',
      };
      return c.json(res);
    }
  });

  router.post('/sync/pull', async (c) => {
    const db = getDb();
    const currentSettings = getSettings(db);
    if (!currentSettings.syncFolderPath) {
      return c.json(
        { error: 'Chưa cấu hình thư mục Sync (syncFolderPath).' },
        400
      );
    }

    try {
      const adapter = makeAdapter(currentSettings.syncFolderPath);
      const [remoteMeta, remoteData] = await Promise.all([
        withTimeout(adapter.readMeta(), 5000),
        withTimeout(adapter.readData(), 10000),
      ]);

      if (!remoteData) {
        const todayProgress = getTodayProgress(db, currentSettings);
        const res: SyncPullResponseDTO = {
          pulled: false,
          remoteMeta,
          mergeResult: null,
          settings: currentSettings,
          todayProgress,
        };
        return c.json(res);
      }

      const mergeResult = mergeBackupIntoDb(db, remoteData, { mode: 'merge' });
      const nowIso = new Date().toISOString();
      if (remoteMeta) {
        // Nếu local không có thay đổi chưa push thì có thể clear pending; ngược lại giữ nguyên để lần push sau upload bản đã gộp
        markSynced(
          db,
          Math.max(currentSettings.lastSyncedRevision, remoteMeta.revision),
          nowIso,
          !currentSettings.hasPendingChanges
        );
      }

      const settings = getSettings(db);
      const todayProgress = getTodayProgress(db, settings);
      const res: SyncPullResponseDTO = {
        pulled: true,
        remoteMeta,
        mergeResult,
        settings,
        todayProgress,
      };
      return c.json(res);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Lỗi khi kéo dữ liệu từ thư mục Sync.',
        },
        400
      );
    }
  });

  router.post('/sync/push', async (c) => {
    const db = getDb();
    const currentSettings = getSettings(db);
    if (!currentSettings.syncFolderPath) {
      return c.json(
        { error: 'Chưa cấu hình thư mục Sync (syncFolderPath).' },
        400
      );
    }

    try {
      const adapter = makeAdapter(currentSettings.syncFolderPath);
      const existingRemoteMeta = await withTimeout(adapter.readMeta(), 5000);

      let pulledBeforePush = false;
      let mergeResult = null;
      let baseRevision = currentSettings.lastSyncedRevision;

      // Optimistic lock: nếu remote có revision mới hơn local.lastSyncedRevision -> Pull + Merge trước khi Push
      if (existingRemoteMeta) {
        baseRevision = Math.max(baseRevision, existingRemoteMeta.revision);
        if (existingRemoteMeta.revision > currentSettings.lastSyncedRevision) {
          const remoteData = await withTimeout(adapter.readData(), 10000);
          if (remoteData) {
            mergeResult = mergeBackupIntoDb(db, remoteData, { mode: 'merge' });
            pulledBeforePush = true;
          }
        }
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const payload = buildBackupPayload(db, now);
      const contentHash = computeSyncContentHash(payload);
      const nextRevision = baseRevision + 1;
      const latestSettings = getSettings(db);

      const newMeta: SyncMeta = {
        schemaVersion: SYNC_SCHEMA_VERSION,
        profileId: latestSettings.profileId,
        revision: nextRevision,
        updatedAt: nowIso,
        deviceId: latestSettings.deviceId,
        deviceName: latestSettings.deviceName,
        contentHash,
      };

      await withTimeout(adapter.write(newMeta, payload), 10000);
      markSynced(db, nextRevision, nowIso, true);

      const res: SyncPushResponseDTO = {
        pushed: true,
        pulledBeforePush,
        remoteMeta: newMeta,
        mergeResult,
        settings: getSettings(db),
      };
      return c.json(res);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Lỗi khi đẩy dữ liệu lên thư mục Sync.',
        },
        400
      );
    }
  });

  return router;
}
