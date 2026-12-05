package io.github.vittuu.obdlivre;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.JavascriptInterface;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Exports (CSV, JSON, reports) as real files: saved to Downloads/OBD Livre through MediaStore
 * (no storage permission needed on Android 10+), optionally followed by the Android share sheet.
 * Exposed to JavaScript as window.AndroidFiles; every method returns a JSON string
 * {ok, path} or {ok: false, error}. MediaStore renames a file whose name is taken
 * ("nome (1).csv"): path always names the file actually written.
 */
public final class FileBridge {
    private static final String TAG = "OBDLivre/Files";
    private static final String FOLDER = "OBD Livre";
    private static final String DIR = Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER;
    private final Activity activity;

    public FileBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public String saveText(String filename, String mime, String text) {
        JSONObject res = new JSONObject();
        try {
            Saved file = writeToDownloads(sanitize(filename), mime, text);
            res.put("ok", true);
            res.put("path", file.path);
        } catch (Exception e) {
            fail(res, e);
        }
        return res.toString();
    }

    @JavascriptInterface
    public String shareText(String filename, String mime, String text) {
        JSONObject res = new JSONObject();
        try {
            Saved file = writeToDownloads(sanitize(filename), mime, text);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(baseMime(mime));
            send.putExtra(Intent.EXTRA_STREAM, file.uri);
            send.putExtra(Intent.EXTRA_SUBJECT, file.name);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Compartilhar " + file.name);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.runOnUiThread(() -> {
                try {
                    activity.startActivity(chooser);
                } catch (Exception e) {
                    Log.w(TAG, "Compartilhamento indisponível", e);
                }
            });
            res.put("ok", true);
            res.put("path", file.path);
        } catch (Exception e) {
            fail(res, e);
        }
        return res.toString();
    }

    /** Writes the file (hidden while pending) and returns where MediaStore put it. */
    private Saved writeToDownloads(String name, String mime, String text) throws Exception {
        ContentResolver cr = activity.getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, baseMime(mime));
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, DIR);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IllegalStateException("não foi possível criar o arquivo em Downloads");
        try {
            try (OutputStream os = cr.openOutputStream(uri)) {
                if (os == null) throw new IllegalStateException("não foi possível abrir o arquivo");
                os.write(text == null ? new byte[0] : text.getBytes(StandardCharsets.UTF_8));
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
        } catch (Exception | Error e) {
            // Do not leave an empty or half-written entry behind in Downloads.
            try {
                cr.delete(uri, null, null);
            } catch (Exception ignored) {
                // best effort
            }
            throw e;
        }
        return locate(cr, uri, name);
    }

    /** Final name and folder of a saved file (MediaStore may have renamed it), for display. */
    private static Saved locate(ContentResolver cr, Uri uri, String requestedName) {
        String name = requestedName;
        String dir = DIR;
        String[] columns = {MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.RELATIVE_PATH};
        try (Cursor c = cr.query(uri, columns, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String n = c.getString(0);
                String p = c.getString(1);
                if (n != null && !n.trim().isEmpty()) name = n;
                if (p != null && !p.trim().isEmpty()) dir = p;
            }
        } catch (Exception e) {
            Log.w(TAG, "Não foi possível confirmar o nome do arquivo salvo", e);
        }
        while (dir.endsWith("/")) dir = dir.substring(0, dir.length() - 1); // "Download/OBD Livre/"
        return new Saved(uri, name, dir + "/" + name);
    }

    private static String baseMime(String mime) {
        if (mime == null || mime.trim().isEmpty()) return "text/plain";
        return mime.split(";")[0].trim();
    }

    private static String sanitize(String filename) {
        String s = filename == null ? "" : filename.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", "_").trim();
        return s.isEmpty() ? "obd-livre.txt" : s;
    }

    private static void fail(JSONObject res, Exception e) {
        try {
            res.put("ok", false);
            res.put("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        } catch (JSONException ignored) {
            // cannot happen
        }
    }

    /** A file saved to Downloads: content uri, final name and display path ("Download/OBD Livre/x.csv"). */
    private static final class Saved {
        final Uri uri;
        final String name;
        final String path;

        Saved(Uri uri, String name, String path) {
            this.uri = uri;
            this.name = name;
            this.path = path;
        }
    }
}
