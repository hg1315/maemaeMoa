package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.time.ZoneId

/** 찾기 → 올리기 → 인식 확인 순서를 가짜 서버·가짜 사진첩으로 확인한다. */
class UploadRunnerTest {
    private val paired = 1_800_000_000_000L
    private var now = paired + 600_000
    private val settings = UploadSettings(enabled = true, selectedApps = mapOf("M-STOCK" to 0L), pairedAtMillis = paired)

    private class FakeGallery(val shots: MutableList<ScreenshotCandidate> = mutableListOf()) : Gallery {
        val missing = mutableSetOf<Long>()
        var onOpen: () -> Unit = {}
        var denied = false
        var pages = 0
        override fun screenshotsAfter(after: ScanPosition, limit: Int): List<ScreenshotCandidate> {
            pages++
            return shots.sortedWith(compareBy({ it.dateAddedMillis / 1000 }, { it.mediaId }))
                .filter { val s = it.dateAddedMillis / 1000; s > after.addedSeconds || (s == after.addedSeconds && it.mediaId > after.mediaId) }
                .take(limit)
        }
        override fun open(item: QueueItem): InputStream {
            if (denied) throw SecurityException()
            onOpen()
            if (item.mediaId in missing) throw FileNotFoundException()
            return ByteArrayInputStream(byteArrayOf(1, 2, 3))
        }
        override fun mimeType(item: QueueItem) = "image/jpeg"
    }

    private class FakeServer : UploadServer {
        val uploads = mutableListOf<Pair<String, Map<String, String>?>>()
        val kinds = mutableListOf<String?>()
        val replies = ArrayDeque<() -> UploadResult>()
        val states = mutableMapOf<String, String>()
        val trades = mutableMapOf<String, Int>()
        var analysisFailure: IOException? = null
        override fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?, kind: String?): UploadResult {
            uploads += fileName to origin
            kinds += kind
            return (replies.removeFirstOrNull() ?: { UploadResult("asset-${uploads.size}", false) })()
        }
        override fun analysisState(assetId: String): String? {
            analysisFailure?.let { throw it }
            return states[assetId] ?: "pending"
        }
        override fun tradeCount(assetId: String) = trades[assetId] ?: 0
    }

    private class Events : RunEvents {
        val finished = mutableListOf<Pair<String, String>>()
        var disconnected = 0
        override fun analysisFinished(assetId: String, text: String) {
            finished += assetId to text
        }
        override fun disconnected() {
            disconnected++
        }
        val stalled = mutableListOf<Int>()
        override fun stalled(count: Int) {
            stalled += count
        }
    }

    private fun shot(id: Long, app: String? = "M-STOCK", added: Long = paired + id * 1000, path: String = "DCIM/Screenshots/"): ScreenshotCandidate {
        // 파일 이름의 시각은 6자리여야 한다(id가 100 이상이어도 갤럭시 이름 꼴이 깨지지 않게).
        val time = if (id < 100) "0215%02d".format(id) else "%06d".format(id % 1_000_000)
        return ScreenshotCandidate(id, if (app == null) "Screenshot_20261128_$time.jpg" else "Screenshot_20261128_${time}_$app.jpg", path, added)
    }

    private fun runner(server: FakeServer, gallery: FakeGallery, events: Events) = UploadRunner(server, gallery, events, { now }, ZoneId.of("Asia/Seoul"))

    @Test
    fun scanQueuesOnlyPickedAppsAfterPairing() {
        val gallery = FakeGallery(mutableListOf(shot(1), shot(2, app = "카카오톡"), shot(3, app = null), shot(4, added = paired - 5_000), shot(5, path = "DCIM/Camera/")))
        val queue = UploadQueue()
        val until = runner(FakeServer(), gallery, Events()).scan(queue, settings, scannedUntilSeconds = paired / 1000)
        assertEquals(listOf(1L), queue.all().map { it.mediaId })
        assertEquals((paired + 5_000) / 1000, until)
    }

    @Test
    fun scanWithNothingPickedQueuesNothingButMovesOn() {
        val gallery = FakeGallery(mutableListOf(shot(1), shot(2), shot(40, app = "카카오톡", added = paired + 400_000)))
        val queue = UploadQueue()
        val until = runner(FakeServer(), gallery, Events()).scan(queue, settings.copy(selectedApps = emptyMap()), paired / 1000)
        assertEquals(0, queue.size)
        assertEquals((paired + 400_000) / 1000, until)
        // 나중에 앱을 골라도 이미 지나간 스샷은 자동으로 올리지 않는다(시작점 앞의 여유 2분만 다시 본다).
        gallery.shots += shot(50, added = paired + 500_000)
        runner(FakeServer(), gallery, Events()).scan(queue, settings, until)
        assertEquals(listOf(50L), queue.all().map { it.mediaId })
    }

    @Test
    fun rescanningDoesNotQueueTwice() {
        val gallery = FakeGallery(mutableListOf(shot(1)))
        val queue = UploadQueue()
        val r = runner(FakeServer(), gallery, Events())
        val until = r.scan(queue, settings, paired / 1000)
        r.scan(queue, settings, until)
        assertEquals(1, queue.size)
        queue.finish(1)
        r.scan(queue, settings, until)
        assertEquals(0, queue.size)
    }

    @Test
    fun olderScreenshotsOnlyWhenAsked() {
        val gallery = FakeGallery(mutableListOf(shot(1, added = paired - 9_000), shot(2, added = paired - 8_000, app = "카카오톡")))
        val queue = UploadQueue()
        val r = runner(FakeServer(), gallery, Events())
        r.scan(queue, settings, paired / 1000)
        assertEquals(0, queue.size)
        assertEquals(1, r.addOlder(queue, settings))
        assertEquals(0, r.addOlder(queue, settings))
    }

    @Test
    fun uploadSendsOriginAndWaitsForRecognition() {
        val server = FakeServer()
        val events = Events()
        val taken = java.time.Instant.parse("2026-11-27T17:15:07Z").toEpochMilli()
        val queue = UploadQueue().apply { add(shot(7).copy(dateTakenMillis = taken)) }
        var saves = 0
        val report = runner(server, FakeGallery(), events).uploadDue(queue, { false }) { saves++ }
        assertEquals(UploadReport(uploaded = 1), report)
        assertEquals(mapOf("app" to "M-STOCK", "captured_at" to "2026-11-28T02:15:07+09:00", "path" to "DCIM/Screenshots"), server.uploads.single().second)
        assertTrue(saves >= 1)
        assertEquals("asset-1", queue.awaitingAnalysis().single().assetId)

        val r = runner(server, FakeGallery(), events)
        assertTrue(r.checkAnalysis(queue) {})
        assertTrue("아직 인식 중이면 알리지 않는다", events.finished.isEmpty())
        server.states["asset-1"] = "done"
        server.trades["asset-1"] = 2
        assertTrue(r.checkAnalysis(queue) {})
        assertEquals(listOf("asset-1" to "거래 2건을 읽었습니다"), events.finished)
        assertEquals(0, queue.size)
    }

    @Test
    fun unauthorizedStopsEverythingAndKeepsTheQueue() {
        val server = FakeServer()
        server.replies += { throw ApiException(401, "로그인이 필요합니다.") }
        val events = Events()
        val queue = UploadQueue().apply {
            add(shot(1))
            add(shot(2))
            add(shot(3))
        }
        val report = runner(server, FakeGallery(), events).uploadDue(queue, { false }) {}
        assertTrue(report.stopped)
        assertEquals("401 뒤에는 더 올리지 않는다", 1, server.uploads.size)
        assertEquals(1, events.disconnected)
        assertEquals(3, queue.due(now).size)
    }

    @Test
    fun unauthorizedWhileCheckingRecognitionStopsToo() {
        val server = FakeServer()
        val events = Events()
        val queue = UploadQueue().apply {
            add(shot(1))
            record(1, Outcome.DONE, now, "asset-1")
        }
        server.analysisFailure = ApiException(401, "로그인이 필요합니다.")
        assertFalse(runner(server, FakeGallery(), events).checkAnalysis(queue) {})
        assertEquals(1, events.disconnected)
        assertEquals(1, queue.awaitingAnalysis().size)
    }

    @Test
    fun failuresAreSortedIntoRetryAndDrop() {
        val server = FakeServer()
        server.replies += { throw IOException("끊김") }
        server.replies += { throw ApiException(503, "잠시 뒤") }
        server.replies += { throw ApiException(413, "너무 큼") }
        server.replies += { UploadResult(null, duplicate = true) }
        val gallery = FakeGallery().apply { missing += 5 }
        val queue = UploadQueue().apply { (1L..5L).forEach { add(shot(it)) } }
        val report = runner(server, gallery, Events()).uploadDue(queue, { false }) {}
        assertEquals("마지막 실패는 마지막에 처리한 사진(지워진 5)", UploadReport(duplicates = 1, dropped = 2, retrying = 2, lastFailure = "사진 파일 없음(지워짐)"), report)
        assertEquals(listOf(1L, 2L), queue.all().map { it.mediaId })
        assertTrue(queue.due(now).isEmpty())
        assertEquals(now + RetryPolicy.delayMillis(1), queue.nextWakeMillis())
        assertTrue("중복은 인식을 기다리지 않는다", queue.awaitingAnalysis().isEmpty())
    }

    @Test
    fun stopsWhenTheSystemStopsTheWork() {
        val server = FakeServer()
        val queue = UploadQueue().apply { (1L..3L).forEach { add(shot(it)) } }
        var stopped = false
        server.replies += { stopped = true; UploadResult("asset-1", false) }
        runner(server, FakeGallery(), Events()).uploadDue(queue, { stopped }) {}
        assertEquals(1, server.uploads.size)
    }

    @Test fun deselectionDuringSendingPausesTheNextFileWithoutDiscardingIt() {
        val server = FakeServer()
        val queue = UploadQueue().apply { add(shot(1)); add(shot(2)) }
        var live = settings
        server.replies += { live = live.copy(selectedApps = emptyMap()); UploadResult("asset-1", false) }
        val report = runner(server, FakeGallery(), Events()).uploadDue(queue, { false }, currentSettings = { live }) {}
        assertEquals(1, server.uploads.size)
        assertTrue(report.paused)
        assertEquals(0, queue.all().single { it.mediaId == 2L }.attempts)
        assertEquals(QueueItem.State.WAITING, queue.all().single { it.mediaId == 2L }.state)
    }

    @Test fun automaticOffAndNewSelectionTimeKeepOldQueuePaused() {
        val server = FakeServer()
        val queue = UploadQueue().apply { add(shot(1)) }
        var live = settings.copy(enabled = false)
        val r = runner(server, FakeGallery(), Events())
        assertTrue(r.uploadDue(queue, { false }, currentSettings = { live }) {}.paused)
        live = settings.copy(enabledSinceMillis = now)
        assertTrue(r.uploadDue(queue, { false }, currentSettings = { live }) {}.paused)
        live = settings.copy(selectedApps = mapOf("M-STOCK" to now))
        assertTrue(r.uploadDue(queue, { false }, currentSettings = { live }) {}.paused)
        assertTrue(server.uploads.isEmpty())
        assertEquals(0, queue.all().single().attempts)
        assertEquals(null, queue.nextWakeMillis { UploadPolicy.canUpload(it, live) })
    }

    @Test fun permissionLossAndPartialAccessPauseWithoutFailuresAndRecoveryResumes() {
        val server = FakeServer()
        val events = Events()
        val queue = UploadQueue().apply { add(shot(1)) }
        var access = PhotoAccess.NONE
        val r = runner(server, FakeGallery(), events)
        for (state in listOf(PhotoAccess.NONE, PhotoAccess.PARTIAL)) {
            access = state
            val report = r.uploadDue(queue, { false }, currentSettings = { settings }, photoAccess = { access }) {}
            assertTrue(report.paused)
            assertEquals(0, report.retrying)
            assertEquals(null, report.lastFailure)
            assertEquals(0, queue.all().single().attempts)
        }
        assertTrue(server.uploads.isEmpty())
        assertTrue(events.stalled.isEmpty())
        access = PhotoAccess.FULL
        assertEquals(1, r.uploadDue(queue, { false }, currentSettings = { settings }, photoAccess = { access }) {}.uploaded)
    }

    @Test fun settingsChangedWhileOpeningFileAreCheckedBeforeSending() {
        val server = FakeServer()
        val queue = UploadQueue().apply { add(shot(1)) }
        var live = settings
        val gallery = FakeGallery().apply { onOpen = { live = live.copy(enabled = false) } }
        assertTrue(runner(server, gallery, Events()).uploadDue(queue, { false }, currentSettings = { live }) {}.paused)
        assertTrue(server.uploads.isEmpty())
        assertEquals(1, queue.size)
    }

    @Test fun securityExceptionDoesNotGrowRetryCount() {
        val server = FakeServer()
        val queue = UploadQueue().apply { add(shot(1)) }
        val gallery = FakeGallery().apply { denied = true }
        val report = runner(server, gallery, Events()).uploadDue(queue, { false }, currentSettings = { settings }) {}
        assertTrue(report.paused)
        assertEquals(0, queue.all().single().attempts)
        assertTrue(server.uploads.isEmpty())
    }

    @Test fun manualBacklogApprovalSurvivesRestartButDoesNotBypassOffOrDeselection() {
        val candidate = shot(1, added = paired - 10_000)
        val gallery = FakeGallery(mutableListOf(candidate))
        val server = FakeServer()
        val r = runner(server, gallery, Events())
        val queue = UploadQueue().apply { add(candidate) }
        assertEquals(1, r.addOlder(queue, settings))
        val restored = UploadQueue.deserialize(queue.serialize())
        assertTrue(restored.all().single().includeOlder)
        assertTrue(r.uploadDue(restored, { false }, currentSettings = { settings.copy(enabled = false) }) {}.paused)
        assertTrue(r.uploadDue(restored, { false }, currentSettings = { settings.copy(selectedApps = emptyMap()) }) {}.paused)
        assertEquals(1, r.uploadDue(restored, { false }, currentSettings = { settings }) {}.uploaded)
    }

    @Test
    fun deletedOnTheWebEndsTheWait() {
        val server = FakeServer()
        server.analysisFailure = ApiException(404, "사진을 찾을 수 없습니다.")
        val events = Events()
        val queue = UploadQueue().apply {
            add(shot(1))
            record(1, Outcome.DONE, now, "asset-1")
        }
        assertTrue(runner(server, FakeGallery(), events).checkAnalysis(queue) {})
        assertEquals(0, queue.size)
        assertTrue(events.finished.isEmpty())
    }

    // ── AND-1: 고른 시각·켠 시각 ──

    @Test
    fun screenshotTakenBeforePickingIsNotUploadedEvenIfTheScanRunsLate() {
        // 리뷰의 재현: 연결(T0) → 앱 X 스샷(T1, 네트워크 조건 때문에 스캔이 안 돎) → 앱 X를 고름(T2) → 스캔(T3)
        val t1 = shot(1, added = paired + 60_000)
        val gallery = FakeGallery(mutableListOf(t1))
        val pickedAt = paired + 120_000
        val picked = settings.copy(selectedApps = mapOf("M-STOCK" to pickedAt))
        val queue = UploadQueue()
        val r = runner(FakeServer(), gallery, Events())
        val until = r.scan(queue, picked, scannedUntilSeconds = paired / 1000)
        assertEquals(0, queue.size)
        gallery.shots += shot(2, added = pickedAt + 60_000)
        r.scan(queue, picked, until)
        assertEquals(listOf(2L), queue.all().map { it.mediaId })
        assertEquals("지난 스샷 올리기로는 올릴 수 있다", 1, r.addOlder(queue, picked))
    }

    // ── AND-2: 쪽 넘기기 ──

    @Test
    fun manyScreenshotsSavedInTheSameSecondDoNotHideLaterOnes() {
        // 리뷰의 재현: 연결 뒤 스크린샷 600장을 한꺼번에 복사(같은 DATE_ADDED) → 예전에는 앞 500장만 되풀이해 그 뒤 스샷을 못 찾았다.
        val copiedAt = paired + 60_000
        val gallery = FakeGallery((1L..600L).map { shot(it, app = "카카오톡", added = copiedAt) }.toMutableList())
        val queue = UploadQueue()
        val r = runner(FakeServer(), gallery, Events())
        var until = r.scan(queue, settings, paired / 1000)
        assertEquals(copiedAt / 1000, until)
        gallery.shots += shot(1001, added = copiedAt + 200_000)
        until = r.scan(queue, settings, until)
        assertEquals(listOf(1001L), queue.all().map { it.mediaId })
        gallery.shots += shot(1002, added = copiedAt + 400_000)
        r.scan(queue, settings, until)
        assertEquals(listOf(1001L, 1002L), queue.all().map { it.mediaId })
    }

    @Test
    fun pageBoundariesInsideOneSecondNeitherSkipNorRepeat() {
        val sameSecond = paired + 60_000
        val gallery = FakeGallery((1L..1234L).map { shot(it, added = sameSecond) }.toMutableList())
        val queue = UploadQueue()
        runner(FakeServer(), gallery, Events()).scan(queue, settings, paired / 1000)
        assertEquals((1L..1234L).toList(), queue.all().map { it.mediaId })
        assertEquals("500장씩 세 쪽", 3, gallery.pages)
    }

    @Test
    fun scanStopsIfTheGalleryIgnoresThePosition() {
        val stuck = object : Gallery {
            var calls = 0
            override fun screenshotsAfter(after: ScanPosition, limit: Int): List<ScreenshotCandidate> {
                calls++
                return (1L..limit.toLong()).map { shot(it, added = paired + 60_000) }
            }
            override fun open(item: QueueItem): InputStream = ByteArrayInputStream(ByteArray(0))
            override fun mimeType(item: QueueItem) = "image/jpeg"
        }
        ScreenshotScan(stuck, pageSize = 10).forEach(0) {}
        assertEquals("같은 쪽이 다시 오면 멈춘다", 2, stuck.calls)
    }

    // ── AND-3: 지난 스샷 ──

    @Test
    fun olderScreenshotsAreAllFoundAndCountedTheSameWay() {
        // 리뷰의 재현: 스크린샷 800장, 고른 앱 300장이 최근 쪽에 몰림 → 예전에는 오래된 500장 안에서만 골랐다.
        val shots = (1L..500L).map { shot(it, app = "카카오톡", added = paired - 900_000_000 + it * 1000) } +
            (501L..800L).map { shot(it, added = paired - 300_000_000 + it * 1000) }
        val gallery = FakeGallery(shots.toMutableList())
        val queue = UploadQueue()
        val counted = ScreenshotScan(gallery).olderScreenshots(queue, settings).size
        assertEquals(300, counted)
        assertEquals("확인 창이 센 수만큼 넣는다", counted, runner(FakeServer(), gallery, Events()).addOlder(queue, settings))
        assertEquals((501L..800L).toList(), queue.all().map { it.mediaId })
        assertEquals("이미 넣은 것은 다시 세지 않는다", 0, ScreenshotScan(gallery).olderScreenshots(queue, settings).size)
    }

    // ── AND-4: 버리지 않기 ──

    @Test
    fun longFailureIsReportedOnceAndThePhotoIsKept() {
        val server = FakeServer()
        repeat(20) { server.replies += { throw IOException("서버가 꺼져 있다") } }
        val events = Events()
        val queue = UploadQueue().apply { add(shot(1)) }
        val r = runner(server, FakeGallery(), events)
        repeat(11) {
            r.uploadDue(queue, { false }) {}
            now = queue.nextWakeMillis()!!
        }
        assertTrue("11번까지는 알리지 않는다", events.stalled.isEmpty())
        r.uploadDue(queue, { false }) {}
        assertEquals(listOf(1), events.stalled)
        now = queue.nextWakeMillis()!!
        r.uploadDue(queue, { false }) {}
        assertEquals("같은 사진으로 다시 알리지 않는다", listOf(1), events.stalled)
        assertEquals(1, queue.size)
        assertEquals(13, queue.all().single().attempts)
    }

    @Test
    fun whenTheServerAnswersAgainWaitingPhotosGoAtOnce() {
        val server = FakeServer()
        repeat(12) { server.replies += { throw IOException("서버가 꺼져 있다") } }
        val events = Events()
        val queue = UploadQueue().apply { add(shot(1)) }
        val r = runner(server, FakeGallery(), events)
        repeat(12) {
            r.uploadDue(queue, { false }) {}
            now = queue.nextWakeMillis()!!
        }
        assertEquals(listOf(1), events.stalled)
        // 서버가 돌아왔다. 다음 시도 시각 전에 새 스크린샷이 생겨 올라가면, 기다리던 사진도 이번에 함께 올린다.
        now = queue.nextWakeMillis()!! - 3_600_000
        queue.add(shot(2))
        val report = r.uploadDue(queue, { false }) {}
        assertEquals(2, report.uploaded)
        assertEquals(listOf(1, 0), events.stalled)
        assertTrue(queue.due(now).isEmpty())
        assertEquals(2, queue.awaitingAnalysis().size)
    }

    @Test
    fun aPhotoThatFailedInThisRunIsNotRetriedInTheSameRun() {
        val server = FakeServer()
        server.replies += { throw IOException("끊김") }
        val queue = UploadQueue().apply {
            add(shot(1))
            add(shot(2))
        }
        val report = runner(server, FakeGallery(), Events()).uploadDue(queue, { false }) {}
        assertEquals(UploadReport(uploaded = 1, retrying = 1, lastFailure = "연결 안 됨"), report)
        assertEquals("1은 한 번만 시도한다", 2, server.uploads.size)
        assertEquals("이번에 실패한 것은 간격을 지킨다", now + RetryPolicy.delayMillis(1), queue.nextWakeMillis())
    }
}
