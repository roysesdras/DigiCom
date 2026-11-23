package com.digiroys.digicom;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import androidx.annotation.NonNull;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import com.google.firebase.messaging.FirebaseMessaging;

public class FcmSyncActivity extends Activity {

    private static final int REQ_NOTIF_PERM = 2001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        DigiComFirebaseMessagingService.ensureNotificationChannels(this);

        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERM);
                return;
            }
        }
        fetchTokenAndReturn();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        fetchTokenAndReturn();
    }

    private void fetchTokenAndReturn() {
        try {
            FirebaseMessaging.getInstance().getToken()
                    .addOnCompleteListener(new OnCompleteListener<String>() {
                        @Override
                        public void onComplete(@NonNull Task<String> task) {
                            String token = null;
                            if (task.isSuccessful() && task.getResult() != null) {
                                token = task.getResult().trim();
                                getSharedPreferences("digicom_referrer_prefs", Context.MODE_PRIVATE)
                                        .edit()
                                        .putString("fcm_token", token)
                                        .commit();
                            }
                            relaunchTwaWithToken(token);
                        }
                    });
        } catch (Exception e) {
            relaunchTwaWithToken(null);
        }
    }

    private void relaunchTwaWithToken(String token) {
        Uri.Builder b = Uri.parse("https://chat.digiroys.app/").buildUpon()
                .appendQueryParameter("twa", "1")
                .appendQueryParameter("fcm_test", "1");
        if (token != null && !token.isEmpty()) {
            b.appendQueryParameter("fcm_token", token);
        }
        Intent launch = new Intent(this, LauncherActivity.class);
        launch.setAction(Intent.ACTION_VIEW);
        launch.setData(b.build());
        launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(launch);
        finish();
    }
}
