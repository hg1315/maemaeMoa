package com.maemaemoa.app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.provider.Settings
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import com.maemaemoa.app.core.MiniJson
import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowAlertDialog

/** 연결 화면과 설정 화면: 예외 없이 뜨는지, 연결 전·끊김 뒤에 어디로 가는지, 권한이 없을 때 무엇을 알리는지. */
class ScreensTest : RoboTestBase() {
    @Test
    fun mainWithoutConnectionOpensPairing() {
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        assertTrue(main.isFinishing)
        val next = shadowOf(main).nextStartedActivity
        assertEquals(PairActivity::class.java.name, next.component?.className)
        assertFalse(next.getBooleanExtra(PairActivity.EXTRA_DISCONNECTED, true))
    }

    @Test
    fun disconnectedAppShowsNoticeAndKeepsAddress() {
        val origin = FakeMoaServer.closedOrigin()
        connect(origin)
        AppSettings(app).disconnected = true
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        val next = shadowOf(main).nextStartedActivity
        assertTrue(next.getBooleanExtra(PairActivity.EXTRA_DISCONNECTED, false))
        val pair = Robolectric.buildActivity(PairActivity::class.java, next).setup().get()
        assertTrue(pair.visible(R.id.notice))
        assertEquals(origin, pair.text(R.id.server))
        assertEquals("시험 폰", pair.text(R.id.device_name))
    }

    @Test
    fun pairScreenStartsClean() {
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        assertFalse(pair.visible(R.id.notice))
        assertFalse(pair.visible(R.id.error))
        assertEquals(BuildConfig.DEFAULT_SERVER_URL.trim(), pair.text(R.id.server))
        assertTrue(pair.text(R.id.device_name).isNotBlank())
        assertTrue(pair.findViewById<Button>(R.id.connect).isEnabled)
    }

    @Test
    fun pairScreenShowsThreeStepGuide() {
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        val steps = pair.text(R.id.steps)
        assertTrue(pair.visible(R.id.steps))
        assertTrue(steps.contains("① 운영자에게 서버 주소와 아이디·비밀번호를 받습니다"))
        assertTrue(steps.contains("② 아래에 적고 연결"))
        assertTrue(steps.contains("③ 연결 뒤 올릴 증권 앱과 자동 올리기를 고릅니다"))
        assertFalse(pair.getString(R.string.pair_intro).contains("NAS"))
    }

    @Test
    fun publicHttpIsRefusedBeforeAnyRequest() {
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        pair.findViewById<EditText>(R.id.server).setText("http://8.8.8.8:8765")
        assertTrue("입력하는 동안 경고가 보인다", pair.visible(R.id.server_hint))
        pair.findViewById<EditText>(R.id.username).setText("owner")
        pair.findViewById<EditText>(R.id.password).setText("passphrase")
        pair.findViewById<Button>(R.id.connect).performClick()
        assertTrue(pair.visible(R.id.error))
        assertTrue(pair.text(R.id.error).contains("사설 주소"))
        assertNull(shadowOf(pair).nextStartedActivity)
        assertNull(ConnectionStore(app).load())
    }

    @Test
    fun pairingStoresSealedTokenClearsPasswordAndOpensSettings() {
        val server = server()
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        pair.findViewById<EditText>(R.id.server).setText(server.origin)
        assertTrue("사설 http는 경고와 함께 받는다", pair.visible(R.id.server_hint))
        pair.findViewById<EditText>(R.id.username).setText("owner")
        pair.findViewById<EditText>(R.id.password).setText("correct passphrase")
        pair.findViewById<EditText>(R.id.device_name).setText("갤럭시 S24")
        pair.findViewById<Button>(R.id.connect).performClick()
        assertEquals("비밀번호는 보내자마자 입력칸에서 지운다", "", pair.text(R.id.password))
        idleUntil("연결 뒤 화면 이동") { pair.isFinishing }

        val body = MiniJson.parseObject(server.requests.single().text)
        assertEquals(mapOf("username" to "owner", "password" to "correct passphrase", "name" to "갤럭시 S24"), body)
        val stored = ConnectionStore(app).load()!!
        assertEquals(server.origin, stored.origin)
        assertEquals(FakeMoaServer.TOKEN, stored.token)
        // 앱 전용 저장소에도 토큰·주소가 그대로 적혀 있지 않다(키스토어 키로 감쌌다).
        val raw = listOf("moa_connection", "moa_settings").flatMap { app.getSharedPreferences(it, Context.MODE_PRIVATE).all.values }.joinToString()
        assertFalse(raw.contains(FakeMoaServer.TOKEN))
        assertFalse(raw.contains("127.0.0.1"))
        assertFalse(raw.contains("correct passphrase"))

        // 본 화면 위에 설정 화면을 연다(새 작업으로, 연결 화면은 남기지 않는다).
        val started = listOfNotNull(shadowOf(pair).nextStartedActivity, shadowOf(pair).nextStartedActivity).associateBy { it.component?.className }
        assertEquals(setOf(MainActivity::class.java.name, SettingsActivity::class.java.name), started.keys)
        val clearTask = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
        assertEquals(clearTask, started.getValue(MainActivity::class.java.name).flags and clearTask)
        assertEquals("자동 감지 트리거가 걸린다", 1, activeWorks("moa-watch").size)
        assertEquals(1, activeWorks("moa-periodic").size)
    }

    @Test
    fun wrongPasswordShowsServerSentenceAndStoresNothing() {
        val server = server { FakeMoaServer.Response(401, FakeMoaServer.json(mapOf("detail" to "아이디 또는 비밀번호가 올바르지 않습니다."))) }
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        pair.findViewById<EditText>(R.id.server).setText(server.origin)
        pair.findViewById<EditText>(R.id.username).setText("owner")
        pair.findViewById<EditText>(R.id.password).setText("wrong passphrase")
        pair.findViewById<Button>(R.id.connect).performClick()
        idleUntil("오류 표시") { pair.visible(R.id.error) }
        assertEquals(com.maemaemoa.app.core.PairErrors.WRONG_LOGIN, pair.text(R.id.error).lines().first())
        assertEquals("", pair.text(R.id.password))
        assertTrue(pair.findViewById<Button>(R.id.connect).isEnabled)
        assertNull(ConnectionStore(app).load())
    }

    @Test
    fun unreachableServerIsExplained() {
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        pair.findViewById<EditText>(R.id.server).setText(FakeMoaServer.closedOrigin())
        pair.findViewById<EditText>(R.id.username).setText("owner")
        pair.findViewById<EditText>(R.id.password).setText("passphrase")
        pair.findViewById<Button>(R.id.connect).performClick()
        idleUntil("오류 표시") { pair.visible(R.id.error) }
        assertEquals(com.maemaemoa.app.core.PairErrors.UNREACHABLE, pair.text(R.id.error).lines().first())
    }

    @Test
    fun settingsWithoutPermissionsExplainWhatIsMissing() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED, Manifest.permission.POST_NOTIFICATIONS)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        assertEquals(app.getString(R.string.photo_none), settings.text(R.id.photo_status))
        assertTrue(settings.visible(R.id.photo_button))
        assertEquals(app.getString(R.string.photo_allow), settings.text(R.id.photo_button))
        assertEquals(app.getString(R.string.apps_selected_count, 0), settings.text(R.id.app_selection_count))
        assertTrue(settings.visible(R.id.select_apps))
        assertTrue(settings.visible(R.id.notify_section))
        assertEquals(app.getString(R.string.notify_off), settings.text(R.id.notify_status))
        assertTrue(settings.visible(R.id.notify_button))
        assertEquals(app.getString(R.string.battery_optimized), settings.text(R.id.battery_status))
        assertTrue(settings.text(R.id.queue_status).startsWith("올릴 사진 0장 · 인식 결과를 기다리는 사진 0장"))
        assertTrue(settings.text(R.id.queue_status).contains(app.getString(R.string.last_result_paused_photos)))
        assertTrue(settings.text(R.id.connection_info).contains("시험 폰"))
    }

    @Test
    fun selectedPhotosOnlyRequestsFullAccessOnceOnEntry() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.READ_MEDIA_IMAGES)
        grant(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        assertEquals(app.getString(R.string.photo_partial), settings.text(R.id.photo_status))
        assertEquals(app.getString(R.string.photo_allow), settings.text(R.id.photo_button))
        assertEquals(listOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED),
            shadowOf(settings).lastRequestedPermission.requestedPermissions.toList())
    }

    @Test
    fun allowedPhotosHideTheButton() {
        connect(FakeMoaServer.closedOrigin())
        grant(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.POST_NOTIFICATIONS)
        mediaStore()
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        assertEquals(app.getString(R.string.photo_full), settings.text(R.id.photo_status))
        assertFalse(settings.visible(R.id.photo_button))
        assertEquals(app.getString(R.string.apps_selected_count, 0), settings.text(R.id.app_selection_count))
        assertEquals(app.getString(R.string.notify_on), settings.text(R.id.notify_status))
    }

    @Test
    fun appsFromRecentScreenshotsCanBePicked() {
        connect(FakeMoaServer.closedOrigin())
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val store = mediaStore()
        val t = PAIRED_AT / SECOND
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 10, png(1), folder.root)
        store.add(2, "Screenshot_20261128_091600_M-STOCK.jpg", "DCIM/Screenshots/", t + 20, png(2), folder.root)
        store.add(3, "Screenshot_20261128_091700_카카오톡.jpg", "DCIM/Screenshots/", t + 30, png(3), folder.root)
        store.add(4, "Screenshot_2026-11-28-09-18-00.png", "Pictures/Screenshots/", t + 40, png(4), folder.root)
        store.add(5, "IMG_20261128_091900.jpg", "DCIM/Camera/", t + 50, png(5), folder.root)
        val settings = Robolectric.buildActivity(AppSelectionActivity::class.java).setup().get()
        val list = settings.findViewById<LinearLayout>(R.id.app_list)
        idleUntil("앱 목록") { list.childCount > 0 }
        val boxes = (0 until list.childCount).map { list.getChildAt(it) as CheckBox }
        assertEquals(listOf("M-STOCK · 최근 2장", "카카오톡 · 최근 1장", "앱 이름 없음 · 최근 1장"), boxes.map { it.text.toString() })
        assertTrue("처음에는 아무 앱도 고르지 않았다", boxes.none { it.isChecked })
        boxes[0].performClick()
        assertTrue("적용 전에는 저장하지 않는다", AppSettings(app).selectedApps.isEmpty())
        boxes[2].performClick()
        boxes[0].performClick()
        settings.findViewById<Button>(R.id.app_apply).performClick()
        assertEquals(setOf(""), AppSettings(app).selectedApps)
    }

    @Test
    fun olderScreenshotsAreUploadedOnlyAfterConfirming() {
        connect(FakeMoaServer.closedOrigin())
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        pick("M-STOCK")
        val store = mediaStore()
        val t = PAIRED_AT / SECOND
        store.add(1, "Screenshot_20261120_091500_M-STOCK.jpg", "DCIM/Screenshots/", t - 86_400, png(1), folder.root)
        store.add(2, "Screenshot_20261121_091500_M-STOCK.jpg", "DCIM/Screenshots/", t - 3_600, png(2), folder.root)
        store.add(3, "Screenshot_20261121_091600_카카오톡.jpg", "DCIM/Screenshots/", t - 3_000, png(3), folder.root)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        settings.findViewById<Button>(R.id.backlog).performClick()
        idleUntil("확인 창") { ShadowAlertDialog.getLatestAlertDialog() != null }
        val dialog = ShadowAlertDialog.getLatestAlertDialog()
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(dialog.findViewById<TextView>(android.R.id.message).text.toString().contains("지난 스크린샷 2장"))
        assertTrue("누르기 전에는 아무것도 하지 않는다", activeWorks("moa-now").isEmpty())
        dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE).performClick()
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(AppSettings(app).takeBacklogRequest())
        assertEquals(1, activeWorks("moa-now").size)
    }

    @Test
    fun switchesAreSaved() {
        connect(FakeMoaServer.closedOrigin())
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        settings.findViewById<android.widget.Switch>(R.id.auto_upload).performClick()
        settings.findViewById<android.widget.Switch>(R.id.wifi_only).performClick()
        assertFalse(AppSettings(app).autoUpload)
        assertTrue(AppSettings(app).wifiOnly)
        assertNotNull(activeWorks("moa-periodic").singleOrNull())
    }

    @Test
    fun stalledPhotosAreShownWithAWayToRetryNow() {
        connect(FakeMoaServer.closedOrigin())
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        pick("M-STOCK")
        val queue = com.maemaemoa.app.core.UploadQueue().apply {
            add(com.maemaemoa.app.core.ScreenshotCandidate(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", PAIRED_AT + 60_000))
            repeat(12) { record(1, com.maemaemoa.app.core.Outcome.RETRY, nowMillis = System.currentTimeMillis()) }
        }
        AppSettings(app).saveQueue(queue)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        assertTrue(settings.text(R.id.queue_status).contains("그중 1장은 오래 올리지 못하고 있습니다"))
        settings.findViewById<Button>(R.id.upload_now).performClick()
        assertTrue("기다리던 사진도 바로 올리라는 요청", AppSettings(app).takeRetryNowRequest())
        assertEquals(1, activeWorks("moa-now").size)
    }

    @Test fun stalledQueueWithoutPhotoAccessExplainsPermissionPause() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val queue = com.maemaemoa.app.core.UploadQueue().apply {
            add(com.maemaemoa.app.core.ScreenshotCandidate(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", PAIRED_AT + 60_000))
            repeat(12) { record(1, com.maemaemoa.app.core.Outcome.RETRY, nowMillis = System.currentTimeMillis()) }
        }
        AppSettings(app).saveQueue(queue)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        assertTrue(settings.text(R.id.queue_status).contains(app.getString(R.string.last_result_paused_photos)))
        assertFalse(settings.text(R.id.queue_status).contains("서버가 켜져 있는지"))
        assertEquals(12, AppSettings(app).loadQueue().all().single().attempts)
    }

    @Test
    fun pickingAnAppRemembersWhenItWasPicked() {
        connect(FakeMoaServer.closedOrigin())
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val store = mediaStore()
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", PAIRED_AT / SECOND + 10, png(1), folder.root)
        val settings = Robolectric.buildActivity(AppSelectionActivity::class.java).setup().get()
        val list = settings.findViewById<LinearLayout>(R.id.app_list)
        idleUntil("앱 목록") { list.childCount > 0 }
        val before = System.currentTimeMillis()
        (list.getChildAt(0) as CheckBox).performClick()
        settings.findViewById<Button>(R.id.app_apply).performClick()
        val pickedAt = AppSettings(app).selection().getValue("M-STOCK")
        assertTrue(pickedAt >= before)
        val again = Robolectric.buildActivity(AppSelectionActivity::class.java).setup().get()
        val againList = again.findViewById<LinearLayout>(R.id.app_list)
        idleUntil("앱 목록 다시 열기") { againList.childCount > 0 }
        (againList.getChildAt(0) as CheckBox).performClick()
        again.findViewById<Button>(R.id.app_apply).performClick()
        assertTrue(AppSettings(app).selection().isEmpty())
    }
}
