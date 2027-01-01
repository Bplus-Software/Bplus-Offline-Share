package com.bplus.share;

import android.app.Application;
import android.app.NotificationChannel;
import android.content.Intent;
import android.app.NotificationManager;
import android.graphics.Typeface;
import android.os.Build;

public class App extends Application {
    public static final String CH = "bplus_share";
    public static Typeface cairo, cairoSB, cairoB;
    private static App instance;
    public static App ctx() { return instance; }

    @Override public void onCreate() {
        super.onCreate();
        instance = this;
        try { cairo = Typeface.createFromAsset(getAssets(), "fonts/cairo-400.ttf"); } catch (Exception e) { cairo = Typeface.DEFAULT; }
        try { cairoSB = Typeface.createFromAsset(getAssets(), "fonts/cairo-600.ttf"); } catch (Exception e) { cairoSB = cairo; }
        try { cairoB = Typeface.createFromAsset(getAssets(), "fonts/cairo-700.ttf"); } catch (Exception e) { cairoB = cairo; }
        Store.init(this);Attachments.snapshot();FileConsent.init(this);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            nm.createNotificationChannel(new NotificationChannel(CH, getString(R.string.app_name), NotificationManager.IMPORTANCE_LOW));
            Alerts.setup(this);
        }
        LocalNetwork.watch(this);TransferService.start(this);
        // 1.0.54 (his rule): the notification is the switch. If notifications are
        // turned off there is no switch and nothing on screen, so the app listens
        // only while one of its screens is open, and stops when it goes away.
        registerActivityLifecycleCallbacks(new android.app.Application.ActivityLifecycleCallbacks() {
            private int visible = 0;
            public void onActivityStarted(android.app.Activity a) {
                if (++visible == 1 && Background.notificationsBlocked(App.this)) TransferService.start(a, true);
            }
            public void onActivityStopped(android.app.Activity a) {
                if (--visible <= 0) {
                    visible = 0;
                    if (Background.notificationsBlocked(App.this)) {
                        try { stopService(new Intent(App.this, TransferService.class)); } catch (Throwable ignored) {}
                        try { getSystemService(NotificationManager.class).cancel(1); } catch (Throwable ignored) {}
                    }
                }
            }
            public void onActivityCreated(android.app.Activity a, android.os.Bundle b) {}
            public void onActivityResumed(android.app.Activity a) {}
            public void onActivityPaused(android.app.Activity a) {}
            public void onActivitySaveInstanceState(android.app.Activity a, android.os.Bundle b) {}
            public void onActivityDestroyed(android.app.Activity a) {}
        });
    }
}
