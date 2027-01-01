package com.bplus.share;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.concurrent.Executors;

public class SettingsActivity extends Activity {
    private static final int REQ_TREE = 71;

    private LinearLayout box;
    private TextView updateValue;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Ui.applyLocale(this);
        Ui.applyTheme(this);
        LinearLayout root = Ui.col(this);
        root.setBackgroundColor(Ui.bg);
        root.addView(Ui.topBar(this, getString(R.string.settings), true, null));
        box = Ui.col(this);
        ScrollView sc = new ScrollView(this);
        sc.addView(box);
        root.addView(sc, Ui.lpW1());
        setContentView(root);
        build();
    }

    private void build() {
        box.removeAllViews();
        box.addView(Ui.secHead(this, getString(R.string.sec_transfer)));

        LinearLayout developer=Ui.setRow(this,getString(R.string.developer_mode),getString(R.string.developer_mode_note),DeveloperMode.enabled()?getString(R.string.autosend_on):getString(R.string.autosend_off));box.addView(developer);developer.setOnClickListener(v->{Store.set("developerMode",DeveloperMode.enabled()?"0":"1");build();});
        LinearLayout retries=Ui.setRow(this,getString(R.string.file_auto_retry),getString(R.string.file_auto_retry_note),Store.get("fileAutoRetry","1").equals("1")?getString(R.string.autosend_on):getString(R.string.autosend_off));box.addView(retries);retries.setOnClickListener(v->{Store.set("fileAutoRetry",Store.get("fileAutoRetry","1").equals("1")?"0":"1");build();});
        LinearLayout transfers=Ui.setRow(this,getString(R.string.file_transfers),null,"›");box.addView(transfers);transfers.setOnClickListener(v->startActivity(new Intent(this,TransfersActivity.class)));
        // 1.0.53: the phone freezing the app in the background is why a file sent
        // from the computer waited until the app was opened. One row to allow it.
        LinearLayout bgRow=Ui.setRow(this,getString(R.string.bg_title),getString(R.string.bg_note),Background.exempt(this)?getString(R.string.bg_on):getString(R.string.bg_off));box.addView(bgRow);bgRow.setOnClickListener(v->Background.request(this));
        // 1.0.54: with notifications off there is no notification to dismiss, so the
        // app only listens while a screen is open - say it here, with a way to fix it.
        if (Background.notificationsBlocked(this)) {
            LinearLayout notifRow=Ui.setRow(this,getString(R.string.notif_off_title),getString(R.string.notif_off_note),"›");
            box.addView(notifRow);notifRow.setOnClickListener(v->Background.openNotificationSettings(this));
        }
        // transfer mode
        boolean internet = Store.get("mode", "wifi").equals("internet");
        LinearLayout modeRow = Ui.setRow(this, getString(R.string.transfer_mode), getString(R.string.transfer_mode_sub), null);
        box.addView(modeRow);
        LinearLayout seg = Ui.row(this);
        seg.setBackground(Ui.round(Ui.field, 12, this));
        Ui.pad(seg, 3, 3, 3, 3, this);
        LinearLayout.LayoutParams slp = Ui.lp(-1, -2);
        slp.setMargins(Ui.dp(this, 20), Ui.dp(this, 6), Ui.dp(this, 20), Ui.dp(this, 12));
        seg.setLayoutParams(slp);
        TextView wifi = segBtn(getString(R.string.mode_wifi), !internet);
        TextView net = segBtn(getString(R.string.mode_internet) + " · " + getString(R.string.internet_soon), internet);
        wifi.setOnClickListener(v -> { Store.set("mode", "wifi"); build(); });
        net.setOnClickListener(v -> android.widget.Toast.makeText(this, getString(R.string.internet_soon), android.widget.Toast.LENGTH_SHORT).show());
        seg.addView(wifi, Ui.lpw(1));
        seg.addView(net, Ui.lpw(1));
        box.addView(seg);

        box.addView(Ui.setRow(this, getString(R.string.device_name), getString(R.string.device_name_sub), Store.deviceName()));
        box.getChildAt(box.getChildCount() - 1).setOnClickListener(v -> editDeviceName());

        box.addView(Ui.setRow(this, getString(R.string.save_to), null, "Downloads/B+ Share"));

        LinearLayout testVersions=Ui.setRow(this,getString(R.string.include_test_versions),getString(R.string.include_test_versions_note),Store.get("includeTestVersions","1").equals("1")?getString(R.string.autosend_on):getString(R.string.autosend_off));box.addView(testVersions);testVersions.setOnClickListener(v->{Store.set("includeTestVersions",Store.get("includeTestVersions","1").equals("1")?"0":"1");build();});
        LinearLayout autoCheck=Ui.setRow(this,getString(R.string.auto_update_check),getString(R.string.auto_update_check_note),Store.get("autoUpdateCheck","0").equals("1")?getString(R.string.autosend_on):getString(R.string.autosend_off));box.addView(autoCheck);autoCheck.setOnClickListener(v->{Store.set("autoUpdateCheck",Store.get("autoUpdateCheck","0").equals("1")?"0":"1");build();});
        String uv = AppVersion.display(this);
        LinearLayout upd = Ui.setRow(this, getString(R.string.check_updates), getString(R.string.updates_sub), uv);
        updateValue = findValue(upd);
        upd.setOnClickListener(v -> checkUpdates());
        box.addView(upd);



        box.addView(Ui.secHead(this, getString(R.string.general)));

        String lang = Store.get("lang", "system");
        String langLabel = lang.equals("ar") ? "العربية" : lang.equals("en") ? "English" : getString(R.string.follow_system);
        LinearLayout langRow = Ui.setRow(this, getString(R.string.language), null, langLabel);
        langRow.setOnClickListener(v -> pickLanguage());
        box.addView(langRow);

        String theme = Store.get("theme", "system");
        String themeLabel = theme.equals("dark") ? getString(R.string.dark) : theme.equals("light") ? getString(R.string.light) : getString(R.string.follow_system);
        LinearLayout themeRow = Ui.setRow(this, getString(R.string.theme), null, themeLabel);
        themeRow.setOnClickListener(v -> pickTheme());
        box.addView(themeRow);

        LinearLayout aboutRow = Ui.setRow(this, getString(R.string.about), getString(R.string.about_sub, AppVersion.display(this)), "›");
        aboutRow.setOnClickListener(v -> startActivity(new Intent(this, AboutActivity.class)));
        box.addView(aboutRow);
    }

    private TextView segBtn(String s, boolean on) {
        TextView v = Ui.t(this, s, 12.5f, on ? android.graphics.Color.WHITE : Ui.dim, App.cairoB);
        v.setGravity(android.view.Gravity.CENTER);
        Ui.pad(v, 0, 9, 0, 9, this);
        if (on) v.setBackground(Ui.round(Ui.accent, 9, this));
        return v;
    }

    private TextView findValue(View row) {
        // value is the last TextView in the row layout (row -> [meta, value])
        try {
            LinearLayout wrap = (LinearLayout) row;
            LinearLayout inner = (LinearLayout) wrap.getChildAt(0);
            View last = inner.getChildAt(inner.getChildCount() - 1);
            if (last instanceof TextView) return (TextView) last;
        } catch (Exception ignored) {}
        return null;
    }

    private void editDeviceName() {
        EditText e = new EditText(this);
        e.setText(Store.deviceName());
        e.setTypeface(App.cairoSB);
        int pad = Ui.dp(this, 20);
        LinearLayout wrap = Ui.col(this);
        wrap.setPadding(pad, pad, pad, 0);
        wrap.addView(e);
        new AppDialog(this)
                .setTitle(getString(R.string.device_name))
                .setView(wrap)
                .setPositiveButton("OK", (d, w) -> {
                    String n = e.getText().toString().trim();
                    if (!n.isEmpty()){Store.set("deviceName", n);Store.set("profileName",n);Outbox.kick();}
                    build();
                })
                .setNegativeButton(getString(R.string.cancel), null)
                .show();
    }

    private void checkUpdates() {
        startActivity(new Intent(this,UpdateActivity.class));
    }

    private void pickLanguage() {
        String[] items = {getString(R.string.follow_system), "English", "العربية"};
        new AppDialog(this)
                .setTitle(getString(R.string.language))
                .setItems(items, (d, which) -> {
                    Store.set("lang", which == 1 ? "en" : which == 2 ? "ar" : "system");
                    Ui.applyLocale(getApplicationContext());
                    recreate();
                }).show();
    }

    private void pickTheme() {
        String[] items = {getString(R.string.follow_system), getString(R.string.dark), getString(R.string.light)};
        new AppDialog(this)
                .setTitle(getString(R.string.theme))
                .setItems(items, (d, which) -> {
                    Store.set("theme", which == 1 ? "dark" : which == 2 ? "light" : "system");
                    Store.set("themeSet", "1");
                    Ui.applyLocale(this);
        Ui.applyTheme(this);
                    recreate();
                }).show();
    }
}
