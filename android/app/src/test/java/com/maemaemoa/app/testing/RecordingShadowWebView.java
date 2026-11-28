package com.maemaemoa.app.testing;

import android.webkit.WebView;

import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWebView;

/** Robolectric의 WebView 흉내는 원격 디버깅 설정을 기록하지 않는다. 앱이 무엇으로 정했는지 남긴다. */
@Implements(WebView.class)
public class RecordingShadowWebView extends ShadowWebView {
    public static Boolean debugging;

    @Implementation
    public static void setWebContentsDebuggingEnabled(boolean enabled) {
        debugging = enabled;
    }
}
