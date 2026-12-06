package io.github.vittuu.obdlivre;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Hosts the OBD Livre web app (bundled in assets/www) in a WebView and exposes the native bridges:
 * AndroidBluetooth (Bluetooth Classic SPP to the ELM327), AndroidFiles (save/share exports),
 * AndroidApp (keep screen on, app settings), AndroidNet (optional API sync) and AndroidBackground
 * (recording with the screen off). Everything runs offline: the pages are served from the APK
 * through a virtual https origin, so ES modules, IndexedDB and localStorage work normally. File
 * inputs (importing a session JSON) open the system file picker.
 *
 * The page is told when the app goes to the background and comes back through
 * window.__obdNative("app-state", {visible}): while a drive is being recorded the WebView keeps
 * counting as visible to the engine (see BackgroundWebView), so the page's own visibilitychange
 * never fires and this is what it goes by to save the drive in progress.
 */
public class MainActivity extends Activity {
    static final String TAG = "OBDLivre";
    static final String HOST = "appassets.androidplatform.net";
    static final String START_URL = "https://" + HOST + "/www/index.html";
    static final int REQ_BLUETOOTH = 41;
    static final int REQ_FILE = 42;
    static final int REQ_NOTIFICATIONS = 43;
    /** Types offered by the file picker: session JSON, whatever type the file manager reports. */
    private static final String[] IMPORT_MIME_TYPES = {"application/json", "text/plain", "application/octet-stream"};

    private BackgroundWebView web;
    private BluetoothBridge bluetooth;
    private NetBridge net;
    private BackgroundBridge background;
    /** The page's pending file chooser; must be answered exactly once (null = cancelled). */
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0B1220);
        web = new BackgroundWebView(this);
        web.setBackgroundColor(0xFF0B1220);
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        applySystemBarInsets(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        // Files picked in the file chooser arrive as content:// URIs and must stay readable by the
        // page. The page itself only loads the bundled assets (shouldInterceptRequest below).
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setMediaPlaybackRequiresUserGesture(true);

        bluetooth = new BluetoothBridge(this, web);
        web.addJavascriptInterface(bluetooth, "AndroidBluetooth");
        web.addJavascriptInterface(new FileBridge(this), "AndroidFiles");
        web.addJavascriptInterface(new AppBridge(this), "AndroidApp");
        net = new NetBridge(web);
        web.addJavascriptInterface(net, "AndroidNet");
        background = new BackgroundBridge(this, web);
        web.addJavascriptInterface(background, "AndroidBackground");
        // The page only counts as visible while the service really is holding the process, and
        // it is told the same state: the start it asked for may be accepted and still not become a
        // foreground service (see BackgroundBridge#onRecordingChanged).
        RecordingService.setListener(running -> {
            setPageAlwaysVisible(running);
            if (background != null) background.onRecordingChanged(running);
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (HOST.equals(url.getHost())) return serveAsset(url.getPath());
                // The app never loads anything from the network.
                return blocked();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (HOST.equals(url.getHost())) return false;
                // External links (e.g. "pesquisar" a fault code) open in the user's browser.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (Exception e) {
                    Log.w(TAG, "Nenhum app para abrir " + url, e);
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             WebChromeClient.FileChooserParams params) {
                return MainActivity.this.showFileChooser(callback);
            }
        });

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(START_URL);
        }
    }

    /** Main thread: hold the page visible to the engine while a drive is recorded (see onStop). */
    void setPageAlwaysVisible(boolean on) {
        if (web != null) web.setKeepPageVisible(on);
    }

    /** Edge-to-edge (Android 15+): keep the page clear of the status/navigation bars and keyboard. */
    private void applySystemBarInsets(View root) {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
    }

    private WebResourceResponse serveAsset(String path) {
        String asset = path == null ? "" : path;
        while (asset.startsWith("/")) asset = asset.substring(1);
        if (asset.isEmpty() || asset.endsWith("/")) asset = asset + (asset.isEmpty() ? "www/" : "") + "index.html";
        if (asset.contains("..")) return notFound();
        try {
            InputStream in = getAssets().open(asset);
            String mime = mimeFor(asset);
            WebResourceResponse r = new WebResourceResponse(mime, mime.startsWith("text/") || mime.endsWith("json") ? "utf-8" : null, in);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            r.setResponseHeaders(headers);
            return r;
        } catch (IOException e) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden",
                new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    static String mimeFor(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------------------------- file chooser

    /**
     * &lt;input type=file&gt; (Gráficos → Importar): opens the system file picker. Only one chooser
     * is pending at a time; the WebView's callback is always answered exactly once (with the picked
     * file, or null when cancelled), otherwise the input stops working until the page reloads.
     */
    private boolean showFileChooser(ValueCallback<Uri[]> callback) {
        completeFileChooser(null); // a previous request still pending: cancelled
        fileCallback = callback;
        if (!startFilePicker(Intent.ACTION_OPEN_DOCUMENT) && !startFilePicker(Intent.ACTION_GET_CONTENT)) {
            Log.w(TAG, "Nenhum app para escolher arquivos");
            completeFileChooser(null);
        }
        return true;
    }

    private boolean startFilePicker(String action) {
        Intent pick = new Intent(action);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.setType("*/*");
        pick.putExtra(Intent.EXTRA_MIME_TYPES, IMPORT_MIME_TYPES);
        try {
            startActivityForResult(pick, REQ_FILE);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    /** Answers the pending file chooser, if any (null = cancelled). */
    private void completeFileChooser(Uri[] result) {
        ValueCallback<Uri[]> callback = fileCallback;
        fileCallback = null;
        if (callback != null) callback.onReceiveValue(result);
    }

    /** The picked file, or null when the picker was cancelled or returned nothing usable. */
    private static Uri[] pickedFiles(int resultCode, Intent data) {
        Uri[] uris = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        if (uris != null || resultCode != RESULT_OK || data == null) return uris;
        // Some file managers return the pick only in the ClipData.
        ClipData clip = data.getClipData();
        Uri first = clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getUri() : null;
        return first == null ? null : new Uri[]{first};
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            completeFileChooser(pickedFiles(resultCode, data));
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ------------------------------------------------------------------------------- lifecycle

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Tabs are hash routes: Back walks the app's own history. On the first page the app goes to
        // the background instead of finishing (Android 10/11 would destroy the Activity, dropping
        // the OBD link and the recording in progress), as Back does on Android 12+.
        if (web != null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_BLUETOOTH && bluetooth != null) bluetooth.onPermissionResult(grantResults);
        if (requestCode == REQ_NOTIFICATIONS && background != null) background.onPermissionResult(grantResults);
    }

    @Override
    protected void onStart() {
        super.onStart();
        tellPage(true);
    }

    @Override
    protected void onStop() {
        // The page may still count as visible (a drive being recorded): this is its only cue to
        // save the drive in progress before Android gets the chance to kill the app.
        tellPage(false);
        super.onStop();
    }

    private void tellPage(boolean visible) {
        if (web == null) return;
        try {
            web.evaluateJavascript("window.__obdNative&&window.__obdNative('app-state',{visible:"
                    + visible + "})", null);
        } catch (Exception ignored) {
            // the page is gone
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        completeFileChooser(null);
        if (bluetooth != null) bluetooth.shutdown();
        if (net != null) net.shutdown();
        // Nothing left to read with: the service and its wake lock must not outlive the page.
        RecordingService.setListener(null);
        if (background != null) background.shutdown();
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
