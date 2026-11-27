package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoticesTest {
    @Test
    fun finishedRecognitionGivesCountOnly() {
        assertEquals("거래 3건을 읽었습니다", Notices.forAnalysis("done", 3))
        assertEquals("거래를 찾지 못했습니다", Notices.forAnalysis("done", 0))
        assertTrue(Notices.forAnalysis("failed", 0)!!.isNotBlank())
        assertTrue(Notices.forAnalysis("skipped", 0)!!.isNotBlank())
    }

    @Test
    fun unfinishedRecognitionGivesNothing() {
        assertNull(Notices.forAnalysis("pending", 0))
        assertNull(Notices.forAnalysis("running", 0))
        assertNull(Notices.forAnalysis(null, 0))
    }

    @Test
    fun noticesHoldNoAmounts() {
        val all = listOf("done" to 12, "done" to 0, "failed" to 0, "skipped" to 0).mapNotNull { (s, n) -> Notices.forAnalysis(s, n) } + Notices.DISCONNECTED
        for (text in all) {
            assertFalse(text, text.contains("원"))
            assertFalse(text, Regex("""\d{3,}""").containsMatchIn(text))
        }
    }
}

class LinksTest {
    private val origin = "https://nas.tail1234.ts.net"

    @Test
    fun sameOriginComparesSchemeHostAndPort() {
        assertTrue(Links.sameOrigin(origin, "https://nas.tail1234.ts.net/#/captures"))
        assertTrue(Links.sameOrigin(origin, "https://NAS.tail1234.ts.net:443/api/assets/1/original?download=1"))
        assertFalse(Links.sameOrigin(origin, "http://nas.tail1234.ts.net/"))
        assertFalse(Links.sameOrigin(origin, "https://nas.tail1234.ts.net:8443/"))
        assertFalse(Links.sameOrigin(origin, "https://evil.example/"))
        assertFalse(Links.sameOrigin(origin, "https://nas.tail1234.ts.net.evil.example/"))
        assertFalse(Links.sameOrigin(origin, "javascript:alert(1)"))
        assertFalse(Links.sameOrigin(origin, "file:///android_asset/index.html"))
        assertTrue(Links.sameOrigin("http://192.168.0.10:8765", "http://192.168.0.10:8765/static/app.js"))
        assertFalse(Links.sameOrigin("http://192.168.0.10:8765", "http://192.168.0.10/"))
    }

    @Test
    fun onlyWebLinksLeaveForTheBrowser() {
        assertTrue(Links.openExternally("https://example.com/help"))
        assertTrue(Links.openExternally("http://example.com/"))
        assertFalse(Links.openExternally("intent://scan/#Intent;scheme=zxing;end"))
        assertFalse(Links.openExternally("file:///sdcard/a.jpg"))
        assertFalse(Links.openExternally("content://media/external/images/media/1"))
        assertFalse(Links.openExternally("javascript:alert(1)"))
    }

    @Test
    fun onlyAssetHashesComeFromNotifications() {
        assertEquals("#/asset/3f2a-9c", Links.assetHash("3f2a-9c"))
        assertTrue(Links.isSafeHash("#/asset/3f2a9c1e-0000-4000-8000-123456789abc"))
        assertFalse(Links.isSafeHash("#/settings"))
        assertFalse(Links.isSafeHash("#/asset/../../x"))
        assertFalse(Links.isSafeHash("#/asset/a?x=1"))
        assertFalse(Links.isSafeHash("javascript:alert(1)"))
        assertFalse(Links.isSafeHash(null))
    }
}

class AppChoicesTest {
    private fun shot(name: String, path: String = "DCIM/Screenshots/") = ScreenshotCandidate(name.hashCode().toLong(), name, path, 0)

    @Test
    fun appsAreListedByHowOftenTheyAppear() {
        val recent = listOf(
            shot("Screenshot_20261128_021500_M-STOCK.jpg"), shot("Screenshot_20261128_021501_M-STOCK.jpg"),
            shot("Screenshot_20261128_021502_카카오톡.jpg"), shot("Screenshot_2026-11-28-02-15-03.png"),
            shot("Screenshot_20261128_021504_M-STOCK.jpg", path = "Download/"),
        )
        val choices = AppChoices.from(recent, selected = setOf("M-STOCK"))
        assertEquals(listOf("M-STOCK", "카카오톡", UploadPolicy.NO_APP), choices.map { it.key })
        assertEquals(listOf(2, 1, 1), choices.map { it.count })
        assertEquals(listOf(true, false, false), choices.map { it.selected })
    }

    @Test
    fun pickedAppsStayVisibleEvenWhenNotSeenLately() {
        val choices = AppChoices.from(emptyList(), selected = setOf("키움 영웅문_S"))
        assertEquals(listOf(AppChoice("키움 영웅문_S", 0, true)), choices)
    }
}

class StatusLineTest {
    @Test
    fun explainsWhatIsMissingFirst() {
        assertEquals("자동 올리기 꺼짐", StatusLine.of(false, 1, PhotoAccess.FULL, 0))
        assertEquals("사진 권한 필요", StatusLine.of(true, 1, PhotoAccess.NONE, 0))
        assertEquals("사진 권한: 선택한 사진만", StatusLine.of(true, 1, PhotoAccess.PARTIAL, 0))
        assertEquals("올릴 앱을 고르세요", StatusLine.of(true, 0, PhotoAccess.FULL, 0))
        assertEquals("2장 올리는 중", StatusLine.of(true, 1, PhotoAccess.FULL, 2))
        assertEquals("자동 올리기 켜짐", StatusLine.of(true, 1, PhotoAccess.FULL, 0))
    }
}

class PhotoAccessTest {
    @Test
    fun partialAccessIsOnlyOnFourteenAndUp() {
        assertEquals(PhotoAccess.FULL, PhotoAccessRule.of(34, imagesGranted = true, userSelectedGranted = true))
        assertEquals(PhotoAccess.PARTIAL, PhotoAccessRule.of(34, imagesGranted = false, userSelectedGranted = true))
        assertEquals(PhotoAccess.NONE, PhotoAccessRule.of(34, imagesGranted = false, userSelectedGranted = false))
        assertEquals(PhotoAccess.NONE, PhotoAccessRule.of(33, imagesGranted = false, userSelectedGranted = true))
        assertEquals(PhotoAccess.FULL, PhotoAccessRule.of(26, imagesGranted = true, userSelectedGranted = false))
    }
}

class MiniJsonTest {
    @Test
    fun readsWhatTheServerSends() {
        val json = MiniJson.parseObject("""{"items":[{"id":"a","n":-3,"x":1.5e2,"ok":true,"none":null}],"detail":"한글 \"따옴표\"\n"}""")
        val item = json.list("items").single() as Map<*, *>
        assertEquals("a", item["id"])
        assertEquals(-3L, item["n"])
        assertEquals(150.0, item["x"])
        assertEquals(true, item["ok"])
        assertTrue(item.containsKey("none") && item["none"] == null)
        assertEquals("한글 \"따옴표\"\n", json.string("detail"))
    }

    @Test
    fun writesAndReadsBack() {
        val value = mapOf("name" to "키움 영웅문_S", "path" to "a\\b\"c\u0001", "list" to listOf(1L, "x", null, false))
        assertEquals(value, MiniJson.parse(MiniJson.write(value)))
    }

    @Test
    fun rejectsBrokenInput() {
        for (text in listOf("", "{", "{\"a\":}", "[1,]", "{\"a\":1}x", "tru", "\"abc", "{1:2}")) {
            try {
                MiniJson.parse(text)
                throw AssertionError("받아들이면 안 된다: $text")
            } catch (_: MiniJson.ParseError) {
            }
        }
    }
}
