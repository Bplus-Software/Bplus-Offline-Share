package com.bplus.share;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public class AboutActivity extends Activity {

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Ui.applyLocale(this);
        Ui.applyTheme(this);
        LinearLayout root = Ui.col(this);
        root.setBackgroundColor(Ui.bg);
        root.addView(Ui.topBar(this, getString(R.string.about), true, null));
        LinearLayout box = Ui.col(this);
        ScrollView sc = new ScrollView(this);
        sc.addView(box);
        root.addView(sc, Ui.lpW1());
        setContentView(root);

        box.addView(Ui.setRow(this, getString(R.string.app_name), getString(R.string.about_sub, AppVersion.display(this)), null));
        TextView prayer = Ui.t(this, getString(R.string.prayer), 12, Ui.dim, App.cairoSB);
        Ui.pad(prayer, 22, 8, 22, 16, this);
        box.addView(prayer);

        box.addView(Ui.secHead(this, getString(R.string.my_apps)));
        addAppRow(box, "B+ Media Player", getString(R.string.platform_windows_android), "https://github.com/Bplus-Software/Bplus-media-player");
        addAppRow(box, "B+ Offline Share", getString(R.string.platform_android_windows), "https://github.com/Bplus-Software/Bplus-Offline-Share");
        addAppRow(box, "B+ Windows Tweaks", getString(R.string.platform_windows), "https://github.com/Bplus-Software/Bplus-windows-tweaks");
        addAppRow(box, "B+ CAD Tools", getString(R.string.platform_windows_autocad), "https://github.com/Bplus-Software/Bplus-Cad-Tools");
        addAppRow(box, "B+ Downloader", getString(R.string.platform_android), "https://github.com/Bplus-Software/Bplus-Downloader");

        addLinkButton(box, getString(R.string.about_contact_email), "mailto:basem.sadoun@gmail.com");
        addLinkButton(box, getString(R.string.about_facebook), "https://www.facebook.com/share/1Dc1WUNHUF/");
        addLinkButton(box, getString(R.string.about_youtube), "https://youtube.com/@basem.sadoun");
        addLinkButton(box, getString(R.string.about_github), "https://github.com/Bplus-Software");

        TextView end = Ui.t(this, "", 12, Ui.dim, App.cairoSB);
        Ui.pad(end, 22, 8, 22, 24, this);
        box.addView(end);
    }

    private void addAppRow(LinearLayout box, String name, String platforms, String url) {
        LinearLayout row = Ui.setRow(this, name, platforms, "›");
        row.setOnClickListener(v -> openExternal(url));
        box.addView(row);
    }

    private void addLinkButton(LinearLayout box, String label, String url) {
        TextView btn = Ui.ghost(this, label);
        LinearLayout.LayoutParams lp = Ui.lp(-1, -2);
        lp.setMargins(Ui.dp(this, 22), Ui.dp(this, 6), Ui.dp(this, 22), Ui.dp(this, 6));
        btn.setLayoutParams(lp);
        btn.setOnClickListener(v -> openExternal(url));
        box.addView(btn);
    }

    private void openExternal(String url) {
        try {
            // No CATEGORY_BROWSABLE: email apps handle mailto: without it, and
            // browsers handle https: either way. The toast stays as fallback.
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, getString(R.string.link_open_failed), Toast.LENGTH_SHORT).show();
        }
    }
}
