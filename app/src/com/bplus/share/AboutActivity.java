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
        box.addView(Ui.setRow(this, "B+ Media Player", getString(R.string.platform_windows_android), null));
        box.addView(Ui.setRow(this, "B+ Offline Share", getString(R.string.platform_android_windows), null));
        box.addView(Ui.setRow(this, "B+ Windows Tweaks", getString(R.string.platform_windows), null));
        box.addView(Ui.setRow(this, "B+ CAD Tools", getString(R.string.platform_windows_autocad), null));

        addLinkButton(box, getString(R.string.about_contact_email), "mailto:basem.sadoun@gmail.com");
        addLinkButton(box, getString(R.string.about_facebook), "https://www.facebook.com/share/1Dc1WUNHUF/");
        addLinkButton(box, getString(R.string.about_youtube), "https://youtube.com/@basem.sadoun");

        TextView end = Ui.t(this, "", 12, Ui.dim, App.cairoSB);
        Ui.pad(end, 22, 8, 22, 24, this);
        box.addView(end);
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
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, getString(R.string.link_open_failed), Toast.LENGTH_SHORT).show();
        }
    }
}
