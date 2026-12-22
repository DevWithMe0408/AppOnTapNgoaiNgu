import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import { closeDefaultDb, getDefaultDb, PROJECT_ROOT } from './db';
import { createImportRoutes } from './routes/import.routes';
import { createSentenceRoutes } from './routes/sentence.routes';
import { createSettingsSyncRoutes } from './routes/settings-sync.routes';
import { createStudyRoutes } from './routes/study.routes';
import { MASTER_CSV_PATH, syncImportFile } from './services/importer.service';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export interface CreateAppOptions {
  getDb?: () => DatabaseSync;
  masterFilePath?: string;
  staticDir?: string;
  desktopMode?: boolean;
  onDesktopIdleShutdown?: () => void;
  onIdleReleaseDb?: () => void;
  idleDbReleaseMs?: number;
}

export function createApp(options: CreateAppOptions = {}): Hono {
  const getDb = options.getDb ?? getDefaultDb;
  const staticDir =
    options.staticDir ?? path.join(PROJECT_ROOT, 'dist', 'client');
  const desktopMode = options.desktopMode ?? process.env.DESKTOP_MODE === '1';

  const app = new Hono();

  // Bộ bắt lỗi tập trung cho toàn bộ HTTP API — luôn trả JSON có nguyên nhân & gợi ý sửa rõ ràng
  app.onError((err, c) => {
    console.error('[Server Error]', err);
    const msg = err instanceof Error ? err.message : 'Lỗi máy chủ nội bộ.';
    let hint =
      'Vui lòng kiểm tra lại dữ liệu đầu vào hoặc tải lại trang.';
    if (/SQLITE_BUSY|database is locked/i.test(msg)) {
      hint =
        'File data/learning.db đang tạm khóa bởi OneDrive hoặc một tiến trình khác. Hãy chờ vài giây rồi thử lại.';
    } else if (/JSON/i.test(msg)) {
      hint = 'Dữ liệu gửi lên không đúng chuẩn JSON.';
    } else if (/UNIQUE constraint failed/i.test(msg)) {
      hint =
        'Mã external_id bị trùng lặp trong cùng một ngôn ngữ. Hãy kiểm tra lại cột external_id trong file CSV.';
    }
    return c.json({ error: msg, hint }, 500);
  });

  // Quản lý vòng đời cửa sổ Edge Desktop App Mode & giải phóng handle SQLite khi nhàn rỗi:
  // - KHÔNG dùng watchdog tự tắt Server theo đồng hồ (tránh lỗi Edge Sleeping Tabs / ngủ máy làm mất kết nối Server!).
  // - Khi người dùng để app nhàn rỗi: chỉ tự đóng handle SQLite (`onIdleReleaseDb`, mặc định 60s) để OneDrive đồng bộ an toàn,
  //   còn HTTP Server vẫn sống và tự mở lại DB tức thì khi người dùng thao tác trở lại.
  // - Chỉ tắt hẳn Server khi cửa sổ app thật sự đóng (`pagehide` gửi `event: 'closing'`, chờ 3s đề phòng F5 Reload).
  const activeClients = new Map<string, number>();
  let hasHadFirstClient = false;
  let pendingExitTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightDbRequests = 0;
  let idleDbTimer: ReturnType<typeof setTimeout> | null = null;
  const idleDbReleaseMs = options.idleDbReleaseMs ?? 60_000;

  const clearPendingExit = () => {
    if (pendingExitTimer) {
      clearTimeout(pendingExitTimer);
      pendingExitTimer = null;
    }
  };

  const clearIdleDbTimer = () => {
    if (idleDbTimer) {
      clearTimeout(idleDbTimer);
      idleDbTimer = null;
    }
  };

  const scheduleIdleDbRelease = () => {
    if (!options.onIdleReleaseDb || idleDbReleaseMs <= 0) return;
    clearIdleDbTimer();
    idleDbTimer = setTimeout(() => {
      idleDbTimer = null;
      if (inFlightDbRequests === 0) {
        options.onIdleReleaseDb?.();
      }
    }, idleDbReleaseMs);
    idleDbTimer.unref?.();
  };

  const scheduleGracefulShutdown = (delayMs = 3000) => {
    if (!desktopMode) return;
    clearPendingExit();
    pendingExitTimer = setTimeout(() => {
      pendingExitTimer = null;
      if (activeClients.size === 0 && hasHadFirstClient) {
        clearIdleDbTimer();
        if (options.onDesktopIdleShutdown) {
          options.onDesktopIdleShutdown();
        } else {
          closeDefaultDb();
          process.exit(0);
        }
      }
    }, delayMs);
    pendingExitTimer.unref?.();
  };

  // Mount REST API routes
  const api = new Hono();

  // Theo dõi các request dùng DB để chỉ giải phóng SQLite khi hoàn toàn rảnh & hủy timer tắt nếu app đang hoạt động
  api.use('*', async (c, next) => {
    const reqPath = c.req.path;
    const isHeartbeat = reqPath.endsWith('/system/heartbeat');
    const isHealth = reqPath.endsWith('/system/health');

    if (!isHeartbeat && !isHealth) {
      clearPendingExit();
      clearIdleDbTimer();
      inFlightDbRequests += 1;
    }

    try {
      await next();
    } finally {
      if (!isHeartbeat && !isHealth) {
        inFlightDbRequests = Math.max(0, inFlightDbRequests - 1);
        if (inFlightDbRequests === 0) {
          scheduleIdleDbRelease();
        }
      }
    }
  });

  api.route('/', createStudyRoutes(getDb));
  api.route('/', createSentenceRoutes(getDb));
  api.route('/', createImportRoutes(getDb, options.masterFilePath));
  api.route('/', createSettingsSyncRoutes(getDb));

  api.get('/system/health', (c) => {
    return c.json({
      ok: true,
      desktopMode,
      timestamp: new Date().toISOString(),
    });
  });

  api.post('/system/heartbeat', async (c) => {
    let payload: { clientId?: string; event?: 'ping' | 'closing' } = {};
    try {
      const rawText = await c.req.text();
      if (rawText) {
        payload = JSON.parse(rawText);
      }
    } catch {
      // ignore malformed beacon
    }

    const clientId = payload.clientId || 'default-window';
    hasHadFirstClient = true;

    if (payload.event === 'closing') {
      activeClients.delete(clientId);
      if (activeClients.size === 0) {
        // Chờ 3 giây phòng người dùng bấm F5 Reload trang
        scheduleGracefulShutdown(3000);
      }
    } else {
      activeClients.set(clientId, Date.now());
      clearPendingExit();
    }

    return c.json({ ok: true, desktopMode });
  });

  app.route('/api', api);

  // Phục vụ giao diện tĩnh đã build từ `dist/client`
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'Endpoint không tồn tại.' }, 404);
    }

    if (!fs.existsSync(staticDir)) {
      return c.text(
        'Frontend chưa build. Hãy chạy `npm run dev` để phát triển hoặc `npm run build` để đóng gói.',
        200
      );
    }

    const relPath = c.req.path === '/' ? 'index.html' : c.req.path.slice(1);
    const resolvedTarget = path.resolve(staticDir, relPath);

    // Chặn path traversal
    if (!resolvedTarget.startsWith(path.resolve(staticDir))) {
      return c.text('Forbidden', 403);
    }

    let fileToServe = resolvedTarget;
    if (!fs.existsSync(fileToServe) || fs.statSync(fileToServe).isDirectory()) {
      fileToServe = path.join(staticDir, 'index.html');
    }

    if (!fs.existsSync(fileToServe)) {
      return c.text('Not Found', 404);
    }

    const ext = path.extname(fileToServe).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const content = fs.readFileSync(fileToServe);

    return new Response(content, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control':
          ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      },
    });
  });

  return app;
}

// Chỉ khởi động HTTP Server khi file này được chạy trực tiếp (không phải khi import vào Vitest)
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(import.meta.dirname, 'index.ts');

if (isDirectRun) {
  const port = Number.parseInt(process.env.PORT ?? '3847', 10);
  const db = getDefaultDb();

  // Nếu mở app lần đầu tiên mà DB đang trống hoàn toàn và có sẵn `imports/master-data.csv`, tự động nạp dữ liệu khởi đầu!
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM sentences')
    .get() as { cnt: number };
  if (Number(countRow.cnt) === 0 && fs.existsSync(MASTER_CSV_PATH)) {
    const syncRes = syncImportFile(db, MASTER_CSV_PATH);
    console.log(
      `[AUTO-BOOTSTRAP] Đã nạp ${syncRes.insertedCount} thẻ khởi đầu từ imports/master-data.csv`
    );
  }

  const app = createApp({
    getDb: getDefaultDb,
    onIdleReleaseDb: closeDefaultDb,
    idleDbReleaseMs: 60_000,
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: '127.0.0.1',
      port,
    },
    (info) => {
      console.log(
        `[AppHocNgoaiNgu Server] Listening on http://127.0.0.1:${info.port} (DESKTOP_MODE=${process.env.DESKTOP_MODE === '1' ? 'ON' : 'OFF'})`
      );
    }
  );

  const gracefulExit = () => {
    server.close(() => {
      closeDefaultDb();
      process.exit(0);
    });
    setTimeout(() => {
      closeDefaultDb();
      process.exit(0);
    }, 1000).unref();
  };

  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}
