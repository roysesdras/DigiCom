/*
 * Copyright 2020 Google Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.digiroys.digicom;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.File;
import java.util.ArrayList;
import java.util.List;

public class Application extends android.app.Application {

    private static final String TWA_ORIGIN = "https://chat.digiroys.app";
    private static final String TWA_LAUNCH_URL = "https://chat.digiroys.app/?twa=1";
    private static final String PREFS_NAME = "digicom_referrer_prefs";
    private static final String KEY_MIGRATION_VERSION = "domain_migration_v21_done";

    private CustomTabsServiceConnection mWarmupConnection;

    @Override
    public void onCreate() {
        super.onCreate();
        migrateLegacyDomainStateIfNeeded();
        DigiComFirebaseMessagingService.ensureNotificationChannels(this);
        warmUpFirebaseToken();
        prewarmChromeAndVerifyOrigin();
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

    private void migrateLegacyDomainStateIfNeeded() {
        try {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (!prefs.getBoolean(KEY_MIGRATION_VERSION, false)) {
                // 1. Clear cached androidbrowserhelper token & provider state from legacy .com domain
                try {
                    getSharedPreferences("com.google.androidbrowserhelper_preferences", Context.MODE_PRIVATE)
                            .edit()
                            .clear()
                            .commit();
                } catch (Exception ignored) {}

                // 2. Purge any local WebView / app cache files from legacy domain
                try {
                    deleteDatabase("webview.db");
                    deleteDatabase("webviewCache.db");
                    clearDirectoryContents(getCacheDir());
                } catch (Exception ignored) {}

                prefs.edit().putBoolean(KEY_MIGRATION_VERSION, true).commit();
            }

            // 3. Always ensure any pinned or dynamic launcher shortcuts pointing to .com are updated to .app
            migrateLauncherShortcutsToAppDomain();
        } catch (Exception ignored) {}
    }

    private void clearDirectoryContents(File dir) {
        if (dir == null || !dir.exists() || !dir.isDirectory()) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) {
                clearDirectoryContents(child);
            }
            try {
                child.delete();
            } catch (Exception ignored) {}
        }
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

    private void prewarmChromeAndVerifyOrigin() {
        try {
            String providerPackage = CustomTabsClient.getPackageName(this, null);
            if (providerPackage == null) {
                return;
            }

            mWarmupConnection = new CustomTabsServiceConnection() {
                @Override
                public void onCustomTabsServiceConnected(
                        ComponentName name,
                        CustomTabsClient client) {
                    try {
                        client.warmup(0);
                        CustomTabsSession session = client.newSession(null);
                        if (session != null) {
                            session.validateRelationship(
                                    CustomTabsService.RELATION_HANDLE_ALL_URLS,
                                    Uri.parse(TWA_ORIGIN),
                                    null);
                            session.mayLaunchUrl(Uri.parse(TWA_LAUNCH_URL), null, null);
                        }
                    } catch (Exception ignored) {}
                }

                @Override
                public void onServiceDisconnected(ComponentName name) {}
            };

            CustomTabsClient.bindCustomTabsServicePreservePriority(
                    this,
                    providerPackage,
                    mWarmupConnection);
        } catch (Exception ignored) {}
    }
}

