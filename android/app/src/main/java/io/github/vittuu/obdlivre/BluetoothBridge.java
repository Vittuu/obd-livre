package io.github.vittuu.obdlivre;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * Bluetooth Classic (SPP/RFCOMM) link to an ELM327 adapter, exposed to JavaScript as
 * window.AndroidBluetooth. Events go back to the page through window.__obdNative(type, payload):
 * "open" {session, ok, code, message, name}, "data" {s: session, d: "<text>"},
 * "close" {session, message}, "permission" {granted}.
 *
 * Every link has a session number: connect() starts a new session and returns its number, and
 * every open/data/close event carries it, so the page ignores events of a connection it already
 * gave up. disconnect() and a new connect() end the current session: they close its socket, also
 * the socket of a connection attempt still in progress (which aborts the blocking connect()).
 *
 * Cheap ELM327 clones are picky, so connect() tries three socket types in order: secure SPP,
 * insecure SPP and the hidden createRfcommSocket(1) used by most OBD apps as a last resort.
 */
public final class BluetoothBridge {
    private static final String TAG = "OBDLivre/BT";
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private final Activity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    /** Connects, then runs the read loop of the current link (one link at a time). */
    private final ExecutorService connector = Executors.newSingleThreadExecutor();
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();

    // Guarded by lock.
    private BluetoothSocket socket;
    /** Socket of the connection attempt in progress: closing it aborts its blocking connect(). */
    private BluetoothSocket connecting;
    private OutputStream out;
    /**
     * Current link number, incremented on every connect/disconnect/link loss. Events carry it and
     * threads of an ended session never emit events.
     */
    private int session = 0;
    private volatile boolean destroyed = false;
    /** A BLUETOOTH_CONNECT request is on screen (main thread only). */
    private boolean permissionPending = false;

    public BluetoothBridge(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    // ------------------------------------------------------------------------------- queries

    @JavascriptInterface
    public String status() {
        JSONObject o = new JSONObject();
        try {
            BluetoothAdapter a = adapter();
            boolean enabled = false;
            try {
                enabled = a != null && a.isEnabled();
            } catch (SecurityException ignored) {
                // some builds require the runtime permission even for this query
            }
            o.put("supported", a != null);
            o.put("enabled", enabled);
            o.put("permission", hasPermission());
            o.put("connected", isConnected());
            o.put("sdk", Build.VERSION.SDK_INT);
        } catch (JSONException ignored) {
            // cannot happen with these value types
        }
        return o.toString();
    }

    /**
     * Asks for BLUETOOTH_CONNECT (Android 12+); the answer arrives as a "permission" event. While a
     * request is on screen, further calls wait for its answer instead of starting another one:
     * Android would answer an overlapping request at once with an empty result.
     */
    @JavascriptInterface
    public void requestPermission() {
        main.post(() -> {
            if (destroyed) return;
            if (hasPermission()) {
                emit("permission", "{\"granted\":true}");
                return;
            }
            if (permissionPending) return;
            permissionPending = true;
            activity.requestPermissions(
                    new String[]{Manifest.permission.BLUETOOTH_CONNECT}, MainActivity.REQ_BLUETOOTH);
        });
    }

    /**
     * Main thread: result of the permission request. An empty result means the request was
     * interrupted, not denied: the page gets the current permission state.
     */
    void onPermissionResult(int[] grantResults) {
        permissionPending = false;
        boolean granted = (grantResults != null && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED) || hasPermission();
        emit("permission", granted ? "{\"granted\":true}" : "{\"granted\":false}");
    }

    @JavascriptInterface
    public String pairedDevices() {
        JSONObject res = new JSONObject();
        try {
            BluetoothAdapter a = adapter();
            if (a == null) return error(res, "NOT_SUPPORTED");
            if (!hasPermission()) return error(res, "PERMISSION_DENIED");
            if (!a.isEnabled()) return error(res, "BLUETOOTH_OFF");
            JSONArray list = new JSONArray();
            Set<BluetoothDevice> bonded = a.getBondedDevices();
            if (bonded != null) {
                for (BluetoothDevice d : bonded) {
                    JSONObject j = new JSONObject();
                    j.put("name", deviceName(d));
                    j.put("address", d.getAddress());
                    j.put("type", d.getType());
                    list.put(j);
                }
            }
            res.put("ok", true);
            res.put("devices", list);
            return res.toString();
        } catch (SecurityException e) {
            return error(res, "PERMISSION_DENIED");
        } catch (JSONException e) {
            return error(res, "UNKNOWN");
        }
    }

    @JavascriptInterface
    public void openSettings() {
        main.post(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));
            } catch (Exception e) {
                Log.w(TAG, "Configurações de Bluetooth indisponíveis", e);
            }
        });
    }

    // ------------------------------------------------------------------------------- link

    /**
     * Connects to a paired adapter in the background and returns the session number of the new
     * link; its "open" event tells the outcome. Ends the current session first (closes its link or
     * aborts its connection attempt).
     */
    @JavascriptInterface
    public int connect(String address) {
        final int mySession;
        synchronized (lock) {
            closeLocked();
            mySession = ++session;
        }
        try {
            connector.execute(() -> doConnect(address, mySession));
        } catch (RejectedExecutionException e) {
            Log.w(TAG, "Bluetooth já encerrado", e); // the Activity is being destroyed
        }
        return mySession;
    }

    @JavascriptInterface
    public void write(String data) {
        final OutputStream o;
        final int mySession;
        synchronized (lock) {
            o = out;
            mySession = session;
        }
        if (o == null || data == null) return;
        final byte[] bytes = data.getBytes(StandardCharsets.ISO_8859_1);
        writer.execute(() -> {
            try {
                o.write(bytes);
                o.flush();
            } catch (IOException e) {
                dropLink(mySession, "Falha ao enviar dados ao adaptador: " + e.getMessage());
            }
        });
    }

    /**
     * Ends the current session on the page's request: closes the link, or aborts the connection
     * attempt in progress. No event is sent (the page fires its own close event).
     */
    @JavascriptInterface
    public void disconnect() {
        synchronized (lock) {
            closeLocked();
            session++;
        }
    }

    private void doConnect(String address, int mySession) {
        BluetoothAdapter a = adapter();
        if (a == null) {
            emitOpen(mySession, false, "NOT_SUPPORTED", "Este aparelho não tem Bluetooth.", null);
            return;
        }
        if (!hasPermission()) {
            emitOpen(mySession, false, "PERMISSION_DENIED", "Sem permissão para usar o Bluetooth.", null);
            return;
        }
        try {
            if (!a.isEnabled()) {
                emitOpen(mySession, false, "BLUETOOTH_OFF", "O Bluetooth do celular está desligado.", null);
                return;
            }
        } catch (SecurityException e) {
            emitOpen(mySession, false, "PERMISSION_DENIED", "Sem permissão para usar o Bluetooth.", null);
            return;
        }
        try {
            a.cancelDiscovery(); // a running scan makes RFCOMM connections slow or fail
        } catch (SecurityException ignored) {
            // needs BLUETOOTH_SCAN on Android 12+; not required to connect
        }

        BluetoothDevice device;
        try {
            device = a.getRemoteDevice(address);
        } catch (IllegalArgumentException e) {
            emitOpen(mySession, false, "NO_DEVICE", "Endereço Bluetooth inválido.", null);
            return;
        }

        BluetoothSocket connected = null;
        String lastError = "";
        for (int attempt = 0; attempt < 3 && connected == null; attempt++) {
            BluetoothSocket candidate = null;
            try {
                candidate = createSocket(device, attempt);
                synchronized (lock) {
                    if (mySession != session || destroyed) {
                        closeQuietly(candidate); // the page gave up meanwhile
                        return;
                    }
                    // disconnect() or a new connect() closes it, which aborts candidate.connect().
                    connecting = candidate;
                }
                candidate.connect();
                connected = candidate;
            } catch (IOException | SecurityException | ReflectiveOperationException e) {
                closeQuietly(candidate);
                synchronized (lock) {
                    if (connecting == candidate) connecting = null;
                }
                if (!isCurrent(mySession)) return; // aborted by the page: nothing to report
                lastError = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                Log.w(TAG, "Tentativa " + (attempt + 1) + " falhou: " + lastError);
            }
        }
        if (connected == null) {
            emitOpen(mySession, false, "CONNECT_FAILED", lastError, null);
            return;
        }

        InputStream in;
        synchronized (lock) {
            if (connecting == connected) connecting = null;
            if (mySession != session || destroyed) {
                closeQuietly(connected);
                return;
            }
            try {
                in = connected.getInputStream();
                out = connected.getOutputStream();
                socket = connected;
            } catch (IOException e) {
                closeQuietly(connected);
                out = null;
                emitOpen(mySession, false, "CONNECT_FAILED", String.valueOf(e.getMessage()), null);
                return;
            }
        }
        emitOpen(mySession, true, null, null, deviceName(device));
        readLoop(in, mySession);
    }

    private BluetoothSocket createSocket(BluetoothDevice d, int attempt)
            throws IOException, ReflectiveOperationException {
        if (attempt == 0) return d.createRfcommSocketToServiceRecord(SPP);
        if (attempt == 1) return d.createInsecureRfcommSocketToServiceRecord(SPP);
        Method m = d.getClass().getMethod("createRfcommSocket", int.class);
        return (BluetoothSocket) m.invoke(d, 1);
    }

    private void readLoop(InputStream in, int mySession) {
        byte[] buf = new byte[1024];
        try {
            while (true) {
                int n = in.read(buf);
                if (n < 0) throw new IOException("fim da conexão");
                if (n > 0) {
                    if (!isCurrent(mySession)) return;
                    String text = new String(buf, 0, n, StandardCharsets.ISO_8859_1);
                    emit("data", "{\"s\":" + mySession + ",\"d\":" + JSONObject.quote(text) + "}");
                }
            }
        } catch (IOException e) {
            dropLink(mySession, "A conexão Bluetooth com o adaptador caiu.");
        }
    }

    /** Link lost (not requested by the page): close it and tell the page once. */
    private void dropLink(int mySession, String message) {
        boolean current;
        synchronized (lock) {
            current = mySession == session && !destroyed;
            if (current) {
                closeLocked();
                session++;
            }
        }
        if (!current) return;
        JSONObject o = new JSONObject();
        try {
            o.put("session", mySession);
            o.put("message", message);
        } catch (JSONException ignored) {
            // cannot happen
        }
        emit("close", o.toString());
    }

    void shutdown() {
        destroyed = true;
        synchronized (lock) {
            closeLocked();
            session++;
        }
        connector.shutdownNow();
        writer.shutdownNow();
    }

    // ------------------------------------------------------------------------------- helpers

    private BluetoothAdapter adapter() {
        BluetoothManager bm = activity.getSystemService(BluetoothManager.class);
        return bm == null ? null : bm.getAdapter();
    }

    private boolean hasPermission() {
        if (Build.VERSION.SDK_INT < 31) return true;
        return activity.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isConnected() {
        synchronized (lock) {
            return socket != null && socket.isConnected();
        }
    }

    private boolean isCurrent(int mySession) {
        synchronized (lock) {
            return mySession == session && !destroyed;
        }
    }

    /** Closes the link and the connection attempt in progress (callers then end the session). */
    private void closeLocked() {
        if (connecting != null) {
            closeQuietly(connecting); // makes a connect() blocked in the connector thread fail now
            connecting = null;
        }
        if (socket != null) {
            closeQuietly(socket);
            socket = null;
        }
        out = null;
    }

    private static void closeQuietly(BluetoothSocket s) {
        if (s == null) return;
        try {
            s.close();
        } catch (IOException ignored) {
            // already closed
        }
    }

    private static String deviceName(BluetoothDevice d) {
        try {
            String n = d.getName();
            return n == null ? "" : n;
        } catch (SecurityException e) {
            return "";
        }
    }

    private static String error(JSONObject res, String code) {
        try {
            res.put("ok", false);
            res.put("error", code);
        } catch (JSONException ignored) {
            // cannot happen
        }
        return res.toString();
    }

    private void emitOpen(int mySession, boolean ok, String code, String message, String name) {
        if (!isCurrent(mySession)) return;
        JSONObject o = new JSONObject();
        try {
            o.put("session", mySession);
            o.put("ok", ok);
            if (code != null) o.put("code", code);
            if (message != null) o.put("message", message);
            if (name != null) o.put("name", name);
        } catch (JSONException ignored) {
            // cannot happen
        }
        emit("open", o.toString());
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
