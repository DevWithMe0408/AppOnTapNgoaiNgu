package com.apphocngoaingu.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String PREFS_NAME = "apphocngoaingu_oauth_private";
    private static final String KEY_TOKEN_JSON = "google_oauth_token_json";
    private static final String RETURN_DEEP_LINK = "apphocngoaingu://oauth-done";

    private static class PendingCodeExchange {
        final String code;
        final String clientId;
        final String clientSecret;
        final String redirectUri;
        final String codeVerifier;

        PendingCodeExchange(
            String code,
            String clientId,
            String clientSecret,
            String redirectUri,
            String codeVerifier
        ) {
            this.code = code;
            this.clientId = clientId;
            this.clientSecret = clientSecret;
            this.redirectUri = redirectUri;
            this.codeVerifier = codeVerifier;
        }
    }

    private ServerSocket activeOAuthSocket = null;
    private volatile String pendingCallbackName = null;
    private volatile String pendingResultJson = null;
    private PendingCodeExchange pendingCodeExchange = null;
    private volatile boolean isExchangingInForeground = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Chữ/biểu tượng thanh trạng thái tối trên nền sáng của App
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
            .setAppearanceLightStatusBars(true);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
            .setAppearanceLightNavigationBars(true);

        // Căn lề an toàn để WebView KHÔNG bao giờ đè lên đồng hồ/pin (Android 15/16/17 One UI 7+)
        // Đồng thời co WebView theo chiều cao bàn phím ảo (IME) để thanh nhập ghim đáy luôn nằm khít ngay trên bàn phím
        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            rootView.setBackgroundColor(Color.WHITE);
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, insets) -> {
                Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomInset = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottomInset);
                return WindowInsetsCompat.CONSUMED;
            });
        }

        // Đăng ký cầu nối OAuth 2.0 Loopback PKCE nội bộ cho Google Drive AppData trên Android
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.addJavascriptInterface(new AndroidOAuthBridge(), "AndroidOAuthBridge");
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        triggerForegroundTokenExchangeIfNeeded();
        deliverPendingOAuthResult();
    }

    @Override
    public void onResume() {
        super.onResume();
        triggerForegroundTokenExchangeIfNeeded();
        deliverPendingOAuthResult();
    }

    @Override
    public void onDestroy() {
        closeActiveSocket();
        super.onDestroy();
    }

    private SharedPreferences getOAuthPrefs() {
        return getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private synchronized void closeActiveSocket() {
        if (activeOAuthSocket != null) {
            try {
                activeOAuthSocket.close();
            } catch (Exception ignored) {
            }
            activeOAuthSocket = null;
        }
    }

    /**
     * Nhịp 2 (Foreground): CHỈ gọi `oauth2.googleapis.com/token` sau khi App đã quay về foreground
     * qua `apphocngoaingu://oauth-done` để vượt qua cơ chế chặn mạng nền của Android 15 (One UI 7).
     */
    private void triggerForegroundTokenExchangeIfNeeded() {
        final PendingCodeExchange task;
        synchronized (this) {
            if (pendingCodeExchange == null || isExchangingInForeground) {
                return;
            }
            task = pendingCodeExchange;
            pendingCodeExchange = null;
            isExchangingInForeground = true;
        }

        new Thread(() -> {
            JSONObject result = new JSONObject();
            try {
                // Chờ nhẹ 300ms để Android 15 nhả tường lửa mạng khi Activity vừa vào foreground
                Thread.sleep(300);

                JSONObject tokenJson = null;
                Exception lastEx = null;
                for (int attempt = 0; attempt < 3; attempt++) {
                    try {
                        tokenJson = exchangeCodeForToken(
                            task.code,
                            task.clientId,
                            task.clientSecret,
                            task.redirectUri,
                            task.codeVerifier
                        );
                        lastEx = null;
                        break;
                    } catch (UnknownHostException dnsEx) {
                        lastEx = dnsEx;
                        Thread.sleep(900);
                    }
                }
                if (lastEx != null) {
                    throw lastEx;
                }
                if (tokenJson == null) {
                    throw new Exception("Không nhận được phản hồi token từ Google.");
                }

                String accessToken = tokenJson.optString("access_token", "");
                String refreshToken = tokenJson.optString("refresh_token", "");
                long expiresIn = tokenJson.optLong("expires_in", 3600L);
                if (accessToken.isEmpty()) {
                    throw new Exception("Google không trả về access_token.");
                }

                String email = fetchGoogleEmail(accessToken);

                JSONObject stored = new JSONObject();
                stored.put("accessToken", accessToken);
                if (!refreshToken.isEmpty()) {
                    stored.put("refreshToken", refreshToken);
                }
                stored.put("expiresAt", System.currentTimeMillis() + expiresIn * 1000L);
                stored.put("email", email != null ? email : JSONObject.NULL);
                stored.put("clientId", task.clientId);
                if (task.clientSecret != null && !task.clientSecret.trim().isEmpty()) {
                    stored.put("clientSecret", task.clientSecret.trim());
                }

                // Lưu an toàn vào SharedPreferences MODE_PRIVATE của App (ngoài SQLite & ngoài Backup)
                getOAuthPrefs()
                    .edit()
                    .putString(KEY_TOKEN_JSON, stored.toString())
                    .commit();

                result.put("ok", true);
                result.put("token", stored);
                result.put("email", email != null ? email : JSONObject.NULL);
            } catch (Exception ex) {
                try {
                    result.put("ok", false);
                    result.put("error", ex.getMessage() != null ? ex.getMessage() : "Lỗi đổi Google token.");
                } catch (Exception ignored) {
                }
            } finally {
                isExchangingInForeground = false;
            }

            pendingResultJson = result.toString();
            runOnUiThread(MainActivity.this::deliverPendingOAuthResult);
        }).start();
    }

    private void deliverPendingOAuthResult() {
        final String cb = pendingCallbackName;
        final String json = pendingResultJson;
        if (cb == null || json == null) return;
        if (this.bridge == null || this.bridge.getWebView() == null) return;

        final WebView webView = this.bridge.getWebView();
        webView.postDelayed(() -> {
            final String curCb = pendingCallbackName;
            final String curJson = pendingResultJson;
            if (curCb == null || curJson == null) return;
            String js =
                "if (window[" + JSONObject.quote(curCb) + "]) {" +
                "  window[" + JSONObject.quote(curCb) + "](" + JSONObject.quote(curJson) + ");" +
                "} else {" +
                "  window.dispatchEvent(new CustomEvent('android-oauth-updated'));" +
                "}";
            webView.evaluateJavascript(js, null);
        }, 120);
    }

    private static String readAllStream(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        return baos.toString("UTF-8");
    }

    private static String urlEnc(String v) throws Exception {
        return URLEncoder.encode(v == null ? "" : v, "UTF-8");
    }

    private static String escapeHtml(String text) {
        if (text == null) return "";
        return text
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;");
    }

    private JSONObject exchangeCodeForToken(
        String code,
        String clientId,
        String clientSecret,
        String redirectUri,
        String codeVerifier
    ) throws Exception {
        StringBuilder form = new StringBuilder();
        form.append("code=").append(urlEnc(code));
        form.append("&client_id=").append(urlEnc(clientId));
        form.append("&redirect_uri=").append(urlEnc(redirectUri));
        form.append("&grant_type=authorization_code");
        form.append("&code_verifier=").append(urlEnc(codeVerifier));
        if (clientSecret != null && !clientSecret.trim().isEmpty()) {
            form.append("&client_secret=").append(urlEnc(clientSecret.trim()));
        }

        HttpURLConnection conn = (HttpURLConnection) new URL("https://oauth2.googleapis.com/token").openConnection();
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(15000);
        conn.setRequestMethod("POST");
        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        conn.setDoOutput(true);

        byte[] outBytes = form.toString().getBytes(StandardCharsets.UTF_8);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(outBytes);
        }

        int status = conn.getResponseCode();
        String respBody = readAllStream(status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream());
        if (status < 200 || status >= 300) {
            throw new Exception("Google từ chối đổi token (HTTP " + status + "): " + respBody);
        }
        return new JSONObject(respBody);
    }

    private String fetchGoogleEmail(String accessToken) {
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL("https://www.googleapis.com/oauth2/v3/userinfo").openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Authorization", "Bearer " + accessToken);
            if (conn.getResponseCode() == 200) {
                JSONObject json = new JSONObject(readAllStream(conn.getInputStream()));
                String email = json.optString("email", "");
                return email.isEmpty() ? null : email;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private class AndroidOAuthBridge {

        @JavascriptInterface
        public int startOAuthFlow(
            final String clientId,
            final String clientSecret,
            final String codeVerifier,
            final String expectedState,
            final String callbackName
        ) {
            closeActiveSocket();
            synchronized (MainActivity.this) {
                pendingCodeExchange = null;
                isExchangingInForeground = false;
            }
            pendingCallbackName = callbackName;
            pendingResultJson = null;

            try {
                final ServerSocket server = new ServerSocket(
                    0,
                    1,
                    InetAddress.getByName("127.0.0.1")
                );
                server.setSoTimeout(120000);
                synchronized (MainActivity.this) {
                    activeOAuthSocket = server;
                }
                final int port = server.getLocalPort();
                final String redirectUri = "http://127.0.0.1:" + port + "/oauth2callback";

                // Nhịp 1 (Background): CHỈ nhận code/state qua 127.0.0.1 (KHÔNG gọi mạng ra ngoài lúc đang ở nền)
                new Thread(() -> {
                    try (Socket client = server.accept()) {
                        client.setSoTimeout(15000);
                        BufferedReader reader = new BufferedReader(
                            new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8)
                        );
                        String requestLine = reader.readLine();
                        String code = null;
                        String retState = null;
                        String oauthError = null;

                        if (requestLine != null && requestLine.contains(" ")) {
                            String pathPart = requestLine.split(" ")[1];
                            int qIdx = pathPart.indexOf('?');
                            if (qIdx >= 0) {
                                String query = pathPart.substring(qIdx + 1);
                                for (String pair : query.split("&")) {
                                    int eq = pair.indexOf('=');
                                    if (eq > 0) {
                                        String key = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                                        String val = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                                        if ("code".equals(key)) code = val;
                                        else if ("state".equals(key)) retState = val;
                                        else if ("error".equals(key)) oauthError = val;
                                    }
                                }
                            }
                        }

                        String errorMsg = null;
                        if (oauthError != null && !oauthError.isEmpty()) {
                            errorMsg = "Google OAuth bị từ chối: " + oauthError;
                        } else if (code == null || code.isEmpty()) {
                            errorMsg = "Không nhận được mã xác thực (code) từ Google.";
                        } else if (expectedState != null && !expectedState.equals(retState)) {
                            errorMsg = "Sai tham số bảo mật state từ Google.";
                        }

                        String html;
                        if (errorMsg == null) {
                            synchronized (MainActivity.this) {
                                pendingCodeExchange = new PendingCodeExchange(
                                    code,
                                    clientId,
                                    clientSecret,
                                    redirectUri,
                                    codeVerifier
                                );
                            }
                            html = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
                                + "<body style='font-family:sans-serif;text-align:center;padding:48px 20px;background:#f0fdf4;color:#14532d'>"
                                + "<h2>✅ Đã xác thực Google!</h2>"
                                + "<p style='color:#166534'>Bấm nút bên dưới để quay lại <b>AppHocNgoaiNgu</b> và hoàn tất lưu kết nối.</p>"
                                + "<a href='" + RETURN_DEEP_LINK + "' style='display:inline-block;margin-top:20px;padding:14px 26px;background:#16a34a;color:#fff;text-decoration:none;border-radius:14px;font-weight:bold;font-size:15px'>Quay lại AppHocNgoaiNgu</a>"
                                + "<script>setTimeout(function(){window.location.href='" + RETURN_DEEP_LINK + "';},350);</script>"
                                + "</body></html>";
                        } else {
                            JSONObject errJson = new JSONObject();
                            errJson.put("ok", false);
                            errJson.put("error", errorMsg);
                            pendingResultJson = errJson.toString();

                            html = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
                                + "<body style='font-family:sans-serif;text-align:center;padding:40px 20px;background:#fef2f2;color:#7f1d1d'>"
                                + "<h2>❌ Đăng nhập Google thất bại</h2>"
                                + "<p style='font-size:13px;word-break:break-word;background:#fff;padding:12px;border-radius:10px;border:1px solid #fecaca'>" + escapeHtml(errorMsg) + "</p>"
                                + "<a href='" + RETURN_DEEP_LINK + "' style='display:inline-block;margin-top:16px;padding:12px 24px;background:#dc2626;color:#fff;text-decoration:none;border-radius:12px;font-weight:bold'>Quay lại AppHocNgoaiNgu</a>"
                                + "</body></html>";
                        }

                        byte[] bodyBytes = html.getBytes(StandardCharsets.UTF_8);
                        String response =
                            "HTTP/1.1 200 OK\r\n" +
                            "Content-Type: text/html; charset=utf-8\r\n" +
                            "Content-Length: " + bodyBytes.length + "\r\n" +
                            "Connection: close\r\n\r\n";
                        OutputStream out = client.getOutputStream();
                        out.write(response.getBytes(StandardCharsets.UTF_8));
                        out.write(bodyBytes);
                        out.flush();
                    } catch (Exception ex) {
                        try {
                            JSONObject errJson = new JSONObject();
                            errJson.put("ok", false);
                            errJson.put("error", ex.getMessage() != null ? ex.getMessage() : "timeout");
                            pendingResultJson = errJson.toString();
                        } catch (Exception ignored) {
                        }
                    } finally {
                        closeActiveSocket();
                    }
                }).start();

                return port;
            } catch (Exception e) {
                return -1;
            }
        }

        @JavascriptInterface
        public boolean isExchangingToken() {
            synchronized (MainActivity.this) {
                return pendingCodeExchange != null || isExchangingInForeground;
            }
        }

        @JavascriptInterface
        public String getStoredTokenJson() {
            return getOAuthPrefs().getString(KEY_TOKEN_JSON, "");
        }

        @JavascriptInterface
        public void clearStoredToken() {
            getOAuthPrefs().edit().remove(KEY_TOKEN_JSON).commit();
            synchronized (MainActivity.this) {
                pendingCodeExchange = null;
                isExchangingInForeground = false;
            }
            pendingResultJson = null;
            pendingCallbackName = null;
        }

        @JavascriptInterface
        public String consumePendingAuthResult() {
            String res = pendingResultJson;
            pendingResultJson = null;
            pendingCallbackName = null;
            return res != null ? res : "";
        }

        @JavascriptInterface
        public String refreshAccessToken() {
            JSONObject out = new JSONObject();
            try {
                String raw = getOAuthPrefs().getString(KEY_TOKEN_JSON, "");
                if (raw == null || raw.isEmpty()) {
                    out.put("ok", false);
                    out.put("error", "Chưa đăng nhập Google trên Android.");
                    return out.toString();
                }
                JSONObject stored = new JSONObject(raw);
                String currentAccess = stored.optString("accessToken", "");
                long expiresAt = stored.optLong("expiresAt", 0L);
                if (!currentAccess.isEmpty() && expiresAt > System.currentTimeMillis() + 60_000L) {
                    out.put("ok", true);
                    out.put("accessToken", currentAccess);
                    return out.toString();
                }

                String refreshToken = stored.optString("refreshToken", "");
                String clientId = stored.optString("clientId", "");
                String clientSecret = stored.optString("clientSecret", "");
                if (refreshToken.isEmpty() || clientId.isEmpty()) {
                    out.put("ok", false);
                    out.put("error", "Phiên Google hết hạn (thiếu refresh_token). Vui lòng kết nối lại Google.");
                    return out.toString();
                }

                StringBuilder form = new StringBuilder();
                form.append("client_id=").append(urlEnc(clientId));
                form.append("&refresh_token=").append(urlEnc(refreshToken));
                form.append("&grant_type=refresh_token");
                if (!clientSecret.isEmpty()) {
                    form.append("&client_secret=").append(urlEnc(clientSecret));
                }

                int status = -1;
                String respBody = "";
                Exception lastNetEx = null;
                for (int attempt = 0; attempt < 3; attempt++) {
                    try {
                        HttpURLConnection conn = (HttpURLConnection) new URL("https://oauth2.googleapis.com/token").openConnection();
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(15000);
                        conn.setRequestMethod("POST");
                        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                        conn.setDoOutput(true);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(form.toString().getBytes(StandardCharsets.UTF_8));
                        }

                        status = conn.getResponseCode();
                        respBody = readAllStream(status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream());
                        lastNetEx = null;
                        break;
                    } catch (UnknownHostException dnsEx) {
                        lastNetEx = dnsEx;
                        Thread.sleep(800);
                    }
                }
                if (lastNetEx != null) {
                    throw lastNetEx;
                }
                if (status < 200 || status >= 300) {
                    out.put("ok", false);
                    out.put("error", "Không thể làm mới Google token (HTTP " + status + "): " + respBody);
                    return out.toString();
                }

                JSONObject tokenJson = new JSONObject(respBody);
                String newAccess = tokenJson.optString("access_token", "");
                long expiresIn = tokenJson.optLong("expires_in", 3600L);
                stored.put("accessToken", newAccess);
                stored.put("expiresAt", System.currentTimeMillis() + expiresIn * 1000L);
                getOAuthPrefs().edit().putString(KEY_TOKEN_JSON, stored.toString()).commit();

                out.put("ok", true);
                out.put("accessToken", newAccess);
                return out.toString();
            } catch (Exception ex) {
                try {
                    out.put("ok", false);
                    out.put("error", ex.getMessage() != null ? ex.getMessage() : "Lỗi làm mới token.");
                } catch (Exception ignored) {
                }
                return out.toString();
            }
        }

        @JavascriptInterface
        public void openBrowser(final String url) {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void cancel() {
            closeActiveSocket();
            synchronized (MainActivity.this) {
                pendingCodeExchange = null;
                isExchangingInForeground = false;
            }
            pendingCallbackName = null;
            pendingResultJson = null;
        }
    }
}
