package com.maemaemoa.app

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import androidx.work.Data
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.testing.TestWorkerBuilder
import androidx.work.workDataOf
import com.maemaemoa.app.core.MiniJson
import com.maemaemoa.app.core.Notices
import com.maemaemoa.app.core.Outcome
import com.maemaemoa.app.core.ScreenshotCandidate
import com.maemaemoa.app.core.UploadQueue
import com.maemaemoa.app.core.string
import com.maemaemoa.app.testing.FakeMediaStore
import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.Executors

/** 감지 작업(UploadWorker)을 가짜 이미지 저장소·가짜 서버로 돌린다: 무엇을 대기열에 넣고, 무엇을 올리고, 무엇을 알리는지. */
class UploadWorkerTest : RoboTestBase() {
    private lateinit var store: FakeMediaStore
    private val t = PAIRED_AT / SECOND

    @Before
    fun setUp() {
        grant(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.POST_NOTIFICATIONS)
        store = mediaStore()
    }

    private fun run(input: Data = Data.EMPTY): ListenableWorker.Result =
        TestWorkerBuilder.from(app, UploadWorker::class.java, Executors.newSingleThreadExecutor()).setInputData(input).build().doWork()

    private fun addMixedShots() {
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        store.add(2, "Screenshot_20261128_091600_카카오톡.jpg", "DCIM/Screenshots/", t + 70, png(2), folder.root)
        store.add(3, "Screenshot_2026-11-28-09-17-00.png", "DCIM/Screenshots/", t + 80, png(3), folder.root)
        store.add(4, "Screenshot_20261127_201500_M-STOCK.jpg", "DCIM/Screenshots/", t - 600, png(4), folder.root)
        store.add(5, "Screenshot_20261128_091800_M-STOCK.jpg", "DCIM/Camera/", t + 90, png(5), folder.root)
        store.add(6, "Screenshot_20261128_091900_M-STOCK.jpg", "Download/Screenshots/", t + 100, png(6), folder.root)
        store.add(7, "Screenshot_20261128_092000_M-STOCK.jpg", "Pictures/Screenshots/", t + 110, png(7), folder.root)
    }

    private fun notifications(): List<Notification> = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications

    private fun Notification.text(): String = extras.getCharSequence(Notification.EXTRA_TEXT).toString()

    private fun queuedIds(): Set<Long> = AppSettings(app).loadQueue().all().map { it.mediaId }.toSet()

    @Test
    fun detectionQueuesOnlyPickedAppsFromScreenshotFoldersAfterPairing() {
        connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        addMixedShots()
        assertEquals(ListenableWorker.Result.success(), run())
        // 1·7만: 2는 다른 앱, 3은 앱 이름 없음, 4는 연결 전, 5는 카메라 폴더, 6은 다운로드 폴더.
        assertEquals(setOf(1L, 7L), queuedIds())
        assertTrue("서버에 닿지 않으면 다시 시도로 남는다", AppSettings(app).loadQueue().all().all { it.attempts == 1 })
        assertEquals("다시 시도를 예약한다", 1, activeWorks("moa-later").size)
        assertTrue(notifications().isEmpty())
    }

    @Test
    fun filesWithoutAppNameArePickedAsOneGroup() {
        connect(FakeMoaServer.closedOrigin())
        pick("")
        addMixedShots()
        run()
        assertEquals(setOf(3L), queuedIds())
    }

    @Test
    fun nothingIsQueuedBeforeAnAppIsPicked() {
        val server = server()
        connect(server.origin)
        addMixedShots()
        run()
        assertTrue(queuedIds().isEmpty())
        assertTrue("아무것도 보내지 않는다", server.requests.isEmpty())
        assertEquals("살펴본 곳까지 시작점이 간다", t + 110, AppSettings(app).scannedUntilSeconds)
    }

    @Test
    fun turnedOffUploadsNothing() {
        val server = server()
        connect(server.origin)
        pick("M-STOCK")
        AppSettings(app).autoUpload = false
        addMixedShots()
        run()
        assertTrue(queuedIds().isEmpty())
        assertTrue(server.requests.isEmpty())
    }

    @Test fun queuedPhotosRemainUnsentWhenDisabledDeselectedOrPermissionIsPartial() {
        val server = server()
        connect(server.origin)
        pick("M-STOCK")
        val settings = AppSettings(app)
        val queue = UploadQueue().apply {
            add(ScreenshotCandidate(99, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", PAIRED_AT + 60_000))
        }
        settings.saveQueue(queue)
        val original = queue.serialize()
        settings.autoUpload = false
        run()
        assertTrue(server.requests.isEmpty())
        assertEquals(original, settings.loadQueue().serialize())
        settings.autoUpload = true
        settings.replaceSelectedApps(emptySet(), System.currentTimeMillis())
        run()
        assertTrue(server.requests.isEmpty())
        assertEquals(original, settings.loadQueue().serialize())
        pick("M-STOCK")
        deny(Manifest.permission.READ_MEDIA_IMAGES)
        grant(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        run()
        assertTrue(server.requests.isEmpty())
        assertEquals(original, settings.loadQueue().serialize())
        assertEquals(app.getString(R.string.last_result_paused_photos), settings.lastResult)
    }

    @Test
    fun withoutPhotoPermissionNothingIsReadAndNothingIsSkipped() {
        connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        deny(Manifest.permission.READ_MEDIA_IMAGES)
        addMixedShots()
        run()
        assertTrue(queuedIds().isEmpty())
        assertEquals("권한을 받은 뒤 연결 이후 것부터 다시 본다", t, AppSettings(app).scannedUntilSeconds)
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        run()
        assertEquals(setOf(1L, 7L), queuedIds())
    }

    @Test
    fun olderScreenshotsOnlyWhenAsked() {
        connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        addMixedShots()
        AppSettings(app).requestBacklog()
        run()
        assertEquals(setOf(1L, 4L, 7L), queuedIds())
        assertFalse("요청은 한 번만 쓴다", AppSettings(app).takeBacklogRequest())
    }

    @Test
    fun uploadSendsOriginAndNotifiesOnlyTheTradeCount() {
        val server = server()
        connect(server.origin)
        pick("M-STOCK")
        val taken = java.time.Instant.parse("2026-11-27T23:15:00Z").toEpochMilli()
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root, takenMillis = taken)
        run()

        val upload = server.requests.single { it.method == "POST" && it.path == "/api/assets" }
        assertEquals("Bearer ${FakeMoaServer.TOKEN}", upload.header("authorization"))
        val body = String(upload.body, Charsets.ISO_8859_1)
        assertTrue(body.contains("filename=\"Screenshot_20261128_091500_M-STOCK.jpg\""))
        assertTrue("파일 내용이 그대로 간다", body.contains(String(png(1), Charsets.ISO_8859_1)))
        val originJson = String(upload.body, Charsets.UTF_8).substringAfter("name=\"origin\"\r\n\r\n").substringBefore("\r\n--")
        val origin = MiniJson.parseObject(originJson)
        assertEquals("M-STOCK", origin.string("app"))
        assertEquals("DCIM/Screenshots", origin.string("path"))
        assertTrue(origin.string("captured_at")!!.startsWith("2026-11-28T08:15:00"))
        assertEquals(setOf("app", "captured_at", "path"), origin.keys)

        val notice = notifications().single()
        assertEquals("매매모아", notice.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("거래 2건을 읽었습니다", notice.text())
        assertEquals(Notification.VISIBILITY_PRIVATE, notice.visibility)
        assertEquals("#/asset/asset-1", shadowOf(notice.contentIntent).savedIntent.getStringExtra(MainActivity.EXTRA_HASH))
        assertTrue(queuedIds().isEmpty())
        assertTrue(AppSettings(app).lastResult.contains("1장"))
    }

    @Test
    fun notificationsNeverCarryNamesOrAmounts() {
        // 서버가 거래 내용을 길게 돌려줘도 알림에는 거래 수만 쓴다.
        val server = server { request ->
            when {
                request.path == "/api/trades" -> FakeMoaServer.Response(
                    200,
                    FakeMoaServer.json(mapOf("items" to listOf(mapOf("symbol" to "삼성전자", "amount" to 1234567, "price" to 71200)), "total" to 1)),
                )
                else -> FakeMoaServer.happy(request)
            }
        }
        connect(server.origin)
        pick("키움 영웅문_S")
        store.add(1, "Screenshot_20261128_091500_키움 영웅문_S.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        run()
        val text = notifications().single().text()
        assertEquals("거래 1건을 읽었습니다", text)
        for (word in listOf("삼성전자", "키움", "원", "1234567", "71200", "71,200")) assertFalse(word, text.contains(word))
    }

    @Test
    fun duplicatePhotoIsNotNotified() {
        val server = server { request ->
            if (request.method == "POST" && request.path == "/api/assets") {
                FakeMoaServer.Response(200, FakeMoaServer.json(mapOf("items" to emptyList<Any>(), "duplicates" to listOf(mapOf("id" to "old")))))
            } else {
                FakeMoaServer.happy(request)
            }
        }
        connect(server.origin)
        pick("M-STOCK")
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        run()
        assertTrue(notifications().isEmpty())
        assertTrue(queuedIds().isEmpty())
        assertTrue(server.paths().none { it.startsWith("GET /api/assets/") })
    }

    @Test
    fun revokedTokenStopsKeepsTheQueueAndSaysSo() {
        val server = server { FakeMoaServer.revoked(it) }
        connect(server.origin)
        pick("M-STOCK")
        Scheduler.schedule(app, replace = false)
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        store.add(2, "Screenshot_20261128_091600_M-STOCK.jpg", "DCIM/Screenshots/", t + 70, png(2), folder.root)
        run()
        assertEquals("401 뒤에는 더 보내지 않는다", 1, server.requests.count { it.path == "/api/assets" })
        assertTrue(AppSettings(app).disconnected)
        assertEquals(setOf(1L, 2L), queuedIds())
        assertEquals(Notices.DISCONNECTED, notifications().single().text())
        assertTrue(works("moa-watch").all { it.state == WorkInfo.State.CANCELLED })
        assertTrue(works("moa-periodic").all { it.state == WorkInfo.State.CANCELLED })
        // 멈춘 뒤에는 작업이 돌아도 아무것도 하지 않는다.
        run()
        assertEquals(1, server.requests.count { it.path == "/api/assets" })
    }

    @Test
    fun noNotificationWithoutPermissionButUploadStillHappens() {
        val server = server()
        connect(server.origin)
        pick("M-STOCK")
        deny(Manifest.permission.POST_NOTIFICATIONS)
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        run()
        assertEquals(1, server.requests.count { it.path == "/api/assets" })
        assertTrue(notifications().isEmpty())
    }

    @Test
    fun triggerRunRearmsItself() {
        connect(FakeMoaServer.closedOrigin())
        assertTrue(activeWorks("moa-watch").isEmpty())
        run(workDataOf(Scheduler.KEY_WATCH to true))
        assertEquals("다음 저장소 변경을 기다리도록 다시 건다", 1, activeWorks("moa-watch").size)
    }

    @Test
    fun withoutConnectionTheWorkDoesNothing() {
        addMixedShots()
        pick("M-STOCK")
        assertEquals(ListenableWorker.Result.success(), run(workDataOf(Scheduler.KEY_WATCH to true)))
        assertTrue(queuedIds().isEmpty())
        assertTrue(activeWorks("moa-watch").isEmpty())
    }

    // ── AND-1: 고른 시각·켠 시각 ──

    @Test
    fun screenshotTakenBeforePickingTheAppIsLeftEvenIfTheScanRunsLater() {
        connect(FakeMoaServer.closedOrigin())
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        pick("M-STOCK", atMillis = PAIRED_AT + 600_000)
        store.add(2, "Screenshot_20261128_092100_M-STOCK.jpg", "DCIM/Screenshots/", t + 700, png(2), folder.root)
        run()
        assertEquals(setOf(2L), queuedIds())
    }

    @Test
    fun screenshotTakenWhileAutoUploadWasOffIsLeft() {
        connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        AppSettings(app).setAutoUpload(false, PAIRED_AT + 100_000)
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 200, png(1), folder.root)
        AppSettings(app).setAutoUpload(true, PAIRED_AT + 300_000)
        store.add(2, "Screenshot_20261128_092100_M-STOCK.jpg", "DCIM/Screenshots/", t + 400, png(2), folder.root)
        run()
        assertEquals(setOf(2L), queuedIds())
    }

    // ── AND-2: 쪽 넘기기 ──

    @Test
    fun hundredsOfScreenshotsSavedAtOnceDoNotHideNewOnes() {
        connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        (1L..600L).forEach { store.add(it, "Screenshot_20261128_090000_카카오톡.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root) }
        run()
        assertEquals(t + 60, AppSettings(app).scannedUntilSeconds)
        store.add(1001, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 260, png(2), folder.root)
        run()
        assertEquals(setOf(1001L), queuedIds())
    }

    // ── AND-3: 지난 스샷 ──

    @Test
    fun olderScreenshotsDialogCountsWhatTheWorkQueues() {
        connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        (1L..350L).forEach { store.add(it, "Screenshot_20261101_090000_카카오톡.jpg", "DCIM/Screenshots/", t - 900_000 + it, png(1), folder.root) }
        (351L..650L).forEach { store.add(it, "Screenshot_20261120_090000_M-STOCK.jpg", "DCIM/Screenshots/", t - 300_000 + it, png(2), folder.root) }
        val settings = org.robolectric.Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        settings.findViewById<android.widget.Button>(R.id.backlog).performClick()
        idleUntil("확인 창") { org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog() != null }
        val dialog = org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog()
        shadowOf(android.os.Looper.getMainLooper()).idle()
        assertTrue(dialog.findViewById<android.widget.TextView>(android.R.id.message).text.toString().contains("지난 스크린샷 300장"))
        dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE).performClick()
        shadowOf(android.os.Looper.getMainLooper()).idle()
        run()
        assertEquals("확인 창이 말한 300장이 모두 들어간다(가장 최근 것까지)", (351L..650L).toSet(), queuedIds())
    }

    // ── AND-4: 버리지 않기 ──

    @Test
    fun longFailureNotifiesOnceKeepsThePhotoAndRetryNowSendsIt() {
        val connection = connect(FakeMoaServer.closedOrigin())
        pick("M-STOCK")
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        // 이미 11번 실패한 사진(약 8.5시간째).
        val queue = UploadQueue().apply {
            add(ScreenshotCandidate(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", (t + 60) * SECOND))
            repeat(11) { record(1, Outcome.RETRY, nowMillis = 0) }
        }
        AppSettings(app).saveQueue(queue)
        run()
        val waiting = AppSettings(app).loadQueue().all().single()
        assertEquals("12번째도 실패했지만 버리지 않는다", 12, waiting.attempts)
        assertEquals(Notices.stalled(1), notifications().single().text())

        // 서버가 돌아왔다. "지금 올리기"를 누르면 6시간을 기다리지 않고 바로 올린다.
        val server = server()
        ConnectionStore(app).save(connection.copy(origin = server.origin))
        run()
        assertTrue("다음 시도 시각 전이라 아직 보내지 않는다", server.requests.none { it.path == "/api/assets" })
        AppSettings(app).requestRetryNow()
        run()
        assertEquals(1, server.requests.count { it.path == "/api/assets" })
        assertTrue(queuedIds().isEmpty())
        val texts = notifications().map { it.text() }
        assertFalse("다 올라가면 '못 올림' 알림을 거둔다", texts.contains(Notices.stalled(1)))
        assertTrue(texts.contains("거래 2건을 읽었습니다"))
    }
}
