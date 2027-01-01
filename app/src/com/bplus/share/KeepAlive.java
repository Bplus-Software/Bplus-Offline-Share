package com.bplus.share;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.PowerManager;

/**
 * 1.0.54 (Basem): stay reachable with no message at all.
 *
 * The battery-optimization exemption cannot be forced - the system dialog needs
 * his tap - so nothing here asks. What is left is what a running service can do
 * for itself, silently:
 *
 *  - a Wi-Fi lock, so the radio does not power down between packets and an
 *    incoming connection from the computer still arrives while the screen is off;
 *  - a short CPU wake lock around each connection, so the phone does not fall
 *    asleep in the middle of a request or a file;
 *  - a persisted periodic job every 15 minutes that starts the service again if
 *    the process was killed and nothing else has brought it back.
 */
public final class KeepAlive {
    private static final int JOB = 4721;
    private static WifiManager.WifiLock wifi;
    private static PowerManager.WakeLock cpu;

    private KeepAlive() {}

    /** Held while the receive service runs. */
    public static synchronized void holdWifi(Context c) {
        try {
            if (wifi == null) {
                WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm == null) return;
                wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "bplus:receive");
                wifi.setReferenceCounted(false);
            }
            if (!wifi.isHeld()) wifi.acquire();
        } catch (Throwable ignored) {}
    }

    public static synchronized void releaseWifi() {
        try { if (wifi != null && wifi.isHeld()) wifi.release(); } catch (Throwable ignored) {}
    }

    /** Around one connection or one file: keeps the CPU up, then lets it go. */
    public static synchronized void cpuOn(Context c) {
        try {
            if (cpu == null) {
                PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
                if (pm == null) return;
                cpu = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bplus:transfer");
                cpu.setReferenceCounted(false);
            }
            cpu.acquire(120000);
        } catch (Throwable ignored) {}
    }

    public static synchronized void cpuOff() {
        try { if (cpu != null && cpu.isHeld()) cpu.release(); } catch (Throwable ignored) {}
    }

    /** Silent restart path: a job the system keeps even after the app is killed. */
    public static void schedule(Context c) {
        try {
            JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            for (JobInfo j : js.getAllPendingJobs()) if (j.getId() == JOB) return;
            js.schedule(new JobInfo.Builder(JOB, new ComponentName(c, KeepAliveJob.class))
                    .setPeriodic(15 * 60 * 1000)
                    .setPersisted(true)
                    .build());
        } catch (Throwable ignored) {}
    }
}
