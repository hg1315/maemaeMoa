package com.maemaemoa.app

import android.Manifest
import com.maemaemoa.app.core.ClassifyRules
import com.maemaemoa.app.core.ClassifyState
import com.maemaemoa.app.core.ManualUpload
import com.maemaemoa.app.core.Classified
import com.maemaemoa.app.core.Record
import com.maemaemoa.app.core.ScreenshotCandidate
import com.maemaemoa.app.core.UploadKind
import com.maemaemoa.app.core.UploadQueue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 캡처 분류하기(F20)의 안드로이드 쪽: 가짜 MediaStore로 셈, 폰 안 상태 저장, 화면이 남긴 올리기 목록. 실제 폰 사진은 쓰지 않는다. */
class ClassifyScreenTest : RoboTestBase() {
    @Test
    fun countsUnsortedScreenshotsFromTheScreenshotFoldersOnly() {
        val store = mediaStore()
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val dir = folder.newFolder()
        store.add(1, "Screenshot_20261128_021501_M-STOCK.png", "DCIM/Screenshots/", 100, png(1), dir)
        store.add(2, "Screenshot_20261128_021502_M-STOCK.png", "Pictures/Screenshots/", 101, png(2), dir)
        store.add(3, "Screenshot_20261128_021503_M-STOCK.png", "Download/Screenshots/", 102, png(3), dir)
        store.add(4, "screen.mp4", "DCIM/Screenshots/", 103, png(4), dir)
        store.add(5, "Screenshot_20261128_021505_M-STOCK.png", "DCIM/Screenshots/", 104, png(5), dir, modifiedSeconds = 900)
        val all = MediaScanner.allScreenshots(app)
        assertEquals(5, all.size)
        assertEquals(64L, all.first { it.mediaId == 1L }.size)
        assertEquals(900L, all.first { it.mediaId == 5L }.modifiedSeconds)
        val state = ClassifyState(records = mapOf(5L to Record(64, 900, Classified.FILED)))
        val queue = UploadQueue().apply {
            add(ScreenshotCandidate(2, "Screenshot_20261128_021502_M-STOCK.png", "Pictures/Screenshots/", 101_000))
            finish(2)
        }
        // 1만 남는다: 2 이미 올림, 3 스크린샷 폴더 밖, 4 이미지 아님, 5 이미 분류.
        assertEquals(listOf(1L), ClassifyRules.unsorted(all, state, queue::hasSeen).map { it.mediaId })
        store.denyQueries = true
        assertTrue("권한이 없으면 빈 목록", MediaScanner.allScreenshots(app).isEmpty())
    }

    @Test
    fun classifyStateStaysOnThePhone() {
        val store = ClassifyStore(app)
        store.update { it.copy(folders = listOf("배당"), moveOriginals = false) }
        val loaded = ClassifyStore(app).load()
        assertEquals(listOf("배당"), loaded.folders)
        assertEquals(false, loaded.moveOriginals)
    }

    @Test
    fun pendingManualUploadsAreTakenOnce() {
        val settings = AppSettings(app)
        settings.addPendingManual(listOf(ManualUpload(1, "a.png", "DCIM/Screenshots/", 5, null, UploadKind.TRADE, null)))
        settings.addPendingManual(listOf(ManualUpload(-2, "b.png", "", 6, 7, UploadKind.OTHER, "local:x-b.png")))
        val taken = AppSettings(app).takePendingManual()
        assertEquals(listOf(1L, -2L), taken.map { it.mediaId })
        assertEquals(listOf(UploadKind.TRADE, UploadKind.OTHER), taken.map { it.kind })
        assertEquals("local:x-b.png", taken[1].source)
        assertTrue(settings.takePendingManual().isEmpty())
    }
}
