package io.github.vittuu.obdlivre;

import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * HTTP for the optional OBD Livre API integration, exposed to JavaScript as window.AndroidNet.
 * Done natively so the app can reach an http:// server on the home network (the WebView page is
 * https and would block it as mixed content). Only the URL the user typed in Settings is used.
 * Result event: window.__obdNative("http", {id, status, body, error}).
 */
public final class NetBridge {
    /** Largest response body read from the API (1 MiB); a bigger one fails instead of filling memory. */
    private static final int MAX_BODY = 1 << 20;

    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private volatile boolean destroyed = false;

    public NetBridge(WebView web) {
        this.web = web;
    }

    @JavascriptInterface
    public void request(String id, String method, String url, String headersJson, String body, int timeoutMs) {
        pool.execute(() -> {
            JSONObject res = new JSONObject();
            HttpURLConnection c = null;
            try {
                res.put("id", id);
                URL u = new URL(url);
                String scheme = u.getProtocol();
                if (!"http".equals(scheme) && !"https".equals(scheme)) throw new IOException("endereço inválido");
                String m = method == null ? "GET" : method.toUpperCase(java.util.Locale.ROOT);
                if (!m.equals("GET") && !m.equals("POST") && !m.equals("DELETE")) throw new IOException("método não suportado");
                int timeout = Math.max(1000, Math.min(timeoutMs, 60000));
                c = (HttpURLConnection) u.openConnection();
                c.setRequestMethod(m);
                c.setConnectTimeout(timeout);
                c.setReadTimeout(timeout);
                c.setUseCaches(false);
                // A followed 301/302 turns the POST into a GET: the final address could answer 200
                // without ever receiving the trip. The page gets the 3xx and keeps the trip queued.
                c.setInstanceFollowRedirects(false);
                JSONObject h = new JSONObject(headersJson == null || headersJson.isEmpty() ? "{}" : headersJson);
                Iterator<String> keys = h.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    c.setRequestProperty(k, h.optString(k));
                }
                byte[] payload = body == null || body.isEmpty() ? null : body.getBytes(StandardCharsets.UTF_8);
                if (payload != null) {
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream os = c.getOutputStream()) {
                        os.write(payload);
                    }
                }
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                res.put("status", status);
                res.put("body", in == null ? "" : readAll(in));
            } catch (Exception e) {
                try {
                    res.put("status", 0);
                    res.put("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
                } catch (JSONException ignored) {
                    // cannot happen
                }
            } finally {
                if (c != null) c.disconnect();
            }
            emit(res.toString());
        });
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream s = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = s.read(buf)) > 0) {
                total += n;
                if (total > MAX_BODY) throw new IOException("resposta grande demais");
                out.write(buf, 0, n);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private void emit(String payload) {
        if (destroyed) return;
        final String js = "window.__obdNative&&window.__obdNative(\"http\"," + payload + ")";
        main.post(() -> {
            if (!destroyed) web.evaluateJavascript(js, null);
        });
    }

    void shutdown() {
        destroyed = true;
        pool.shutdownNow();
    }
}
