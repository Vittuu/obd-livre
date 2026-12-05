package io.github.vittuu.obdlivre;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Exports (CSV, JSON, reports) as real files: saved to Downloads/OBD Livre through MediaStore
 * (no storage permission needed on Android 10+), optionally followed by the Android share sheet.
 * Exposed to JavaScript as window.AndroidFiles; every method returns a JSON string.
 */
public final class FileBridge {
    private static final String FOLDER = "OBD Livre";
    private final Activity activity;

    public FileBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public String saveText(String filename, String mime, String text) {
        JSONObject res = new JSONObject();
        try {
            String name = sanitize(filename);
            writeToDownloads(name, mime, text);
            res.put("ok", true);
            res.put("path", Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER + "/" + name);
        } catch (Exception e) {
            fail(res, e);
        }
        return res.toString();
    }

    @JavascriptInterface
    public String shareText(String filename, String mime, String text) {
        JSONObject res = new JSONObject();
        try {
            String name = sanitize(filename);
            Uri uri = writeToDownloads(name, mime, text);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(baseMime(mime));
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, name);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Compartilhar " + name);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.runOnUiThread(() -> activity.startActivity(chooser));
            res.put("ok", true);
            res.put("path", Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER + "/" + name);
        } catch (Exception e) {
            fail(res, e);
        }
        return res.toString();
    }

    private Uri writeToDownloads(String name, String mime, String text) throws Exception {
        ContentResolver cr = activity.getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, baseMime(mime));
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IllegalStateException("não foi possível criar o arquivo em Downloads");
        try (OutputStream os = cr.openOutputStream(uri)) {
            if (os == null) throw new IllegalStateException("não foi possível abrir o arquivo");
            os.write(text == null ? new byte[0] : text.getBytes(StandardCharsets.UTF_8));
        }
        ContentValues done = new ContentValues();
        done.put(MediaStore.MediaColumns.IS_PENDING, 0);
        cr.update(uri, done, null, null);
        return uri;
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
}
