package io.github.vittuu.obdlivre;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/**
 * Keeps a drive being recorded alive with the screen off. The reading loop itself stays in the
 * page (MainActivity's WebView), and three things are needed for it to go on:
 *
 * <ul>
 *   <li>this foreground service, so Android keeps the process out of the cached state (a cached
 *       process is frozen, which stops the WebView and the Bluetooth read thread alike);</li>
 *   <li>a partial wake lock, so the CPU does not suspend while the screen is off;</li>
 *   <li>the page still counting as visible to the WebView engine, which is
 *       {@link BackgroundWebView}'s job (a hidden page has its timers throttled to one per
 *       minute, and the reading loop needs one cycle every few seconds).</li>
 * </ul>
 *
 * It is started and stopped by {@link BackgroundBridge} on the page's request (a drive or a
 * recording in progress), and never runs on its own: killed and restarted by the system it would
 * have no page to read with, so it does not ask to be restarted and stops when the user swipes the
 * app away. The wake lock is released on every way out, the process dying included.
 */
public final class RecordingService extends Service {
    static final String TAG = "OBDLivre/REC";
    static final String ACTION_STOP = "io.github.vittuu.obdlivre.PARAR_GRAVACAO";
    /** Low importance: silent, no heads-up, just a line in the shade while the drive is recorded. */
    private static final String CHANNEL = "gravacao";
    private static final int NOTIFICATION_ID = 1;
    private static final String WAKE_TAG = "OBDLivre:gravacao";

    /** True while the service is in the foreground (written on the main thread, read from JS). */
    private static volatile boolean running = false;
    /** Told on the main thread whenever that changes (MainActivity, to follow it with the page). */
    private static Listener listener;

    private PowerManager.WakeLock wakeLock;

    /** Whoever has to follow the service going up and down. */
    interface Listener {
        void onRecordingChanged(boolean recording);
    }

    /** True when the service is holding the process in the foreground right now. */
    static boolean isRunning() {
        return running;
    }

    /** Main thread: one listener at a time (the Activity, for as long as it lives). */
    static void setListener(Listener l) {
        listener = l;
        if (l != null) l.onRecordingChanged(running);
    }

    /**
     * Starts (or refreshes) the service. False when Android refused it — typically a start from
     * the background on Android 12+; the caller then tells the user to keep the screen on.
     */
    static boolean start(Context ctx) {
        try {
            ctx.startForegroundService(new Intent(ctx, RecordingService.class));
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Android recusou iniciar o serviço de envio", e);
            return false;
        }
    }

    /** Stops the service (no-op when it is not running). */
    static void stop(Context ctx) {
        try {
            Intent i = new Intent(ctx, RecordingService.class);
            i.setAction(ACTION_STOP);
            ctx.startService(i);
        } catch (Exception e) {
            // Not running, or the app is being torn down: stopService as a last resort.
            try {
                ctx.stopService(new Intent(ctx, RecordingService.class));
            } catch (Exception ignored) {
                // nothing to stop
            }
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null; // the page talks to it through BackgroundBridge, not through a binding
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopNow();
            return START_NOT_STICKY;
        }
        try {
            startForeground(NOTIFICATION_ID, buildNotification(),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } catch (Exception e) {
            // e.g. ForegroundServiceStartNotAllowedException, or the type is not allowed here.
            Log.w(TAG, "Não foi possível ir para o primeiro plano", e);
            stopNow();
            return START_NOT_STICKY;
        }
        acquireWakeLock();
        setRunning(true);
        return START_NOT_STICKY;
    }

    /** The app was swiped away: its page is gone, so there is nothing left to read. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopNow();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        setRunning(false);
        releaseWakeLock(); // also the only path left when Android stops the service itself
        super.onDestroy();
    }

    private void stopNow() {
        setRunning(false);
        releaseWakeLock();
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
            // was not in the foreground
        }
        stopSelf();
    }

    /**
     * Main thread: the real state, whatever the page asked for. startForeground can still fail
     * after Android accepted the start, so the listener goes by this and not by the request.
     */
    private static void setRunning(boolean on) {
        if (running == on) return;
        running = on;
        Listener l = listener;
        if (l != null) l.onRecordingChanged(on);
    }

    // ------------------------------------------------------------------------------- wake lock

    /**
     * Partial wake lock: the screen may turn off, the CPU may not. Held only while the service is,
     * and with no timeout — a drive can last hours, and every way out releases it (stopNow,
     * onDestroy, or the process dying with the lock).
     */
    private void acquireWakeLock() {
        if (wakeLock != null) return;
        try {
            PowerManager pm = getSystemService(PowerManager.class);
            if (pm == null) return;
            PowerManager.WakeLock w = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_TAG);
            w.setReferenceCounted(false);
            w.acquire();
            wakeLock = w;
        } catch (Exception e) {
            Log.w(TAG, "Wake lock indisponível", e); // the service still keeps the process alive
        }
    }

    private void releaseWakeLock() {
        PowerManager.WakeLock w = wakeLock;
        wakeLock = null;
        if (w == null) return;
        try {
            if (w.isHeld()) w.release();
        } catch (Exception ignored) {
            // already released
        }
    }

    // ------------------------------------------------------------------------------- notification

    private Notification buildNotification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel c = new NotificationChannel(
                    CHANNEL, "Envio da viagem", NotificationManager.IMPORTANCE_LOW);
            c.setDescription("Aviso discreto enquanto o app lê o carro e envia as leituras para o servidor.");
            c.setShowBadge(false);
            c.enableVibration(false);
            c.setSound(null, null);
            nm.createNotificationChannel(c);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setAction(Intent.ACTION_MAIN);
        open.addCategory(Intent.CATEGORY_LAUNCHER); // brings the app back instead of starting over
        PendingIntent tap = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Enviando para o servidor")
                .setContentText("Pode apagar a tela: o OBD Livre continua lendo o carro e enviando as leituras.")
                .setContentIntent(tap)
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .build();
    }
}
