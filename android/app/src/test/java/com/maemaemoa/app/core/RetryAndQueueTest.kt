package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RetryPolicyTest {
    @Test
    fun delaysDoubleFromThirtySecondsUpToSixHours() {
        assertEquals(0L, RetryPolicy.delayMillis(0))
        assertEquals(30_000L, RetryPolicy.delayMillis(1))
        assertEquals(60_000L, RetryPolicy.delayMillis(2))
        assertEquals(120_000L, RetryPolicy.delayMillis(3))
        assertEquals(30_000L * 512, RetryPolicy.delayMillis(10))
        assertEquals(6 * 60 * 60 * 1000L, RetryPolicy.delayMillis(11))
        assertEquals(6 * 60 * 60 * 1000L, RetryPolicy.delayMillis(1000))
        val delays = (1..20).map(RetryPolicy::delayMillis)
        assertEquals(delays.sorted(), delays)
    }

    @Test
    fun statusDecidesWhatToDo() {
        assertEquals(Outcome.DONE, RetryPolicy.classify(200))
        assertEquals(Outcome.STOP, RetryPolicy.classify(401))
        for (status in listOf(413, 415, 422)) assertEquals(Outcome.DROP, RetryPolicy.classify(status))
        for (status in listOf(null, 429, 500, 502, 503, 403, 404, 409)) assertEquals("$status", Outcome.RETRY, RetryPolicy.classify(status))
    }

    @Test
    fun warnsAfterTwelveFailuresWhichIsAboutFourteenHours() {
        assertFalse(RetryPolicy.shouldWarn(11))
        assertTrue(RetryPolicy.shouldWarn(12))
        // 12번째 실패까지 기다린 시간: 30초·60초·…·6시간(상한) 11번 = 52290초 ≈ 14.5시간(리뷰 AND-4의 계산과 같다).
        assertEquals(52_290_000L, (1..11).sumOf { RetryPolicy.delayMillis(it) })
    }
}

class UploadQueueTest {
    private fun shot(id: Long, added: Long = 1000) = ScreenshotCandidate(id, "Screenshot_20261128_021500_M-STOCK.jpg", "DCIM/Screenshots/", added)

    @Test fun capturedMetadataSurvivesSerializationAndOldQueuesUseTheirStoredAddedTime() {
        val taken = java.time.Instant.parse("2026-11-27T17:15:07Z").toEpochMilli()
        val queue = UploadQueue().apply { add(shot(1).copy(dateTakenMillis = taken)) }
        val restored = UploadQueue.deserialize(queue.serialize()).all().single()
        assertEquals(taken, requireNotNull(restored.dateTakenMillis))
        assertEquals(1000L, restored.dateAddedMillis)

        val old = """{"items":[{"media_id":2,"name":"Screenshot_20261128_021500_M-STOCK.jpg","path":"DCIM/Screenshots/","added":1000}],"seen":[]}"""
        val legacy = UploadQueue.deserialize(old).all().single()
        assertNull(legacy.dateTakenMillis)
        assertEquals(1000L, legacy.dateAddedMillis)
        val candidate = ScreenshotCandidate(legacy.mediaId, legacy.displayName, legacy.relativePath, legacy.dateAddedMillis, legacy.dateTakenMillis)
        assertEquals("1970-01-01T09:00:01+09:00", UploadPolicy.origin(candidate, java.time.ZoneId.of("Asia/Seoul"))["captured_at"])
    }

    @Test
    fun samePhotoIsQueuedOnce() {
        val queue = UploadQueue()
        assertTrue(queue.add(shot(1)))
        assertFalse(queue.add(shot(1)))
        assertEquals(1, queue.size)
    }

    @Test
    fun failedUploadWaitsLongerEachTime() {
        val queue = UploadQueue()
        queue.add(shot(1))
        queue.record(1, Outcome.RETRY, nowMillis = 10_000)
        assertEquals(40_000L, queue.nextWakeMillis())
        assertTrue(queue.due(39_999).isEmpty())
        assertEquals(1, queue.due(40_000).size)
        queue.record(1, Outcome.RETRY, nowMillis = 40_000)
        assertEquals(100_000L, queue.nextWakeMillis())
        assertEquals(2, queue.all().single().attempts)
    }

    @Test
    fun unauthorizedLeavesTheQueueAsItIs() {
        val queue = UploadQueue()
        queue.add(shot(1))
        queue.add(shot(2))
        queue.record(1, Outcome.STOP, nowMillis = 5_000)
        assertEquals(2, queue.due(5_000).size)
        assertEquals(0, queue.all().first().attempts)
    }

    @Test
    fun uploadedPhotoWaitsForRecognitionThenIsRemembered() {
        val queue = UploadQueue()
        queue.add(shot(1))
        queue.record(1, Outcome.DONE, nowMillis = 1_000, assetId = "a1")
        assertTrue(queue.due(1_000).isEmpty())
        assertEquals("a1", queue.awaitingAnalysis().single().assetId)
        queue.finish(1)
        assertEquals(0, queue.size)
        assertFalse("처리한 사진은 다시 넣지 않는다", queue.add(shot(1)))
    }

    @Test
    fun duplicateAndDroppedPhotosAreDoneAtOnce() {
        val queue = UploadQueue()
        queue.add(shot(1))
        queue.add(shot(2))
        queue.record(1, Outcome.DONE, nowMillis = 0, assetId = null)
        queue.record(2, Outcome.DROP, nowMillis = 0)
        assertEquals(0, queue.size)
        assertTrue(queue.hasSeen(1) && queue.hasSeen(2))
    }

    @Test
    fun neverDropsAPhotoForNetworkTroubleAndWarnsOnce() {
        // AND-4: 예전에는 12번 실패하면 말없이 버리고 "본 것"으로 기억해 되살릴 길이 없었다.
        val queue = UploadQueue()
        queue.add(shot(1))
        repeat(11) { queue.record(1, Outcome.RETRY, nowMillis = 0) }
        assertTrue(queue.needsWarning().isEmpty())
        queue.record(1, Outcome.RETRY, nowMillis = 0)
        assertEquals(1, queue.needsWarning().size)
        repeat(30) { queue.record(1, Outcome.RETRY, nowMillis = 0) }
        assertEquals("버리지 않는다", 1, queue.size)
        assertEquals("상한 간격으로 계속 시도한다", RetryPolicy.MAX_DELAY_MILLIS, queue.nextWakeMillis())
        assertFalse("본 것으로 기억하지 않는다", queue.all().single().state != QueueItem.State.WAITING)
        assertEquals(1, queue.stalledCount())
        queue.markWarned(queue.needsWarning())
        assertTrue("한 번 알린 사진은 다시 알리지 않는다", queue.needsWarning().isEmpty())
        val loaded = UploadQueue.deserialize(queue.serialize())
        assertTrue(loaded.all().single().warned)
        assertTrue(loaded.needsWarning().isEmpty())
    }

    @Test
    fun wakeMakesWaitingPhotosDueExceptTheGivenOnes() {
        val queue = UploadQueue()
        (1L..3L).forEach { queue.add(shot(it)) }
        (1L..3L).forEach { queue.record(it, Outcome.RETRY, nowMillis = 1_000) }
        assertTrue(queue.due(2_000).isEmpty())
        queue.wake(2_000, except = setOf(2L))
        assertEquals(listOf(1L, 3L), queue.due(2_000).map { it.mediaId })
        assertEquals("실패 횟수는 그대로라 또 실패하면 간격이 이어서 늘어난다", listOf(1, 1, 1), queue.all().map { it.attempts })
    }

    @Test
    fun recognitionWaitExpires() {
        val queue = UploadQueue()
        queue.add(shot(1))
        queue.record(1, Outcome.DONE, nowMillis = 0, assetId = "a1")
        assertTrue(queue.expireAnalysis(UploadQueue.ANALYSIS_WAIT_MILLIS - 1).isEmpty())
        assertEquals(1, queue.expireAnalysis(UploadQueue.ANALYSIS_WAIT_MILLIS).size)
        assertEquals(0, queue.size)
    }

    @Test
    fun survivesSavingAndLoading() {
        val queue = UploadQueue()
        queue.add(ScreenshotCandidate(7, "Screenshot_20261128_021500_키움 영웅문_S.jpg", "DCIM/Screenshots/", 123))
        queue.add(shot(8))
        queue.record(7, Outcome.RETRY, nowMillis = 50)
        queue.record(8, Outcome.DONE, nowMillis = 60, assetId = "asset-8")
        queue.add(shot(9))
        queue.finish(9)
        val loaded = UploadQueue.deserialize(queue.serialize())
        assertEquals(queue.all(), loaded.all())
        assertTrue(loaded.hasSeen(9))
    }

    @Test
    fun brokenSavedQueueStartsEmpty() {
        assertEquals(0, UploadQueue.deserialize("{broken").size)
        assertEquals(0, UploadQueue.deserialize("").size)
        assertEquals(0, UploadQueue.deserialize(null).size)
        assertEquals(0, UploadQueue.deserialize("[1,2]").size)
    }

    @Test
    fun rememberedPhotosAreCapped() {
        val queue = UploadQueue()
        for (id in 1L..(UploadQueue.SEEN_LIMIT + 10)) {
            queue.add(shot(id))
            queue.finish(id)
        }
        assertFalse(queue.hasSeen(1))
        assertTrue(queue.hasSeen(UploadQueue.SEEN_LIMIT + 10L))
    }
}
