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
    private val settings = UploadSettings(enabled = true, selectedApps = setOf("M-STOCK"), pairedAtMillis = paired)

    private class FakeGallery(val shots: MutableList<ScreenshotCandidate> = mutableListOf()) : Gallery {
        val missing = mutableSetOf<Long>()
        override fun screenshotsSince(sinceSeconds: Long) = shots.filter { it.dateAddedMillis / 1000 >= sinceSeconds }.sortedBy { it.dateAddedMillis }
        override fun open(item: QueueItem): InputStream {
            if (item.mediaId in missing) throw FileNotFoundException()
            return ByteArrayInputStream(byteArrayOf(1, 2, 3))
        }
        override fun mimeType(item: QueueItem) = "image/jpeg"
    }

    private class FakeServer : UploadServer {
        val uploads = mutableListOf<Pair<String, Map<String, String>?>>()
        val replies = ArrayDeque<() -> UploadResult>()
        val states = mutableMapOf<String, String>()
        val trades = mutableMapOf<String, Int>()
        var analysisFailure: IOException? = null
        override fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?): UploadResult {
            uploads += fileName to origin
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
    }

    private fun shot(id: Long, app: String? = "M-STOCK", added: Long = paired + id * 1000, path: String = "DCIM/Screenshots/") =
        ScreenshotCandidate(id, if (app == null) "Screenshot_20261128_0215%02d.jpg".format(id) else "Screenshot_20261128_0215%02d_$app.jpg".format(id), path, added)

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
        val until = runner(FakeServer(), gallery, Events()).scan(queue, settings.copy(selectedApps = emptySet()), paired / 1000)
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
        val queue = UploadQueue().apply { add(shot(7)) }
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
        assertEquals(UploadReport(duplicates = 1, dropped = 2, retrying = 2), report)
        assertEquals(listOf(1L, 2L), queue.all().map { it.mediaId })
        assertTrue(queue.due(now).isEmpty())
        assertEquals(now + RetryPolicy.delayMillis(1), queue.nextWakeMillis())
        assertTrue("중복은 인식을 기다리지 않는다", queue.awaitingAnalysis().isEmpty())
    }

    @Test
    fun stopsWhenTheSystemStopsTheWork() {
        val server = FakeServer()
        val queue = UploadQueue().apply { (1L..3L).forEach { add(shot(it)) } }
        var calls = 0
        runner(server, FakeGallery(), Events()).uploadDue(queue, { calls++ >= 1 }) {}
        assertEquals(1, server.uploads.size)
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
}
