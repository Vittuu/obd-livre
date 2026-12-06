package io.github.vittuu.obdlivre;

import android.content.Context;
import android.view.View;
import android.webkit.WebView;

/**
 * The app's WebView, with one addition: while a drive is being recorded it keeps telling the
 * WebView engine that the page is visible, even after the Activity stops (screen off, or another
 * app in front).
 *
 * Why it is needed: the reading loop lives in the page, and Chromium throttles timers of a hidden
 * page to one wake-up per second — and, after a few minutes hidden, to one per minute. The trip
 * computer stops adding distance when more than 5 s pass between samples, so a throttled page
 * means the kilometres of the rest of the route are lost (they come back from the API as
 * "kmWithoutApp"). Window visibility is what the engine goes by, so not passing the "gone" on
 * keeps the loop running at full speed.
 *
 * It is only on while {@link RecordingService} is: a page that never goes hidden would also never
 * stop working for nothing, so the flag follows the recording and is dropped as soon as it ends
 * (the engine is then told the real state right away).
 */
public final class BackgroundWebView extends WebView {
    private boolean keepPageVisible = false;
    /** The window visibility Android last reported (what the engine should see when off). */
    private int windowVisibility = View.VISIBLE;

    public BackgroundWebView(Context context) {
        super(context);
    }

    /** Main thread: hold the page "visible" through the Activity stopping, or stop holding it. */
    void setKeepPageVisible(boolean on) {
        if (keepPageVisible == on) return;
        keepPageVisible = on;
        if (windowVisibility == View.VISIBLE) return; // nothing to hide or to reveal right now
        super.onWindowVisibilityChanged(on ? View.VISIBLE : windowVisibility);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        windowVisibility = visibility;
        super.onWindowVisibilityChanged(keepPageVisible ? View.VISIBLE : visibility);
    }
}
