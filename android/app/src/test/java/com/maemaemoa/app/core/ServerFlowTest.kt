package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.time.ZoneId
import java.util.zip.CRC32
import java.util.zip.Deflater

/**
 * 앱의 네트워크 코드(MoaApi)를 실제 서버에 붙여 본다: 연결 → 확인 → 올리기 → 상태 확인 → 세션 교환 → 해제.
 *
 * 임시 데이터 폴더로 띄운 빈 서버가 필요하다. 환경 변수 MOA_TEST_SERVER(예: http://127.0.0.1:8775)가 없으면 건너뛴다.
 * 소유자 계정이 없으면 이 시험이 시험용 계정을 만든다(실제 계정·비밀번호를 쓰지 않는다).
 */
class ServerFlowTest {
    private val server: String? = System.getenv("MOA_TEST_SERVER")?.trimEnd('/')
    private val username = "flowtest"
    private val password = "flow-test-passphrase-only"

    /** 같은 서버에서 다시 돌려도 앞선 실행의 그림과 겹치지(중복) 않도록 실행마다 그림 내용을 바꾼다. */
    private val run = (System.nanoTime() and 0xfffff).toInt()

    @Test
    fun pairUploadCheckAndExchangeSession() {
        assumeTrue("MOA_TEST_SERVER가 없어 실제 서버 시험을 건너뜁니다", server != null)
        val origin = server!!
        ensureOwner(origin)

        // 틀린 비밀번호는 로그인과 같은 401(한국어 문장).
        val wrong = runCatching { MoaApi(origin).pair(username, "wrong-$password", "시험 폰") }.exceptionOrNull()
        assertTrue("$wrong", wrong is ApiException && wrong.status == 401 && Regex("[가-힣]").containsMatchIn(wrong.detail))
        assertFalse("서버의 문장이어야 한다(앱의 일반 문구가 아니라): ${(wrong as ApiException).detail}", wrong.detail.contains("HTTP"))

        val paired = MoaApi(origin).pair(username, password, "시험 폰")
        assertTrue(paired.token.length >= 43)
        assertEquals("시험 폰", paired.deviceName)
        val api = MoaApi(origin, paired.token)
        assertEquals(paired.deviceId, api.me()["id"])

        // 올리기: origin을 함께 보낸다. 서버는 device에 기기 이름을 채운다.
        val shot = ScreenshotCandidate(1, "Screenshot_20261128_021500_M-STOCK.png", "DCIM/Screenshots/", System.currentTimeMillis())
        val origin1 = UploadPolicy.origin(shot, ZoneId.of("Asia/Seoul"))
        val first = api.upload(shot.displayName, "image/png", ByteArrayInputStream(png(run + 1)), origin1, null)
        val assetId = first.assetId
        assertNotNull(assetId)
        assertFalse(first.duplicate)
        val state = waitForAnalysis(api, assetId!!)
        assertNotNull("인식이 끝나야 알림 문구가 생긴다: $state", Notices.forAnalysis(state, 0))
        assertEquals(0, api.tradeCount(assetId))
        assertTrue(api.analysisStatus().containsKey("pending"))

        // 같은 파일은 중복으로 돌아온다(새 사진 id 없음).
        val again = api.upload("again.png", "image/png", ByteArrayInputStream(png(run + 1)), null, null)
        assertNull(again.assetId)
        assertTrue(again.duplicate)

        // 토큰만으로는 목록을 볼 수 없다(허용 목록 밖은 401).
        assertEquals(401, raw(origin, "GET", "/api/assets", bearer = paired.token).first)

        // 세션 교환: 웹 화면용 쿠키를 받고, 그 쿠키로 웹 경로를 본다.
        val setCookie = api.sessionCookie()
        assertTrue(setCookie.startsWith("moa_session="))
        assertTrue(setCookie.contains("HttpOnly") && setCookie.contains("SameSite=Strict"))
        val cookie = setCookie.substringBefore(';')
        assertTrue(api.sessionValid(cookie))
        assertFalse(api.sessionValid(null))
        assertFalse(api.sessionValid("moa_session=not-a-session"))
        val (status, body) = raw(origin, "GET", "/api/assets", cookie = cookie)
        assertEquals(200, status)
        val item = MiniJson.parseObject(body).list("items").mapNotNull { it.asObject() }.single { it["id"] == assetId }
        assertEquals(mapOf("device" to "시험 폰") + origin1, item.obj("origin"))

        // 자동 올리기 한 번(찾기 → 올리기 → 인식 확인)을 실제 서버로.
        val events = object : RunEvents {
            val finished = mutableListOf<String>()
            var disconnected = 0
            override fun analysisFinished(assetId: String, text: String) {
                finished += text
            }
            override fun disconnected() {
                disconnected++
            }
            override fun stalled(count: Int) = Unit
        }
        val gallery = object : Gallery {
            val shots = listOf(ScreenshotCandidate(2, "Screenshot_20261128_021501_M-STOCK.png", "DCIM/Screenshots/", System.currentTimeMillis()))
            override fun screenshotsAfter(after: ScanPosition, limit: Int) =
                shots.filter { it.dateAddedMillis / 1000 > after.addedSeconds || (it.dateAddedMillis / 1000 == after.addedSeconds && it.mediaId > after.mediaId) }.take(limit)
            override fun open(item: QueueItem): InputStream = ByteArrayInputStream(png(run + 10 + item.mediaId.toInt()))
            override fun mimeType(item: QueueItem) = "image/png"
        }
        val settings = UploadSettings(enabled = true, selectedApps = mapOf("M-STOCK" to 0L), pairedAtMillis = System.currentTimeMillis() - 60_000)
        val runner = UploadRunner(api, gallery, events, System::currentTimeMillis, ZoneId.of("Asia/Seoul"))
        val queue = UploadQueue()
        runner.scan(queue, settings, 0)
        assertEquals(UploadReport(uploaded = 1), runner.uploadDue(queue, { false }) {})
        val deadline = System.currentTimeMillis() + 30_000
        while (queue.awaitingAnalysis().isNotEmpty() && System.currentTimeMillis() < deadline) {
            assertTrue(runner.checkAnalysis(queue) {})
            if (queue.awaitingAnalysis().isNotEmpty()) Thread.sleep(500)
        }
        assertEquals(1, events.finished.size)
        assertEquals(2L, api.me()["uploads"])

        // 연결 해제: 서버에서 기기를 지우면 그 토큰은 401이고, 자동 올리기는 멈춘다.
        api.unpairSelf(paired.deviceId)
        val after = runCatching { api.me() }.exceptionOrNull()
        assertTrue("$after", after is ApiException && after.status == 401)
        assertEquals(Outcome.STOP, RetryPolicy.classify((after as ApiException).status))
        val stopQueue = UploadQueue().apply { add(ScreenshotCandidate(3, "Screenshot_20261128_021502_M-STOCK.png", "DCIM/Screenshots/", System.currentTimeMillis())) }
        assertTrue(runner.uploadDue(stopQueue, { false }) {}.stopped)
        assertEquals(1, events.disconnected)
        assertEquals(1, stopQueue.size)
        // 서버의 기기 목록에서도 빠졌다(웹 세션으로 확인).
        val (listStatus, listBody) = raw(origin, "GET", "/api/devices", cookie = cookie)
        assertEquals(200, listStatus)
        assertTrue(MiniJson.parseObject(listBody).list("items").none { it.asObject()?.get("id") == paired.deviceId })
    }

    private fun waitForAnalysis(api: MoaApi, assetId: String): String? {
        val deadline = System.currentTimeMillis() + 30_000
        var state = api.analysisState(assetId)
        while (Notices.forAnalysis(state, 0) == null && System.currentTimeMillis() < deadline) {
            Thread.sleep(500)
            state = api.analysisState(assetId)
        }
        return state
    }

    private fun ensureOwner(origin: String) {
        val status = MiniJson.parseObject(raw(origin, "GET", "/api/auth/status").second)
        if (status["setup_required"] == true) {
            val (code, _) = raw(origin, "POST", "/api/auth/setup", json = MiniJson.write(mapOf("username" to username, "password" to password)))
            assertEquals(200, code)
        }
    }

    /** 32×32 RGB PNG(시험 JVM에는 java.awt가 없어 직접 만든다). seed마다 내용이 달라 중복으로 걸리지 않는다. */
    private fun png(seed: Int): ByteArray {
        val size = 32
        val pixels = ByteArrayOutputStream()
        for (y in 0 until size) {
            pixels.write(0)
            for (x in 0 until size) {
                val rgb = (seed * 7919 + x * 31 + y * 131) and 0xffffff
                pixels.write(rgb shr 16)
                pixels.write(rgb shr 8 and 0xff)
                pixels.write(rgb and 0xff)
            }
        }
        val deflater = Deflater().apply {
            setInput(pixels.toByteArray())
            finish()
        }
        val compressed = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (!deflater.finished()) compressed.write(buffer, 0, deflater.deflate(buffer))
        deflater.end()
        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        fun chunk(type: String, data: ByteArray) {
            val typed = type.toByteArray(Charsets.US_ASCII) + data
            out.write(int32(data.size))
            out.write(typed)
            out.write(int32(CRC32().apply { update(typed) }.value.toInt()))
        }
        chunk("IHDR", int32(size) + int32(size) + byteArrayOf(8, 2, 0, 0, 0))
        chunk("IDAT", compressed.toByteArray())
        chunk("IEND", ByteArray(0))
        return out.toByteArray()
    }

    private fun int32(value: Int) = byteArrayOf((value ushr 24).toByte(), (value ushr 16).toByte(), (value ushr 8).toByte(), value.toByte())

    private fun raw(origin: String, method: String, path: String, json: String? = null, cookie: String? = null, bearer: String? = null): Pair<Int, String> {
        val connection = URL(origin + path).openConnection() as HttpURLConnection
        connection.requestMethod = method
        cookie?.let { connection.setRequestProperty("Cookie", it) }
        bearer?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
        if (json != null) {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(json.toByteArray()) }
        }
        val code = connection.responseCode
        val body = (if (code in 200..299) connection.inputStream else connection.errorStream)?.use { String(it.readBytes()) } ?: ""
        connection.disconnect()
        return code to body
    }
}
