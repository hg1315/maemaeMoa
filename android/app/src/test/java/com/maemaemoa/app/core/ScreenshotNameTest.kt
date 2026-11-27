package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime

class ScreenshotNameTest {
    private val at = LocalDateTime.of(2026, 11, 28, 2, 15, 0)

    @Test
    fun galaxyNameGivesAppAndTime() {
        assertEquals(ScreenshotInfo("M-STOCK", at), ScreenshotName.parse("Screenshot_20261128_021500_M-STOCK.jpg"))
    }

    @Test
    fun appNameMayHoldSpacesHangulAndUnderscores() {
        assertEquals("키움 영웅문_S", ScreenshotName.parse("Screenshot_20261128_021500_키움 영웅문_S.jpg").app)
        assertEquals("한국투자_eFriend Smart", ScreenshotName.parse("Screenshot_20261128_021500_한국투자_eFriend Smart.png").app)
        assertEquals("미래에셋증권 m.Stock", ScreenshotName.parse("Screenshot_20261128_021500_미래에셋증권 m.Stock.jpg").app)
        assertEquals(at, ScreenshotName.parse("Screenshot_20261128_021500_키움 영웅문_S.jpg").capturedAt)
    }

    @Test
    fun galaxyNameWithoutApp() {
        assertEquals(ScreenshotInfo(null, at), ScreenshotName.parse("Screenshot_20261128-021500.png"))
        assertEquals(ScreenshotInfo(null, at), ScreenshotName.parse("Screenshot_20261128_021500.jpg"))
        assertNull(ScreenshotName.parse("Screenshot_20261128_021500_ .jpg").app)
    }

    @Test
    fun otherMakersHaveNoAppName() {
        assertEquals(ScreenshotInfo(null, at), ScreenshotName.parse("Screenshot_2026-11-28-02-15-00.png"))
        // 날짜 뒤의 꼬리(밀리초·패키지 이름)는 앱 이름으로 보지 않는다.
        assertEquals(ScreenshotInfo(null, at), ScreenshotName.parse("Screenshot_2026-11-28-02-15-00-123_com.example.stock.jpg"))
    }

    @Test
    fun caseOfPrefixAndExtensionDoesNotMatter() {
        assertEquals("M-STOCK", ScreenshotName.parse("screenshot_20261128_021500_M-STOCK.JPG").app)
        assertTrue(ScreenshotName.isImage("a.JPEG"))
        assertTrue(ScreenshotName.isImage("a.webp"))
        assertFalse(ScreenshotName.isImage("a.mp4"))
        assertFalse(ScreenshotName.isImage("a"))
    }

    @Test
    fun impossibleTimeKeepsAppButDropsTime() {
        val info = ScreenshotName.parse("Screenshot_20261332_021500_M-STOCK.jpg")
        assertEquals("M-STOCK", info.app)
        assertNull(info.capturedAt)
    }

    @Test
    fun otherFileNamesGiveNothing() {
        assertEquals(ScreenshotInfo(null, null), ScreenshotName.parse("IMG_20261128_021500.jpg"))
        assertEquals(ScreenshotInfo(null, null), ScreenshotName.parse("KakaoTalk_20261128_021500123.jpg"))
        assertEquals(ScreenshotInfo(null, null), ScreenshotName.parse("Screenshot.jpg"))
    }
}
