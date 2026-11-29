package com.maemaemoa.app

import android.Manifest
import com.maemaemoa.app.core.UploadPolicy
import com.maemaemoa.app.core.UploadQueue
import org.junit.Assert.*
import org.junit.Test
import java.time.ZoneId

class MediaDateMetadataTest : RoboTestBase() {
    @Test fun scannerKeepsTakenMillisAndAddedSecondsSeparateThroughTheQueue() {
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val store = mediaStore()
        val taken = java.time.Instant.parse("2026-11-27T17:15:07Z").toEpochMilli()
        store.add(1, "Screenshot_20200101_000000_M-STOCK.jpg", "DCIM/Screenshots/", PAIRED_AT / SECOND + 10,
            png(1), folder.root, takenMillis = taken)
        val candidate = MediaScanner.recentScreenshots(app, 10).single()
        assertEquals(taken, requireNotNull(candidate.dateTakenMillis))
        assertEquals(PAIRED_AT + 10_000, candidate.dateAddedMillis)
        val queue = UploadQueue().apply { add(candidate) }
        assertEquals(taken, requireNotNull(UploadQueue.deserialize(queue.serialize()).all().single().dateTakenMillis))
        assertEquals("2026-11-28T02:15:07+09:00", UploadPolicy.origin(candidate, ZoneId.of("Asia/Seoul"))["captured_at"])
    }

    @Test fun missingTakenColumnValueDoesNotDropTheCandidate() {
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val store = mediaStore()
        store.add(1, "Screenshot_20200101_000000_M-STOCK.jpg", "Pictures/Screenshots/", PAIRED_AT / SECOND,
            png(1), folder.root)
        val candidate = MediaScanner.recentScreenshots(app, 10).single()
        assertNull(candidate.dateTakenMillis)
        assertEquals(PAIRED_AT, candidate.dateAddedMillis)
    }
}
