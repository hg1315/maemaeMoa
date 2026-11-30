package com.maemaemoa.app

import android.app.Activity
import android.Manifest
import android.app.DownloadManager
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Button
import androidx.work.WorkInfo
import com.maemaemoa.app.testing.FakeMoaServer
import com.maemaemoa.app.testing.RecordingShadowWebView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowPopupMenu

/** 본 화면(WebView): 잠금 설정, 토큰으로 세션 받기, 출처 밖 주소, 알림에서 온 경로, 끊김, 내려받기, 파일 선택. */
class MainScreenTest : RoboTestBase() {
    private fun open(server: FakeMoaServer, intent: Intent? = null): Pair<MainActivity, WebView> {
        connect(server.origin)
        val main = Robolectric.buildActivity(MainActivity::class.java, intent).setup().get()
        val web = main.findViewById<WebView>(R.id.web)
        idleUntil("웹앱 열기") { shadowOf(web).lastLoadedUrl != null }
        return main to web
    }

    private fun request(url: String) = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)
        override fun isForMainFrame() = true
        override fun isRedirect() = false
        override fun hasGesture() = true
        override fun getMethod() = "GET"
        override fun getRequestHeaders(): Map<String, String> = emptyMap()
    }

    @Test
    fun classifyLinkOpensTheNativeScreenOnlyForTheExactAppLink() {
        val (main, web) = open(server())
        val client = shadowOf(web).webViewClient
        // 화면을 여는 사이 사진 권한 요청 같은 다른 화면도 시작될 수 있어, 시작된 것 전부에서 찾는다.
        fun started(): List<Intent> = generateSequence { shadowOf(main).nextStartedActivity }.toList()
        fun classify(intents: List<Intent>) = intents.filter { it.component?.className == ClassifyActivity::class.java.name }
        started()
        assertTrue(client.shouldOverrideUrlLoading(web, request(ClassifyActivity.LINK)))
        assertEquals(1, classify(started()).size)
        // 다른 앱 전용 주소는 열지 않는다(막기만 한다): 분류 화면도, 외부 앱도 열리지 않는다.
        assertTrue(client.shouldOverrideUrlLoading(web, request("maemaemoa://somewhere")))
        val after = started()
        assertTrue("$after", classify(after).isEmpty() && after.none { it.data?.scheme == "maemaemoa" })
    }

    @Test
    fun webViewIsLockedDown() {
        val (_, web) = open(server())
        val settings = web.settings
        assertTrue(settings.javaScriptEnabled)
        assertFalse("file:// 접근 꺼짐", settings.allowFileAccess)
        assertFalse(settings.allowContentAccess)
        assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, settings.mixedContentMode)
        assertFalse(settings.supportMultipleWindows())
        assertFalse(settings.javaScriptCanOpenWindowsAutomatically)
        assertEquals("원격 디버깅 꺼짐", false, RecordingShadowWebView.debugging)
        assertFalse(CookieManager.getInstance().acceptThirdPartyCookies(web))
        assertTrue(settings.userAgentString.contains("MaemaeMoaAndroid/1"))
        // 0.11.0: 기존 표식 바로 뒤에 공백으로 구분한 앱 버전 토큰(웹 판별식 (?:^|\s)MaemaeMoaAndroid/1(?=\s|$)이 그대로 맞는다).
        val ua = settings.userAgentString
        assertTrue(ua, ua.endsWith(" MaemaeMoaAndroid/1 MaemaeMoaApp/${BuildConfig.VERSION_NAME}"))
        assertTrue(ua, Regex("""(?:^|\s)MaemaeMoaAndroid/1(?=\s|$)""").containsMatchIn(ua))
        assertEquals(ua, 1, Regex("""MaemaeMoaAndroid/""").findAll(ua).count())
    }

    @Test fun nativeMenuKeepsUploadSettingsAndKnownWebDestinations() {
        val server = server()
        val (main, web) = open(server)
        main.findViewById<android.view.View>(R.id.open_settings).performClick()
        val popup = ShadowPopupMenu.getLatestPopupMenu()
        shadowOf(popup).onMenuItemClickListener.onMenuItemClick(popup.menu.findItem(MainActivity.MENU_WEB_SETTINGS))
        assertEquals(server.origin + "/#/settings", shadowOf(web).lastLoadedUrl)
        shadowOf(popup).onMenuItemClickListener.onMenuItemClick(popup.menu.findItem(MainActivity.MENU_REPORT))
        assertEquals(server.origin + "/#/issues", shadowOf(web).lastLoadedUrl)
        shadowOf(popup).onMenuItemClickListener.onMenuItemClick(popup.menu.findItem(MainActivity.MENU_UPLOAD))
        assertEquals(SettingsActivity::class.java.name, shadowOf(main).nextStartedActivity.component?.className)
    }

    @Test
    fun sessionIsExchangedWithTheTokenBeforeTheAppLoads() {
        val server = server()
        val (_, web) = open(server)
        assertEquals(server.origin + "/", shadowOf(web).lastLoadedUrl)
        // 쿠키가 없으면 세션 확인 없이 바로 토큰으로 세션을 받는다.
        assertEquals(listOf("GET /api/devices/me", "POST /api/devices/session"), server.paths())
        assertEquals("Bearer ${FakeMoaServer.TOKEN}", server.requests[1].header("authorization"))
        assertTrue(CookieManager.getInstance().getCookie(server.origin).contains(FakeMoaServer.SESSION))
    }

    @Test
    fun stillValidSessionIsReused() {
        val server = server()
        CookieManager.getInstance().setCookie(server.origin, FakeMoaServer.SESSION)
        open(server)
        assertEquals(listOf("GET /api/devices/me", "GET /api/auth/status"), server.paths())
        assertEquals(FakeMoaServer.SESSION, server.requests[1].header("cookie"))
        assertNull("세션 확인에는 토큰을 보내지 않는다", server.requests[1].header("authorization"))
    }

    @Test
    fun otherOriginsLeaveForTheBrowserOrAreBlocked() {
        // 권한 요청용 시스템 Intent와 외부 주소 이동을 구분한다. 권한 요청은 전용 시험에서 확인한다.
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val server = server()
        val (main, web) = open(server)
        val client = shadowOf(web).webViewClient
        assertFalse(client.shouldOverrideUrlLoading(web, request(server.origin + "/#/captures")))
        assertFalse(client.shouldOverrideUrlLoading(web, request(server.origin + "/api/assets/a/original?download=1")))

        assertTrue(client.shouldOverrideUrlLoading(web, request("https://example.com/help")))
        val browser = shadowOf(main).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, browser.action)
        assertEquals("https://example.com/help", browser.dataString)
        assertTrue(browser.hasCategory(Intent.CATEGORY_BROWSABLE))

        val otherPort = server.origin.substringBeforeLast(':') + ":1"
        assertTrue("같은 호스트라도 포트가 다르면 다른 출처", client.shouldOverrideUrlLoading(web, request("$otherPort/")))
        shadowOf(main).nextStartedActivity
        for (blocked in listOf("intent://scan/#Intent;scheme=zxing;end", "javascript:alert(1)", "file:///sdcard/a.jpg", "content://media/external/images/media/1")) {
            assertTrue(blocked, client.shouldOverrideUrlLoading(web, request(blocked)))
            assertNull(blocked, shadowOf(main).nextStartedActivity)
        }
    }

    @Test
    fun notificationLinkOpensOnlyAssetPages() {
        val server = server()
        val (_, web) = open(server, Intent(app, MainActivity::class.java).putExtra(MainActivity.EXTRA_HASH, "#/asset/asset-1"))
        assertEquals(server.origin + "/#/asset/asset-1", shadowOf(web).lastLoadedUrl)

        val other = server()
        val (_, web2) = open(other, Intent(app, MainActivity::class.java).putExtra(MainActivity.EXTRA_HASH, "javascript:alert(1)"))
        assertEquals(other.origin + "/", shadowOf(web2).lastLoadedUrl)
    }

    @Test
    fun linkFromANotificationWhileOpenMovesTheApp() {
        val server = server()
        val controller = Robolectric.buildActivity(MainActivity::class.java).also { connect(server.origin) }.setup()
        val web = controller.get().findViewById<WebView>(R.id.web)
        idleUntil("웹앱 열기") { shadowOf(web).lastLoadedUrl != null }
        controller.newIntent(Intent(app, MainActivity::class.java).putExtra(MainActivity.EXTRA_HASH, "#/asset/asset-9"))
        assertEquals(server.origin + "/#/asset/asset-9", shadowOf(web).lastLoadedUrl)
        controller.newIntent(Intent(app, MainActivity::class.java).putExtra(MainActivity.EXTRA_HASH, "#/settings"))
        assertEquals("허용하지 않은 경로는 무시한다", server.origin + "/#/asset/asset-9", shadowOf(web).lastLoadedUrl)
    }

    @Test
    fun revokedTokenReturnsToPairingAndStopsUploads() {
        val server = server { FakeMoaServer.revoked(it) }
        connect(server.origin)
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idleUntil("연결 화면으로") { main.isFinishing }
        val next = shadowOf(main).nextStartedActivity
        assertEquals(PairActivity::class.java.name, next.component?.className)
        assertTrue(next.getBooleanExtra(PairActivity.EXTRA_DISCONNECTED, false))
        assertTrue(AppSettings(app).disconnected)
        assertTrue(works("moa-watch").all { it.state == WorkInfo.State.CANCELLED })
        assertTrue(works("moa-periodic").all { it.state == WorkInfo.State.CANCELLED })
    }

    @Test
    fun unreachableServerOffersRetry() {
        connect(FakeMoaServer.closedOrigin())
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idleUntil("오류 안내") { main.visible(R.id.error_panel) }
        assertEquals(app.getString(R.string.error_network), main.text(R.id.error_text))
        assertFalse(main.isFinishing)
        main.findViewById<Button>(R.id.retry).performClick()
        assertFalse(main.visible(R.id.error_panel))
        idleUntil("다시 오류 안내") { main.visible(R.id.error_panel) }
    }

    @Test
    fun downloadsComeOnlyFromTheServerWithTheSession() {
        val server = server()
        val (_, web) = open(server)
        val listener = shadowOf(web).downloadListener
        val manager = shadowOf(app.getSystemService(DownloadManager::class.java))
        listener.onDownloadStart("https://evil.example/x.zip", "ua", "attachment; filename=\"x.zip\"", "application/zip", 10)
        assertEquals(0, manager.requestCount)
        listener.onDownloadStart(server.origin + "/api/export/backup", "ua", "attachment; filename=\"moa-backup.zip\"", "application/zip", 10)
        assertEquals(1, manager.requestCount)
        val request = shadowOf((0L..5L).firstNotNullOf { manager.getRequest(it) })
        assertEquals(Uri.parse(server.origin + "/api/export/backup"), request.uri)
        assertTrue(request.requestHeaders.any { it.first == "Cookie" && it.second.contains(FakeMoaServer.SESSION) })
    }

    @Test
    fun fileChooserHandsBackPickedFilesOrNothing() {
        val (main, web) = open(server())
        val chrome = shadowOf(web).webChromeClient
        val params = object : WebChromeClient.FileChooserParams() {
            override fun getMode() = MODE_OPEN_MULTIPLE
            override fun getAcceptTypes() = arrayOf("image/*")
            override fun isCaptureEnabled() = false
            override fun getTitle(): CharSequence? = null
            override fun getFilenameHint(): String? = null
            override fun createIntent() = Intent(Intent.ACTION_GET_CONTENT).setType("image/*")
        }
        var picked: Array<Uri>? = arrayOf()
        assertTrue(chrome.onShowFileChooser(web, ValueCallback { picked = it }, params))
        val launched = shadowOf(main).nextStartedActivityForResult
        assertEquals(Intent.ACTION_GET_CONTENT, launched.intent.action)
        assertTrue("여러 장 고르기", launched.intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        val first = Uri.parse("content://media/external/images/media/1")
        val second = Uri.parse("content://media/external/images/media/2")
        val data = Intent().apply { clipData = ClipData.newRawUri("", first).apply { addItem(ClipData.Item(second)) } }
        shadowOf(main).receiveResult(launched.intent, Activity.RESULT_OK, data)
        assertEquals(listOf(first, second), picked?.toList())

        assertTrue(chrome.onShowFileChooser(web, ValueCallback { picked = it }, params))
        val again = shadowOf(main).nextStartedActivityForResult
        shadowOf(main).receiveResult(again.intent, Activity.RESULT_CANCELED, null)
        assertNull("취소하면 빈 값을 돌려줘야 웹의 파일 입력이 멈추지 않는다", picked)
    }
}
