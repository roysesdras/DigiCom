package com.digiroys.digicom;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.ArrayList;
import java.util.List;

public class Application extends android.app.Application {

    private static final String PREFS_NAME = "digicom_referrer_prefs";

    @Override
    public void onCreate() {
        super.onCreate();
        migrateLauncherShortcutsToAppDomain();
        DigiComFirebaseMessagingService.ensureNotificationChannels(this);
        warmUpFirebaseToken();
    }

    private void warmUpFirebaseToken() {
        try {
            FirebaseMessaging.getInstance().getToken()
                    .addOnCompleteListener(new OnCompleteListener<String>() {
                        @Override
                        public void onComplete(@NonNull Task<String> task) {
                            if (task.isSuccessful() && task.getResult() != null && !task.getResult().trim().isEmpty()) {
                                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                                        .edit()
                                        .putString("fcm_token", task.getResult().trim())
                                        .apply();
                            }
                        }
                    });
        } catch (Exception ignored) {}
    }

    private void migrateLauncherShortcutsToAppDomain() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N_MR1) {
            return;
        }
        try {
            ShortcutManager sm = getSystemService(ShortcutManager.class);
            if (sm == null) return;

            List<ShortcutInfo> pinned = sm.getPinnedShortcuts();
            if (pinned != null && !pinned.isEmpty()) {
                List<ShortcutInfo> updatedList = new ArrayList<>();
                for (ShortcutInfo info : pinned) {
                    if (info == null) continue;
                    Intent intent = info.getIntent();
                    if (intent != null && intent.getData() != null) {
                        Uri oldUri = intent.getData();
                        String host = oldUri.getHost();
                        if (host != null && !host.equalsIgnoreCase("chat.digiroys.app")) {
                            Uri newUri = oldUri.buildUpon()
                                    .scheme("https")
                                    .authority("chat.digiroys.app")
                                    .build();
                            Intent newIntent = new Intent(intent);
                            newIntent.setData(newUri);
                            ShortcutInfo.Builder b = new ShortcutInfo.Builder(this, info.getId())
                                    .setIntent(newIntent);
                            if (info.getShortLabel() != null) {
                                b.setShortLabel(info.getShortLabel());
                            }
                            if (info.getLongLabel() != null) {
                                b.setLongLabel(info.getLongLabel());
                            }
                            updatedList.add(b.build());
                        }
                    }
                }
                if (!updatedList.isEmpty()) {
                    sm.updateShortcuts(updatedList);
                }
            }
        } catch (Exception ignored) {}
    }
}
