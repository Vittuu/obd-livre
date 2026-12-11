package io.github.vittuu.obdlivre;

import android.Manifest;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Recording with the screen off, exposed to JavaScript as window.AndroidBackground. The page asks
 * for it while there is something to collect (a drive or a recording in progress) and gives it up
 * when there is not: start() puts {@link RecordingService} in the foreground (process kept alive +
 * partial wake lock), stop() takes it down. Holding the page visible to the WebView engine
 * ({@link BackgroundWebView}) follows the service itself, not this request — Android can still
 * refuse the foreground service after accepting the start.
 *
 * The notification permission (Android 13+) is only asked for when the first drive starts, never
 * when the app opens: requestNotifications() answers with
 * window.__obdNative("notifications", {granted}). Denied, the recording still goes on — only the
 * "Enviando para o servidor" line in the shade is left out — so the page just says so once.
 *
 * Whether the service is up is not for start() to answer: the page is told as
 * window.__obdNative("background-state", {running}) whenever it really changes
 * ({@link #onRecordingChanged}), so a promotion that failed, or a service the system stopped in
 * the middle of the drive, reaches the page instead of leaving it saying all is well.
 */
public final class BackgroundBridge {
    private final MainActivity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());

    /** A POST_NOTIFICATIONS request is on screen (main thread only). */
    private boolean permissionPending = false;
    private volatile boolean destroyed = false;

    public BackgroundBridge(MainActivity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    /** { supported, running, notifications, sdk } */
    @JavascriptInterface
    public String status() {
        JSONObject o = new JSONObject();
        try {
            o.put("supported", true);
            o.put("running", RecordingService.isRunning());
            o.put("notifications", notificationsAllowed());
            o.put("sdk", Build.VERSION.SDK_INT);
        } catch (JSONException ignored) {
            // cannot happen with these value types
        }
        return o.toString();
    }

    /**
     * Starts recording in the background. { ok: false, code: "SERVICE_DENIED" } when Android
     * refused the foreground service (a start from the background on Android 12+): the page then
     * works as before and asks the user to keep the screen on.
     *
     * ok only means the start was accepted. The service is promoted to the foreground afterwards
     * and that can still fail, so the page waits for the "background-state" event before telling
     * the user the phone can be put away.
     */
    @JavascriptInterface
    public String start() {
        final boolean ok = RecordingService.start(activity);
        JSONObject o = new JSONObject();
        try {
            o.put("ok", ok);
            if (!ok) o.put("code", "SERVICE_DENIED");
        } catch (JSONException ignored) {
            // cannot happen
        }
        return o.toString();
    }

    /**
     * Main thread ({@link RecordingService.Listener}): the service really went up or came down.
     * This — not what start() answered — is the state the page shows and warns about.
     */
    void onRecordingChanged(boolean running) {
        emit("background-state", running ? "{\"running\":true}" : "{\"running\":false}");
    }

    @JavascriptInterface
    public void stop() {
        RecordingService.stop(activity);
        main.post(() -> activity.setPageAlwaysVisible(false)); // also when there was no service
    }

    /**
     * Asks for POST_NOTIFICATIONS (Android 13+); the answer arrives as a "notifications" event.
     * While a request is on screen, further calls wait for its answer instead of starting another
     * one (Android would answer an overlapping request at once with an empty result). Below
     * Android 13 there is nothing to ask: the current state is the answer.
     */
    @JavascriptInterface
    public void requestNotifications() {
        main.post(() -> {
            if (notificationsAllowed() || Build.VERSION.SDK_INT < 33) {
                emit("notifications", notificationsAllowed() ? "{\"granted\":true}" : "{\"granted\":false}");
                return;
            }
            if (permissionPending) return;
            permissionPending = true;
            activity.requestPermissions(
                    new String[]{Manifest.permission.POST_NOTIFICATIONS}, MainActivity.REQ_NOTIFICATIONS);
        });
    }

    /**
     * Main thread: result of the permission request. An empty result means the request was
     * interrupted, not denied: the page gets the current state.
     */
    void onPermissionResult(int[] grantResults) {
        permissionPending = false;
        boolean granted = (grantResults != null && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED) || notificationsAllowed();
        emit("notifications", granted ? "{\"granted\":true}" : "{\"granted\":false}");
    }

    /** True when the "Enviando para o servidor" notification can be shown (Android 13+: the permission). */
    private boolean notificationsAllowed() {
        try {
            NotificationManager nm = activity.getSystemService(NotificationManager.class);
            return nm != null && nm.areNotificationsEnabled();
        } catch (Exception e) {
            return false;
        }
    }

    /** The Activity is being destroyed: no more events, and nothing left to record with. */
    void shutdown() {
        destroyed = true;
        RecordingService.stop(activity);
    }

    /** Runs window.__obdNative(type, payload) on the UI thread; payload is JSON/JS literal text. */
    private void emit(String type, String payload) {
        if (destroyed) return;
        final String js = "window.__obdNative&&window.__obdNative(" + JSONObject.quote(type) + "," + payload + ")";
        main.post(() -> {
            if (!destroyed) web.evaluateJavascript(js, null);
        });
    }
}
