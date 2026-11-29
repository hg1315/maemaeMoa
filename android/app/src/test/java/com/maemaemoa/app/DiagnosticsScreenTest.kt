package com.maemaemoa.app

import android.Manifest
import android.content.ClipboardManager
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.work.testing.TestWorkerBuilder
import com.maemaemoa.app.core.PairErrors
import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Robolectric
import java.util.concurrent.Executors

/** 설정 화면의 "진단" 구획과 연결 화면의 실패 이유(사용자가 Lead에게 그대로 읽어 줄 글). */
class DiagnosticsScreenTest : RoboTestBase() {
    private val t = PAIRED_AT / SECOND

    private fun diagnostics(settings: SettingsActivity): String = settings.findViewById<TextView>(R.id.diag_text).text.toString()

    @Test
    fun freshConnectionShowsWhatIsMissing() {
        connect("http://192.168.0.10:8780")
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED, Manifest.permission.POST_NOTIFICATIONS)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        idleUntil("진단 글") { diagnostics(settings).isNotEmpty() }
        val lines = diagnostics(settings).lines()
        for (expected in listOf(
            "서버: http://192.168.0.10:8780 · 기기 이름: 시험 폰",
            "연결: 아직 확인한 적 없음",
            "사진 권한: 없음",
            "알림 권한: 꺼짐",
            "자동 올리기: 켜짐 · Wi-Fi에서만: 아니오",
            "고른 앱: 없음(아무것도 올리지 않음)",
            "절전 예외: 아니오(배터리 최적화 켜짐)",
            "자동 스캔(새 것만 봄): 아직 없음",
            "지금 스캔(연결 뒤 전부): 아직 없음",
            "대기열: 올릴 사진 0 · 인식 기다림 0 · 오래 못 올림 0",
            "마지막 실패: 없음",
            "  없음(사진 권한이 없어 볼 수 없음)",
        )) {
            assertTrue("없음: $expected\n---\n${lines.joinToString("\n")}", lines.contains(expected))
        }
        // 진단은 설치된 앱의 버전을 보여 준다(android/README.md "진단"). 그 값은 빌드가 선언한 versionName이다.
        // 배포 번호(0.9.0 등)를 여기 적으면 버전을 올릴 때마다 이 시험이 깨진다. 배포 값 자체는 APK 점검(aapt2)에서 따로 본다.
        assertTrue("빌드 버전 꼴: ${BuildConfig.VERSION_NAME}", Regex("""\d+\.\d+\.\d+""").matches(BuildConfig.VERSION_NAME))
        assertTrue(lines.joinToString("\n"), lines.any { it.startsWith("앱 ${BuildConfig.VERSION_NAME} · Android ") })
    }

    @Test
    fun scanNowCountsEveryReasonChecksTheServerAndStartsTheWork() {
        val server = server()
        connect(server.origin)
        grant(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.POST_NOTIFICATIONS)
        pick("M-STOCK")
        val store = mediaStore()
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        store.add(2, "Screenshot_20261128_091600_카카오톡.jpg", "DCIM/Screenshots/", t + 70, png(2), folder.root)
        store.add(3, "Screenshot_20261128_091700_M-STOCK.jpg", "Download/Screenshots/", t + 80, png(3), folder.root)
        store.add(4, "Screenshot_20261127_091800_M-STOCK.jpg", "DCIM/Screenshots/", t - 600, png(4), folder.root)
        store.add(5, "IMG_20261128_091900.jpg", "DCIM/Camera/", t + 90, png(5), folder.root)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        idleUntil("진단 글") { diagnostics(settings).isNotEmpty() }
        settings.findViewById<Button>(R.id.diag_scan).performClick()
        idleUntil("지금 스캔 결과") { diagnostics(settings).contains("지금 스캔(연결 뒤 전부): 1") }
        val lines = diagnostics(settings).lines()
        val scan = lines.single { it.startsWith("지금 스캔(연결 뒤 전부): ") }
        // 카메라 사진(5)은 스크린샷 폴더 후보가 아니라 찾지도 않는다. 연결 전 것(4)도 "연결 뒤 전부"의 밖이다.
        assertTrue(scan, scan.endsWith("· 찾음 3 · 조건에 맞음 1(새로 올릴 것 1, 이미 대기·처리 0) · 제외: 고르지 않은 앱 1, 폴더 밖 1"))
        assertTrue(lines.single { it.startsWith("연결: ") }.endsWith("· 응답 200(정상)"))
        assertEquals("최근 스크린샷 5장까지, 숫자는 가린 이름 꼴", "  1. M-STOCK · Download/Screenshots · Screenshot_########_######_M-STOCK.jpg",
            lines[lines.indexOf("최근 스크린샷(앱 · 폴더 · 이름 꼴):") + 1])
        assertEquals(4, lines.count { it.matches(Regex("""  \d\. .*""")) })
        assertTrue("서버 확인은 토큰으로", server.requests.any { it.path == "/api/devices/me" && it.header("authorization") == "Bearer ${FakeMoaServer.TOKEN}" })
        assertEquals("실제로 넣고 올리는 작업을 바로 돌린다", 1, activeWorks("moa-now").size)
        assertTrue("지금 스캔은 대기열을 바꾸지 않는다", AppSettings(app).loadQueue().all().isEmpty())
    }

    @Test
    fun copyGivesTheSameTextWithoutSecrets() {
        connect(FakeMoaServer.closedOrigin())
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        idleUntil("진단 글") { diagnostics(settings).isNotEmpty() }
        settings.findViewById<Button>(R.id.diag_copy).performClick()
        val clip = app.getSystemService(ClipboardManager::class.java).primaryClip!!.getItemAt(0).text.toString()
        assertEquals(diagnostics(settings), clip)
        assertFalse(clip.contains(FakeMoaServer.TOKEN))
        assertFalse(clip.contains("/storage"))
    }

    @Test
    fun workRunRecordsItsScanTheServerAndTheLastFailure() {
        connect(FakeMoaServer.closedOrigin())
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        pick("M-STOCK")
        val store = mediaStore()
        store.add(1, "Screenshot_20261128_091500_M-STOCK.jpg", "DCIM/Screenshots/", t + 60, png(1), folder.root)
        store.add(2, "Screenshot_20261128_091600_카카오톡.jpg", "DCIM/Screenshots/", t + 70, png(2), folder.root)
        TestWorkerBuilder.from(app, UploadWorker::class.java, Executors.newSingleThreadExecutor()).build().doWork()
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        idleUntil("진단 글") { diagnostics(settings).isNotEmpty() }
        val lines = diagnostics(settings).lines()
        assertTrue(lines.single { it.startsWith("자동 스캔(새 것만 봄): ") }.endsWith("· 찾음 2 · 조건에 맞음 1(새로 올릴 것 1, 이미 대기·처리 0) · 제외: 고르지 않은 앱 1"))
        assertTrue(lines.single { it.startsWith("연결: ") }.endsWith("· 연결 안 됨"))
        assertTrue(lines.single { it.startsWith("마지막 실패: ") }.endsWith(" 연결 안 됨"))
        assertTrue(lines.contains("대기열: 올릴 사진 1 · 인식 기다림 0 · 오래 못 올림 0"))
    }

    @Test
    fun workWithoutPhotoPermissionSaysSo() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        TestWorkerBuilder.from(app, UploadWorker::class.java, Executors.newSingleThreadExecutor()).build().doWork()
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        idleUntil("진단 글") { diagnostics(settings).isNotEmpty() }
        assertTrue(diagnostics(settings).lines().single { it.startsWith("자동 스캔(새 것만 봄): ") }.endsWith("· 사진 권한이 없어 보지 못함"))
    }

    // ── 연결 화면의 실패 이유 ──

    private fun tryPairing(origin: String): List<String> {
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        pair.findViewById<EditText>(R.id.server).setText(origin)
        pair.findViewById<EditText>(R.id.username).setText("owner")
        pair.findViewById<EditText>(R.id.password).setText("passphrase")
        pair.findViewById<Button>(R.id.connect).performClick()
        idleUntil("실패 이유") { pair.visible(R.id.error) }
        return pair.text(R.id.error).lines()
    }

    @Test
    fun pairingFailuresAreToldApartInPlainWords() {
        assertEquals(PairErrors.UNREACHABLE, tryPairing(FakeMoaServer.closedOrigin()).first())
        val other = server { FakeMoaServer.Response(404, "<html>Not Found</html>") }
        assertEquals(PairErrors.NOT_MOA, tryPairing(other.origin).first())
        val wrong = server { FakeMoaServer.Response(401, FakeMoaServer.json(mapOf("detail" to "아이디 또는 비밀번호가 올바르지 않습니다."))) }
        assertEquals(PairErrors.WRONG_LOGIN, tryPairing(wrong.origin).first())
        val limited = server { FakeMoaServer.Response(429, FakeMoaServer.json(mapOf("detail" to "로그인 시도가 너무 많습니다. 10분 뒤에 다시 해 주세요."))) }
        val limitedLines = tryPairing(limited.origin)
        assertEquals(PairErrors.RATE_LIMITED, limitedLines.first())
        assertTrue("서버가 알려 준 기다릴 시간도 보인다", limitedLines.last().contains("10분 뒤"))
        assertEquals(PairErrors.HTTP_NOT_ALLOWED, tryPairing("http://8.8.8.8:8765").first())
        val host = server { FakeMoaServer.Response(400, FakeMoaServer.json(mapOf("detail" to "허용하지 않은 주소(Host)로 들어온 요청입니다. 서버의 MOA_ALLOWED_HOSTS를 확인해 주세요."))) }
        val hostLines = tryPairing(host.origin)
        assertEquals(PairErrors.REFUSED, hostLines.first())
        assertTrue(hostLines.last().contains("MOA_ALLOWED_HOSTS"))
    }
}
