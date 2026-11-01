package com.digiroys.digicom;

import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import com.android.installreferrer.api.InstallReferrerClient;
import com.android.installreferrer.api.InstallReferrerStateListener;
import com.android.installreferrer.api.ReferrerDetails;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {

    private static final String PREFS_NAME = "digicom_referrer_prefs";
    private static final String KEY_REFERRER_CHECKED = "referrer_checked";
    private static final String KEY_PENDING_INVITE = "pending_invite";
    private static final String STAGE_SHARE_ENDPOINT = "https://chat.digiroys.com/api/native-share-stage";

    private boolean mTwaLaunched = false;
    private boolean mIsProcessingShare = false;
    private boolean mWasShareIntent = false;
    private String mStagedShareSp = null;

    private static class StagedFile {
        final File tempFile;
        final String displayName;
        final String mimeType;

        StagedFile(File tempFile, String displayName, String mimeType) {
            this.tempFile = tempFile;
            this.displayName = displayName;
            this.mimeType = mimeType;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Intent incomingIntent = getIntent();
        List<StagedFile> capturedShareFiles = null;
        String capturedTitle = null;
        String capturedText = null;

        if (isIncomingShareIntent(incomingIntent)) {
            mWasShareIntent = true;
            mIsProcessingShare = true;

            capturedTitle = incomingIntent.getStringExtra(Intent.EXTRA_SUBJECT);
            capturedText = incomingIntent.getStringExtra(Intent.EXTRA_TEXT);
            capturedShareFiles = captureSharedStreamsImmediately(incomingIntent);

            // Prevent androidbrowserhelper's super.onCreate() from calling restartInNewTask(),
            // which would otherwise finish() this Activity and drop the share when DigiCom is already open
            // or revoke temporary content:// URI read grants.
            incomingIntent.setAction(Intent.ACTION_VIEW);
            incomingIntent.removeExtra(Intent.EXTRA_STREAM);
            incomingIntent.setClipData(null);
            int flags = incomingIntent.getFlags();
            flags = (flags | Intent.FLAG_ACTIVITY_NEW_TASK) & ~Intent.FLAG_ACTIVITY_NEW_DOCUMENT;
            incomingIntent.setFlags(flags);
            setIntent(incomingIntent);
        }

        super.onCreate(savedInstanceState);

        if (isFinishing()) {
            return;
        }

        if (!isTaskRoot()) {
            Intent intent = getIntent();
            if (intent != null && intent.hasCategory(Intent.CATEGORY_LAUNCHER) && Intent.ACTION_MAIN.equals(intent.getAction())) {
                finish();
                return;
            }
        }

        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT);
        } else {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }

        if (mIsProcessingShare) {
            stageShareAndLaunchAsync(capturedShareFiles, capturedTitle, capturedText);
        } else if (!isReferrerChecked()) {
            fetchPlayInstallReferrerAndLaunch();
        } else {
            warmupAndLaunchTwa();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (isIncomingShareIntent(intent)) {
            setIntent(intent);
            mTwaLaunched = false;
            mWasShareIntent = true;
            mIsProcessingShare = true;
            String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            List<StagedFile> files = captureSharedStreamsImmediately(intent);
            stageShareAndLaunchAsync(files, title, text);
        }
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        return false;
    }

    private boolean isIncomingShareIntent(Intent intent) {
        if (intent == null) {
            return false;
        }
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private List<StagedFile> captureSharedStreamsImmediately(Intent intent) {
        List<StagedFile> result = new ArrayList<>();
        if (intent == null) {
            return result;
        }

        List<Uri> uris = new ArrayList<>();
        String action = intent.getAction();
        try {
            if (Intent.ACTION_SEND.equals(action)) {
                Uri singleUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (singleUri != null) {
                    uris.add(singleUri);
                }
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
                ArrayList<Uri> multiUris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (multiUris != null) {
                    for (Uri u : multiUris) {
                        if (u != null && !uris.contains(u)) {
                            uris.add(u);
                        }
                    }
                }
            }

            ClipData clipData = intent.getClipData();
            if (clipData != null) {
                for (int i = 0; i < clipData.getItemCount(); i++) {
                    ClipData.Item item = clipData.getItemAt(i);
                    if (item != null && item.getUri() != null) {
                        Uri u = item.getUri();
                        if (!uris.contains(u)) {
                            uris.add(u);
                        }
                    }
                }
            }
        } catch (Exception ignored) {}

        ContentResolver resolver = getContentResolver();
        String fallbackIntentMime = intent.getType();
        int maxFiles = Math.min(uris.size(), 5);

        for (int i = 0; i < maxFiles; i++) {
            Uri uri = uris.get(i);
            if (uri == null) continue;
            try {
                String mimeType = resolver.getType(uri);
                if (mimeType == null || mimeType.trim().isEmpty() || mimeType.endsWith("/*")) {
                    mimeType = (fallbackIntentMime != null && !fallbackIntentMime.endsWith("/*"))
                            ? fallbackIntentMime
                            : "image/jpeg";
                }

                String displayName = queryDisplayName(resolver, uri);
                String ext = resolveSafeExtension(displayName, mimeType);
                if (displayName == null || displayName.trim().isEmpty()) {
                    displayName = "partage_" + (i + 1) + ext;
                } else if (!displayName.contains(".")) {
                    displayName = displayName + ext;
                }

                File tempFile = new File(
                        getCacheDir(),
                        "digicom_share_" + System.currentTimeMillis() + "_" + i + ext
                );

                InputStream in = resolver.openInputStream(uri);
                if (in != null) {
                    FileOutputStream out = new FileOutputStream(tempFile);
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                    }
                    out.flush();
                    out.close();
                    in.close();

                    if (tempFile.exists() && tempFile.length() > 0) {
                        result.add(new StagedFile(tempFile, displayName, mimeType));
                    } else {
                        tempFile.delete();
                    }
                }
            } catch (Exception ignored) {}
        }

        return result;
    }

    private String queryDisplayName(ContentResolver resolver, Uri uri) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.trim().isEmpty()) {
                        return name.trim();
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Exception ignored) {}
            }
        }
        String lastSeg = uri.getLastPathSegment();
        if (lastSeg != null && lastSeg.contains(".")) {
            return lastSeg;
        }
        return null;
    }

    private String resolveSafeExtension(String displayName, String mimeType) {
        if (displayName != null) {
            int dot = displayName.lastIndexOf('.');
            if (dot >= 0 && dot < displayName.length() - 1) {
                String ext = displayName.substring(dot).toLowerCase();
                if (ext.length() <= 6) {
                    return ext;
                }
            }
        }
        if (mimeType != null) {
            String m = mimeType.toLowerCase();
            if (m.contains("jpeg") || m.contains("jpg")) return ".jpg";
            if (m.contains("png")) return ".png";
            if (m.contains("webp")) return ".webp";
            if (m.contains("gif")) return ".gif";
            if (m.contains("pdf")) return ".pdf";
            if (m.contains("mp4")) return ".mp4";
            if (m.contains("webm")) return ".webm";
            if (m.contains("quicktime") || m.contains("mov")) return ".mov";
            if (m.contains("mpeg") || m.contains("mp3")) return ".mp3";
            if (m.contains("ogg") || m.contains("opus")) return ".ogg";
            if (m.contains("m4a") || m.contains("aac")) return ".m4a";
            if (m.contains("wav")) return ".wav";
            String guessed = MimeTypeMap.getSingleton().getExtensionFromMimeType(m);
            if (guessed != null && !guessed.isEmpty()) {
                return "." + guessed.toLowerCase();
            }
        }
        return ".jpg";
    }

    private void stageShareAndLaunchAsync(
            final List<StagedFile> files,
            final String title,
            final String text
    ) {
        final Handler mainHandler = new Handler(Looper.getMainLooper());
        final Runnable safetyLaunch = new Runnable() {
            @Override
            public void run() {
                mIsProcessingShare = false;
                launchTwaOnce();
            }
        };
        mainHandler.postDelayed(safetyLaunch, 12000);

        new Thread(new Runnable() {
            @Override
            public void run() {
                String spResult = null;
                HttpURLConnection conn = null;
                try {
                    String boundary = "----DigiComNativeShare" + System.currentTimeMillis();
                    URL url = new URL(STAGE_SHARE_ENDPOINT);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(10000);
                    conn.setUseCaches(false);
                    conn.setDoOutput(true);
                    conn.setDoInput(true);
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

                    DataOutputStream out = new DataOutputStream(conn.getOutputStream());

                    if (title != null && !title.trim().isEmpty()) {
                        writeFormField(out, boundary, "title", title.trim());
                    }
                    if (text != null && !text.trim().isEmpty()) {
                        writeFormField(out, boundary, "text", text.trim());
                    }

                    if (files != null) {
                        for (StagedFile sf : files) {
                            if (sf != null && sf.tempFile != null && sf.tempFile.exists()) {
                                writeFileField(out, boundary, "media", sf);
                            }
                        }
                    }

                    out.writeBytes("--" + boundary + "--\r\n");
                    out.flush();
                    out.close();

                    int status = conn.getResponseCode();
                    if (status >= 200 && status < 300) {
                        InputStream respIn = conn.getInputStream();
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = respIn.read(buf)) != -1) {
                            baos.write(buf, 0, n);
                        }
                        respIn.close();
                        String bodyStr = new String(baos.toByteArray(), "UTF-8");
                        JSONObject json = new JSONObject(bodyStr);
                        if (json.has("sp")) {
                            spResult = json.getString("sp");
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) {
                        try { conn.disconnect(); } catch (Exception ignored) {}
                    }
                    if (files != null) {
                        for (StagedFile sf : files) {
                            if (sf != null && sf.tempFile != null) {
                                try { sf.tempFile.delete(); } catch (Exception ignored) {}
                            }
                        }
                    }
                }

                final String finalSp = spResult;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        mainHandler.removeCallbacks(safetyLaunch);
                        mStagedShareSp = finalSp;
                        mIsProcessingShare = false;
                        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                                .edit()
                                .putBoolean(KEY_REFERRER_CHECKED, true)
                                .apply();
                        launchTwaOnce();
                    }
                });
            }
        }).start();
    }

    private void writeFormField(DataOutputStream out, String boundary, String name, String value)
            throws Exception {
        out.writeBytes("--" + boundary + "\r\n");
        out.writeBytes("Content-Disposition: form-data; name=\"" + name + "\"\r\n");
        out.writeBytes("Content-Type: text/plain; charset=UTF-8\r\n\r\n");
        out.write(value.getBytes("UTF-8"));
        out.writeBytes("\r\n");
    }

    private void writeFileField(DataOutputStream out, String boundary, String fieldName, StagedFile sf)
            throws Exception {
        String safeFileName = sf.displayName.replace("\"", "_");
        out.writeBytes("--" + boundary + "\r\n");
        out.writeBytes(
                "Content-Disposition: form-data; name=\""
                        + fieldName
                        + "\"; filename=\""
                        + safeFileName
                        + "\"\r\n"
        );
        out.writeBytes("Content-Type: " + sf.mimeType + "\r\n\r\n");

        FileInputStream fis = new FileInputStream(sf.tempFile);
        byte[] buffer = new byte[16384];
        int bytesRead;
        while ((bytesRead = fis.read(buffer)) != -1) {
            out.write(buffer, 0, bytesRead);
        }
        fis.close();
        out.writeBytes("\r\n");
    }

    private boolean isReferrerChecked() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        return prefs.getBoolean(KEY_REFERRER_CHECKED, false);
    }

    private void fetchPlayInstallReferrerAndLaunch() {
        final SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        final Handler timeoutHandler = new Handler(Looper.getMainLooper());

        // Safety fallback: never block startup for more than 700ms
        final Runnable safetyLaunch = new Runnable() {
            @Override
            public void run() {
                prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                launchTwaOnce();
            }
        };
        timeoutHandler.postDelayed(safetyLaunch, 700);

        try {
            final InstallReferrerClient referrerClient = InstallReferrerClient.newBuilder(this).build();
            referrerClient.startConnection(new InstallReferrerStateListener() {
                @Override
                public void onInstallReferrerSetupFinished(int responseCode) {
                    timeoutHandler.removeCallbacks(safetyLaunch);
                    try {
                        if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                            ReferrerDetails details = referrerClient.getInstallReferrer();
                            if (details != null) {
                                String rawReferrer = details.getInstallReferrer();
                                String inviteUsername = extractInviteUsername(rawReferrer);
                                SharedPreferences.Editor editor = prefs.edit();
                                if (inviteUsername != null && !inviteUsername.isEmpty()) {
                                    editor.putString(KEY_PENDING_INVITE, inviteUsername);
                                }
                                editor.putBoolean(KEY_REFERRER_CHECKED, true);
                                editor.apply();
                            } else {
                                prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                            }
                        } else {
                            prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                        }
                    } catch (Exception ignored) {
                        prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                    } finally {
                        try {
                            referrerClient.endConnection();
                        } catch (Exception ignored) {}
                        launchTwaOnce();
                    }
                }

                @Override
                public void onInstallReferrerServiceDisconnected() {
                    timeoutHandler.removeCallbacks(safetyLaunch);
                    prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                    launchTwaOnce();
                }
            });
        } catch (Exception e) {
            timeoutHandler.removeCallbacks(safetyLaunch);
            prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
            launchTwaOnce();
        }
    }

    private void warmupAndLaunchTwa() {
        final Handler mainHandler = new Handler(Looper.getMainLooper());
        final Runnable fallbackLaunch = new Runnable() {
            @Override
            public void run() {
                launchTwaOnce();
            }
        };
        // Safety timeout: launch after 800ms max so the app never hangs
        mainHandler.postDelayed(fallbackLaunch, 800);

        try {
            String packageName = CustomTabsClient.getPackageName(this, null);
            if (packageName == null) {
                mainHandler.removeCallbacks(fallbackLaunch);
                launchTwaOnce();
                return;
            }

            CustomTabsClient.bindCustomTabsService(this, packageName, new CustomTabsServiceConnection() {
                @Override
                public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
                    try {
                        client.warmup(0);
                        CustomTabsSession session = client.newSession(null);
                        if (session != null) {
                            session.mayLaunchUrl(Uri.parse("https://chat.digiroys.com/"), null, null);
                        }
                    } catch (Exception ignored) {}

                    // Allow Chrome 350ms to finish warm-up and digital asset link verification in background
                    mainHandler.postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            mainHandler.removeCallbacks(fallbackLaunch);
                            launchTwaOnce();
                        }
                    }, 350);
                }

                @Override
                public void onServiceDisconnected(ComponentName name) {
                    mainHandler.removeCallbacks(fallbackLaunch);
                    launchTwaOnce();
                }
            });
        } catch (Exception e) {
            mainHandler.removeCallbacks(fallbackLaunch);
            launchTwaOnce();
        }
    }

    private synchronized void launchTwaOnce() {
        if (mTwaLaunched || isFinishing()) {
            return;
        }
        mTwaLaunched = true;
        launchTwa();
    }

    private String extractInviteUsername(String rawReferrer) {
        if (rawReferrer == null || rawReferrer.trim().isEmpty()) {
            return null;
        }
        try {
            String decoded = rawReferrer;
            if (decoded.contains("%")) {
                decoded = URLDecoder.decode(decoded, "UTF-8");
            }
            Uri dummyUri = Uri.parse("https://chat.digiroys.com/?" + decoded);
            String invite = dummyUri.getQueryParameter("invite");
            if (invite != null) {
                invite = invite.trim().replaceAll("^@+", "");
                if (!invite.isEmpty()) {
                    return invite;
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    @Override
    protected Uri getLaunchingUrl() {
        Uri uri = super.getLaunchingUrl();
        if (uri == null) {
            uri = Uri.parse("https://chat.digiroys.com/");
        }

        Uri.Builder builder = uri.buildUpon();

        // Mark that this launch originates from the native Android TWA package
        if (uri.getQueryParameter("twa") == null) {
            builder.appendQueryParameter("twa", "1");
        }

        if (mWasShareIntent) {
            if (uri.getQueryParameter("shared") == null) {
                builder.appendQueryParameter("shared", "1");
            }
            if (mStagedShareSp != null && !mStagedShareSp.isEmpty()) {
                builder.appendQueryParameter("sp", mStagedShareSp);
            }
        }

        // Inject Play Store Install Referrer invite username if present
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String pendingInvite = prefs.getString(KEY_PENDING_INVITE, null);
        if (pendingInvite != null && !pendingInvite.isEmpty()) {
            if (uri.getQueryParameter("invite") == null) {
                builder.appendQueryParameter("invite", pendingInvite);
            }
            prefs.edit().remove(KEY_PENDING_INVITE).apply();
        }

        return builder.build();
    }
}
