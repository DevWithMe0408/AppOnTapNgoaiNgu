import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { GOOGLE_OAUTH_SCOPES } from '../../shared/gdrive-appdata';

export interface StoredGoogleOAuthToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string | null;
  clientId: string;
  clientSecret?: string;
}

/**
 * Đường dẫn lưu OAuth Token TUYỆT ĐỐI NẰM NGOÀI OneDrive & Git.
 * Trên Windows: `%LOCALAPPDATA%\AppHocNgoaiNgu\google-oauth.json`.
 */
export function getGoogleOAuthTokenPath(): string {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData && localAppData.trim()) {
    return path.join(localAppData, 'AppHocNgoaiNgu', 'google-oauth.json');
  }
  return path.join(os.homedir(), '.apphocngoaingu', 'google-oauth.json');
}

export function readStoredGoogleOAuthToken(
  tokenPath: string = getGoogleOAuthTokenPath()
): StoredGoogleOAuthToken | null {
  try {
    if (!fs.existsSync(tokenPath)) return null;
    const raw = fs.readFileSync(tokenPath, 'utf8');
    const parsed = JSON.parse(raw) as StoredGoogleOAuthToken;
    if (!parsed?.refreshToken || !parsed?.clientId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeStoredGoogleOAuthToken(
  token: StoredGoogleOAuthToken,
  tokenPath: string = getGoogleOAuthTokenPath()
): void {
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
  const tmpPath = `${tokenPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(token, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tmpPath, tokenPath);
}

export function clearStoredGoogleOAuthToken(
  tokenPath: string = getGoogleOAuthTokenPath()
): void {
  try {
    if (fs.existsSync(tokenPath)) {
      fs.unlinkSync(tokenPath);
    }
  } catch {
    // ignore
  }
}

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function openUrlInDefaultBrowser(url: string): void {
  if (process.platform === 'win32') {
    execFile('rundll32', ['url.dll,FileProtocolHandler', url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

const inflightTokenRefresh = new Map<string, Promise<string>>();

export async function refreshGoogleAccessToken(
  tokenPath: string = getGoogleOAuthTokenPath(),
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)
): Promise<string> {
  const stored = readStoredGoogleOAuthToken(tokenPath);
  if (!stored) {
    throw new Error(
      'Chưa đăng nhập Google Drive trên Windows. Hãy bấm "Kết nối Google" trong Cài đặt.'
    );
  }

  // Còn hạn > 60 giây thì dùng lại
  if (stored.accessToken && stored.expiresAt > Date.now() + 60_000) {
    return stored.accessToken;
  }

  const existingPromise = inflightTokenRefresh.get(tokenPath);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async () => {
    const form = new URLSearchParams({
      client_id: stored.clientId,
      refresh_token: stored.refreshToken,
      grant_type: 'refresh_token',
    });
    if (stored.clientSecret) {
      form.set('client_secret', stored.clientSecret);
    }

    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Không thể làm mới Google access_token (HTTP ${res.status}): ${errText.slice(0, 200)}`
      );
    }

    const data = (await res.json()) as {
      access_token: string;
      expires_in?: number;
    };

    const nextToken: StoredGoogleOAuthToken = {
      ...stored,
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    writeStoredGoogleOAuthToken(nextToken, tokenPath);
    return nextToken.accessToken;
  })();

  inflightTokenRefresh.set(tokenPath, task);
  try {
    return await task;
  } finally {
    inflightTokenRefresh.delete(tokenPath);
  }
}

export interface DesktopOAuthConnectInput {
  clientId: string;
  clientSecret?: string;
  timeoutMs?: number;
}

/**
 * Thực thi OAuth 2.0 Loopback PKCE trên Windows Desktop:
 * 1. Mở server HTTP tạm trên `127.0.0.1` (cổng ngẫu nhiên).
 * 2. Mở trình duyệt mặc định để người dùng đăng nhập Google & cấp quyền `drive.appdata`.
 * 3. Đổi `code` lấy `access_token` + `refresh_token`, lấy email hiển thị, rồi lưu ngoài OneDrive.
 */
export async function connectGoogleDesktopPkce(
  input: DesktopOAuthConnectInput,
  tokenPath: string = getGoogleOAuthTokenPath()
): Promise<{ email: string | null; tokenPath: string }> {
  const clientId = input.clientId.trim();
  if (!clientId) {
    throw new Error('Vui lòng nhập Google OAuth Desktop Client ID.');
  }
  const clientSecret = input.clientSecret?.trim() || undefined;
  const timeoutMs = input.timeoutMs ?? 120_000;

  const verifier = base64UrlEncode(crypto.randomBytes(32));
  const challenge = base64UrlEncode(
    crypto.createHash('sha256').update(verifier).digest()
  );
  const state = base64UrlEncode(crypto.randomBytes(16));

  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/oauth2callback') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const errParam = reqUrl.searchParams.get('error');
    const retState = reqUrl.searchParams.get('state');
    const code = reqUrl.searchParams.get('code');

    if (errParam) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h3>Đăng nhập Google thất bại hoặc đã hủy. Bạn có thể đóng tab này.</h3>');
      rejectCode(new Error(`Google OAuth bị từ chối: ${errParam}`));
      return;
    }

    if (!code || retState !== state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h3>Phản hồi OAuth không hợp lệ. Bạn có thể đóng tab này.</h3>');
      rejectCode(new Error('Phản hồi OAuth không hợp lệ (sai state hoặc thiếu code).'));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<div style="font-family:sans-serif;padding:40px;text-align:center;"><h2>Kết nối Google Drive thành công!</h2><p>Bạn có thể đóng tab trình duyệt này và quay lại AppHocNgoaiNgu.</p></div>'
    );
    resolveCode(code);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Không thể khởi tạo cổng loopback OAuth.');
  }

  const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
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

  openUrlInDefaultBrowser(authUrl.toString());

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const code = await Promise.race([
      codePromise,
      new Promise<string>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Hết thời gian chờ đăng nhập Google (2 phút).')),
          timeoutMs
        );
      }),
    ]);

    const form = new URLSearchParams({
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    });
    if (clientSecret) {
      form.set('client_secret', clientSecret);
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!tokenRes.ok) {
      const txt = await tokenRes.text().catch(() => '');
      throw new Error(`Không đổi được Google token (HTTP ${tokenRes.status}): ${txt.slice(0, 200)}`);
    }

    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!tokenJson.refresh_token) {
      throw new Error(
        'Google không trả về refresh_token. Hãy thử thu hồi quyền ứng dụng trong tài khoản Google và kết nối lại.'
      );
    }

    let email: string | null = null;
    try {
      const userRes = await fetch(
        'https://www.googleapis.com/oauth2/v3/userinfo',
        { headers: { Authorization: `Bearer ${tokenJson.access_token}` } }
      );
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string };
        email = userJson.email ?? null;
      }
    } catch {
      // email optional
    }

    writeStoredGoogleOAuthToken(
      {
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
        expiresAt: Date.now() + (tokenJson.expires_in ?? 3600) * 1000,
        email,
        clientId,
        clientSecret,
      },
      tokenPath
    );

    return { email, tokenPath };
  } finally {
    if (timer) clearTimeout(timer);
    server.close();
  }
}
