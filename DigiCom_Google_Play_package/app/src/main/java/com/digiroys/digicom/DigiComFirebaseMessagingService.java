package com.digiroys.digicom;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.RemoteInput;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;

public class DigiComFirebaseMessagingService extends FirebaseMessagingService {

    public static final String CHANNEL_MESSAGES = "digicom_messages_v1";
    public static final String CHANNEL_CALLS = "digicom_calls_v1";
    public static final String PREFS_NOTIF_HISTORY = "digicom_notif_history";
    public static final String KEY_REPLY_TEXT = "key_digicom_reply_text";
    public static final int NOTIF_ID = 1001;
    private static final int EMERALD_COLOR = 0xFF10B981;

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        if (token != null && !token.trim().isEmpty()) {
            getSharedPreferences("digicom_referrer_prefs", Context.MODE_PRIVATE)
                    .edit()
                    .putString("fcm_token", token.trim())
                    .apply();
        }
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);

        Map<String, String> data = remoteMessage.getData();
        String title = "DigiCom";
        String body = "";
        String url = "/";
        String type = "message";
        String tag = "digicom_general";
        String actionToken = "";
        String imageUrl = "";

        if (data != null && !data.isEmpty()) {
            if (data.get("title") != null && !data.get("title").isEmpty()) {
                title = data.get("title");
            }
            if (data.get("body") != null) {
                body = data.get("body");
            }
            if (data.get("url") != null && !data.get("url").isEmpty()) {
                url = data.get("url");
            }
            if (data.get("type") != null && !data.get("type").isEmpty()) {
                type = data.get("type");
            }
            if (data.get("tag") != null && !data.get("tag").isEmpty()) {
                tag = data.get("tag");
            }
            if (data.get("actionToken") != null) {
                actionToken = data.get("actionToken");
            }
            if (data.get("image") != null) {
                imageUrl = data.get("image");
            }
        } else if (remoteMessage.getNotification() != null) {
            if (remoteMessage.getNotification().getTitle() != null) {
                title = remoteMessage.getNotification().getTitle();
            }
            if (remoteMessage.getNotification().getBody() != null) {
                body = remoteMessage.getNotification().getBody();
            }
        }

        // Silent cross-device dismissal when message was read or answered on Desktop/Web
        if ("dismiss_notification".equalsIgnoreCase(type)) {
            boolean dismissAll = data != null && "true".equalsIgnoreCase(data.get("all"));
            if (dismissAll) {
                dismissAllNativeNotifications(this);
            } else {
                String contactId = data != null ? data.get("contactId") : null;
                String salonId = data != null ? data.get("salonId") : null;
                dismissNativeNotification(this, tag, contactId, salonId);
            }
            return;
        }

        if (body == null || body.isEmpty()) {
            body = "Nouveau message reçu";
        }

        boolean isCall = "call_incoming".equalsIgnoreCase(type) || "meeting".equalsIgnoreCase(type);
        boolean isAnnouncement = "admin_announcement".equalsIgnoreCase(type);
        ensureNotificationChannels(this);

        Bitmap bannerBitmap = null;
        if (isAnnouncement && imageUrl != null && imageUrl.startsWith("http")) {
            bannerBitmap = fetchAnnouncementBannerBitmap(imageUrl);
        }

        List<String> lines = appendMessageHistory(this, tag, body, isCall || isAnnouncement);
        showNativeNotification(this, title, body, lines, url, tag, actionToken, isCall, bannerBitmap);
    }

    private Bitmap fetchAnnouncementBannerBitmap(String imageUrl) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(imageUrl).openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(7000);
            conn.setDoInput(true);
            conn.connect();
            if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                InputStream in = conn.getInputStream();
                Bitmap bmp = BitmapFactory.decodeStream(in);
                in.close();
                return bmp;
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    public static void ensureNotificationChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        AudioAttributes audioAttrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();

        if (nm.getNotificationChannel(CHANNEL_MESSAGES) == null) {
            NotificationChannel msgChannel = new NotificationChannel(
                    CHANNEL_MESSAGES,
                    "Messages DigiCom",
                    NotificationManager.IMPORTANCE_HIGH);
            msgChannel.setDescription("Notifications instantanées des messages privés et salons");
            msgChannel.enableVibration(true);
            msgChannel.enableLights(true);
            msgChannel.setLightColor(EMERALD_COLOR);
            msgChannel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), audioAttrs);
            nm.createNotificationChannel(msgChannel);
        }

        if (nm.getNotificationChannel(CHANNEL_CALLS) == null) {
            AudioAttributes ringtoneAttrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            NotificationChannel callChannel = new NotificationChannel(
                    CHANNEL_CALLS,
                    "Appels & Réunions DigiCom",
                    NotificationManager.IMPORTANCE_HIGH);
            callChannel.setDescription("Sonneries d'appels et réunions de salon DigiCom");
            callChannel.enableVibration(true);
            callChannel.setVibrationPattern(new long[]{0, 500, 250, 500, 250, 500});
            callChannel.enableLights(true);
            callChannel.setLightColor(EMERALD_COLOR);
            callChannel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), ringtoneAttrs);
            nm.createNotificationChannel(callChannel);
        }
    }

    public static List<String> appendMessageHistory(Context context, String tag, String newLine, boolean reset) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NOTIF_HISTORY, Context.MODE_PRIVATE);
        List<String> lines = new ArrayList<>();
        if (!reset) {
            String raw = prefs.getString(tag, null);
            if (raw != null) {
                try {
                    JSONArray arr = new JSONArray(raw);
                    for (int i = 0; i < arr.length(); i++) {
                        String s = arr.optString(i, null);
                        if (s != null && !s.isEmpty()) {
                            lines.add(s);
                        }
                    }
                } catch (Exception ignored) {}
            }
        }
        lines.add(newLine);
        while (lines.size() > 5) {
            lines.remove(0);
        }
        JSONArray out = new JSONArray();
        for (String l : lines) {
            out.put(l);
        }
        prefs.edit().putString(tag, out.toString()).apply();
        return lines;
    }

    public static void clearMessageHistory(Context context, String tag) {
        if (tag == null || tag.isEmpty()) return;
        context.getSharedPreferences(PREFS_NOTIF_HISTORY, Context.MODE_PRIVATE)
                .edit()
                .remove(tag)
                .apply();
    }

    public static void dismissNativeNotification(Context context, String tag) {
        dismissNativeNotification(context, tag, null, null);
    }

    public static void dismissNativeNotification(Context context, String tag, String contactId, String salonId) {
        if (context == null) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        List<String> candidateTags = new ArrayList<>();
        if (tag != null && !tag.trim().isEmpty()) {
            candidateTags.add(tag.trim());
        }
        if (contactId != null && !contactId.trim().isEmpty()) {
            String cStr = contactId.trim();
            String cClean = cStr.startsWith("admin_") ? cStr.substring(6) : cStr;
            candidateTags.add("contact-" + cStr);
            candidateTags.add("contact-" + cClean);
            candidateTags.add("dm_" + cClean);
        }
        if (salonId != null && !salonId.trim().isEmpty()) {
            String sStr = salonId.trim();
            candidateTags.add("salon-" + sStr);
            candidateTags.add("salon_" + sStr);
            candidateTags.add("meeting-" + sStr);
            candidateTags.add("meeting_" + sStr);
        }

        for (String t : candidateTags) {
            clearMessageHistory(context, t);
            if (nm != null) {
                nm.cancel(t, NOTIF_ID);
            }
        }
    }

    public static void dismissAllNativeNotifications(Context context) {
        if (context == null) return;
        context.getSharedPreferences(PREFS_NOTIF_HISTORY, Context.MODE_PRIVATE)
                .edit()
                .clear()
                .apply();
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancelAll();
        }
    }

    public static void showNativeNotification(
            Context context,
            String title,
            String latestBody,
            List<String> lines,
            String relativeOrFullUrl,
            String tag,
            String actionToken,
            boolean isCall) {
        showNativeNotification(context, title, latestBody, lines, relativeOrFullUrl, tag, actionToken, isCall, null);
    }

    public static void showNativeNotification(
            Context context,
            String title,
            String latestBody,
            List<String> lines,
            String relativeOrFullUrl,
            String tag,
            String actionToken,
            boolean isCall,
            Bitmap bannerBitmap) {

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String targetUrl = relativeOrFullUrl;
        if (targetUrl == null || targetUrl.isEmpty()) {
            targetUrl = "/";
        }
        if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
            if (!targetUrl.startsWith("/")) {
                targetUrl = "/" + targetUrl;
            }
            targetUrl = "https://chat.digiroys.app" + targetUrl;
        }

        Uri launchUri = Uri.parse(targetUrl)
                .buildUpon()
                .appendQueryParameter("twa", "1")
                .appendQueryParameter("notif_tag", tag)
                .build();

        Intent openIntent = new Intent(context, LauncherActivity.class);
        openIntent.setAction(Intent.ACTION_VIEW);
        openIntent.setData(launchUri);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int reqBase = Math.abs(tag.hashCode());
        int immutableFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            immutableFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentPendingIntent = PendingIntent.getActivity(
                context, reqBase, openIntent, immutableFlags);

        String displayTitle = title;
        if (!isCall && lines != null && lines.size() > 1) {
            displayTitle = title + " (" + lines.size() + " messages)";
        }

        String combinedText = latestBody;
        if (!isCall && lines != null && lines.size() > 1) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < lines.size(); i++) {
                if (i > 0) sb.append("\n");
                sb.append(lines.get(i));
            }
            combinedText = sb.toString();
        }

        Bitmap largeIcon = null;
        try {
            largeIcon = BitmapFactory.decodeResource(context.getResources(), R.drawable.ic_notif_large);
        } catch (Exception ignored) {}

        NotificationCompat.Builder builder = new NotificationCompat.Builder(
                context, isCall ? CHANNEL_CALLS : CHANNEL_MESSAGES)
                .setSmallIcon(R.drawable.ic_notification_icon)
                .setColor(EMERALD_COLOR)
                .setContentTitle(displayTitle)
                .setContentText(latestBody)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(combinedText))
                .setContentIntent(contentPendingIntent)
                .setAutoCancel(true)
                .setPriority(isCall ? NotificationCompat.PRIORITY_MAX : NotificationCompat.PRIORITY_HIGH)
                .setCategory(isCall ? NotificationCompat.CATEGORY_CALL : NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE);

        if (isCall) {
            builder.setVibrate(new long[]{0, 500, 250, 500, 250, 500});
            builder.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
        }

        if (bannerBitmap != null) {
            builder.setStyle(new NotificationCompat.BigPictureStyle()
                    .bigPicture(bannerBitmap)
                    .bigLargeIcon((Bitmap) null)
                    .setSummaryText(latestBody));
            builder.setLargeIcon(bannerBitmap);
        } else if (largeIcon != null) {
            builder.setLargeIcon(largeIcon);
        }

        if (!isCall && actionToken != null && !actionToken.isEmpty()) {
            // 1. Inline Quick Reply Action ("Répondre")
            RemoteInput remoteInput = new RemoteInput.Builder(KEY_REPLY_TEXT)
                    .setLabel("Répondre…")
                    .build();

            Intent replyIntent = new Intent(context, FcmActionReceiver.class);
            replyIntent.setAction(FcmActionReceiver.ACTION_REPLY);
            replyIntent.putExtra("tag", tag);
            replyIntent.putExtra("title", title);
            replyIntent.putExtra("url", targetUrl);
            replyIntent.putExtra("actionToken", actionToken);

            int mutableFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                mutableFlags |= PendingIntent.FLAG_MUTABLE;
            }
            PendingIntent replyPendingIntent = PendingIntent.getBroadcast(
                    context, reqBase + 1, replyIntent, mutableFlags);

            NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(
                    R.drawable.ic_notification_icon,
                    "Répondre",
                    replyPendingIntent)
                    .addRemoteInput(remoteInput)
                    .setAllowGeneratedReplies(true)
                    .build();
            builder.addAction(replyAction);

            // 2. Mark as Read Action ("Marquer lu")
            Intent markReadIntent = new Intent(context, FcmActionReceiver.class);
            markReadIntent.setAction(FcmActionReceiver.ACTION_MARK_READ);
            markReadIntent.putExtra("tag", tag);
            markReadIntent.putExtra("actionToken", actionToken);

            PendingIntent markReadPendingIntent = PendingIntent.getBroadcast(
                    context, reqBase + 2, markReadIntent, immutableFlags);

            NotificationCompat.Action markReadAction = new NotificationCompat.Action.Builder(
                    R.drawable.ic_notification_icon,
                    "Marquer lu",
                    markReadPendingIntent)
                    .build();
            builder.addAction(markReadAction);
        }

        nm.notify(tag, NOTIF_ID, builder.build());
    }
}
