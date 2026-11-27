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
    fun givesUpAfterTwelveTries() {
        assertFalse(RetryPolicy.gaveUp(11))
        assertTrue(RetryPolicy.gaveUp(12))
    }
}

class UploadQueueTest {
    private fun shot(id: Long, added: Long = 1000) = ScreenshotCandidate(id, "Screenshot_20261128_021500_M-STOCK.jpg", "DCIM/Screenshots/", added)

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
    fun givesUpAfterTooManyFailures() {
        val queue = UploadQueue()
        queue.add(shot(1))
        repeat(RetryPolicy.MAX_ATTEMPTS) { queue.record(1, Outcome.RETRY, nowMillis = 0) }
        assertEquals(0, queue.size)
        assertNull(queue.nextWakeMillis())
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
