package com.bplus.share;

import android.app.Activity;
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
 * This asks the system once for that exemption, and gives a row in Settings to
 * ask again or to check the current state.
 */
public final class Background {
    private static final String ASKED = "bgExemptionAsked";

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

    /** Asked once, after the app has been opened, with the reason in plain words. */
    public static void promptOnce(final Activity a) {
        try {
            if (exempt(a) || Store.get(ASKED, "0").equals("1")) return;
            Store.set(ASKED, "1");
            new AppDialog(a)
                    .setTitle(a.getString(R.string.bg_title))
                    .setMessage(a.getString(R.string.bg_ask))
                    .setPositiveButton(a.getString(R.string.bg_allow), (d, w) -> request(a))
                    .setNegativeButton(a.getString(R.string.cancel), null)
                    .show();
        } catch (Throwable ignored) {}
    }
}
