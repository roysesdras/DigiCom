package com.digiroys.digicom;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Keeps CPU, Wi-Fi, microphone & Bluetooth audio routing alive strictly during
 * collaborative Salon Meetings (even when the user switches to a PDF/app or locks the screen).
 */
public class SalonMeetingForegroundService extends Service {

    public static final String ACTION_START = "com.digiroys.digicom.ACTION_SALON_MEETING_START";
    public static final String ACTION_STOP = "com.digiroys.digicom.ACTION_SALON_MEETING_STOP";
    public static final String EXTRA_SALON_NAME = "salon_name";

    private static final String CHANNEL_MEETING = "digicom_salon_meeting_v1";
    private static final int MEETING_NOTIF_ID = 2002;
    private static final int EMERALD_COLOR = 0xFF10B981;

    private PowerManager.WakeLock mCpuWakeLock = null;
    private WifiManager.WifiLock mWifiLock = null;

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            releaseLocksAndAudio();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        String salonName = intent != null ? intent.getStringExtra(EXTRA_SALON_NAME) : null;
        if (salonName == null || salonName.trim().isEmpty()) {
            salonName = "Salon DigiCom";
        } else {
            salonName = salonName.trim();
            if (!salonName.startsWith("#")) {
                salonName = "#" + salonName;
            }
        }

        ensureMeetingChannel();
        Notification notification = buildOngoingMeetingNotification(salonName);

        try {
            if (Build.VERSION.SDK_INT >= 34) {
                int fgType = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    fgType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                startForeground(MEETING_NOTIF_ID, notification, fgType);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(MEETING_NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(MEETING_NOTIF_ID, notification);
            }
        } catch (Exception e) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(MEETING_NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else {
                    startForeground(MEETING_NOTIF_ID, notification);
                }
            } catch (Exception ignored) {
                stopSelf();
                return START_NOT_STICKY;
            }
        }

        acquireLocksAndAudio();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        releaseLocksAndAudio();
        super.onDestroy();
    }

    private void ensureMeetingChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_MEETING) == null) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_MEETING,
                    "Réunions de Salon en cours",
                    NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Maintient l'audio et le microphone actifs pendant une réunion de Salon");
            ch.setShowBadge(false);
            ch.enableVibration(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }
    }

    private Notification buildOngoingMeetingNotification(String salonTitle) {
        Intent returnIntent = new Intent(this, LauncherActivity.class);
        returnIntent.setAction(Intent.ACTION_MAIN);
        returnIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        returnIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 2002, returnIntent, flags);

        return new NotificationCompat.Builder(this, CHANNEL_MEETING)
                .setSmallIcon(R.drawable.ic_notification_icon)
                .setColor(EMERALD_COLOR)
                .setContentTitle("Réunion en cours • " + salonTitle)
                .setContentText("Audio et micro maintenus actifs • Toucher pour revenir")
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .build();
    }

    @SuppressWarnings("deprecation")
    private void acquireLocksAndAudio() {
        try {
            if (mCpuWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    mCpuWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "digicom:SalonMeetingCpuLock");
                    mCpuWakeLock.setReferenceCounted(false);
                }
            }
            if (mCpuWakeLock != null && !mCpuWakeLock.isHeld()) {
                mCpuWakeLock.acquire(4 * 60 * 60 * 1000L); // Up to 4 hours max safety timeout
            }
        } catch (Exception ignored) {}

        try {
            if (mWifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int lockMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    mWifiLock = wm.createWifiLock(lockMode, "digicom:SalonMeetingWifiLock");
                    mWifiLock.setReferenceCounted(false);
                }
            }
            if (mWifiLock != null && !mWifiLock.isHeld()) {
                mWifiLock.acquire();
            }
        } catch (Exception ignored) {}

        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null && am.isBluetoothScoAvailableOffCall()) {
                am.startBluetoothSco();
                am.setBluetoothScoOn(true);
            }
        } catch (Exception ignored) {}
    }

    private void releaseLocksAndAudio() {
        try {
            if (mCpuWakeLock != null && mCpuWakeLock.isHeld()) {
                mCpuWakeLock.release();
            }
        } catch (Exception ignored) {}
        mCpuWakeLock = null;

        try {
            if (mWifiLock != null && mWifiLock.isHeld()) {
                mWifiLock.release();
            }
        } catch (Exception ignored) {}
        mWifiLock = null;

        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                if (am.isBluetoothScoOn()) {
                    am.setBluetoothScoOn(false);
                    am.stopBluetoothSco();
                }
            }
        } catch (Exception ignored) {}
    }
}
