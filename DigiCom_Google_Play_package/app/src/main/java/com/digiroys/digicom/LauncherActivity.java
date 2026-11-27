package com.digiroys.digicom;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.drawable.ColorDrawable;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.ExifInterface;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.media.MediaScannerConnection;
import android.media.PlaybackParams;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.android.installreferrer.api.InstallReferrerClient;
import com.android.installreferrer.api.InstallReferrerStateListener;
import com.android.installreferrer.api.ReferrerDetails;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import org.json.JSONObject;

public class LauncherActivity extends Activity {

    private static final String PREFS_NAME = "digicom_referrer_prefs";
    private static final String KEY_REFERRER_CHECKED = "referrer_checked";
    private static final String KEY_PENDING_INVITE = "pending_invite";
    private static final String KEY_NOTIF_PERM_ASKED = "notif_perm_asked_v23";

    private static final int REQ_POST_NOTIF = 1022;
    private static final int REQ_MEDIA_PERMS = 1023;
    private static final int REQ_FILE_CHOOSER = 1024;
    private static final int REQ_POST_NOTIF_SYNC = 1025;
    private static final int REQ_NATIVE_VOICE_MIC = 1026;
    private static final int REQ_NATIVE_PICK_MEDIA = 1027;
    private static final int REQ_NATIVE_CAMERA_PHOTO = 1028;
    private static final int REQ_NATIVE_PICK_DOC = 1029;
    private static final int REQ_NATIVE_PICK_AUDIO = 1030;
    private static final int REQ_NATIVE_CAMERA_PERM = 1031;

    private static final String APP_ORIGIN = "https://chat.digiroys.app";
    private static final String MEET_HOST = "meet.digiroys.app";
    private static final String STAGE_SHARE_ENDPOINT = "https://chat.digiroys.app/api/native-share-stage";
    private static final String UPLOAD_ENDPOINT = "https://chat.digiroys.app/api/upload";

    private static final int STATUS_BAR_COLOR = Color.parseColor("#0B1216");
    private static final int NAV_BAR_COLOR = Color.parseColor("#070B0E");

    private FrameLayout mRootLayout;
    private WebView mWebView;
    private FrameLayout mSplashOverlay;
    private boolean mSplashHidden = false;

    private PermissionRequest mPendingWebPermissionRequest = null;
    private ValueCallback<Uri[]> mFilePathCallback = null;

    private boolean mWasShareIntent = false;
    private String mStagedShareSp = null;

    // Étape 1: Native Hardware Voice Recorder (.m4a AAC) + Proximity Earpiece Routing
    private MediaRecorder mNativeVoiceRecorder = null;
    private File mCurrentVoiceFile = null;
    private long mVoiceRecordStartMs = 0L;
    private PowerManager.WakeLock mVoiceRecordWakeLock = null;

    private SensorManager mSensorManager = null;
    private Sensor mProximitySensor = null;
    private SensorEventListener mProximityListener = null;
    private PowerManager.WakeLock mProximityScreenWakeLock = null;
    private boolean mVoiceProximityWatching = false;
    private boolean mIsEarpiecePlaying = false;
    private String mTrackedVoiceUrl = null;
    private String mTrackedVoiceToken = null;
    private float mTrackedVoiceSpeed = 1.0f;
    private MediaPlayer mEarpiecePlayer = null;
    private final Handler mMainHandler = new Handler(Looper.getMainLooper());
    private Runnable mEarpieceProgressRunnable = null;

    // Étape 2: Native Photo Picker, Direct Camera Capture & Background Streaming Uploader
    private String mPendingUploadBearerToken = null;
    private File mPendingCameraPhotoFile = null;

    // Étape 5: Active Salon Meeting Only (Zero 1-to-1 calls) - Play Store Policy-Safe Wake/Wifi Guard
    private static final String SALON_MEETING_CHANNEL_ID = "digicom_salon_meeting_guard_v1";
    private static final int SALON_MEETING_NOTIF_ID = 49021;
    private boolean mIsSalonMeetingActive = false;
    private PowerManager.WakeLock mSalonMeetingWakeLock = null;
    private WifiManager.WifiLock mSalonMeetingWifiLock = null;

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
        super.onCreate(savedInstanceState);

        configureSystemBarsAndOrientation();
        buildNativeWebViewLayout();
        DigiComFirebaseMessagingService.ensureNotificationChannels(this);

        Intent incomingIntent = getIntent();
        if (isIncomingShareIntent(incomingIntent)) {
            mWasShareIntent = true;
            String title = extractSharedTitle(incomingIntent);
            String text = extractSharedTextOrUrl(incomingIntent);
            List<StagedFile> files = captureSharedStreamsImmediately(incomingIntent);
            stageShareAndLoadAsync(files, title, text);
            return;
        }

        if (incomingIntent != null && incomingIntent.getData() != null) {
            Uri cleaned = handleIncomingNotifTag(rewriteLegacyDomainUri(incomingIntent.getData()));
            incomingIntent.setData(cleaned);
            setIntent(incomingIntent);
        }

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (Build.VERSION.SDK_INT >= 33
                && !prefs.getBoolean(KEY_NOTIF_PERM_ASKED, false)
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            prefs.edit().putBoolean(KEY_NOTIF_PERM_ASKED, true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_POST_NOTIF);
            return;
        }

        ensureFcmAndReferrerThenLoad();
    }

    private void configureSystemBarsAndOrientation() {
        try {
            requestWindowFeature(Window.FEATURE_NO_TITLE);
            Window window = getWindow();
            window.setBackgroundDrawable(new ColorDrawable(NAV_BAR_COLOR));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
                window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                window.setStatusBarColor(STATUS_BAR_COLOR);
                window.setNavigationBarColor(NAV_BAR_COLOR);
            }
            if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT);
            }
        } catch (Exception ignored) {}
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void buildNativeWebViewLayout() {
        mRootLayout = new FrameLayout(this);
        mRootLayout.setBackgroundColor(NAV_BAR_COLOR);
        mRootLayout.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // Apply systemBars + IME (soft keyboard) insets so Android 7 through Android 16 (targetSdk 36)
        // never overlap status/gesture bars and always push the message composer cleanly above the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(mRootLayout, (v, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime());
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        mWebView = new WebView(this);
        mWebView.setBackgroundColor(NAV_BAR_COLOR);
        mWebView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings settings = mWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        // Remove "; wv" token so WebRTC / Jitsi Meet never treats the container as a restricted embedded browser
        String defaultUa = settings.getUserAgentString();
        if (defaultUa != null) {
            String cleanUa = defaultUa.replace("; wv)", ")").replace(" wv ", " ");
            settings.setUserAgentString(cleanUa + " DigiComNativeAndroid/1.0.3.5");
        }

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cookieManager.setAcceptThirdPartyCookies(mWebView, true);
        }

        mWebView.addJavascriptInterface(new DigiComJsBridge(), "DigiComAndroid");

        mWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null || request.getUrl() == null) return false;
                return handleCustomOrExternalUrl(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return false;
                return handleCustomOrExternalUrl(Uri.parse(url));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    CookieManager.getInstance().flush();
                }
                hideSplashSmoothly();
            }
        });

        mWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                super.onProgressChanged(view, newProgress);
                if (newProgress >= 85) {
                    hideSplashSmoothly();
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null) return;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        handleWebRtcPermissionRequest(request);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams) {
                if (mFilePathCallback != null) {
                    mFilePathCallback.onReceiveValue(null);
                    mFilePathCallback = null;
                }
                mFilePathCallback = filePathCallback;

                try {
                    Intent contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
                    contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
                    contentIntent.setType("*/*");

                    if (fileChooserParams != null) {
                        String[] acceptTypes = fileChooserParams.getAcceptTypes();
                        List<String> validTypes = new ArrayList<>();
                        if (acceptTypes != null) {
                            for (String t : acceptTypes) {
                                if (t != null && !t.trim().isEmpty() && t.contains("/")) {
                                    validTypes.add(t.trim());
                                }
                            }
                        }
                        if (validTypes.size() == 1 && validTypes.get(0).startsWith("image/") && Build.VERSION.SDK_INT >= 33) {
                            // Use modern Android 13+ Photo Picker for avatar / wallpaper image inputs too
                            Intent photoPicker = new Intent("android.provider.action.PICK_IMAGES");
                            photoPicker.setType("image/*");
                            startActivityForResult(photoPicker, REQ_FILE_CHOOSER);
                            return true;
                        }
                        if (validTypes.size() == 1) {
                            contentIntent.setType(validTypes.get(0));
                        } else if (validTypes.size() > 1) {
                            contentIntent.putExtra(Intent.EXTRA_MIME_TYPES, validTypes.toArray(new String[0]));
                        }
                        if (fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                            contentIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        }
                    }

                    Intent chooser = Intent.createChooser(contentIntent, "Sélectionner un fichier");
                    startActivityForResult(chooser, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    if (mFilePathCallback != null) {
                        mFilePathCallback.onReceiveValue(null);
                        mFilePathCallback = null;
                    }
                    return false;
                }
            }
        });

        mWebView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                if (url == null || url.startsWith("blob:") || url.startsWith("data:")) {
                    return;
                }
                String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                enqueueSystemDownload(url, fileName, null);
            }
        });

        // Native dark splash overlay so startup has zero flicker
        mSplashOverlay = new FrameLayout(this);
        mSplashOverlay.setBackgroundColor(NAV_BAR_COLOR);
        mSplashOverlay.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        ImageView logoView = new ImageView(this);
        try {
            logoView.setImageResource(R.drawable.splash);
        } catch (Exception ignored) {
            logoView.setImageResource(R.mipmap.ic_launcher);
        }
        int sizePx = Math.round(132 * getResources().getDisplayMetrics().density);
        FrameLayout.LayoutParams logoLp = new FrameLayout.LayoutParams(sizePx, sizePx, Gravity.CENTER);
        mSplashOverlay.addView(logoView, logoLp);

        mRootLayout.addView(mWebView);
        mRootLayout.addView(mSplashOverlay);
        setContentView(mRootLayout);

        // Safety fallback so splash never stays stuck on slow 2G networks
        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
            @Override
            public void run() {
                hideSplashSmoothly();
            }
        }, 4000);
    }

    private void hideSplashSmoothly() {
        if (mSplashHidden || mSplashOverlay == null) return;
        mSplashHidden = true;
        mSplashOverlay.animate()
                .alpha(0f)
                .setDuration(220)
                .withEndAction(new Runnable() {
                    @Override
                    public void run() {
                        if (mSplashOverlay != null) {
                            mSplashOverlay.setVisibility(View.GONE);
                        }
                    }
                })
                .start();
    }

    private boolean handleCustomOrExternalUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";

        if ("digicom".equals(scheme) && "fcm-sync".equalsIgnoreCase(uri.getHost())) {
            triggerLiveNativeFcmSync();
            return true;
        }

        if ("tel".equals(scheme) || "mailto".equals(scheme) || "sms".equals(scheme) || "intent".equals(scheme)) {
            try {
                Intent ext = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
                startActivity(ext);
            } catch (Exception ignored) {}
            return true;
        }

        String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
        if ("http".equals(scheme) || "https".equals(scheme)) {
            if (host.equals("chat.digiroys.app") || host.equals(MEET_HOST)) {
                return false; // Stay inside native DigiCom WebView
            }
            // Open external websites in user's browser
            try {
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, uri);
                startActivity(browserIntent);
            } catch (Exception ignored) {}
            return true;
        }

        return false;
    }

    private void handleWebRtcPermissionRequest(PermissionRequest request) {
        Uri origin = request.getOrigin();
        String host = (origin != null && origin.getHost() != null) ? origin.getHost().toLowerCase() : "";
        if (!host.equals("chat.digiroys.app") && !host.equals(MEET_HOST)) {
            request.deny();
            return;
        }

        String[] resources = request.getResources();
        if (resources == null || resources.length == 0) {
            request.deny();
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            request.grant(resources);
            return;
        }

        List<String> missingAndroidPerms = new ArrayList<>();
        for (String res : resources) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    if (!missingAndroidPerms.contains(Manifest.permission.RECORD_AUDIO)) {
                        missingAndroidPerms.add(Manifest.permission.RECORD_AUDIO);
                    }
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    if (!missingAndroidPerms.contains(Manifest.permission.CAMERA)) {
                        missingAndroidPerms.add(Manifest.permission.CAMERA);
                    }
                }
            }
        }

        if (missingAndroidPerms.isEmpty()) {
            request.grant(resources);
        } else {
            if (mPendingWebPermissionRequest != null) {
                try {
                    mPendingWebPermissionRequest.deny();
                } catch (Exception ignored) {}
            }
            mPendingWebPermissionRequest = request;
            requestPermissions(missingAndroidPerms.toArray(new String[0]), REQ_MEDIA_PERMS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);

        if (requestCode == REQ_POST_NOTIF) {
            ensureFcmAndReferrerThenLoad();
            return;
        }

        if (requestCode == REQ_POST_NOTIF_SYNC) {
            fetchFcmAndPushToWebView();
            return;
        }

        if (requestCode == REQ_NATIVE_VOICE_MIC) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (mWebView != null) {
                mWebView.evaluateJavascript(
                        "window.onNativeVoiceMicPermission && window.onNativeVoiceMicPermission(" + granted + ");",
                        null);
            }
            return;
        }

        if (requestCode == REQ_NATIVE_CAMERA_PERM) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                launchDirectCameraCaptureInternal();
            } else {
                Toast.makeText(this, "Autorisez la caméra pour prendre une photo", Toast.LENGTH_SHORT).show();
            }
            return;
        }

        if (requestCode == REQ_MEDIA_PERMS && mPendingWebPermissionRequest != null) {
            PermissionRequest req = mPendingWebPermissionRequest;
            mPendingWebPermissionRequest = null;

            List<String> grantedResources = new ArrayList<>();
            for (String res : req.getResources()) {
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                            || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                            || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else {
                    grantedResources.add(res);
                }
            }

            if (!grantedResources.isEmpty()) {
                req.grant(grantedResources.toArray(new String[0]));
            } else {
                req.deny();
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER) {
            if (mFilePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    ClipData clipData = data.getClipData();
                    int count = clipData.getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = clipData.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                } else if (data.getDataString() != null) {
                    results = new Uri[]{Uri.parse(data.getDataString())};
                }
            }
            mFilePathCallback.onReceiveValue(results);
            mFilePathCallback = null;
            return;
        }

        if (requestCode == REQ_NATIVE_PICK_MEDIA
                || requestCode == REQ_NATIVE_PICK_DOC
                || requestCode == REQ_NATIVE_PICK_AUDIO) {
            if (resultCode != Activity.RESULT_OK || data == null) return;
            List<Uri> pickedUris = new ArrayList<>();
            if (data.getClipData() != null) {
                ClipData clip = data.getClipData();
                int maxItems = Math.min(clip.getItemCount(), 5);
                for (int i = 0; i < maxItems; i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) pickedUris.add(u);
                }
            } else if (data.getData() != null) {
                pickedUris.add(data.getData());
            }
            String token = mPendingUploadBearerToken;
            for (Uri uri : pickedUris) {
                enqueueNativeAttachmentUploadAsync(uri, null, token);
            }
            return;
        }

        if (requestCode == REQ_NATIVE_CAMERA_PHOTO) {
            File captured = mPendingCameraPhotoFile;
            mPendingCameraPhotoFile = null;
            if (resultCode == Activity.RESULT_OK && captured != null && captured.exists() && captured.length() > 256) {
                enqueueNativeAttachmentUploadAsync(null, captured, mPendingUploadBearerToken);
            } else if (captured != null && captured.exists()) {
                try { captured.delete(); } catch (Exception ignored) {}
            }
        }
    }

    private void triggerLiveNativeFcmSync() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_POST_NOTIF_SYNC);
            return;
        }
        fetchFcmAndPushToWebView();
    }

    private void fetchFcmAndPushToWebView() {
        try {
            FirebaseMessaging.getInstance().getToken()
                    .addOnCompleteListener(new OnCompleteListener<String>() {
                        @Override
                        public void onComplete(@NonNull Task<String> task) {
                            if (task.isSuccessful() && task.getResult() != null && !task.getResult().trim().isEmpty()) {
                                final String tok = task.getResult().trim();
                                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                                        .edit()
                                        .putString("fcm_token", tok)
                                        .commit();
                                runOnUiThread(new Runnable() {
                                    @Override
                                    public void run() {
                                        if (mWebView != null) {
                                            String safeTok = tok.replace("\\", "\\\\").replace("'", "\\'");
                                            mWebView.evaluateJavascript(
                                                    "window.onNativeAndroidFcmToken && window.onNativeAndroidFcmToken('" + safeTok + "', true);",
                                                    null);
                                        }
                                    }
                                });
                            }
                        }
                    });
        } catch (Exception ignored) {}
    }

    public class DigiComJsBridge {

        @JavascriptInterface
        public boolean isNativeWebView() {
            return true;
        }

        @JavascriptInterface
        public void syncFcm() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    triggerLiveNativeFcmSync();
                }
            });
        }

        @JavascriptInterface
        public void dismissNotification(final String tag) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (tag == null || tag.trim().isEmpty()) return;
                    DigiComFirebaseMessagingService.dismissNativeNotification(LauncherActivity.this, tag.trim());
                }
            });
        }

        @JavascriptInterface
        public void dismissAllNotifications() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    DigiComFirebaseMessagingService.dismissAllNativeNotifications(LauncherActivity.this);
                }
            });
        }

        @JavascriptInterface
        public void shareText(final String title, final String text, final String url) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        StringBuilder sb = new StringBuilder();
                        if (text != null && !text.trim().isEmpty()) {
                            sb.append(text.trim());
                        }
                        if (url != null && !url.trim().isEmpty()) {
                            if (sb.length() > 0) sb.append("\n");
                            sb.append(url.trim());
                        }
                        Intent sendIntent = new Intent(Intent.ACTION_SEND);
                        sendIntent.setType("text/plain");
                        if (title != null && !title.isEmpty()) {
                            sendIntent.putExtra(Intent.EXTRA_SUBJECT, title);
                        }
                        sendIntent.putExtra(Intent.EXTRA_TEXT, sb.toString());
                        startActivity(Intent.createChooser(sendIntent, title != null && !title.isEmpty() ? title : "Partager"));
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void downloadFile(final String url, final String fileName, final String bearerToken) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    enqueueSystemDownload(url, fileName, bearerToken);
                }
            });
        }

        @JavascriptInterface
        public void shareFile(final String url, final String fileName, final String bearerToken) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    HttpURLConnection conn = null;
                    try {
                        String absUrl = resolveAppUrl(url);
                        String safeName = sanitizeFileName(fileName, "document_digicom");
                        File cachedDoc = resolvePersistentDocCacheFile(absUrl, safeName);
                        File outFile;

                        if (cachedDoc != null && cachedDoc.exists() && cachedDoc.length() > 32L) {
                            outFile = cachedDoc;
                        } else {
                            File dir = new File(getCacheDir(), "shared_docs");
                            if (!dir.exists()) dir.mkdirs();
                            outFile = new File(dir, safeName);

                            conn = (HttpURLConnection) new URL(absUrl).openConnection();
                            conn.setConnectTimeout(15000);
                            conn.setReadTimeout(25000);
                            String cookie = CookieManager.getInstance().getCookie(absUrl);
                            if (cookie != null && !cookie.isEmpty()) {
                                conn.setRequestProperty("Cookie", cookie);
                            }
                            if (bearerToken != null && !bearerToken.isEmpty()) {
                                conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
                            }

                            InputStream in = conn.getInputStream();
                            FileOutputStream fos = new FileOutputStream(outFile);
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) != -1) {
                                fos.write(buf, 0, n);
                            }
                            fos.flush();
                            fos.close();
                            in.close();
                        }

                        final Uri contentUri = FileProvider.getUriForFile(
                                LauncherActivity.this,
                                getPackageName() + ".fileprovider",
                                outFile);
                        final String mime = determineRichDocumentMime(safeName, conn != null ? conn.getContentType() : null);

                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    Intent share = new Intent(Intent.ACTION_SEND);
                                    share.setType(mime);
                                    share.putExtra(Intent.EXTRA_STREAM, contentUri);
                                    share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                    startActivity(Intent.createChooser(share, safeName));
                                } catch (Exception ignored) {}
                            }
                        });
                    } catch (Exception e) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                enqueueSystemDownload(url, fileName, bearerToken);
                            }
                        });
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                }
            }).start();
        }

        // ---------------- ÉTAPE 1: NATIVE VOICE RECORDER & PROXIMITY EARPIECE ----------------

        @JavascriptInterface
        public boolean hasNativeVoiceRecorder() {
            return true;
        }

        @JavascriptInterface
        public String startNativeVoiceRecording() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_NATIVE_VOICE_MIC);
                    }
                });
                return "PERMISSION_REQUIRED";
            }
            return startHardwareAacRecordingInternal();
        }

        @JavascriptInterface
        public void cancelNativeVoiceRecording() {
            stopHardwareAacRecordingInternal(true);
        }

        @JavascriptInterface
        public void stopAndUploadVoiceNote(final String requestId, final String bearerToken) {
            final VoiceRecordResult rec = stopHardwareAacRecordingInternal(false);
            if (rec == null || rec.file == null || !rec.file.exists() || rec.file.length() < 256) {
                if (rec != null && rec.file != null) {
                    try { rec.file.delete(); } catch (Exception ignored) {}
                }
                notifyVoiceUploadResultJs(requestId, false, "", 0, "Aucun son capturé par le microphone.");
                return;
            }
            uploadNativeVoiceFileAsync(requestId, rec.file, rec.durationSec, bearerToken);
        }

        @JavascriptInterface
        public void setVoiceProximityActive(
                final boolean active,
                final String audioUrl,
                final float speed,
                final String bearerToken) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    updateVoiceProximityWatchInternal(active, audioUrl, speed, bearerToken);
                }
            });
        }

        @JavascriptInterface
        public void startEarpiecePlaybackFromSec(final double startSec) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startNativeEarpiecePlayerAsync(Math.max(0, (int) Math.round(startSec * 1000.0)));
                }
            });
        }

        // ---------------- ÉTAPE 2: NATIVE PHOTO PICKER, CAMERA & STREAMING UPLOAD ----------------

        @JavascriptInterface
        public boolean hasNativeMediaUploader() {
            return true;
        }

        @JavascriptInterface
        public void pickMediaFromGallery(final String bearerToken) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    mPendingUploadBearerToken = bearerToken;
                    launchNativeMediaPickerInternal();
                }
            });
        }

        @JavascriptInterface
        public void captureCameraPhoto(final String bearerToken) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    mPendingUploadBearerToken = bearerToken;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                            && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_NATIVE_CAMERA_PERM);
                        return;
                    }
                    launchDirectCameraCaptureInternal();
                }
            });
        }

        @JavascriptInterface
        public void pickDocumentAndUpload(final String bearerToken) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    mPendingUploadBearerToken = bearerToken;
                    launchNativeDocOrAudioPickerInternal(false);
                }
            });
        }

        @JavascriptInterface
        public void pickAudioAndUpload(final String bearerToken) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    mPendingUploadBearerToken = bearerToken;
                    launchNativeDocOrAudioPickerInternal(true);
                }
            });
        }

        // ---------------- ÉTAPE 3: NATIVE DOCUMENT CACHE & DIRECT ACTION_VIEW ----------------

        @JavascriptInterface
        public boolean hasNativeDocumentOpener() {
            return true;
        }

        @JavascriptInterface
        public boolean isDocumentCachedOffline(final String url, final String fileName) {
            try {
                File f = resolvePersistentDocCacheFile(url, fileName);
                return f != null && f.exists() && f.length() > 32L;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void openFileNatively(
                final String requestId,
                final String url,
                final String fileName,
                final String bearerToken) {
            openDocumentWithOfflineCacheAsync(requestId, url, fileName, bearerToken);
        }

        // ---------------- ÉTAPE 4: NATIVE GALLERY ALBUM SAVING (MediaStore) ----------------

        @JavascriptInterface
        public boolean hasNativeGallerySaver() {
            return true;
        }

        @JavascriptInterface
        public void saveMediaToGallery(final String url, final String fileName, final String bearerToken) {
            saveMediaToGalleryAlbumAsync(url, fileName, bearerToken);
        }

        // ---------------- ÉTAPE 5: SALON MEETING FOREGROUND SERVICE (SALON ONLY) ----------------

        @JavascriptInterface
        public boolean hasNativeSalonMeetingGuard() {
            return true;
        }

        @JavascriptInterface
        public void setSalonMeetingActive(final boolean active, final String salonName) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    setSalonMeetingForegroundInternal(active, salonName);
                }
            });
        }
    }

    private String resolveAppUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return APP_ORIGIN + "/";
        if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
        return APP_ORIGIN + (rawUrl.startsWith("/") ? rawUrl : "/" + rawUrl);
    }

    private String sanitizeFileName(String raw, String fallback) {
        String name = (raw != null && !raw.trim().isEmpty()) ? raw.trim() : fallback;
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private String determineMime(String fileName, String serverContentType) {
        if (serverContentType != null && serverContentType.contains("/") && !serverContentType.contains("octet-stream")) {
            return serverContentType.split(";")[0].trim();
        }
        int dot = fileName.lastIndexOf('.');
        if (dot >= 0 && dot < fileName.length() - 1) {
            String ext = fileName.substring(dot + 1).toLowerCase();
            String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (guessed != null) return guessed;
        }
        return "*/*";
    }

    private void enqueueSystemDownload(String rawUrl, String rawFileName, String bearerToken) {
        String absUrl = resolveAppUrl(rawUrl);
        String urlPath = absUrl.split("#")[0].split("\\?")[0];
        String candidateName = (rawFileName != null && !rawFileName.trim().isEmpty())
                ? rawFileName.trim()
                : Uri.parse(urlPath).getLastPathSegment();
        if (isGalleryVisualMedia(candidateName, urlPath)) {
            saveMediaToGalleryAlbumAsync(absUrl, candidateName, bearerToken);
            return;
        }
        enqueueRawDownloadManagerOnly(absUrl, rawFileName, bearerToken, Environment.DIRECTORY_DOWNLOADS, null);
    }

    private void enqueueRawDownloadManagerOnly(
            String absUrl,
            String rawFileName,
            String bearerToken,
            String publicDir,
            String subFolder) {
        try {
            String safeName = sanitizeFileName(rawFileName, "DigiCom_" + System.currentTimeMillis());
            String destSubPath = (subFolder != null && !subFolder.isEmpty())
                    ? (subFolder + "/" + safeName)
                    : safeName;

            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(absUrl));
            String cookie = CookieManager.getInstance().getCookie(absUrl);
            if (cookie != null && !cookie.isEmpty()) {
                req.addRequestHeader("Cookie", cookie);
            }
            if (bearerToken != null && !bearerToken.isEmpty()) {
                req.addRequestHeader("Authorization", "Bearer " + bearerToken);
            }
            req.setTitle(safeName);
            req.setDescription("Téléchargement DigiCom");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(
                    publicDir != null ? publicDir : Environment.DIRECTORY_DOWNLOADS,
                    destSubPath);

            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm != null) {
                dm.enqueue(req);
                Toast.makeText(this, "Téléchargement démarré : " + safeName, Toast.LENGTH_SHORT).show();
            }
        } catch (Exception e) {
            Toast.makeText(this, "Impossible de télécharger le fichier", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) return;
        setIntent(intent);

        if (isIncomingShareIntent(intent)) {
            mWasShareIntent = true;
            String title = extractSharedTitle(intent);
            String text = extractSharedTextOrUrl(intent);
            List<StagedFile> files = captureSharedStreamsImmediately(intent);
            stageShareAndLoadAsync(files, title, text);
            return;
        }

        if (intent.getData() != null) {
            Uri cleaned = handleIncomingNotifTag(rewriteLegacyDomainUri(intent.getData()));
            intent.setData(cleaned);
            setIntent(intent);
            mWasShareIntent = false;
            if (mWebView != null) {
                mWebView.loadUrl(buildLaunchUrl().toString());
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (mWebView == null) {
            super.onBackPressed();
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            mWebView.evaluateJavascript(
                    "(function(){ return (window.handleNativeAndroidBack && window.handleNativeAndroidBack()) ? 'handled' : 'root'; })()",
                    new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String value) {
                            if (value != null && value.contains("handled")) {
                                return;
                            }
                            moveTaskToBack(true);
                        }
                    });
        } else if (mWebView.canGoBack()) {
            mWebView.goBack();
        } else {
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (mVoiceProximityWatching && !mIsEarpiecePlaying) {
            updateVoiceProximityWatchInternal(false, null, 1.0f, null);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                CookieManager.getInstance().flush();
            } catch (Exception ignored) {}
        }
    }

    @Override
    protected void onDestroy() {
        stopHardwareAacRecordingInternal(true);
        updateVoiceProximityWatchInternal(false, null, 1.0f, null);
        setSalonMeetingForegroundInternal(false, null);
        if (mWebView != null) {
            try {
                mRootLayout.removeView(mWebView);
                mWebView.destroy();
            } catch (Exception ignored) {}
            mWebView = null;
        }
        super.onDestroy();
    }

    private void ensureFcmAndReferrerThenLoad() {
        final SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (prefs.getString("fcm_token", null) != null) {
            checkReferrerAndLoad();
            return;
        }

        final Handler timeout = new Handler(Looper.getMainLooper());
        final boolean[] done = new boolean[]{false};
        final Runnable fallback = new Runnable() {
            @Override
            public void run() {
                if (done[0]) return;
                done[0] = true;
                checkReferrerAndLoad();
            }
        };
        timeout.postDelayed(fallback, 600);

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
                                checkReferrerAndLoad();
                            }
                        }
                    });
        } catch (Exception ignored) {
            if (!done[0]) {
                done[0] = true;
                timeout.removeCallbacks(fallback);
                checkReferrerAndLoad();
            }
        }
    }

    private void checkReferrerAndLoad() {
        final SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (prefs.getBoolean(KEY_REFERRER_CHECKED, false)) {
            loadInitialUrl();
            return;
        }

        final Handler timeoutHandler = new Handler(Looper.getMainLooper());
        final boolean[] launched = new boolean[]{false};
        final Runnable safetyLaunch = new Runnable() {
            @Override
            public void run() {
                if (launched[0]) return;
                launched[0] = true;
                prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                loadInitialUrl();
            }
        };
        timeoutHandler.postDelayed(safetyLaunch, 650);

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
                                String inviteUsername = extractInviteUsername(details.getInstallReferrer());
                                SharedPreferences.Editor ed = prefs.edit();
                                if (inviteUsername != null && !inviteUsername.isEmpty()) {
                                    ed.putString(KEY_PENDING_INVITE, inviteUsername);
                                }
                                ed.putBoolean(KEY_REFERRER_CHECKED, true).apply();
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
                        if (!launched[0]) {
                            launched[0] = true;
                            loadInitialUrl();
                        }
                    }
                }

                @Override
                public void onInstallReferrerServiceDisconnected() {
                    timeoutHandler.removeCallbacks(safetyLaunch);
                    prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
                    if (!launched[0]) {
                        launched[0] = true;
                        loadInitialUrl();
                    }
                }
            });
        } catch (Exception e) {
            timeoutHandler.removeCallbacks(safetyLaunch);
            prefs.edit().putBoolean(KEY_REFERRER_CHECKED, true).apply();
            if (!launched[0]) {
                launched[0] = true;
                loadInitialUrl();
            }
        }
    }

    private void loadInitialUrl() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView != null) {
                    mWebView.loadUrl(buildLaunchUrl().toString());
                }
            }
        });
    }

    private Uri buildLaunchUrl() {
        Intent intent = getIntent();
        Uri uri = (intent != null && intent.getData() != null)
                ? rewriteLegacyDomainUri(intent.getData())
                : Uri.parse(APP_ORIGIN + "/");

        if (uri == null || (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme()))) {
            uri = Uri.parse(APP_ORIGIN + "/");
        }

        Uri.Builder builder = uri.buildUpon();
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

    private Uri rewriteLegacyDomainUri(Uri uri) {
        if (uri == null) return null;
        String host = uri.getHost();
        if (host != null && !host.equalsIgnoreCase("chat.digiroys.app") && "https".equalsIgnoreCase(uri.getScheme())) {
            return uri.buildUpon()
                    .scheme("https")
                    .authority("chat.digiroys.app")
                    .build();
        }
        return uri;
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

    private String extractInviteUsername(String rawReferrer) {
        if (rawReferrer == null || rawReferrer.trim().isEmpty()) return null;
        try {
            String decoded = rawReferrer.contains("%") ? URLDecoder.decode(rawReferrer, "UTF-8") : rawReferrer;
            Uri dummyUri = Uri.parse("https://chat.digiroys.app/?" + decoded);
            String invite = dummyUri.getQueryParameter("invite");
            if (invite != null) {
                invite = invite.trim().replaceAll("^@+", "");
                if (!invite.isEmpty()) return invite;
            }
        } catch (Exception ignored) {}
        return null;
    }

    private boolean isIncomingShareIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return false;
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private String extractSharedTitle(Intent intent) {
        if (intent == null) return null;
        try {
            CharSequence cs = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            if (cs != null && cs.length() > 0) return cs.toString().trim();
            cs = intent.getCharSequenceExtra(Intent.EXTRA_TITLE);
            if (cs != null && cs.length() > 0) return cs.toString().trim();
        } catch (Exception ignored) {}
        return null;
    }

    private String extractSharedTextOrUrl(Intent intent) {
        if (intent == null) return null;
        try {
            CharSequence cs = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (cs != null && cs.length() > 0) return cs.toString().trim();
        } catch (Exception ignored) {}
        return null;
    }

    private List<StagedFile> captureSharedStreamsImmediately(Intent intent) {
        List<StagedFile> result = new ArrayList<>();
        if (intent == null) return result;

        List<Uri> uris = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND.equals(intent.getAction())) {
                Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (single != null) uris.add(single);
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                ArrayList<Uri> multi = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (multi != null) uris.addAll(multi);
            }
            if (uris.isEmpty() && intent.getClipData() != null) {
                ClipData clip = intent.getClipData();
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            }
        } catch (Exception ignored) {}

        ContentResolver cr = getContentResolver();
        File stageDir = new File(getCacheDir(), "incoming_shares");
        if (!stageDir.exists()) stageDir.mkdirs();

        int idx = 0;
        for (Uri u : uris) {
            if (u == null) continue;
            InputStream in = null;
            FileOutputStream fos = null;
            try {
                String mime = cr.getType(u);
                if (mime == null || mime.isEmpty()) {
                    mime = intent.getType() != null ? intent.getType() : "application/octet-stream";
                }
                String displayName = queryDisplayName(cr, u);
                if (displayName == null || displayName.isEmpty()) {
                    String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
                    displayName = "share_" + System.currentTimeMillis() + "_" + idx + (ext != null ? "." + ext : "");
                }

                File tmp = new File(stageDir, "st_" + System.currentTimeMillis() + "_" + idx);
                in = cr.openInputStream(u);
                if (in == null) continue;
                fos = new FileOutputStream(tmp);
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                }
                fos.flush();
                result.add(new StagedFile(tmp, displayName, mime));
                idx++;
            } catch (Exception ignored) {
            } finally {
                try { if (in != null) in.close(); } catch (Exception ignored) {}
                try { if (fos != null) fos.close(); } catch (Exception ignored) {}
            }
        }
        return result;
    }

    private String queryDisplayName(ContentResolver cr, Uri uri) {
        Cursor c = null;
        try {
            c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return c.getString(idx);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return null;
    }

    private void stageShareAndLoadAsync(final List<StagedFile> files, final String title, final String text) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                String spToken = null;
                HttpURLConnection conn = null;
                try {
                    String boundary = "----DigiComNativeShare" + System.currentTimeMillis();
                    conn = (HttpURLConnection) new URL(STAGE_SHARE_ENDPOINT).openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setDoOutput(true);
                    conn.setDoInput(true);
                    conn.setUseCaches(false);
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

                    DataOutputStream out = new DataOutputStream(conn.getOutputStream());
                    if (title != null && !title.isEmpty()) writeFormField(out, boundary, "title", title);
                    if (text != null && !text.isEmpty()) writeFormField(out, boundary, "text", text);
                    if (files != null) {
                        for (StagedFile sf : files) {
                            writeFileField(out, boundary, "media", sf);
                        }
                    }
                    out.writeBytes("--" + boundary + "--\r\n");
                    out.flush();
                    out.close();

                    if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                        InputStream is = conn.getInputStream();
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] b = new byte[4096];
                        int r;
                        while ((r = is.read(b)) != -1) baos.write(b, 0, r);
                        is.close();
                        JSONObject json = new JSONObject(baos.toString("UTF-8"));
                        spToken = json.optString("sp", null);
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) conn.disconnect();
                    if (files != null) {
                        for (StagedFile sf : files) {
                            try { sf.tempFile.delete(); } catch (Exception ignored) {}
                        }
                    }
                }

                final String finalSp = spToken;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        mStagedShareSp = finalSp;
                        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                                .edit()
                                .putBoolean(KEY_REFERRER_CHECKED, true)
                                .apply();
                        loadInitialUrl();
                    }
                });
            }
        }).start();
    }

    private void writeFormField(DataOutputStream out, String boundary, String name, String value) throws Exception {
        out.writeBytes("--" + boundary + "\r\n");
        out.writeBytes("Content-Disposition: form-data; name=\"" + name + "\"\r\n");
        out.writeBytes("Content-Type: text/plain; charset=UTF-8\r\n\r\n");
        out.write(value.getBytes("UTF-8"));
        out.writeBytes("\r\n");
    }

    private void writeFileField(DataOutputStream out, String boundary, String fieldName, StagedFile sf) throws Exception {
        String safeFileName = sf.displayName.replace("\"", "_");
        out.writeBytes("--" + boundary + "\r\n");
        out.writeBytes("Content-Disposition: form-data; name=\"" + fieldName + "\"; filename=\"" + safeFileName + "\"\r\n");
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

    // =========================================================================
    // ÉTAPE 1: NATIVE HARDWARE AAC VOICE RECORDER + PROXIMITY EARPIECE ROUTING
    // =========================================================================

    private static class VoiceRecordResult {
        final File file;
        final int durationSec;

        VoiceRecordResult(File file, int durationSec) {
            this.file = file;
            this.durationSec = durationSec;
        }
    }

    private synchronized String startHardwareAacRecordingInternal() {
        stopHardwareAacRecordingInternal(true);
        try {
            File voiceDir = new File(getCacheDir(), "voice_notes");
            if (!voiceDir.exists()) voiceDir.mkdirs();
            File outFile = new File(voiceDir, "voice_" + System.currentTimeMillis() + ".m4a");

            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                mVoiceRecordWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "digicom:VoiceRecorderLock");
                mVoiceRecordWakeLock.setReferenceCounted(false);
                mVoiceRecordWakeLock.acquire(10 * 60 * 1000L); // Keep CPU & mic alive up to 10 min even if screen locks
            }

            MediaRecorder recorder;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                recorder = new MediaRecorder(this);
            } else {
                recorder = new MediaRecorder();
            }
            // Pure MIC source (never VOICE_COMMUNICATION during 1-way dictation -> zero hollow metallic DSP echo)
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            recorder.setAudioChannels(1);
            recorder.setAudioSamplingRate(44100);
            recorder.setAudioEncodingBitRate(64000);
            recorder.setOutputFile(outFile.getAbsolutePath());
            recorder.prepare();
            recorder.start();

            mNativeVoiceRecorder = recorder;
            mCurrentVoiceFile = outFile;
            mVoiceRecordStartMs = System.currentTimeMillis();
            return "OK";
        } catch (Exception e) {
            stopHardwareAacRecordingInternal(true);
            return "ERROR:" + (e.getMessage() != null ? e.getMessage() : "recorder_init_failed");
        }
    }

    private synchronized VoiceRecordResult stopHardwareAacRecordingInternal(boolean discardFile) {
        MediaRecorder rec = mNativeVoiceRecorder;
        File out = mCurrentVoiceFile;
        long startMs = mVoiceRecordStartMs;

        mNativeVoiceRecorder = null;
        mCurrentVoiceFile = null;
        mVoiceRecordStartMs = 0L;

        if (mVoiceRecordWakeLock != null) {
            try {
                if (mVoiceRecordWakeLock.isHeld()) mVoiceRecordWakeLock.release();
            } catch (Exception ignored) {}
            mVoiceRecordWakeLock = null;
        }

        if (rec != null) {
            try {
                rec.stop();
            } catch (Exception ignored) {}
            try {
                rec.reset();
                rec.release();
            } catch (Exception ignored) {}
        }

        if (discardFile) {
            if (out != null && out.exists()) {
                try { out.delete(); } catch (Exception ignored) {}
            }
            return null;
        }

        int durSec = Math.max(1, (int) ((System.currentTimeMillis() - startMs) / 1000L));
        return new VoiceRecordResult(out, durSec);
    }

    private void uploadNativeVoiceFileAsync(
            final String requestId,
            final File voiceFile,
            final int durationSec,
            final String bearerToken) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                String uploadedUrl = null;
                String lastError = "Échec réseau lors de l'envoi vocal.";

                for (int attempt = 1; attempt <= 2; attempt++) {
                    HttpURLConnection conn = null;
                    try {
                        String boundary = "----DigiComVoiceUpload" + System.currentTimeMillis();
                        conn = (HttpURLConnection) new URL(UPLOAD_ENDPOINT).openConnection();
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(45000);
                        conn.setDoOutput(true);
                        conn.setDoInput(true);
                        conn.setUseCaches(false);
                        conn.setRequestMethod("POST");

                        String cookie = CookieManager.getInstance().getCookie(UPLOAD_ENDPOINT);
                        if (cookie != null && !cookie.isEmpty()) {
                            conn.setRequestProperty("Cookie", cookie);
                        }
                        if (bearerToken != null && !bearerToken.isEmpty()) {
                            conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
                        }
                        conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

                        DataOutputStream out = new DataOutputStream(conn.getOutputStream());
                        StagedFile sf = new StagedFile(voiceFile, voiceFile.getName(), "audio/mp4");
                        writeFileField(out, boundary, "file", sf);
                        out.writeBytes("--" + boundary + "--\r\n");
                        out.flush();
                        out.close();

                        int status = conn.getResponseCode();
                        InputStream is = (status >= 200 && status < 300) ? conn.getInputStream() : conn.getErrorStream();
                        String respBody = "";
                        if (is != null) {
                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                            byte[] buf = new byte[4096];
                            int r;
                            while ((r = is.read(buf)) != -1) baos.write(buf, 0, r);
                            is.close();
                            respBody = baos.toString("UTF-8");
                        }

                        if (status >= 200 && status < 300) {
                            JSONObject json = new JSONObject(respBody);
                            uploadedUrl = json.optString("url", null);
                            if (uploadedUrl != null && !uploadedUrl.isEmpty()) {
                                break;
                            }
                        } else if (!respBody.isEmpty()) {
                            try {
                                JSONObject errJson = new JSONObject(respBody);
                                lastError = errJson.optString("error", lastError);
                            } catch (Exception ignored) {}
                        }
                    } catch (Exception e) {
                        if (e.getMessage() != null) lastError = e.getMessage();
                    } finally {
                        if (conn != null) conn.disconnect();
                    }

                    if (attempt == 1) {
                        try { Thread.sleep(1200L); } catch (InterruptedException ignored) {}
                    }
                }

                try { voiceFile.delete(); } catch (Exception ignored) {}

                if (uploadedUrl != null && !uploadedUrl.isEmpty()) {
                    notifyVoiceUploadResultJs(requestId, true, uploadedUrl, durationSec, "");
                } else {
                    notifyVoiceUploadResultJs(requestId, false, "", 0, lastError);
                }
            }
        }).start();
    }

    private void notifyVoiceUploadResultJs(
            final String requestId,
            final boolean success,
            final String url,
            final int durationSec,
            final String errorMsg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView == null) return;
                String safeReq = escapeJsString(requestId);
                String safeUrl = escapeJsString(url);
                String safeErr = escapeJsString(errorMsg);
                String js = "window.onNativeVoiceUploadResult && window.onNativeVoiceUploadResult('"
                        + safeReq + "'," + success + ",'" + safeUrl + "'," + durationSec + ",'" + safeErr + "');";
                mWebView.evaluateJavascript(js, null);
            }
        });
    }

    private String escapeJsString(String raw) {
        if (raw == null) return "";
        return raw.replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\r", " ")
                .replace("\n", " ");
    }

    private void updateVoiceProximityWatchInternal(
            boolean active,
            String audioUrl,
            float speed,
            String bearerToken) {
        if (!active) {
            mVoiceProximityWatching = false;
            stopNativeEarpiecePlayerInternal(false);
            if (mSensorManager != null && mProximityListener != null) {
                try { mSensorManager.unregisterListener(mProximityListener); } catch (Exception ignored) {}
            }
            if (mProximityScreenWakeLock != null) {
                try {
                    if (mProximityScreenWakeLock.isHeld()) mProximityScreenWakeLock.release();
                } catch (Exception ignored) {}
                mProximityScreenWakeLock = null;
            }
            return;
        }

        mTrackedVoiceUrl = resolveAppUrl(audioUrl);
        mTrackedVoiceSpeed = (speed > 0.4f && speed <= 3.0f) ? speed : 1.0f;
        mTrackedVoiceToken = bearerToken;

        if (isExternalHeadsetConnected()) {
            // User already has Bluetooth / wired earphones in ear -> no need for proximity earpiece switch
            return;
        }

        if (mSensorManager == null) {
            mSensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        }
        if (mSensorManager != null && mProximitySensor == null) {
            mProximitySensor = mSensorManager.getDefaultSensor(Sensor.TYPE_PROXIMITY);
        }
        if (mProximitySensor == null) return;

        if (mProximityScreenWakeLock == null) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                mProximityScreenWakeLock = pm.newWakeLock(
                        PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK,
                        "digicom:VoiceProximityScreenOff");
                mProximityScreenWakeLock.setReferenceCounted(false);
            }
        }
        if (mProximityScreenWakeLock != null && !mProximityScreenWakeLock.isHeld()) {
            try { mProximityScreenWakeLock.acquire(10 * 60 * 1000L); } catch (Exception ignored) {}
        }

        if (mProximityListener == null) {
            mProximityListener = new SensorEventListener() {
                @Override
                public void onSensorChanged(SensorEvent event) {
                    if (!mVoiceProximityWatching || event == null || event.values == null || event.values.length == 0) {
                        return;
                    }
                    float dist = event.values[0];
                    float maxRange = mProximitySensor != null ? mProximitySensor.getMaximumRange() : 5.0f;
                    boolean isNear = dist < maxRange && dist < 5.0f;

                    if (isNear && !mIsEarpiecePlaying) {
                        mIsEarpiecePlaying = true;
                        if (mWebView != null) {
                            // Ask JS to pause HTML5 loudspeaker immediately and hand over exact currentTime in seconds
                            mWebView.evaluateJavascript(
                                    "window.onNativeProximityEarSwitch && window.onNativeProximityEarSwitch(true);",
                                    null);
                        }
                    } else if (!isNear && mIsEarpiecePlaying) {
                        stopNativeEarpiecePlayerInternal(true);
                    }
                }

                @Override
                public void onAccuracyChanged(Sensor sensor, int accuracy) {}
            };
        }

        if (!mVoiceProximityWatching) {
            mVoiceProximityWatching = true;
            try {
                mSensorManager.registerListener(
                        mProximityListener,
                        mProximitySensor,
                        SensorManager.SENSOR_DELAY_NORMAL);
            } catch (Exception ignored) {}
        }
    }

    private boolean isExternalHeadsetConnected() {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                AudioDeviceInfo[] devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                for (AudioDeviceInfo d : devices) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                            || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                            || t == AudioDeviceInfo.TYPE_BLE_HEADSET
                            || t == AudioDeviceInfo.TYPE_WIRED_HEADSET
                            || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                            || t == AudioDeviceInfo.TYPE_USB_HEADSET) {
                        return true;
                    }
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private void routeAudioToEarpiece(boolean enableEarpiece) {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (enableEarpiece) {
                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    for (AudioDeviceInfo dev : am.getAvailableCommunicationDevices()) {
                        if (dev.getType() == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                            am.setCommunicationDevice(dev);
                            break;
                        }
                    }
                } else {
                    am.setSpeakerphoneOn(false);
                }
                setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
            } else {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try { am.clearCommunicationDevice(); } catch (Exception ignored) {}
                } else {
                    am.setSpeakerphoneOn(true);
                }
                am.setMode(AudioManager.MODE_NORMAL);
                setVolumeControlStream(AudioManager.STREAM_MUSIC);
            }
        } catch (Exception ignored) {}
    }

    private void startNativeEarpiecePlayerAsync(final int seekMs) {
        final String targetUrl = mTrackedVoiceUrl;
        final String token = mTrackedVoiceToken;
        final float speed = mTrackedVoiceSpeed;
        if (targetUrl == null || targetUrl.isEmpty() || !mIsEarpiecePlaying) return;

        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    File cacheDir = new File(getCacheDir(), "voice_earpiece_cache");
                    if (!cacheDir.exists()) cacheDir.mkdirs();
                    String fileKey = sanitizeFileName(Uri.parse(targetUrl).getLastPathSegment(), "voice_tmp.m4a");
                    final File cachedFile = new File(cacheDir, fileKey);

                    if (!cachedFile.exists() || cachedFile.length() < 64) {
                        conn = (HttpURLConnection) new URL(targetUrl).openConnection();
                        conn.setConnectTimeout(10000);
                        conn.setReadTimeout(20000);
                        String cookie = CookieManager.getInstance().getCookie(targetUrl);
                        if (cookie != null && !cookie.isEmpty()) {
                            conn.setRequestProperty("Cookie", cookie);
                        }
                        if (token != null && !token.isEmpty()) {
                            conn.setRequestProperty("Authorization", "Bearer " + token);
                        }
                        InputStream in = conn.getInputStream();
                        FileOutputStream fos = new FileOutputStream(cachedFile);
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) fos.write(buf, 0, n);
                        fos.flush();
                        fos.close();
                        in.close();
                    }

                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (!mIsEarpiecePlaying) return;
                            playCachedVoiceInEarpieceUi(cachedFile, seekMs, speed);
                        }
                    });
                } catch (Exception e) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            stopNativeEarpiecePlayerInternal(true);
                        }
                    });
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private void playCachedVoiceInEarpieceUi(File audioFile, int seekMs, float speed) {
        stopEarpieceMediaPlayerOnly();
        try {
            routeAudioToEarpiece(true);

            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            FileInputStream fis = new FileInputStream(audioFile);
            mp.setDataSource(fis.getFD());
            fis.close();
            mp.prepare();

            int durMs = mp.getDuration();
            if (seekMs > 0 && (durMs <= 0 || seekMs < durMs - 150)) {
                mp.seekTo(seekMs);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && Math.abs(speed - 1.0f) > 0.05f) {
                try {
                    PlaybackParams params = mp.getPlaybackParams();
                    params.setSpeed(speed);
                    mp.setPlaybackParams(params);
                } catch (Exception ignored) {}
            }

            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mediaPlayer) {
                    mIsEarpiecePlaying = false;
                    stopEarpieceMediaPlayerOnly();
                    routeAudioToEarpiece(false);
                    if (mWebView != null) {
                        mWebView.evaluateJavascript(
                                "window.onNativeEarpieceEnded && window.onNativeEarpieceEnded();",
                                null);
                    }
                }
            });

            mp.start();
            mEarpiecePlayer = mp;

            mEarpieceProgressRunnable = new Runnable() {
                @Override
                public void run() {
                    if (!mIsEarpiecePlaying || mEarpiecePlayer == null) return;
                    try {
                        if (mEarpiecePlayer.isPlaying()) {
                            double curS = mEarpiecePlayer.getCurrentPosition() / 1000.0;
                            double durS = Math.max(0.0, mEarpiecePlayer.getDuration() / 1000.0);
                            if (mWebView != null) {
                                mWebView.evaluateJavascript(
                                        "window.onNativeEarpieceProgress && window.onNativeEarpieceProgress("
                                                + curS + "," + durS + ");",
                                        null);
                            }
                            mMainHandler.postDelayed(this, 120L);
                        }
                    } catch (Exception ignored) {}
                }
            };
            mMainHandler.postDelayed(mEarpieceProgressRunnable, 100L);
        } catch (Exception e) {
            stopNativeEarpiecePlayerInternal(true);
        }
    }

    private void stopEarpieceMediaPlayerOnly() {
        if (mEarpieceProgressRunnable != null) {
            mMainHandler.removeCallbacks(mEarpieceProgressRunnable);
            mEarpieceProgressRunnable = null;
        }
        if (mEarpiecePlayer != null) {
            try {
                if (mEarpiecePlayer.isPlaying()) mEarpiecePlayer.stop();
            } catch (Exception ignored) {}
            try {
                mEarpiecePlayer.release();
            } catch (Exception ignored) {}
            mEarpiecePlayer = null;
        }
    }

    private void stopNativeEarpiecePlayerInternal(boolean notifyJsPauseAtCurrentPos) {
        double lastPosSec = -1.0;
        if (mEarpiecePlayer != null) {
            try {
                lastPosSec = mEarpiecePlayer.getCurrentPosition() / 1000.0;
            } catch (Exception ignored) {}
        }
        boolean wasEarpiece = mIsEarpiecePlaying;
        mIsEarpiecePlaying = false;
        stopEarpieceMediaPlayerOnly();
        if (wasEarpiece) {
            routeAudioToEarpiece(false);
            if (notifyJsPauseAtCurrentPos && mWebView != null) {
                final double pos = lastPosSec;
                mWebView.evaluateJavascript(
                        "window.onNativeProximityEarSwitch && window.onNativeProximityEarSwitch(false," + pos + ");",
                        null);
            }
        }
    }

    // =========================================================================
    // ÉTAPE 2: NATIVE PHOTO PICKER, DIRECT CAMERA & BACKGROUND STREAMING UPLOAD
    // =========================================================================

    private void launchNativeMediaPickerInternal() {
        try {
            // Try official Android Photo Picker bottom-sheet first (Android 13+ or backported Play Services)
            Intent pickImages = new Intent("android.provider.action.PICK_IMAGES");
            pickImages.putExtra("android.provider.extra.PICK_IMAGES_MAX", 5);
            if (pickImages.resolveActivity(getPackageManager()) != null) {
                startActivityForResult(pickImages, REQ_NATIVE_PICK_MEDIA);
                return;
            }
        } catch (Exception ignored) {}

        try {
            Intent gallery = new Intent(Intent.ACTION_GET_CONTENT);
            gallery.addCategory(Intent.CATEGORY_OPENABLE);
            gallery.setType("*/*");
            gallery.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
            gallery.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(Intent.createChooser(gallery, "Photos & Vidéos"), REQ_NATIVE_PICK_MEDIA);
        } catch (Exception e) {
            Toast.makeText(this, "Impossible d'ouvrir la galerie", Toast.LENGTH_SHORT).show();
        }
    }

    private void launchDirectCameraCaptureInternal() {
        try {
            File camDir = new File(getCacheDir(), "camera_captures");
            if (!camDir.exists()) camDir.mkdirs();
            File photoFile = new File(camDir, "photo_" + System.currentTimeMillis() + ".jpg");
            Uri photoUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    photoFile);

            Intent camIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            camIntent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            camIntent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);

            mPendingCameraPhotoFile = photoFile;
            startActivityForResult(camIntent, REQ_NATIVE_CAMERA_PHOTO);
        } catch (Exception e) {
            mPendingCameraPhotoFile = null;
            Toast.makeText(this, "Caméra indisponible sur cet appareil", Toast.LENGTH_SHORT).show();
        }
    }

    private void launchNativeDocOrAudioPickerInternal(boolean audioOnly) {
        try {
            Intent docIntent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            docIntent.addCategory(Intent.CATEGORY_OPENABLE);
            if (audioOnly) {
                docIntent.setType("audio/*");
            } else {
                docIntent.setType("*/*");
                docIntent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/pdf",
                        "application/msword",
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        "application/vnd.ms-excel",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        "application/vnd.ms-powerpoint",
                        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                        "text/plain",
                        "text/csv",
                        "application/zip",
                        "application/x-rar-compressed",
                        "application/vnd.rar"
                });
            }
            startActivityForResult(docIntent, audioOnly ? REQ_NATIVE_PICK_AUDIO : REQ_NATIVE_PICK_DOC);
        } catch (Exception e) {
            Toast.makeText(this, "Impossible d'ouvrir le sélecteur de fichiers", Toast.LENGTH_SHORT).show();
        }
    }

    private long queryFileSize(ContentResolver cr, Uri uri) {
        Cursor c = null;
        try {
            c = cr.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return 0L;
    }

    private File prepareUploadTempFile(Uri sourceUri, File cameraFile, String rawMime, String displayName) throws Exception {
        File stageDir = new File(getCacheDir(), "native_uploads");
        if (!stageDir.exists()) stageDir.mkdirs();

        boolean isCompressiblePhoto = rawMime != null
                && (rawMime.equalsIgnoreCase("image/jpeg")
                || rawMime.equalsIgnoreCase("image/jpg")
                || rawMime.equalsIgnoreCase("image/png"));

        if (isCompressiblePhoto) {
            File compressedOut = tryCompressImageWithExif(sourceUri, cameraFile, stageDir);
            if (compressedOut != null && compressedOut.exists() && compressedOut.length() > 128) {
                if (cameraFile != null && cameraFile.exists()) {
                    try { cameraFile.delete(); } catch (Exception ignored) {}
                }
                return compressedOut;
            }
        }

        if (cameraFile != null && cameraFile.exists()) {
            return cameraFile;
        }

        String ext = "";
        int dot = displayName != null ? displayName.lastIndexOf('.') : -1;
        if (dot >= 0) ext = displayName.substring(dot);
        else if (rawMime != null) {
            String mExt = MimeTypeMap.getSingleton().getExtensionFromMimeType(rawMime);
            if (mExt != null) ext = "." + mExt;
        }

        File dest = new File(stageDir, "up_" + System.currentTimeMillis() + ext);
        InputStream in = getContentResolver().openInputStream(sourceUri);
        if (in == null) throw new Exception("Impossible de lire le fichier sélectionné.");
        FileOutputStream fos = new FileOutputStream(dest);
        byte[] buf = new byte[32768];
        int n;
        while ((n = in.read(buf)) != -1) {
            fos.write(buf, 0, n);
        }
        fos.flush();
        fos.close();
        in.close();
        return dest;
    }

    private File tryCompressImageWithExif(Uri sourceUri, File sourceFile, File stageDir) {
        InputStream boundsStream = null;
        InputStream exifStream = null;
        InputStream decodeStream = null;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            boundsStream = sourceFile != null
                    ? new FileInputStream(sourceFile)
                    : getContentResolver().openInputStream(sourceUri);
            if (boundsStream == null) return null;
            BitmapFactory.decodeStream(boundsStream, null, bounds);
            boundsStream.close();
            boundsStream = null;

            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;

            int maxDim = 1600;
            int sampleSize = 1;
            while ((bounds.outWidth / sampleSize) > maxDim * 2 || (bounds.outHeight / sampleSize) > maxDim * 2) {
                sampleSize *= 2;
            }

            exifStream = sourceFile != null
                    ? new FileInputStream(sourceFile)
                    : getContentResolver().openInputStream(sourceUri);
            int rotationDegrees = 0;
            if (exifStream != null) {
                ExifInterface exif = new ExifInterface(exifStream);
                int orientation = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                if (orientation == ExifInterface.ORIENTATION_ROTATE_90) rotationDegrees = 90;
                else if (orientation == ExifInterface.ORIENTATION_ROTATE_180) rotationDegrees = 180;
                else if (orientation == ExifInterface.ORIENTATION_ROTATE_270) rotationDegrees = 270;
                exifStream.close();
                exifStream = null;
            }

            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sampleSize;
            decodeStream = sourceFile != null
                    ? new FileInputStream(sourceFile)
                    : getContentResolver().openInputStream(sourceUri);
            if (decodeStream == null) return null;
            Bitmap bmp = BitmapFactory.decodeStream(decodeStream, null, opts);
            decodeStream.close();
            decodeStream = null;
            if (bmp == null) return null;

            int w = bmp.getWidth();
            int h = bmp.getHeight();
            float scale = Math.min(1.0f, (float) maxDim / Math.max(w, h));
            if (scale < 0.99f || rotationDegrees != 0) {
                Matrix m = new Matrix();
                if (scale < 0.99f) m.postScale(scale, scale);
                if (rotationDegrees != 0) m.postRotate(rotationDegrees);
                Bitmap transformed = Bitmap.createBitmap(bmp, 0, 0, w, h, m, true);
                if (transformed != bmp) bmp.recycle();
                bmp = transformed;
            }

            File outJpg = new File(stageDir, "img_" + System.currentTimeMillis() + ".jpg");
            FileOutputStream fos = new FileOutputStream(outJpg);
            bmp.compress(Bitmap.CompressFormat.JPEG, 83, fos);
            fos.flush();
            fos.close();
            bmp.recycle();
            return outJpg;
        } catch (Throwable ignored) {
            return null;
        } finally {
            try { if (boundsStream != null) boundsStream.close(); } catch (Exception ignored) {}
            try { if (exifStream != null) exifStream.close(); } catch (Exception ignored) {}
            try { if (decodeStream != null) decodeStream.close(); } catch (Exception ignored) {}
        }
    }

    private String buildQuickThumbDataUrl(File imageFile) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(imageFile.getAbsolutePath(), bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return "";
            int sample = 1;
            while ((bounds.outWidth / sample) > 320 || (bounds.outHeight / sample) > 320) {
                sample *= 2;
            }
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap tiny = BitmapFactory.decodeFile(imageFile.getAbsolutePath(), opts);
            if (tiny == null) return "";
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            tiny.compress(Bitmap.CompressFormat.JPEG, 65, baos);
            tiny.recycle();
            return "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void enqueueNativeAttachmentUploadAsync(
            final Uri pickedUri,
            final File directCameraFile,
            final String bearerToken) {
        final String jobId = "nmedia_" + System.currentTimeMillis() + "_" + (int) (Math.random() * 9000 + 1000);

        new Thread(new Runnable() {
            @Override
            public void run() {
                PowerManager.WakeLock wl = null;
                File uploadFile = null;
                try {
                    PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                    if (pm != null) {
                        wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "digicom:NativeMediaUpload");
                        wl.setReferenceCounted(false);
                        wl.acquire(15 * 60 * 1000L); // Keep upload alive up to 15 min even if phone screen locks
                    }

                    ContentResolver cr = getContentResolver();
                    String mime;
                    String displayName;

                    if (directCameraFile != null) {
                        mime = "image/jpeg";
                        displayName = directCameraFile.getName();
                    } else {
                        mime = cr.getType(pickedUri);
                        displayName = queryDisplayName(cr, pickedUri);
                        if (mime == null || mime.isEmpty()) {
                            mime = determineMime(displayName != null ? displayName : "", null);
                        }
                        if (displayName == null || displayName.trim().isEmpty()) {
                            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
                            displayName = "media_" + System.currentTimeMillis() + (ext != null ? "." + ext : ".bin");
                        } else if (!displayName.contains(".")) {
                            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
                            if (ext != null) displayName = displayName + "." + ext;
                        }
                    }

                    uploadFile = prepareUploadTempFile(pickedUri, directCameraFile, mime, displayName);
                    if (uploadFile.getName().endsWith(".jpg") && mime != null && mime.startsWith("image/") && !mime.equals("image/gif")) {
                        mime = "image/jpeg";
                        int dot = displayName.lastIndexOf('.');
                        displayName = (dot > 0 ? displayName.substring(0, dot) : displayName) + ".jpg";
                    }

                    final long finalLocalSize = uploadFile.length();
                    if (finalLocalSize > 60L * 1024L * 1024L) {
                        notifyNativeAttachmentCompletedJs(jobId, false, "", displayName, finalLocalSize, mime,
                                "Fichier trop volumineux (maximum 60 Mo).");
                        return;
                    }

                    final String fileType = mime.startsWith("image/") ? "image"
                            : (mime.startsWith("video/") ? "video"
                            : (mime.startsWith("audio/") ? "audio" : "file"));
                    final String thumbDataUrl = "image".equals(fileType) ? buildQuickThumbDataUrl(uploadFile) : "";
                    final String safeDisplay = displayName;
                    final String safeMime = mime;

                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (mWebView == null) return;
                            String js = "window.onNativeAttachmentStarted && window.onNativeAttachmentStarted('"
                                    + escapeJsString(jobId) + "','"
                                    + escapeJsString(fileType) + "','"
                                    + escapeJsString(safeDisplay) + "',"
                                    + finalLocalSize + ",'"
                                    + escapeJsString(safeMime) + "','"
                                    + escapeJsString(thumbDataUrl) + "');";
                            mWebView.evaluateJavascript(js, null);
                        }
                    });

                    String uploadedUrl = null;
                    String serverFileName = displayName;
                    long serverSize = finalLocalSize;
                    String serverMime = mime;
                    String lastErr = "Connexion interrompue pendant l'envoi.";

                    for (int attempt = 1; attempt <= 2; attempt++) {
                        HttpURLConnection conn = null;
                        try {
                            String boundary = "----DigiComNativeMedia" + System.currentTimeMillis();
                            String safeFn = displayName.replace("\"", "_");
                            byte[] headerBytes = ("--" + boundary + "\r\n"
                                    + "Content-Disposition: form-data; name=\"file\"; filename=\"" + safeFn + "\"\r\n"
                                    + "Content-Type: " + mime + "\r\n\r\n").getBytes("UTF-8");
                            byte[] footerBytes = ("\r\n--" + boundary + "--\r\n").getBytes("UTF-8");
                            long totalBodyBytes = headerBytes.length + finalLocalSize + footerBytes.length;

                            conn = (HttpURLConnection) new URL(UPLOAD_ENDPOINT).openConnection();
                            conn.setConnectTimeout(20000);
                            conn.setReadTimeout(180000);
                            conn.setDoOutput(true);
                            conn.setDoInput(true);
                            conn.setUseCaches(false);
                            conn.setRequestMethod("POST");
                            conn.setFixedLengthStreamingMode(totalBodyBytes);

                            String cookie = CookieManager.getInstance().getCookie(UPLOAD_ENDPOINT);
                            if (cookie != null && !cookie.isEmpty()) {
                                conn.setRequestProperty("Cookie", cookie);
                            }
                            if (bearerToken != null && !bearerToken.isEmpty()) {
                                conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
                            }
                            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

                            DataOutputStream out = new DataOutputStream(conn.getOutputStream());
                            out.write(headerBytes);

                            FileInputStream fis = new FileInputStream(uploadFile);
                            byte[] buf = new byte[32768];
                            long sentBytes = 0L;
                            int lastReportedPct = -1;
                            int r;
                            while ((r = fis.read(buf)) != -1) {
                                out.write(buf, 0, r);
                                sentBytes += r;
                                int pct = (int) Math.min(99L, Math.round((sentBytes * 100.0) / Math.max(1L, finalLocalSize)));
                                if (pct >= lastReportedPct + 3 || pct == 99) {
                                    lastReportedPct = pct;
                                    notifyNativeAttachmentProgressJs(jobId, pct);
                                }
                            }
                            fis.close();

                            out.write(footerBytes);
                            out.flush();
                            out.close();

                            int status = conn.getResponseCode();
                            InputStream is = (status >= 200 && status < 300) ? conn.getInputStream() : conn.getErrorStream();
                            String resp = "";
                            if (is != null) {
                                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                byte[] rb = new byte[4096];
                                int nr;
                                while ((nr = is.read(rb)) != -1) baos.write(rb, 0, nr);
                                is.close();
                                resp = baos.toString("UTF-8");
                            }

                            if (status >= 200 && status < 300) {
                                JSONObject json = new JSONObject(resp);
                                uploadedUrl = json.optString("url", null);
                                serverFileName = json.optString("fileName", displayName);
                                serverSize = json.optLong("fileSize", finalLocalSize);
                                serverMime = json.optString("mimeType", mime);
                                if (uploadedUrl != null && !uploadedUrl.isEmpty()) {
                                    break;
                                }
                            } else if (!resp.isEmpty()) {
                                try {
                                    JSONObject ej = new JSONObject(resp);
                                    lastErr = ej.optString("error", lastErr);
                                } catch (Exception ignored) {}
                                if (status >= 400 && status < 500 && status != 408 && status != 429) {
                                    break; // Client validation error -> don't retry
                                }
                            }
                        } catch (Exception e) {
                            if (e.getMessage() != null) lastErr = e.getMessage();
                        } finally {
                            if (conn != null) conn.disconnect();
                        }

                        if (attempt == 1) {
                            try { Thread.sleep(1500L); } catch (InterruptedException ignored) {}
                        }
                    }

                    if (uploadedUrl != null && !uploadedUrl.isEmpty()) {
                        notifyNativeAttachmentCompletedJs(jobId, true, uploadedUrl, serverFileName, serverSize, serverMime, "");
                    } else {
                        notifyNativeAttachmentCompletedJs(jobId, false, "", displayName, finalLocalSize, mime, lastErr);
                    }
                } catch (Exception e) {
                    notifyNativeAttachmentCompletedJs(jobId, false, "", "Fichier", 0L, "application/octet-stream",
                            e.getMessage() != null ? e.getMessage() : "Erreur de lecture du fichier");
                } finally {
                    if (uploadFile != null && uploadFile.exists()) {
                        try { uploadFile.delete(); } catch (Exception ignored) {}
                    }
                    if (wl != null && wl.isHeld()) {
                        try { wl.release(); } catch (Exception ignored) {}
                    }
                }
            }
        }).start();
    }

    private void notifyNativeAttachmentProgressJs(final String jobId, final int pct) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView == null) return;
                mWebView.evaluateJavascript(
                        "window.onNativeAttachmentProgress && window.onNativeAttachmentProgress('"
                                + escapeJsString(jobId) + "'," + pct + ");",
                        null);
            }
        });
    }

    private void notifyNativeAttachmentCompletedJs(
            final String jobId,
            final boolean success,
            final String url,
            final String fileName,
            final long fileSize,
            final String mimeType,
            final String errorMsg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView == null) return;
                String js = "window.onNativeAttachmentCompleted && window.onNativeAttachmentCompleted('"
                        + escapeJsString(jobId) + "',"
                        + success + ",'"
                        + escapeJsString(url) + "','"
                        + escapeJsString(fileName) + "',"
                        + fileSize + ",'"
                        + escapeJsString(mimeType) + "','"
                        + escapeJsString(errorMsg) + "');";
                mWebView.evaluateJavascript(js, null);
            }
        });
    }

    // =========================================================================
    // ÉTAPE 3: PERSISTENT OFFLINE DOCUMENT CACHE & NATIVE ACTION_VIEW OPENER
    // =========================================================================

    private static final long MAX_DOC_CACHE_BYTES = 250L * 1024L * 1024L; // 250 MB LRU cap

    private File resolvePersistentDocCacheFile(String rawUrl, String rawFileName) {
        String absUrl = resolveAppUrl(rawUrl);
        String cleanUrlKey = absUrl.split("#")[0].split("\\?")[0];
        String fallbackName = Uri.parse(cleanUrlKey).getLastPathSegment();
        if (fallbackName == null || fallbackName.isEmpty()) fallbackName = "document.pdf";
        String safeName = sanitizeFileName(rawFileName, fallbackName);
        if (!safeName.contains(".") && fallbackName.contains(".")) {
            safeName = safeName + fallbackName.substring(fallbackName.lastIndexOf('.'));
        }

        String hashPrefix = shortSha256Hex(cleanUrlKey);
        File cacheDir = new File(getFilesDir(), "doc_cache");
        if (!cacheDir.exists()) cacheDir.mkdirs();
        return new File(cacheDir, hashPrefix + "_" + safeName);
    }

    private String shortSha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder(12);
            for (int i = 0; i < 6 && i < digest.length; i++) {
                sb.append(String.format("%02x", digest[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(Math.abs(input.hashCode()));
        }
    }

    private String determineRichDocumentMime(String fileName, String serverContentType) {
        if (fileName != null) {
            int dot = fileName.lastIndexOf('.');
            if (dot >= 0 && dot < fileName.length() - 1) {
                String ext = fileName.substring(dot + 1).toLowerCase();
                switch (ext) {
                    case "pdf": return "application/pdf";
                    case "doc": return "application/msword";
                    case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                    case "xls": return "application/vnd.ms-excel";
                    case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                    case "ppt": return "application/vnd.ms-powerpoint";
                    case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
                    case "csv": return "text/csv";
                    case "txt":
                    case "log":
                    case "md": return "text/plain";
                    case "zip": return "application/zip";
                    case "rar": return "application/vnd.rar";
                }
            }
        }
        return determineMime(fileName != null ? fileName : "", serverContentType);
    }

    private void pruneDocCacheIfNeeded(File cacheDir, File keepFile) {
        try {
            File[] files = cacheDir.listFiles();
            if (files == null || files.length <= 5) return;
            long total = 0L;
            for (File f : files) {
                if (f.isFile()) total += f.length();
            }
            if (total <= MAX_DOC_CACHE_BYTES) return;

            Arrays.sort(files, new Comparator<File>() {
                @Override
                public int compare(File a, File b) {
                    return Long.compare(a.lastModified(), b.lastModified());
                }
            });
            for (File f : files) {
                if (total <= (MAX_DOC_CACHE_BYTES * 80L / 100L)) break;
                if (keepFile != null && f.getAbsolutePath().equals(keepFile.getAbsolutePath())) continue;
                long len = f.length();
                if (f.delete()) total -= len;
            }
        } catch (Exception ignored) {}
    }

    private void openDocumentWithOfflineCacheAsync(
            final String requestId,
            final String rawUrl,
            final String rawFileName,
            final String bearerToken) {
        final String absUrl = resolveAppUrl(rawUrl);
        final File targetFile = resolvePersistentDocCacheFile(absUrl, rawFileName);
        final String displayFileName = (rawFileName != null && !rawFileName.trim().isEmpty())
                ? rawFileName.trim()
                : targetFile.getName();

        // Fast-path: 0ms instant offline launch when already cached!
        if (targetFile.exists() && targetFile.length() > 32L) {
            try { targetFile.setLastModified(System.currentTimeMillis()); } catch (Exception ignored) {}
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launchNativeActionViewForCachedFile(requestId, targetFile, displayFileName, null);
                }
            });
            return;
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                File partFile = new File(targetFile.getParentFile(), targetFile.getName() + ".part");
                try {
                    notifyNativeDocStatusJs(requestId, "PROGRESS", 2, "");
                    conn = (HttpURLConnection) new URL(absUrl).openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(60000);
                    String cookie = CookieManager.getInstance().getCookie(absUrl);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                    if (bearerToken != null && !bearerToken.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
                    }

                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        throw new Exception("Document introuvable ou hors-ligne (HTTP " + status + ")");
                    }

                    final String serverContentType = conn.getContentType();
                    long contentLen = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                            ? conn.getContentLengthLong()
                            : conn.getContentLength();

                    InputStream in = conn.getInputStream();
                    FileOutputStream fos = new FileOutputStream(partFile);
                    byte[] buf = new byte[32768];
                    long downloaded = 0L;
                    int lastPct = 2;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        downloaded += n;
                        if (contentLen > 0) {
                            int pct = (int) Math.min(98L, Math.round((downloaded * 100.0) / contentLen));
                            if (pct >= lastPct + 5) {
                                lastPct = pct;
                                notifyNativeDocStatusJs(requestId, "PROGRESS", pct, "");
                            }
                        }
                    }
                    fos.flush();
                    fos.close();
                    in.close();

                    if (!partFile.exists() || partFile.length() <= 32L) {
                        try { partFile.delete(); } catch (Exception ignored) {}
                        throw new Exception("Fichier téléchargé incomplet.");
                    }

                    if (targetFile.exists()) {
                        try { targetFile.delete(); } catch (Exception ignored) {}
                    }
                    if (!partFile.renameTo(targetFile)) {
                        // Fallback copy if rename fails
                        FileInputStream fin = new FileInputStream(partFile);
                        FileOutputStream fout = new FileOutputStream(targetFile);
                        int r;
                        while ((r = fin.read(buf)) != -1) fout.write(buf, 0, r);
                        fout.flush();
                        fout.close();
                        fin.close();
                        try { partFile.delete(); } catch (Exception ignored) {}
                    }

                    pruneDocCacheIfNeeded(targetFile.getParentFile(), targetFile);

                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            launchNativeActionViewForCachedFile(requestId, targetFile, displayFileName, serverContentType);
                        }
                    });
                } catch (Exception e) {
                    try { if (partFile.exists()) partFile.delete(); } catch (Exception ignored) {}
                    notifyNativeDocStatusJs(requestId, "ERROR", 0,
                            e.getMessage() != null ? e.getMessage() : "Connexion requise pour le premier téléchargement.");
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private void launchNativeActionViewForCachedFile(
            String requestId,
            File cachedFile,
            String displayName,
            String serverContentType) {
        try {
            Uri contentUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    cachedFile);
            String mime = determineRichDocumentMime(displayName, serverContentType);

            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            viewIntent.setDataAndType(contentUri, mime);
            viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_CLEAR_TOP);

            try {
                startActivity(viewIntent);
                notifyNativeDocStatusJs(requestId, "OPENED", 100, "");
                return;
            } catch (Exception noDirectViewer) {
                // Fallback: system chooser with ACTION_VIEW or ACTION_SEND if no default viewer registered
                Intent shareFallback = new Intent(Intent.ACTION_SEND);
                shareFallback.setType(mime);
                shareFallback.putExtra(Intent.EXTRA_STREAM, contentUri);
                shareFallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(shareFallback, displayName));
                notifyNativeDocStatusJs(requestId, "OPENED", 100, "");
            }
        } catch (Exception e) {
            notifyNativeDocStatusJs(requestId, "ERROR", 0, "Aucune application compatible trouvée pour ouvrir ce fichier.");
        }
    }

    private void notifyNativeDocStatusJs(
            final String requestId,
            final String stateStr,
            final int pct,
            final String errorMsg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView == null) return;
                String js = "window.onNativeDocOpenStatus && window.onNativeDocOpenStatus('"
                        + escapeJsString(requestId) + "','"
                        + escapeJsString(stateStr) + "',"
                        + pct + ",'"
                        + escapeJsString(errorMsg) + "');";
                mWebView.evaluateJavascript(js, null);
            }
        });
    }

    // =========================================================================
    // ÉTAPE 4: NATIVE GALLERY ALBUM SAVING (Pictures/DigiCom & Movies/DigiCom)
    // =========================================================================

    private boolean isGalleryVisualMedia(String fileName, String fallbackPath) {
        String ext = extractLowerExt(fileName);
        if (ext.isEmpty()) ext = extractLowerExt(fallbackPath);
        return isGalleryImageExt(ext) || isGalleryVideoExt(ext);
    }

    private boolean isGalleryImageExt(String ext) {
        return "jpg".equals(ext) || "jpeg".equals(ext) || "png".equals(ext)
                || "webp".equals(ext) || "gif".equals(ext) || "heic".equals(ext);
    }

    private boolean isGalleryVideoExt(String ext) {
        return "mp4".equals(ext) || "mov".equals(ext) || "webm".equals(ext)
                || "mkv".equals(ext) || "3gp".equals(ext);
    }

    private String extractLowerExt(String nameOrPath) {
        if (nameOrPath == null) return "";
        String clean = nameOrPath.split("#")[0].split("\\?")[0].trim();
        int dot = clean.lastIndexOf('.');
        if (dot >= 0 && dot < clean.length() - 1) {
            return clean.substring(dot + 1).toLowerCase();
        }
        return "";
    }

    private String resolveGalleryMime(String ext, boolean isVideo, String serverContentType) {
        if (serverContentType != null && (serverContentType.startsWith("image/") || serverContentType.startsWith("video/"))) {
            return serverContentType.split(";")[0].trim();
        }
        if (isVideo) {
            if ("webm".equals(ext)) return "video/webm";
            if ("mkv".equals(ext)) return "video/x-matroska";
            if ("mov".equals(ext)) return "video/quicktime";
            if ("3gp".equals(ext)) return "video/3gpp";
            return "video/mp4";
        }
        if ("png".equals(ext)) return "image/png";
        if ("webp".equals(ext)) return "image/webp";
        if ("gif".equals(ext)) return "image/gif";
        if ("heic".equals(ext)) return "image/heic";
        return "image/jpeg";
    }

    private void saveMediaToGalleryAlbumAsync(
            final String rawUrl,
            final String rawFileName,
            final String bearerToken) {
        final String absUrl = resolveAppUrl(rawUrl);
        final String urlPath = absUrl.split("#")[0].split("\\?")[0];
        String ext = extractLowerExt(rawFileName);
        if (ext.isEmpty()) ext = extractLowerExt(urlPath);
        if (ext.isEmpty()) ext = "jpg";

        final boolean isVideo = isGalleryVideoExt(ext);
        final String finalExt = ext;
        String baseFallback = (isVideo ? "DigiCom_Video_" : "DigiCom_Photo_") + System.currentTimeMillis() + "." + finalExt;
        String cleanedName = sanitizeFileName(rawFileName, baseFallback);
        if (!cleanedName.contains(".")) {
            cleanedName = cleanedName + "." + finalExt;
        }
        final String finalSafeName = cleanedName;

        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                Uri insertedMediaUri = null;
                try {
                    conn = (HttpURLConnection) new URL(absUrl).openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(60000);
                    String cookie = CookieManager.getInstance().getCookie(absUrl);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                    if (bearerToken != null && !bearerToken.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
                    }

                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        throw new Exception("HTTP " + status);
                    }

                    String mime = resolveGalleryMime(finalExt, isVideo, conn.getContentType());
                    InputStream in = conn.getInputStream();

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentResolver cr = getContentResolver();
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.MediaColumns.DISPLAY_NAME, finalSafeName);
                        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                                (isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/DigiCom");
                        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                        Uri collection = isVideo
                                ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                                : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);

                        insertedMediaUri = cr.insert(collection, values);
                        if (insertedMediaUri == null) {
                            in.close();
                            throw new Exception("Impossible de créer l'entrée dans la Galerie.");
                        }

                        OutputStream os = cr.openOutputStream(insertedMediaUri);
                        if (os == null) {
                            in.close();
                            throw new Exception("Flux d'écriture Galerie indisponible.");
                        }
                        byte[] buf = new byte[32768];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            os.write(buf, 0, n);
                        }
                        os.flush();
                        os.close();
                        in.close();

                        ContentValues ready = new ContentValues();
                        ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
                        cr.update(insertedMediaUri, ready, null, null);
                    } else {
                        // Android 7.0 – 9.0 (API 24–28)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                            in.close();
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    enqueueRawDownloadManagerOnly(
                                            absUrl,
                                            finalSafeName,
                                            bearerToken,
                                            isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES,
                                            "DigiCom");
                                }
                            });
                            return;
                        }
                        File basePub = Environment.getExternalStoragePublicDirectory(
                                isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES);
                        File albumDir = new File(basePub, "DigiCom");
                        if (!albumDir.exists()) albumDir.mkdirs();
                        File outFile = new File(albumDir, finalSafeName);

                        FileOutputStream fos = new FileOutputStream(outFile);
                        byte[] buf = new byte[32768];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                        }
                        fos.flush();
                        fos.close();
                        in.close();

                        MediaScannerConnection.scanFile(
                                LauncherActivity.this,
                                new String[]{outFile.getAbsolutePath()},
                                new String[]{mime},
                                null);
                    }

                    notifyGallerySaveJs(true, finalSafeName, isVideo ? "video" : "image", "");
                } catch (Exception e) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && insertedMediaUri != null) {
                        try { getContentResolver().delete(insertedMediaUri, null, null); } catch (Exception ignored) {}
                    }
                    // Seamless fallback to DownloadManager inside Pictures/DigiCom or Movies/DigiCom
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            enqueueRawDownloadManagerOnly(
                                    absUrl,
                                    finalSafeName,
                                    bearerToken,
                                    isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES,
                                    "DigiCom");
                        }
                    });
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private void notifyGallerySaveJs(
            final boolean success,
            final String fileName,
            final String mediaKind,
            final String errorMsg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView != null) {
                    String js = "window.onNativeGallerySaved && window.onNativeGallerySaved("
                            + success + ",'"
                            + escapeJsString(fileName) + "','"
                            + escapeJsString(mediaKind) + "','"
                            + escapeJsString(errorMsg) + "');";
                    mWebView.evaluateJavascript(js, null);
                } else if (success) {
                    Toast.makeText(
                            LauncherActivity.this,
                            ("video".equals(mediaKind) ? "Vidéo" : "Photo") + " enregistrée dans la Galerie (DigiCom)",
                            Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    // =========================================================================
    // ÉTAPE 5: SALON MEETING HARDWARE GUARD (SALON MEETINGS ONLY, ZERO FGS PERMS)
    // =========================================================================

    private void setSalonMeetingForegroundInternal(boolean active, String salonName) {
        try {
            if (active) {
                mIsSalonMeetingActive = true;
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    if (mSalonMeetingWakeLock == null) {
                        mSalonMeetingWakeLock = pm.newWakeLock(
                                PowerManager.PARTIAL_WAKE_LOCK,
                                "DigiCom::SalonMeetingCpuLock");
                        mSalonMeetingWakeLock.setReferenceCounted(false);
                    }
                    if (!mSalonMeetingWakeLock.isHeld()) {
                        mSalonMeetingWakeLock.acquire(4L * 60L * 60L * 1000L);
                    }
                }

                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    if (mSalonMeetingWifiLock == null) {
                        int wifiMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                                ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                                : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                        mSalonMeetingWifiLock = wm.createWifiLock(wifiMode, "DigiCom::SalonMeetingWifiLock");
                        mSalonMeetingWifiLock.setReferenceCounted(false);
                    }
                    if (!mSalonMeetingWifiLock.isHeld()) {
                        mSalonMeetingWifiLock.acquire();
                    }
                }

                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        NotificationChannel ch = new NotificationChannel(
                                SALON_MEETING_CHANNEL_ID,
                                "Réunions de Salon en cours",
                                NotificationManager.IMPORTANCE_LOW);
                        ch.setDescription("Retour rapide vers une réunion de Salon active");
                        ch.setShowBadge(false);
                        nm.createNotificationChannel(ch);
                    }
                    String cleanSalon = (salonName != null && !salonName.trim().isEmpty())
                            ? salonName.trim().replaceFirst("^#+", "")
                            : "Salon";
                    Intent openIntent = new Intent(this, LauncherActivity.class);
                    openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                    int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        piFlags |= PendingIntent.FLAG_IMMUTABLE;
                    }
                    PendingIntent pi = PendingIntent.getActivity(this, 49022, openIntent, piFlags);
                    NotificationCompat.Builder nb = new NotificationCompat.Builder(this, SALON_MEETING_CHANNEL_ID)
                            .setSmallIcon(R.drawable.ic_notification_icon)
                            .setContentTitle("Réunion en cours • #" + cleanSalon)
                            .setContentText("Appuyez pour revenir à la réunion du Salon")
                            .setOngoing(true)
                            .setOnlyAlertOnce(true)
                            .setSilent(true)
                            .setPriority(NotificationCompat.PRIORITY_LOW)
                            .setCategory(NotificationCompat.CATEGORY_CALL)
                            .setContentIntent(pi);
                    nm.notify(SALON_MEETING_NOTIF_ID, nb.build());
                }
            } else {
                if (!mIsSalonMeetingActive) return;
                mIsSalonMeetingActive = false;
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

                if (mSalonMeetingWakeLock != null && mSalonMeetingWakeLock.isHeld()) {
                    try {
                        mSalonMeetingWakeLock.release();
                    } catch (Exception ignored) {}
                }
                if (mSalonMeetingWifiLock != null && mSalonMeetingWifiLock.isHeld()) {
                    try {
                        mSalonMeetingWifiLock.release();
                    } catch (Exception ignored) {}
                }
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(SALON_MEETING_NOTIF_ID);
                }
            }
        } catch (Exception ignored) {}
    }
}
