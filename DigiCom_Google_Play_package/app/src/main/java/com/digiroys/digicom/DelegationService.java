package com.digiroys.digicom;

import android.app.Notification;
import android.os.Bundle;
import androidx.annotation.NonNull;
import java.util.ArrayList;
import java.util.List;

public class DelegationService extends
        com.google.androidbrowserhelper.trusted.DelegationService {

    @Override
    public void onCreate() {
        super.onCreate();
    }

    @Override
    public boolean onNotifyNotificationWithChannel(
            @NonNull String platformTag,
            int platformId,
            @NonNull Notification notification,
            @NonNull String channelName) {

        if (notification != null) {
            // 1. Supprimer le sous-titre du domaine ("chat.digiroys.com") injecté par Chrome
            Bundle extras = notification.extras;
            if (extras != null) {
                extras.remove(Notification.EXTRA_SUB_TEXT);
                extras.remove("android.subText");
            }

            if (notification.tickerText != null
                    && (notification.tickerText.toString().contains("digiroys.app")
                        || notification.tickerText.toString().contains("digiroys.com"))) {
                notification.tickerText = null;
            }

            // 2. Retirer le bouton "Désabonner" / "Paramètres du site" ajouté par Chrome
            //    et ne conserver que les actions natives DigiCom (Répondre / Marquer lu)
            if (notification.actions != null && notification.actions.length > 0) {
                List<Notification.Action> filteredActions = new ArrayList<>();
                for (Notification.Action action : notification.actions) {
                    if (action == null) continue;
                    String title = action.title != null
                            ? action.title.toString().toLowerCase()
                            : "";
                    if (title.contains("désabonner")
                            || title.contains("desabonner")
                            || title.contains("unsubscribe")
                            || title.contains("paramètres")
                            || title.contains("parametres")
                            || title.contains("settings")) {
                        continue;
                    }
                    if (filteredActions.size() < 2) {
                        filteredActions.add(action);
                    }
                }
                notification.actions = filteredActions.toArray(new Notification.Action[0]);
            }
        }

        return super.onNotifyNotificationWithChannel(
                platformTag, platformId, notification, channelName);
    }
}
