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
import android.net.Uri;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;

public class Application extends android.app.Application {

    private static final String TWA_ORIGIN = "https://chat.digiroys.com";
    private static final String TWA_LAUNCH_URL = "https://chat.digiroys.com/?twa=1";

    private CustomTabsServiceConnection mWarmupConnection;

    @Override
    public void onCreate() {
        super.onCreate();
        prewarmChromeAndVerifyOrigin();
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

