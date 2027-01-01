package com.bplus.share;

import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;

/**
 * 1.0.53: receiving while the app is closed needs the phone to stop freezing the
 * background service.
 *
 * What was proven in the code: /recv has no gate that needs the app in front, the
 * app never asked for the battery-optimization exemption, and it holds no wake
 * lock, so nothing in the app keeps a frozen process alive. HONOR/MagicOS (like
 * most ROMs that ship their own app manager) freezes a background app unless it is
 * exempt from battery optimization, and the notification can stay on screen while
 * the process is frozen - which is exactly what he saw: "ready to receive"
 * showing, and a file only going through after he opened the app.
 *
 * 1.0.54 (Basem): nothing asks on its own any more - the system dialog needs his
 * tap and he asked for no message. Settings keeps a row that opens it by hand and
 * shows the current state.
 */
public final class Background {

    private Background() {}

    public static boolean exempt(Context c) {
        try {
            if (Build.VERSION.SDK_INT < 23) return true;
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    /** True when he cannot see the receive notification (app notifications off or the channel blocked). */
    public static boolean notificationsBlocked(Context c) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm == null) return false;
            if (!nm.areNotificationsEnabled()) return true;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = nm.getNotificationChannel(App.CH);
                if (ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE) return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    /** The system's notification settings for this app. */
    public static void openNotificationSettings(Activity a) {
        try {
            Intent i = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, a.getPackageName());
            a.startActivity(i);
            return;
        } catch (Throwable ignored) {}
        try { a.startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + a.getPackageName()))); } catch (Throwable ignored) {}
    }

    /** The system's own dialog for the exemption; the battery list as a fallback. */
    public static void request(Activity a) {
        try {
            if (Build.VERSION.SDK_INT >= 23 && !exempt(a)) {
                Intent i = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + a.getPackageName()));
                a.startActivity(i);
                return;
            }
        } catch (Throwable ignored) {}
        try {
            a.startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        } catch (Throwable t) {
            try { a.startActivity(new Intent(android.provider.Settings.ACTION_SETTINGS)); } catch (Throwable ignored) {}
        }
    }


}
