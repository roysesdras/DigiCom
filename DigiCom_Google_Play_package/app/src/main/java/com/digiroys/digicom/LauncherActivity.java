package com.digiroys.digicom;

import android.Manifest;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import androidx.annotation.NonNull;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import com.android.installreferrer.api.InstallReferrerClient;
import com.android.installreferrer.api.InstallReferrerStateListener;
import com.android.installreferrer.api.ReferrerDetails;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import com.google.androidbrowserhelper.trusted.SessionStore;
import com.google.androidbrowserhelper.trusted.SharedPreferencesTokenStore;
import com.google.androidbrowserhelper.trusted.TwaLauncher;
import com.google.androidbrowserhelper.trusted.splashscreens.SplashScreenStrategy;
import com.google.firebase.messaging.FirebaseMessaging;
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
    private static final String KEY_TASK_MIGRATED_V21 = "task_migrated_to_app_v21";
    private static final String KEY_NOTIF_PERM_ASKED = "notif_perm_asked_v22";
    private static final int REQ_POST_NOTIF = 1022;
    private static final int SESSION_ID_OFFSET = 210000;
    private static final String TWA_ORIGIN = "https://chat.digiroys.app";
    private static final String STAGE_SHARE_ENDPOINT = "https://chat.digiroys.app/api/native-share-stage";
    private static final int BG_DARK_COLOR = Color.parseColor("#070B0E");

    private boolean mTwaLaunched = false;
    private boolean mIsProcessingShare = false;
    private boolean mWasShareIntent = false;
    private boolean mPendingMigrationRelaunch = false;
    private boolean mWaitingForNotifPermOrFcm = false;
    private String mStagedShareSp = null;

    private Uri rewriteLegacyDomainUri(Uri uri) {
        if (uri == null) {
            return null;
        }
        String host = uri.getHost();
        if (host != null && !host.equalsIgnoreCase("chat.digiroys.app")) {
            return uri.buildUpon()
                    .scheme("https")
                    .authority("chat.digiroys.app")
                    .build();
        }
        return uri;
    }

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
        try {
            getWindow().setBackgroundDrawable(new ColorDrawable(BG_DARK_COLOR));
        } catch (Exception ignored) {}

        Intent incomingIntent = getIntent();
        List<StagedFile> capturedShareFiles = null;
        String capturedTitle = null;
        String capturedText = null;

        if (isIncomingShareIntent(incomingIntent)) {
            mWasShareIntent = true;
            mIsProcessingShare = true;

            capturedTitle = extractSharedTitle(incomingIntent);
            capturedText = extractSharedTextOrUrl(incomingIntent);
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
        } else if (incomingIntent != null && incomingIntent.getData() != null) {
            Uri cleaned = handleIncomingNotifTag(rewriteLegacyDomainUri(incomingIntent.getData()));
            incomingIntent.setData(cleaned);
            setIntent(incomingIntent);
        }

        SharedPreferences migPrefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (!migPrefs.getBoolean(KEY_TASK_MIGRATED_V21, false)) {
            migPrefs.edit()
                    .putBoolean(KEY_TASK_MIGRATED_V21, true)
                    .putBoolean(KEY_REFERRER_CHECKED, true)
                    .commit();
            try {
                getSharedPreferences("com.google.androidbrowserhelper_preferences", MODE_PRIVATE)
                        .edit()
                        .clear()
                        .commit();
            } catch (Exception ignored) {}

            if (!mIsProcessingShare && (incomingIntent == null || !incomingIntent.getBooleanExtra("digicom_task_cleared_v21", false))) {
                mPendingMigrationRelaunch = true;
            }
        }

        boolean needsNativePermPrompt = Build.VERSION.SDK_INT >= 33
                && !migPrefs.getBoolean(KEY_NOTIF_PERM_ASKED, false)
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
        boolean missingFcmToken = migPrefs.getString("fcm_token", null) == null;
        if (!mPendingMigrationRelaunch && !mIsProcessingShare && (needsNativePermPrompt || missingFcmToken)) {
            mWaitingForNotifPermOrFcm = true;
        }

        // Always pass null to super.onCreate so a stale retained BROWSER_WAS_LAUNCHED_KEY
        // from before an app update never causes super.onCreate() to immediately finish()
        super.onCreate(null);

        if (mPendingMigrationRelaunch) {
            Intent cleanLaunch = new Intent(this, LauncherActivity.class);
            cleanLaunch.setAction(Intent.ACTION_VIEW);
            cleanLaunch.setData(Uri.parse(TWA_ORIGIN + "/?twa=1"));
            cleanLaunch.putExtra("digicom_task_cleared_v21", true);
            cleanLaunch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            startActivity(cleanLaunch);
            finish();
            return;
        }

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
        } else if (mWaitingForNotifPermOrFcm) {
            prepareNativeFcmAndLaunch(needsNativePermPrompt);
        } else if (!isReferrerChecked()) {
            fetchPlayInstallReferrerAndLaunch();
        }
    }

    private Uri handleIncomingNotifTag(Uri uri) {
        if (uri == null) return null;
        try {
            String tag = uri.getQueryParameter("notif_tag");
            if (tag != null && !tag.isEmpty()) {
                DigiComFirebaseMessagingService.clearMessageHistory(this, tag);
                Uri.Builder b = uri.buildUpon().clearQuery();
                for (String name : uri.getQueryParameterNames()) {
                    if (!"notif_tag".equals(name)) {
                        for (String val : uri.getQueryParameters(name)) {
                            b.appendQueryParameter(name, val);
                        }
                    }
                }
                return b.build();
            }
        } catch (Exception ignored) {}
        return uri;
    }

    private void prepareNativeFcmAndLaunch(boolean askPermission) {
        if (askPermission && Build.VERSION.SDK_INT >= 33) {
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putBoolean(KEY_NOTIF_PERM_ASKED, true)
                    .apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_POST_NOTIF);
            return;
        }
        ensureFcmTokenThenProceed();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_POST_NOTIF) {
            ensureFcmTokenThenProceed();
        }
    }

    private void ensureFcmTokenThenProceed() {
        final SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (prefs.getString("fcm_token", null) != null) {
            proceedAfterFcmReady();
            return;
        }
        final Handler timeout = new Handler(Looper.getMainLooper());
        final boolean[] done = new boolean[]{false};
        final Runnable fallback = new Runnable() {
            @Override
            public void run() {
                if (done[0]) return;
                done[0] = true;
                proceedAfterFcmReady();
            }
        };
        timeout.postDelayed(fallback, 650);
        try {
            FirebaseMessaging.getInstance().getToken()
                    .addOnCompleteListener(new OnCompleteListener<String>() {
                        @Override
                        public void onComplete(@NonNull Task<String> task) {
                            if (task.isSuccessful() && task.getResult() != null && !task.getResult().trim().isEmpty()) {
                                prefs.edit().putString("fcm_token", task.getResult().trim()).commit();
                            }
                            if (!done[0]) {
                                done[0] = true;
                                timeout.removeCallbacks(fallback);
                                proceedAfterFcmReady();
                            }
                        }
                    });
        } catch (Exception ignored) {
            if (!done[0]) {
                done[0] = true;
                timeout.removeCallbacks(fallback);
                proceedAfterFcmReady();
            }
        }
    }

    private void proceedAfterFcmReady() {
        mWaitingForNotifPermOrFcm = false;
        if (!isReferrerChecked()) {
            fetchPlayInstallReferrerAndLaunch();
        } else {
            launchTwaOnce();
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
            String title = extractSharedTitle(intent);
            String text = extractSharedTextOrUrl(intent);
            List<StagedFile> files = captureSharedStreamsImmediately(intent);
            stageShareAndLaunchAsync(files, title, text);
        } else if (intent != null) {
            if (intent.getData() != null) {
                intent.setData(handleIncomingNotifTag(rewriteLegacyDomainUri(intent.getData())));
            }
            setIntent(intent);
            mTwaLaunched = false;
            mWasShareIntent = false;
            mIsProcessingShare = false;
            launchTwaOnce();
        }
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        if (mIsProcessingShare || mPendingMigrationRelaunch || mWaitingForNotifPermOrFcm) {
            return false;
        }
        return isReferrerChecked();
    }

    @Override
    protected TwaLauncher createTwaLauncher() {
        return new TwaLauncher(
                this,
                null,
                SESSION_ID_OFFSET + getTaskId(),
                new SharedPreferencesTokenStore(this)) {
            @Override
            public void launch(
                    final TrustedWebActivityIntentBuilder twaBuilder,
                    final CustomTabsCallback customTabsCallback,
                    final SplashScreenStrategy splashScreenStrategy,
                    final Runnable completionCallback,
                    final FallbackStrategy fallbackStrategy) {

                final Handler mainHandler = new Handler(Looper.getMainLooper());
                final boolean[] dalValidated = new boolean[]{false};
                final boolean[] splashReady = new boolean[]{false};
                final boolean[] proceedCalled = new boolean[]{false};
                final Runnable[] savedOnReady = new Runnable[]{null};

                final Runnable tryProceed = new Runnable() {
                    @Override
                    public void run() {
                        if (proceedCalled[0]) {
                            return;
                        }
                        if (dalValidated[0] && splashReady[0] && savedOnReady[0] != null) {
                            proceedCalled[0] = true;
                            savedOnReady[0].run();
                        }
                    }
                };

                final CustomTabsCallback wrappedCallback = new CustomTabsCallback() {
                    @Override
                    public void onRelationshipValidationResult(
                            int relation,
                            Uri requestedOrigin,
                            boolean result,
                            Bundle extras) {
                        if (customTabsCallback != null) {
                            customTabsCallback.onRelationshipValidationResult(
                                    relation, requestedOrigin, result, extras);
                        }
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                dalValidated[0] = true;
                                tryProceed.run();
                            }
                        });
                    }

                    @Override
                    public void onNavigationEvent(int navigationEvent, Bundle extras) {
                        if (customTabsCallback != null) {
                            customTabsCallback.onNavigationEvent(navigationEvent, extras);
                        }
                    }

                    @Override
                    public void extraCallback(String callbackName, Bundle args) {
                        if (customTabsCallback != null) {
                            customTabsCallback.extraCallback(callbackName, args);
                        }
                    }

                    @Override
                    public Bundle extraCallbackWithResult(String callbackName, Bundle args) {
                        if (customTabsCallback != null) {
                            return customTabsCallback.extraCallbackWithResult(callbackName, args);
                        }
                        return null;
                    }

                    @Override
                    public void onMessageChannelReady(Bundle extras) {
                        if (customTabsCallback != null) {
                            customTabsCallback.onMessageChannelReady(extras);
                        }
                    }

                    @Override
                    public void onPostMessage(String message, Bundle extras) {
                        if (customTabsCallback != null) {
                            customTabsCallback.onPostMessage(message, extras);
                        }
                    }
                };

                final SplashScreenStrategy wrappedSplashStrategy =
                        (splashScreenStrategy == null)
                                ? null
                                : new SplashScreenStrategy() {
                                    @Override
                                    public void onTwaLaunchInitiated(
                                            String providerPackage,
                                            TrustedWebActivityIntentBuilder builder) {
                                        splashScreenStrategy.onTwaLaunchInitiated(
                                                providerPackage, builder);
                                    }

                                    @Override
                                    public void configureTwaBuilder(
                                            TrustedWebActivityIntentBuilder builder,
                                            CustomTabsSession session,
                                            Runnable onReadyCallback) {
                                        savedOnReady[0] = onReadyCallback;

                                        boolean validationRequested = false;
                                        if (session != null) {
                                            try {
                                                Uri originUri = Uri.parse(TWA_ORIGIN);
                                                validationRequested = session.validateRelationship(
                                                        CustomTabsService.RELATION_HANDLE_ALL_URLS,
                                                        originUri,
                                                        null);
                                                session.mayLaunchUrl(builder.getUri(), null, null);
                                            } catch (Exception ignored) {
                                                validationRequested = false;
                                            }
                                        }

                                        if (!validationRequested) {
                                            dalValidated[0] = true;
                                        } else {
                                            // Safety fallback: never block startup for more than 650ms (e.g. offline)
                                            mainHandler.postDelayed(new Runnable() {
                                                @Override
                                                public void run() {
                                                    dalValidated[0] = true;
                                                    tryProceed.run();
                                                }
                                            }, 650);
                                        }

                                        splashScreenStrategy.configureTwaBuilder(
                                                builder,
                                                session,
                                                new Runnable() {
                                                    @Override
                                                    public void run() {
                                                        mainHandler.post(new Runnable() {
                                                            @Override
                                                            public void run() {
                                                                splashReady[0] = true;
                                                                tryProceed.run();
                                                            }
                                                        });
                                                    }
                                                });
                                    }
                                };

                super.launch(
                        twaBuilder,
                        wrappedCallback,
                        wrappedSplashStrategy,
                        completionCallback,
                        fallbackStrategy);
            }
        };
    }

    private boolean isIncomingShareIntent(Intent intent) {
        if (intent == null) {
            return false;
        }
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private String extractSharedTitle(Intent intent) {
        if (intent == null) return null;
        try {
            CharSequence cs = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            if (cs != null && cs.length() > 0) {
                return cs.toString().trim();
            }
            cs = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
            if (cs != null && cs.length() > 0) {
                return cs.toString().trim();
            }
        } catch (Exception ignored) {}
        return null;
    }

    private String extractSharedTextOrUrl(Intent intent) {
        if (intent == null) return null;
        try {
            // 1. Extra Text (as CharSequence to avoid ClassCastException with SpannableString from Chrome)
            CharSequence cs = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (cs != null && cs.length() > 0) {
                String s = cs.toString().trim();
                if (!s.isEmpty()) return s;
            }

            // 2. HTML Text
            String html = intent.getStringExtra(Intent.EXTRA_HTML_TEXT);
            if (html != null && !html.trim().isEmpty()) {
                return html.trim();
            }

            // 3. Intent Data URL (e.g. "Partager le lien" in browsers sets intent.setData(uri))
            Uri dataUri = intent.getData();
            if (dataUri != null) {
                String dataStr = dataUri.toString().trim();
                if (!dataStr.isEmpty()) return dataStr;
            }

            // 4. ClipData Items (text or web URIs)
            ClipData clipData = intent.getClipData();
            if (clipData != null) {
                for (int i = 0; i < clipData.getItemCount(); i++) {
                    ClipData.Item item = clipData.getItemAt(i);
                    if (item != null) {
                        CharSequence itemText = item.getText();
                        if (itemText != null && itemText.length() > 0) {
                            String s = itemText.toString().trim();
                            if (!s.isEmpty()) return s;
                        }
                        Uri itemUri = item.getUri();
                        if (itemUri != null) {
                            String scheme = itemUri.getScheme();
                            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                                return itemUri.toString().trim();
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private boolean isFileOrContentUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        return "content".equalsIgnoreCase(scheme) || "file".equalsIgnoreCase(scheme);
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
                if (singleUri != null && isFileOrContentUri(singleUri)) {
                    uris.add(singleUri);
                }
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
                ArrayList<Uri> multiUris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (multiUris != null) {
                    for (Uri u : multiUris) {
                        if (u != null && isFileOrContentUri(u) && !uris.contains(u)) {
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
                        if (isFileOrContentUri(u) && !uris.contains(u)) {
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
                        String t = text.trim();
                        writeFormField(out, boundary, "text", t);
                        if (t.matches("(?s).*https?://\\S+.*")) {
                            if (t.matches("(?s)^https?://\\S+$")) {
                                writeFormField(out, boundary, "url", t);
                            } else {
                                java.util.regex.Matcher m = java.util.regex.Pattern.compile("https?://\\S+").matcher(t);
                                if (m.find()) {
                                    writeFormField(out, boundary, "url", m.group());
                                }
                            }
                        }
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
            Uri dummyUri = Uri.parse("https://chat.digiroys.app/?" + decoded);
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
    protected Uri getUrlForIntent(Intent intent) {
        return rewriteLegacyDomainUri(super.getUrlForIntent(intent));
    }

    @Override
    protected Uri getLaunchingUrl() {
        Uri uri = rewriteLegacyDomainUri(super.getLaunchingUrl());
        if (uri == null) {
            uri = Uri.parse("https://chat.digiroys.app/");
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

        String fcmToken = prefs.getString("fcm_token", null);
        if (fcmToken != null && !fcmToken.isEmpty() && uri.getQueryParameter("fcm_token") == null) {
            builder.appendQueryParameter("fcm_token", fcmToken);
        }

        return builder.build();
    }
}
