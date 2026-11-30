package com.maemaemoa.app.core

import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.time.LocalDateTime
import java.time.ZoneId
import javax.net.ssl.SSLHandshakeException

class FailuresTest {
    @Test
    fun failuresBecomeShortCategories() {
        assertEquals("HTTP 503", Failures.short(ApiException(503, "잠시 뒤")))
        assertEquals("연결 안 됨", Failures.short(ConnectException("refused")))
        assertEquals("연결 안 됨", Failures.short(UnknownHostException("nas")))
        assertEquals("시간 초과", Failures.short(SocketTimeoutException()))
        assertEquals("인증서 문제", Failures.short(SSLHandshakeException("x")))
        assertEquals("매매모아 응답 아님", Failures.short(MiniJson.ParseError("x")))
        assertEquals(Failure.HTTP, Failures.kind(ApiException(401, "x")))
    }
}

class PairErrorsTest {
    private fun category(error: Throwable) = PairErrors.describe(error).category

    @Test
    fun eachKindOfFailureHasItsOwnPlainCategory() {
        assertEquals(PairErrors.UNREACHABLE, category(ConnectException("refused")))
        assertEquals(PairErrors.UNREACHABLE, category(UnknownHostException("nas.local")))
        assertEquals(PairErrors.TIMEOUT, category(SocketTimeoutException()))
        assertEquals(PairErrors.TLS, category(SSLHandshakeException("self signed")))
        assertEquals(PairErrors.NOT_MOA, category(MiniJson.ParseError("html")))
        assertEquals("HTML 404 같은 남의 서버 응답", PairErrors.NOT_MOA, category(ApiException(404, "일반 문장", fromServer = false)))
        assertEquals(PairErrors.NOT_MOA, category(ApiException(302, "일반 문장")))
        assertEquals(PairErrors.WRONG_LOGIN, category(ApiException(401, "아이디 또는 비밀번호가 올바르지 않습니다.", fromServer = true)))
        assertEquals(PairErrors.RATE_LIMITED, category(ApiException(429, "10분 뒤에 다시 해 주세요.", fromServer = true)))
        assertEquals(PairErrors.TOO_MANY_DEVICES, category(ApiException(409, "기기는 10대까지", fromServer = true)))
        assertEquals(PairErrors.OLD_SERVER, category(ApiException(404, "요청한 항목을 찾을 수 없습니다.", fromServer = true)))
        assertEquals(PairErrors.REFUSED, category(ApiException(400, "허용하지 않은 주소(Host)로 들어온 요청입니다.", fromServer = true)))
        assertEquals(PairErrors.SERVER_ERROR, category(ApiException(500, "x", fromServer = true)))
    }

    @Test
    fun serverSentenceIsKeptWhereItHelps() {
        val limited = PairErrors.describe(ApiException(429, "10분 뒤에 다시 해 주세요.", fromServer = true))
        assertTrue(limited.advice.contains("10분 뒤에 다시 해 주세요."))
        val host = PairErrors.describe(ApiException(400, "허용하지 않은 주소(Host)로 들어온 요청입니다.", fromServer = true))
        assertTrue(host.advice.contains("허용하지 않은 주소(Host)"))
        assertEquals("화면에는 분류 다음 줄에 할 일", "${PairErrors.WRONG_LOGIN}\n", PairErrors.describe(ApiException(401, "x", fromServer = true)).toString().substringBefore('\n') + "\n")
    }

    @Test
    fun addressRejectionsAreSplit() {
        assertEquals(PairErrors.HTTP_NOT_ALLOWED, PairErrors.address(ServerAddress.check("http://8.8.8.8:8765") as ServerAddress.Result.Rejected).category)
        assertEquals(PairErrors.BAD_ADDRESS, PairErrors.address(ServerAddress.check("https://nas.example.com/moa") as ServerAddress.Result.Rejected).category)
    }
}

class DecisionTest {
    private val paired = 1_800_000_000_000L
    private val settings = UploadSettings(enabled = true, selectedApps = mapOf("M-STOCK" to paired), pairedAtMillis = paired)
    private fun shot(name: String, path: String = "DCIM/Screenshots/", added: Long = paired + 60_000) = ScreenshotCandidate(1, name, path, added)

    @Test
    fun everyReasonIsNamed() {
        val name = "Screenshot_20261128_021500_M-STOCK.jpg"
        assertEquals(Decision.UPLOAD, UploadPolicy.decide(shot(name), settings))
        assertEquals(Decision.AUTO_UPLOAD_OFF, UploadPolicy.decide(shot(name), settings.copy(enabled = false)))
        assertEquals(Decision.OUTSIDE_FOLDER, UploadPolicy.decide(shot(name, path = "Download/Screenshots/"), settings))
        assertEquals(Decision.NOT_IMAGE, UploadPolicy.decide(shot("Screenshot_20261128_021500_M-STOCK.mp4"), settings))
        assertEquals(Decision.APP_NOT_PICKED, UploadPolicy.decide(shot("Screenshot_20261128_021500_카카오톡.jpg"), settings))
        assertEquals("하나도 고르지 않았을 때도", Decision.APP_NOT_PICKED, UploadPolicy.decide(shot(name), settings.copy(selectedApps = emptyMap())))
        assertEquals(Decision.BEFORE_START, UploadPolicy.decide(shot(name, added = paired - 60_000), settings))
        assertEquals(Decision.UPLOAD, UploadPolicy.decide(shot(name, added = paired - 60_000), settings, includeOlder = true))
    }
}

class ScanStatsTest {
    private val paired = 1_800_000_000_000L
    private val settings = UploadSettings(enabled = true, selectedApps = mapOf("M-STOCK" to paired), pairedAtMillis = paired)

    private class ListGallery(val shots: List<ScreenshotCandidate>) : Gallery {
        override fun screenshotsAfter(after: ScanPosition, limit: Int) = shots
            .sortedWith(compareBy({ it.dateAddedMillis / 1000 }, { it.mediaId }))
            .filter { val s = it.dateAddedMillis / 1000; s > after.addedSeconds || (s == after.addedSeconds && it.mediaId > after.mediaId) }
            .take(limit)
        override fun open(item: QueueItem): InputStream = ByteArrayInputStream(ByteArray(0))
        override fun mimeType(item: QueueItem) = "image/jpeg"
    }

    private val shots = listOf(
        ScreenshotCandidate(1, "Screenshot_20261128_021500_M-STOCK.jpg", "DCIM/Screenshots/", paired + 60_000),
        ScreenshotCandidate(2, "Screenshot_20261128_021600_M-STOCK.jpg", "DCIM/Screenshots/", paired + 70_000),
        ScreenshotCandidate(3, "Screenshot_20261128_021700_카카오톡.jpg", "DCIM/Screenshots/", paired + 80_000),
        ScreenshotCandidate(4, "Screenshot_20261128_021800_M-STOCK.jpg", "Download/Screenshots/", paired + 90_000),
        ScreenshotCandidate(5, "Screenshot_20261127_021800_M-STOCK.jpg", "DCIM/Screenshots/", paired - 3_600_000),
    )

    @Test
    fun workScanCountsWhatItQueuedAndWhy() {
        val queue = UploadQueue().apply { add(shots[1]) }
        val result = ScreenshotScan(ListGallery(shots)).scanNew(queue, settings, paired / 1000, nowMillis = 42)
        val stats = result.stats
        assertEquals(42L, stats.atMillis)
        assertFalse(stats.manual)
        assertEquals("연결 전 것(5)은 시작점 밖이라 찾지 않는다", 4, stats.found)
        assertEquals(1, stats.toUpload)
        assertEquals(1, stats.alreadyHandled)
        assertEquals(mapOf(Decision.APP_NOT_PICKED to 1, Decision.OUTSIDE_FOLDER to 1), stats.excluded)
        assertEquals(setOf(1L, 2L), queue.all().map { it.mediaId }.toSet())
    }

    @Test
    fun scanNowOnlyCountsAndLeavesTheQueueAlone() {
        val queue = UploadQueue()
        val stats = ScreenshotScan(ListGallery(shots)).preview(queue, settings.copy(pairedAtMillis = paired - 7_200_000), nowMillis = 7)
        assertTrue(stats.manual)
        assertEquals(5, stats.found)
        assertEquals(2, stats.toUpload)
        assertEquals(mapOf(Decision.APP_NOT_PICKED to 1, Decision.OUTSIDE_FOLDER to 1, Decision.BEFORE_START to 1), stats.excluded)
        assertEquals("대기열은 바꾸지 않는다", 0, queue.size)
    }

    @Test
    fun statsSurviveSavingAndLoading() {
        val stats = ScanStats(5, true, false, 9, 2, 1, mapOf(Decision.APP_NOT_PICKED to 4, Decision.BEFORE_START to 2))
        assertEquals(stats, ScanStats.deserialize(stats.serialize()))
        assertEquals(ScanStats.permissionMissing(3, manual = false), ScanStats.deserialize(ScanStats.permissionMissing(3, manual = false).serialize()))
        assertNull(ScanStats.deserialize("{broken"))
    }
}

class DiagnosticsReportTest {
    private val zone = ZoneId.of("Asia/Seoul")
    private val now = LocalDateTime.of(2026, 11, 28, 14, 15, 0).atZone(zone).toInstant().toEpochMilli()

    private fun snapshot() = DiagSnapshot(
        nowMillis = now, appVersion = "0.7.0", androidVersion = "Android 15 (API 35)", device = "samsung SM-S921N",
        server = "http://192.168.50.248:8780", deviceName = "갤럭시 S24", disconnected = false,
        lastServer = ServerCheck(now - 60_000, 200, null), photoAccess = PhotoAccess.FULL, notificationsAllowed = true,
        autoUpload = true, wifiOnly = false, selectedApps = listOf("M-STOCK", UploadPolicy.NO_APP), batteryExempt = false,
        autoScan = ScanStats(now - 30_000, false, false, 3, 1, 0, mapOf(Decision.APP_NOT_PICKED to 2)),
        manualScan = ScanStats(now - 10_000, true, false, 12, 2, 1, mapOf(Decision.APP_NOT_PICKED to 7, Decision.BEFORE_START to 1, Decision.OUTSIDE_FOLDER to 1)),
        waiting = 1, awaitingAnalysis = 0, stalled = 0, lastFailure = FailureNote(now - 20_000, "연결 안 됨"),
        recent = DiagnosticsReport.recent(
            listOf(
                ScreenshotCandidate(1, "Screenshot_20261128_141400_M-STOCK.jpg", "DCIM/Screenshots/", now),
                ScreenshotCandidate(2, "Screenshot_2026-11-28-14-13-00.png", "Pictures/Screenshots/", now),
            ),
        ),
    )

    @Test
    fun reportHasEveryLineAPersonCanReadAloud() {
        val text = DiagnosticsReport.render(snapshot(), zone)
        for (expected in listOf(
            "[매매모아 진단] 11월 28일 14:15:00",
            "앱 0.7.0 · Android 15 (API 35) · samsung SM-S921N",
            "서버: http://192.168.50.248:8780 · 기기 이름: 갤럭시 S24",
            "연결: 마지막 확인 11월 28일 14:14:00 · 응답 200(정상)",
            "사진 권한: 전체 허용",
            "알림 권한: 허용",
            "자동 올리기: 켜짐 · Wi-Fi에서만: 아니오",
            "고른 앱: M-STOCK, 앱 이름 없음",
            "절전 예외: 아니오(배터리 최적화 켜짐)",
            "자동 스캔(새 것만 봄): 11월 28일 14:14:30 · 찾음 3 · 조건에 맞음 1(새로 올릴 것 1, 이미 대기·처리 0) · 제외: 고르지 않은 앱 2",
            "지금 스캔(연결 뒤 전부): 11월 28일 14:14:50 · 찾음 12 · 조건에 맞음 3(새로 올릴 것 2, 이미 대기·처리 1) · 제외: 고르지 않은 앱 7, 연결·켬·고름 전 1, 폴더 밖 1",
            "대기열: 올릴 사진 1 · 인식 기다림 0 · 오래 못 올림 0",
            "마지막 실패: 11월 28일 14:14:40 연결 안 됨",
            "  1. M-STOCK · DCIM/Screenshots · Screenshot_########_######_M-STOCK.jpg",
            "  2. 앱 이름 없음 · Pictures/Screenshots · Screenshot_####-##-##-##-##-##.png",
        )) {
            assertTrue("없음: $expected\n---\n$text", text.lines().contains(expected))
        }
    }

    @Test
    fun reportCarriesNoSecretsNoAmountsAndNoFullPaths() {
        val text = DiagnosticsReport.render(snapshot(), zone)
        assertFalse(text.contains("/storage"))
        assertFalse(text.contains("Bearer"))
        assertFalse("찍은 시각이 파일 이름으로 새지 않는다", text.contains("141400"))
        assertFalse(text.contains("원"))
    }

    @Test
    fun badStatesAreSpelledOut() {
        val text = DiagnosticsReport.render(
            snapshot().copy(
                disconnected = true, lastServer = ServerCheck(now, 401, null), photoAccess = PhotoAccess.PARTIAL, notificationsAllowed = null,
                autoUpload = false, selectedApps = emptyList(), autoScan = null, manualScan = ScanStats.permissionMissing(now, manual = true),
                recent = emptyList(), lastFailure = null,
            ),
            zone,
        )
        assertTrue(text, text.contains("연결: 끊김(다시 연결 필요) · 마지막 확인 11월 28일 14:15:00 · 응답 401(토큰이 폐기됨: 다시 연결 필요)"))
        assertTrue(text.contains("사진 권한: 선택한 사진만(새 스크린샷을 볼 수 없음)"))
        assertTrue(text.contains("알림 권한: 필요 없음(안드로이드 12 이하)"))
        assertTrue(text.contains("고른 앱: 없음(아무것도 올리지 않음)"))
        assertTrue(text.contains("자동 스캔(새 것만 봄): 아직 없음"))
        assertTrue(text.contains("지금 스캔(연결 뒤 전부): 11월 28일 14:15:00 · 사진 권한이 없어 보지 못함"))
        assertTrue(text.contains("  없음(사진 권한이 없어 볼 수 없음)"))
        assertTrue(text.contains("마지막 실패: 없음"))
        val unreachable = DiagnosticsReport.render(snapshot().copy(lastServer = ServerCheck(now, null, Failure.UNREACHABLE)), zone)
        assertTrue(unreachable.contains("연결: 마지막 확인 11월 28일 14:15:00 · 연결 안 됨"))
    }
}

class MoaApiObserverTest {
    @Test
    fun everyRequestReportsItsStatusOrWhyItFailed() {
        val seen = mutableListOf<Pair<Int?, Failure?>>()
        FakeMoaServer().use { server ->
            MoaApi(server.origin, FakeMoaServer.TOKEN) { status, failure -> seen += status to failure }.me()
            runCatching { MoaApi(server.origin, "wrong") { status, failure -> seen += status to failure }.me() }
        }
        runCatching { MoaApi(FakeMoaServer.closedOrigin()) { status, failure -> seen += status to failure }.me() }
        assertEquals(listOf<Pair<Int?, Failure?>>(200 to null, 401 to null, null to Failure.UNREACHABLE), seen)
    }

    @Test
    fun moaErrorsAreToldApartFromOtherServers() {
        FakeMoaServer { FakeMoaServer.Response(404, "<html>Not Found</html>") }.use { other ->
            val error = runCatching { MoaApi(other.origin).pair("owner", "x", "폰") }.exceptionOrNull() as ApiException
            assertFalse(error.fromServer)
            assertEquals(PairErrors.NOT_MOA, PairErrors.describe(error).category)
        }
        FakeMoaServer { FakeMoaServer.Response(401, FakeMoaServer.json(mapOf("detail" to "아이디 또는 비밀번호가 올바르지 않습니다."))) }.use { moa ->
            val error = runCatching { MoaApi(moa.origin).pair("owner", "x", "폰") }.exceptionOrNull() as ApiException
            assertTrue(error.fromServer)
            assertEquals(PairErrors.WRONG_LOGIN, PairErrors.describe(error).category)
        }
        FakeMoaServer { FakeMoaServer.Response(200, "<html>Wi-Fi 로그인</html>") }.use { portal ->
            val error = runCatching { MoaApi(portal.origin).pair("owner", "x", "폰") }.exceptionOrNull()
            assertEquals(PairErrors.NOT_MOA, PairErrors.describe(error!!).category)
        }
    }
}

class UploadFailureNoteTest {
    private class OneShot(private val failure: Throwable?) : UploadServer {
        override fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?, kind: String?): UploadResult {
            failure?.let { throw it }
            return UploadResult("a", false)
        }
        override fun analysisState(assetId: String): String? = "done"
        override fun tradeCount(assetId: String) = 0
    }

    private class Shelf(private val missing: Boolean) : Gallery {
        override fun screenshotsAfter(after: ScanPosition, limit: Int) = emptyList<ScreenshotCandidate>()
        override fun open(item: QueueItem): InputStream = if (missing) throw FileNotFoundException() else ByteArrayInputStream(ByteArray(1))
        override fun mimeType(item: QueueItem) = "image/jpeg"
    }

    private object Quiet : RunEvents {
        override fun analysisFinished(assetId: String, text: String) = Unit
        override fun disconnected() = Unit
        override fun stalled(count: Int) = Unit
    }

    private fun lastFailure(failure: Throwable?, missing: Boolean = false): UploadReport {
        val queue = UploadQueue().apply { add(ScreenshotCandidate(1, "Screenshot_20261128_021500_M-STOCK.jpg", "DCIM/Screenshots/", 0)) }
        return UploadRunner(OneShot(failure), Shelf(missing), Quiet, { 1_000 }, ZoneId.of("UTC")).uploadDue(queue, { false }) {}
    }

    @Test
    fun reportSaysWhyTheLastUploadFailed() {
        assertNull(lastFailure(null).lastFailure)
        assertEquals("연결 안 됨", lastFailure(ConnectException("refused")).lastFailure)
        assertEquals("HTTP 503", lastFailure(ApiException(503, "x")).lastFailure)
        assertEquals("HTTP 401", lastFailure(ApiException(401, "x")).lastFailure)
        assertEquals("사진 파일 없음(지워짐)", lastFailure(null, missing = true).lastFailure)
        assertTrue(lastFailure(SecurityException()).paused)
        assertEquals(null, lastFailure(SecurityException()).lastFailure)
    }

    @Test
    fun aNonMoaAnswerIsRetriedInsteadOfCrashingTheWork() {
        val report = lastFailure(MiniJson.ParseError("html"))
        assertEquals("매매모아 응답 아님", report.lastFailure)
        assertEquals(1, report.retrying)
    }
}
