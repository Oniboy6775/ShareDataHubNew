package ng.com.sharedatahub.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.*;
import android.widget.*;

public final class MainActivity extends Activity {
    private static final String HOME = "https://sharedatahub.com.ng/";
    private WebView browser;
    private LinearLayout frame;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        frame = new LinearLayout(this);
        frame.setOrientation(LinearLayout.VERTICAL);
        frame.setGravity(Gravity.CENTER);
        if (android.os.Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        browser = new WebView(this);
        WebSettings settings = browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " ShareDataHubAndroid/1.0");
        browser.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri uri = req.getUrl();
                String scheme = uri.getScheme();
                if ("https".equals(scheme) && ("sharedatahub.com.ng".equals(uri.getHost())
                    || "www.sharedatahub.com.ng".equals(uri.getHost()))
                    && (uri.getPort() == -1 || uri.getPort() == 443)) return false;
                if (req.isForMainFrame() && req.hasGesture() &&
                    ("https".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) {
                        Toast.makeText(MainActivity.this, "No app to open this link", Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError error) {
                if (req.isForMainFrame()) showRetry();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame() && res.getStatusCode() >= 500) showRetry();
            }
        });
        openHome();
    }

    private void openHome() {
        frame.removeAllViews();
        frame.addView(browser, -1, -1);
        browser.loadUrl(HOME);
    }

    private void showRetry() {
        frame.removeAllViews();
        TextView message = new TextView(this);
        message.setText("Could not load ShareDataHub. Check your connection.");
        message.setGravity(Gravity.CENTER);
        frame.addView(message);
        Button retry = new Button(this);
        retry.setText("Reload ShareDataHub");
        retry.setOnClickListener(v -> openHome());
        frame.addView(retry);
    }

    @Override public void onBackPressed() {
        if (browser.getParent() != null && browser.canGoBack()) browser.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        frame.removeAllViews();
        browser.destroy();
        super.onDestroy();
    }
}
