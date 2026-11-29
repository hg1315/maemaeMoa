package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

class UploadPolicyTest {
    private val paired = 1_800_000_000_000L
    private val after = paired + 60_000
    private val settings = UploadSettings(enabled = true, selectedApps = mapOf("M-STOCK" to 0L), pairedAtMillis = paired)

    private fun shot(name: String, path: String = "DCIM/Screenshots/", added: Long = after, id: Long = 1) =
        ScreenshotCandidate(id, name, path, added)

    @Test
    fun nothingIsUploadedBeforeTheUserPicksAnApp() {
        val fresh = UploadSettings(enabled = true, selectedApps = emptyMap(), pairedAtMillis = paired)
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg"), fresh))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500.jpg"), fresh))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg"), fresh, includeOlder = true))
    }

    @Test
    fun onlyPickedAppsPass() {
        assertTrue(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg"), settings))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_카카오톡.jpg"), settings))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500.jpg"), settings))
        // 앱 이름은 정확히 같아야 한다(접두어·대소문자 차이는 다른 앱).
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK Pro.jpg"), settings))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_m-stock.jpg"), settings))
    }

    @Test
    fun filesWithoutAppNameArePickedAsOneGroup() {
        val noName = settings.copy(selectedApps = mapOf(UploadPolicy.NO_APP to 0L))
        assertTrue(UploadPolicy.shouldUpload(shot("Screenshot_2026-11-28-02-15-00.png"), noName))
        assertTrue(UploadPolicy.shouldUpload(shot("Screenshot_20261128-021500.png"), noName))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg"), noName))
    }

    @Test
    fun filesSavedBeforePairingAreLeftUnlessAsked() {
        val old = shot("Screenshot_20261128_021500_M-STOCK.jpg", added = paired - 1)
        assertFalse(UploadPolicy.shouldUpload(old, settings))
        assertTrue(UploadPolicy.shouldUpload(old, settings, includeOlder = true))
        assertTrue(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg", added = paired), settings))
    }

    @Test
    fun screenshotsTakenBeforePickingTheAppAreLeft() {
        // AND-1: 판정이 연결 시각만 보던 때는, 앱을 고르기 전에 찍은 스샷도 스캔이 늦게 돌면 올라갔다.
        val pickedAt = paired + 3_600_000
        val picked = settings.copy(selectedApps = mapOf("M-STOCK" to pickedAt))
        val name = "Screenshot_20261128_021500_M-STOCK.jpg"
        assertFalse(UploadPolicy.shouldUpload(shot(name, added = pickedAt - 1_000), picked))
        assertTrue(UploadPolicy.shouldUpload(shot(name, added = pickedAt), picked))
        assertTrue("같은 초에 찍은 것은 올린다(DATE_ADDED는 초 단위)", UploadPolicy.shouldUpload(shot(name, added = pickedAt - pickedAt % 1000), picked))
        assertTrue("지난 스샷 올리기는 시각을 보지 않는다", UploadPolicy.shouldUpload(shot(name, added = pickedAt - 1_000), picked, includeOlder = true))
    }

    @Test
    fun screenshotsTakenWhileAutoUploadWasOffAreLeft() {
        val onAgain = paired + 7_200_000
        val turnedOn = settings.copy(enabledSinceMillis = onAgain)
        val name = "Screenshot_20261128_021500_M-STOCK.jpg"
        assertFalse(UploadPolicy.shouldUpload(shot(name, added = onAgain - 60_000), turnedOn))
        assertTrue(UploadPolicy.shouldUpload(shot(name, added = onAgain + 60_000), turnedOn))
    }

    @Test
    fun eachAppStartsWhenItWasPicked() {
        val both = settings.copy(selectedApps = mapOf("M-STOCK" to paired, "키움 영웅문_S" to paired + 3_600_000))
        val halfHourIn = paired + 1_800_000
        assertTrue(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg", added = halfHourIn), both))
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_키움 영웅문_S.jpg", added = halfHourIn), both))
        assertEquals(paired + 3_600_000, UploadPolicy.startOf(both, paired + 3_600_000))
    }

    @Test
    fun turnedOffUploadsNothing() {
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.jpg"), settings.copy(enabled = false)))
    }

    @Test
    fun picturesOutsideScreenshotFoldersNeverPass() {
        val name = "Screenshot_20261128_021500_M-STOCK.jpg"
        val everything = settings.copy(selectedApps = mapOf("M-STOCK" to 0L, UploadPolicy.NO_APP to 0L))
        for (path in listOf("DCIM/Camera/", "Download/", "Pictures/", "Download/Screenshots/", "Pictures/KakaoTalk/", "DCIM/", "", "Screenshots/")) {
            assertFalse(path, UploadPolicy.shouldUpload(shot(name, path), everything))
            assertFalse(path, UploadPolicy.shouldUpload(shot(name, path), everything, includeOlder = true))
        }
        assertFalse(UploadPolicy.shouldUpload(shot("IMG_20261128_021500.jpg", "DCIM/Camera/"), everything))
    }

    @Test
    fun screenshotFoldersOfCommonMakersPass() {
        val name = "Screenshot_20261128_021500_M-STOCK.jpg"
        for (path in listOf("DCIM/Screenshots/", "Pictures/Screenshots/", "DCIM/Screenshots", "dcim/screenshots/", "Pictures/Screenshots/2026/")) {
            assertTrue(path, UploadPolicy.shouldUpload(shot(name, path), settings))
        }
    }

    @Test
    fun nonImagesInScreenshotFolderDoNotPass() {
        assertFalse(UploadPolicy.shouldUpload(shot("Screenshot_20261128_021500_M-STOCK.mp4"), settings))
    }

    @Test
    fun originUsesDateTakenInsteadOfTheDifferentFilenameDate() {
        val seoul = ZoneId.of("Asia/Seoul")
        val taken = LocalDateTime.of(2026, 11, 27, 9, 30, 5).atZone(seoul).toInstant().toEpochMilli()
        val candidate = shot("Screenshot_20261128_021500_M-STOCK.jpg").copy(dateTakenMillis = taken)
        val origin = UploadPolicy.origin(candidate, seoul)
        assertEquals(mapOf("app" to "M-STOCK", "captured_at" to "2026-11-27T09:30:05+09:00", "path" to "DCIM/Screenshots"), origin)
        assertEquals(origin["captured_at"], UploadPolicy.origin(candidate.copy(displayName = "Screenshot_20200101_000000_M-STOCK.jpg"), seoul)["captured_at"])
    }

    @Test fun missingOrInvalidDateTakenFallsBackToDateAddedDespiteFilenameDate() {
        val zone = ZoneId.of("Asia/Seoul")
        val added = LocalDateTime.of(2026, 11, 27, 9, 30, 5).atZone(zone).toInstant().toEpochMilli()
        for (taken in listOf(null, 0L, -1L, Long.MAX_VALUE)) {
            val candidate = shot("Screenshot_20261128_021500_M-STOCK.jpg", added = added).copy(dateTakenMillis = taken)
            assertEquals("2026-11-27T09:30:05+09:00", UploadPolicy.origin(candidate, zone)["captured_at"])
        }
    }

    @Test fun unknownMetadataDoesNotInventDateFromFilenameOrCurrentTime() {
        val candidate = shot("Screenshot_20261128_021500_M-STOCK.jpg", added = 0)
        assertFalse(UploadPolicy.origin(candidate, ZoneId.of("Asia/Seoul")).containsKey("captured_at"))
        assertTrue(UploadPolicy.shouldUpload(candidate.copy(dateAddedMillis = paired + 1000), settings))
    }

    @Test fun futureTakenDateFallsBackToAddedUsingTheSeoulDayEvenWhenOutputIsUtc() {
        val today = java.time.LocalDate.of(2026, 11, 28)
        val added = java.time.Instant.parse("2026-11-27T18:00:00Z").toEpochMilli()
        // UTC는 28일이지만 한국에서는 29일이다.
        val tomorrow = java.time.Instant.parse("2026-11-28T15:00:00Z").toEpochMilli()
        val candidate = shot("Screenshot_20261128_021500_M-STOCK.jpg", added = added).copy(dateTakenMillis = tomorrow)
        assertEquals("2026-11-27T18:00:00Z", UploadPolicy.origin(candidate, ZoneId.of("UTC"), today)["captured_at"])
    }

    @Test fun slightlyLaterTimeOnTheSameDayRemainsValid() {
        val today = java.time.LocalDate.of(2026, 11, 28)
        val added = java.time.Instant.parse("2026-11-28T01:00:00Z").toEpochMilli()
        val candidate = shot("Screenshot_20200101_000000_M-STOCK.jpg", added = added).copy(dateTakenMillis = added + 5_000)
        assertEquals("2026-11-28T10:00:05+09:00", UploadPolicy.origin(candidate, ZoneId.of("Asia/Seoul"), today)["captured_at"])
    }

    @Test fun twoFutureMetadataDatesDoNotInventAnUploadDate() {
        val today = java.time.LocalDate.of(2026, 11, 28)
        val tomorrow = java.time.Instant.parse("2026-11-28T15:00:00Z").toEpochMilli()
        val candidate = shot("Screenshot_20261128_021500_M-STOCK.jpg", added = tomorrow).copy(dateTakenMillis = tomorrow + 1000)
        assertFalse(UploadPolicy.origin(candidate, ZoneId.of("Asia/Seoul"), today).containsKey("captured_at"))
    }

    @Test
    fun originWithoutAppUsesSavedTime() {
        val seoul = ZoneId.of("Asia/Seoul")
        val saved = LocalDateTime.of(2026, 11, 28, 9, 30, 5).atZone(seoul).toInstant().toEpochMilli() + 789
        val origin = UploadPolicy.origin(shot("Screenshot.png", added = saved), seoul)
        assertEquals(mapOf("captured_at" to "2026-11-28T09:30:05+09:00", "path" to "DCIM/Screenshots"), origin)
    }

    @Test
    fun originValuesStayWithinTheServerLimit() {
        val longApp = "가".repeat(300)
        val origin = UploadPolicy.origin(shot("Screenshot_20261128_021500_$longApp.jpg", path = "DCIM/Screenshots/" + "a".repeat(300) + "/"), ZoneId.of("UTC"))
        assertTrue(origin.values.all { it.length <= 200 })
    }

    @Test
    fun legacyAbsolutePathsBecomeRelative() {
        assertEquals("DCIM/Screenshots/", MediaPaths.relativeFromAbsolute("/storage/emulated/0/DCIM/Screenshots/a.jpg", "/storage/emulated/0"))
        assertEquals("Pictures/Screenshots/", MediaPaths.relativeFromAbsolute("/storage/emulated/0/Pictures/Screenshots/a.jpg", "/storage/emulated/0/"))
        // SD 카드처럼 다른 저장소의 경로는 맨 앞 /storage/... 를 남겨 스크린샷 폴더로 보지 않는다.
        val sd = MediaPaths.relativeFromAbsolute("/storage/1234-ABCD/DCIM/Screenshots/a.jpg", "/storage/emulated/0")
        assertFalse(UploadPolicy.isScreenshotFolder(sd))
    }
}
