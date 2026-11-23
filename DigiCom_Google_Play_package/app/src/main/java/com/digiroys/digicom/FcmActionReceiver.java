package com.digiroys.digicom;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import androidx.core.app.RemoteInput;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONObject;

public class FcmActionReceiver extends BroadcastReceiver {

    public static final String ACTION_REPLY = "com.digiroys.digicom.ACTION_FCM_REPLY";
    public static final String ACTION_MARK_READ = "com.digiroys.digicom.ACTION_FCM_MARK_READ";
    private static final String ACTION_ENDPOINT = "https://chat.digiroys.app/api/fcm/action";

    @Override
    public void onReceive(final Context context, final Intent intent) {
        if (intent == null || intent.getAction() == null) return;

        final String action = intent.getAction();
        final String tag = intent.getStringExtra("tag");
        final String title = intent.getStringExtra("title");
        final String url = intent.getStringExtra("url");
        final String actionToken = intent.getStringExtra("actionToken");

        if (actionToken == null || actionToken.isEmpty()) {
            dismissNotification(context, tag);
            return;
        }

        if (ACTION_MARK_READ.equals(action)) {
            dismissNotification(context, tag);
            final PendingResult pendingResult = goAsync();
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        JSONObject payload = new JSONObject();
                        payload.put("action", "mark_read");
                        payload.put("actionToken", actionToken);
                        postJson(payload.toString());
                    } catch (Exception ignored) {
                    } finally {
                        pendingResult.finish();
                    }
                }
            }).start();
            return;
        }

        if (ACTION_REPLY.equals(action)) {
            Bundle remoteInput = RemoteInput.getResultsFromIntent(intent);
            CharSequence replyCs = remoteInput != null
                    ? remoteInput.getCharSequence(DigiComFirebaseMessagingService.KEY_REPLY_TEXT)
                    : null;
            final String replyText = replyCs != null ? replyCs.toString().trim() : "";
            if (replyText.isEmpty()) {
                return;
            }

            final PendingResult pendingResult = goAsync();
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        JSONObject payload = new JSONObject();
                        payload.put("action", "reply");
                        payload.put("actionToken", actionToken);
                        payload.put("replyText", replyText);
                        boolean ok = postJson(payload.toString());
                        if (ok && tag != null) {
                            List<String> updated = DigiComFirebaseMessagingService.appendMessageHistory(
                                    context, tag, "Vous : " + replyText, false);
                            DigiComFirebaseMessagingService.showNativeNotification(
                                    context,
                                    title != null ? title : "DigiCom",
                                    "Vous : " + replyText,
                                    updated,
                                    url != null ? url : "/",
                                    tag,
                                    actionToken,
                                    false);
                        } else {
                            dismissNotification(context, tag);
                        }
                    } catch (Exception ignored) {
                        dismissNotification(context, tag);
                    } finally {
                        pendingResult.finish();
                    }
                }
            }).start();
        }
    }

    private void dismissNotification(Context context, String tag) {
        if (tag == null) return;
        DigiComFirebaseMessagingService.clearMessageHistory(context, tag);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(tag, DigiComFirebaseMessagingService.NOTIF_ID);
        }
    }

    private boolean postJson(String jsonBody) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(ACTION_ENDPOINT);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            OutputStream os = conn.getOutputStream();
            os.write(bytes);
            os.flush();
            os.close();
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }
}
