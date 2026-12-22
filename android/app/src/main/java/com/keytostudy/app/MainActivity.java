package com.keytostudy.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, File> incomingPdfFiles = new ConcurrentHashMap<>();

    private volatile boolean webAppReady = false;
    private volatile String pendingIncomingPdfJson = null;
    private volatile String pendingBackupContent = null;

    private final ActivityResultLauncher<Intent> createBackupLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            final String content = pendingBackupContent;
            pendingBackupContent = null;
            if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
                deliverBackupResult(false, "Backup export cancelled.");
                return;
            }
            if (content == null) {
                deliverBackupResult(false, "No backup content to write.");
                return;
            }
            final Uri targetUri = result.getData().getData();
            ioExecutor.execute(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(targetUri, "wt")) {
                    if (out == null) {
                        deliverBackupResult(false, "Could not open destination file for writing.");
                        return;
                    }
                    out.write(content.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    deliverBackupResult(true, "Backup saved.");
                } catch (Exception e) {
                    deliverBackupResult(false, e.getMessage() != null ? e.getMessage() : "Failed to write backup file.");
                }
            });
        });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        configureWebView();
        applySystemBars("light", "#e5e0d4", "#f5f2eb");

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv == null) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    return;
                }
                wv.evaluateJavascript(
                    "window.__onKeyToStudyBackPress ? window.__onKeyToStudyBackPress() : false;",
                    value -> {
                        if (!"true".equals(value)) {
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        }
                    }
                );
            }
        });

        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    public void onDestroy() {
        ioExecutor.shutdownNow();
        for (File f : incomingPdfFiles.values()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        incomingPdfFiles.clear();
        super.onDestroy();
    }

    private void configureWebView() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.addJavascriptInterface(new KeyToStudyBridge(), "KeyToStudyAndroid");
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri pdfUri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            pdfUri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pdfUri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                //noinspection deprecation
                pdfUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            }
        }
        if (pdfUri == null) return;

        final Uri finalUri = pdfUri;
        ioExecutor.execute(() -> {
            File cacheDir = new File(getCacheDir(), "incoming_pdfs");
            if (!cacheDir.exists() && !cacheDir.mkdirs()) {
                return;
            }
            String token = UUID.randomUUID().toString();
            File dest = new File(cacheDir, token + ".pdf");
            long totalBytes = 0;

            try (InputStream in = getContentResolver().openInputStream(finalUri);
                 FileOutputStream out = new FileOutputStream(dest)) {
                if (in == null) return;
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    totalBytes += read;
                }
                out.flush();

                String fileName = resolveDisplayName(finalUri);
                incomingPdfFiles.put(token, dest);

                JSONObject meta = new JSONObject();
                meta.put("token", token);
                meta.put("fileName", fileName);
                meta.put("size", totalBytes);
                final String payload = meta.toString();

                mainHandler.post(() -> {
                    if (webAppReady) {
                        dispatchIncomingPdf(payload);
                    } else {
                        pendingIncomingPdfJson = payload;
                    }
                });
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                dest.delete();
            }
        });
    }

    private String resolveDisplayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.trim().isEmpty()) {
                        return name.endsWith(".pdf") || name.endsWith(".PDF") ? name : name + ".pdf";
                    }
                }
            }
        } catch (Exception ignored) {
            // Fall through to URI path
        }
        String last = uri.getLastPathSegment();
        if (last != null && !last.trim().isEmpty()) {
            int slash = last.lastIndexOf('/');
            String base = slash >= 0 ? last.substring(slash + 1) : last;
            return base.endsWith(".pdf") || base.endsWith(".PDF") ? base : base + ".pdf";
        }
        return "Document.pdf";
    }

    private void dispatchIncomingPdf(String metaJson) {
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv == null) {
            pendingIncomingPdfJson = metaJson;
            return;
        }
        wv.evaluateJavascript(
            "window.__onKeyToStudyIncomingPdf && window.__onKeyToStudyIncomingPdf(" + metaJson + ");",
            null
        );
    }

    private void deliverBackupResult(boolean ok, String message) {
        mainHandler.post(() -> {
            WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (wv == null) return;
            String safeMsg = JSONObject.quote(message != null ? message : "");
            wv.evaluateJavascript(
                "window.__onKeyToStudyBackupResult && window.__onKeyToStudyBackupResult(" + ok + ", " + safeMsg + ");",
                null
            );
        });
    }

    @SuppressWarnings("deprecation")
    private void applySystemBars(String theme, String statusHex, String navHex) {
        mainHandler.post(() -> {
            Window window = getWindow();
            if (window == null) return;
            boolean isLight = "light".equals(theme);
            try {
                int navColor = Color.parseColor(navHex);
                window.getDecorView().setBackgroundColor(navColor);
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                    window.setStatusBarColor(Color.parseColor(statusHex));
                    window.setNavigationBarColor(navColor);
                }
            } catch (IllegalArgumentException ignored) {
                // Keep existing color if malformed hex passed
            }
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(isLight);
                controller.setAppearanceLightNavigationBars(isLight);
            }
        });
    }

    private final class KeyToStudyBridge {

        @JavascriptInterface
        public boolean isNativeAndroid() {
            return true;
        }

        @JavascriptInterface
        public void notifyAppReady() {
            webAppReady = true;
            mainHandler.post(() -> {
                String pending = pendingIncomingPdfJson;
                if (pending != null) {
                    pendingIncomingPdfJson = null;
                    dispatchIncomingPdf(pending);
                }
            });
        }

        @JavascriptInterface
        public void syncSystemBars(String theme, String statusHex, String navHex) {
            applySystemBars(theme, statusHex, navHex);
        }

        @JavascriptInterface
        public void saveTextFile(String fileName, String mimeType, String content) {
            pendingBackupContent = content;
            mainHandler.post(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "application/json");
                intent.putExtra(Intent.EXTRA_TITLE, fileName != null && !fileName.isEmpty() ? fileName : "key-to-study-backup.json");
                try {
                    createBackupLauncher.launch(intent);
                } catch (Exception e) {
                    pendingBackupContent = null;
                    deliverBackupResult(false, "No file manager available to save backup.");
                }
            });
        }

        @JavascriptInterface
        public String readIncomingPdfChunk(String token, int offset, int length) {
            File file = incomingPdfFiles.get(token);
            if (file == null || !file.exists() || offset < 0 || length <= 0) {
                return "";
            }
            int cappedLength = Math.min(length, 2 * 1024 * 1024);
            try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                if (offset >= raf.length()) return "";
                int toRead = (int) Math.min(cappedLength, raf.length() - offset);
                byte[] buf = new byte[toRead];
                raf.seek(offset);
                int read = raf.read(buf);
                if (read <= 0) return "";
                return Base64.encodeToString(buf, 0, read, Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void releaseIncomingPdf(String token) {
            File file = incomingPdfFiles.remove(token);
            if (file != null) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }
}
