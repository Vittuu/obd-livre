package io.github.vittuu.obdlivre;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.provider.Settings;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;

/** Small app-level helpers exposed to JavaScript as window.AndroidApp. */
public final class AppBridge {
    private final Activity activity;

    public AppBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public String version() {
        try {
            PackageInfo p = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            return p.versionName == null ? "" : p.versionName;
        } catch (Exception e) {
            return "";
        }
    }

    /** Keeps the screen on while connected to the car (live reading pauses when it turns off). */
    @JavascriptInterface
    public void setKeepScreenOn(boolean on) {
        activity.runOnUiThread(() -> {
            if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    /** Opens this app's system settings (to grant a permission denied with "don't ask again"). */
    @JavascriptInterface
    public void openAppSettings() {
        activity.runOnUiThread(() -> {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", activity.getPackageName(), null));
                activity.startActivity(i);
            } catch (Exception ignored) {
                // settings screen unavailable
            }
        });
    }
}
