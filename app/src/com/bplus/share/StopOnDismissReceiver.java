package com.bplus.share;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 1.0.54 (Basem, his rule): the notification is the switch. While it is up the
 * app is running and receives; when he dismisses it the app stops, and nothing
 * brings it back until he opens the app again.
 *
 * This is the notification's deleteIntent: it records that he turned receiving
 * off, then stops the service. START_STICKY, the 15-minute job and the boot
 * receiver all check that flag, so none of them revives it behind his back.
 */
public class StopOnDismissReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        try {
            Store.set("receiveOff", "1");
            c.stopService(new Intent(c, TransferService.class));
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(1);
        } catch (Throwable ignored) {}
    }
}
