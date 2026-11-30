package com.maemaemoa.app.core

import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.time.ZoneId

/** 분류·공유로 고른 올리기(F20): 유형(kind)과 출처를 대기열에 남기고, 자동 올리기 정책과 관계없이 보내며, 서버에는 유형만 보낸다. */
class ManualUploadTest {
    private class RecordingGallery : Gallery {
        val opened = ArrayList<Long>()
        override fun screenshotsAfter(after: ScanPosition, limit: Int): List<ScreenshotCandidate> = emptyList()
        override fun open(item: QueueItem): InputStream {
            opened += item.mediaId
            return ByteArrayInputStream(byteArrayOf(1, 2, 3))
        }
        override fun mimeType(item: QueueItem) = "image/png"
    }

    private class RecordingServer : UploadServer {
        val sent = ArrayList<Pair<String, String?>>()
        override fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?, kind: String?): UploadResult {
            sent += fileName to kind
            return UploadResult("asset-${sent.size}", false)
        }
        override fun analysisState(assetId: String): String? = "pending"
        override fun tradeCount(assetId: String) = 0
    }

    private object NoEvents : RunEvents {
        override fun analysisFinished(assetId: String, text: String) = Unit
        override fun disconnected() = Unit
        override fun stalled(count: Int) = Unit
    }

    private val paired = 1_795_910_400_000L
    private val gallery = RecordingGallery()
    private val server = RecordingServer()
    private val runner = UploadRunner(server, gallery, NoEvents, { paired + 60_000 }, ZoneId.of("Asia/Seoul"))

    private fun manual(id: Long, kind: UploadKind = UploadKind.TRADE, source: String? = null) =
        ManualUpload(id, "Screenshot_20261128_021500_M-STOCK.png", "DCIM/Screenshots/", paired + id, null, kind, source)

    private fun auto(queue: UploadQueue, id: Long) =
        queue.add(ScreenshotCandidate(id, "Screenshot_20261128_0215%02d_M-STOCK.png".format(id), "DCIM/Screenshots/", paired + id * 1000))

    @Test
    fun queueKeepsKindAndSourceAndSkipsAlreadyUploaded() {
        val queue = UploadQueue()
        assertTrue(queue.addManual(manual(1, UploadKind.HOLDINGS, "files:77"), paired))
        val restored = UploadQueue.deserialize(queue.serialize()).all().single()
        assertEquals("holdings", restored.kind)
        assertEquals("files:77", restored.source)
        assertTrue(restored.manual)
        queue.finish(1)
        assertFalse("이미 올린 사진은 다시 넣지 않는다", queue.addManual(manual(1), paired))
        // 자동 올리기로 기다리던 사진을 고르면 그 유형으로 바뀐다.
        auto(queue, 5)
        assertTrue(queue.addManual(manual(5, UploadKind.PROFIT), paired))
        assertEquals("profit", queue.all().single { it.mediaId == 5L }.kind)
        // 이상한 출처는 버린다(앱이 만든 것만).
        queue.addManual(manual(8, source = "files:88"), paired)
        val text = queue.serialize().replace("files:88", "../etc")
        assertTrue("시험 전제", text.contains("../etc"))
        assertTrue(UploadQueue.deserialize(text).all().none { it.source == "../etc" })
    }

    @Test
    fun manualUploadsIgnoreAutoPolicyAndSendKind() {
        val queue = UploadQueue()
        auto(queue, 3)
        queue.addManual(manual(9, UploadKind.TRADE), paired)
        val off = UploadSettings(enabled = false, selectedApps = emptyMap(), pairedAtMillis = paired)
        val report = runner.uploadDue(queue, { false }, currentSettings = { off }, photoAccess = { PhotoAccess.PARTIAL }, save = {})
        assertEquals(listOf("Screenshot_20261128_021500_M-STOCK.png" to "trade"), server.sent)
        assertEquals(listOf(9L), gallery.opened)
        assertTrue("자동 올리기 항목은 보류", report.paused)
        assertTrue(queue.all().any { it.mediaId == 3L })
    }

    @Test
    fun wifiOnlyClassifyRunHoldsAutoItemsButSendsManual() {
        val queue = UploadQueue()
        auto(queue, 3)
        queue.addManual(manual(9), paired)
        val on = UploadSettings(enabled = true, selectedApps = mapOf("M-STOCK" to paired), pairedAtMillis = paired)
        runner.uploadDue(queue, { false }, currentSettings = { on }, photoAccess = { PhotoAccess.FULL }, autoAllowed = { false }, save = {})
        assertEquals(listOf(9L), gallery.opened)
        runner.uploadDue(queue, { false }, currentSettings = { on }, photoAccess = { PhotoAccess.FULL }, save = {})
        assertEquals(listOf(9L, 3L), gallery.opened)
        assertEquals(listOf("trade", null), server.sent.map { it.second })
    }

    @Test
    fun withoutPhotoPermissionOnlyAppOwnedFilesAreSent() {
        val queue = UploadQueue()
        queue.addManual(manual(9), paired)
        queue.addManual(manual(-5, source = "local:abc-x.png"), paired)
        queue.addManual(manual(700, source = "files:700"), paired)
        val report = runner.uploadDue(queue, { false }, photoAccess = { PhotoAccess.NONE }, save = {})
        assertEquals(setOf(-5L, 700L), gallery.opened.toSet())
        assertTrue(report.paused)
        assertTrue("갤러리 원본은 권한이 생길 때까지 남는다", queue.all().any { it.mediaId == 9L })
        assertTrue(UploadRunner.canSend(queue.all().single { it.mediaId == 9L }, PhotoAccess.PARTIAL, null, autoAllowed = false))
    }

    @Test
    fun apiSendsMetadataKindOnlyWhenChosen() {
        val fake = FakeMoaServer()
        try {
            val api = MoaApi(fake.origin, FakeMoaServer.TOKEN)
            runCatching { api.upload("a.png", "image/png", ByteArrayInputStream(byteArrayOf(1)), null, "holdings") }
            runCatching { api.upload("b.png", "image/png", ByteArrayInputStream(byteArrayOf(2)), null, null) }
            runCatching { api.upload("c.png", "image/png", ByteArrayInputStream(byteArrayOf(3)), null, "unknown-kind") }
            val bodies = fake.requests.filter { it.path == "/api/assets" }.map { it.text }
            assertEquals(3, bodies.size)
            assertTrue(bodies[0].contains("name=\"metadata\""))
            assertTrue(bodies[0].contains("\"kind\":\"holdings\""))
            assertFalse(bodies[1].contains("name=\"metadata\""))
            assertFalse("모르는 유형은 보내지 않는다", bodies[2].contains("name=\"metadata\""))
        } finally {
            fake.close()
        }
    }
}
