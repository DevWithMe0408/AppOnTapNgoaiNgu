package com.apphocngoaingu.app;

import android.content.Intent;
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
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private ServerSocket activeOAuthSocket = null;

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
        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            rootView.setBackgroundColor(Color.WHITE);
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, insets) -> {
                Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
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
    public void onDestroy() {
        closeActiveSocket();
        super.onDestroy();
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

    private class AndroidOAuthBridge {

        @JavascriptInterface
        public int startLoopback(final String callbackName) {
            closeActiveSocket();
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

                new Thread(() -> {
                    JSONObject result = new JSONObject();
                    try (Socket client = server.accept()) {
                        client.setSoTimeout(10000);
                        BufferedReader reader = new BufferedReader(
                            new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8)
                        );
                        String requestLine = reader.readLine();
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
                                        if ("code".equals(key) || "state".equals(key) || "error".equals(key)) {
                                            result.put(key, val);
                                        }
                                    }
                                }
                            }
                        }

                        boolean hasCode = result.has("code") && !result.optString("code").isEmpty();
                        String appIntentUrl = "intent://open#Intent;scheme=com.apphocngoaingu.app;package=com.apphocngoaingu.app;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end";
                        String html = hasCode
                            ? "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
                              + "<body style='font-family:sans-serif;text-align:center;padding:48px 20px;background:#f0fdf4;color:#14532d'>"
                              + "<h2>✅ Kết nối Google Drive thành công!</h2>"
                              + "<p>Đang quay lại ứng dụng <b>AppHocNgoaiNgu</b>...</p>"
                              + "<a id='backBtn' href='" + appIntentUrl + "' style='display:inline-block;margin-top:20px;padding:12px 24px;background:#16a34a;color:#fff;text-decoration:none;border-radius:12px;font-weight:bold'>Quay lại AppHocNgoaiNgu</a>"
                              + "<script>setTimeout(function(){window.location.href='" + appIntentUrl + "';},400);</script>"
                              + "</body></html>"
                            : "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
                              + "<body style='font-family:sans-serif;text-align:center;padding:48px 20px;background:#fef2f2;color:#7f1d1d'>"
                              + "<h2>❌ Đăng nhập bị hủy hoặc thất bại</h2>"
                              + "<p>Hãy quay lại ứng dụng và thử lại.</p>"
                              + "<a href='" + appIntentUrl + "' style='display:inline-block;margin-top:20px;padding:12px 24px;background:#dc2626;color:#fff;text-decoration:none;border-radius:12px;font-weight:bold'>Quay lại AppHocNgoaiNgu</a>"
                              + "</body></html>";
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
                            result.put("error", ex.getMessage() != null ? ex.getMessage() : "timeout");
                        } catch (Exception ignored) {
                        }
                    } finally {
                        closeActiveSocket();
                    }

                    final String payloadJson = result.toString();
                    runOnUiThread(() -> {
                        try {
                            Intent bringBack = new Intent(MainActivity.this, MainActivity.class);
                            bringBack.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                            startActivity(bringBack);
                        } catch (Exception ignored) {
                        }
                        if (MainActivity.this.bridge != null && MainActivity.this.bridge.getWebView() != null) {
                            String js = "window[" + JSONObject.quote(callbackName) + "] && window[" +
                                JSONObject.quote(callbackName) + "](" + JSONObject.quote(payloadJson) + ");";
                            MainActivity.this.bridge.getWebView().evaluateJavascript(js, null);
                        }
                    });
                }).start();

                return port;
            } catch (Exception e) {
                return -1;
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
        }
    }
}
