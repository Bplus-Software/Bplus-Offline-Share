package com.bplus.share;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** 1.0.54: the periodic job that puts the receive service back if it was killed. */
public class KeepAliveJob extends JobService {
    @Override public boolean onStartJob(JobParameters p) {
        try { if (TransferService.get() == null) TransferService.start(this); } catch (Throwable ignored) {}
        jobFinished(p, false);
        return false;
    }

    @Override public boolean onStopJob(JobParameters p) { return false; }
}
