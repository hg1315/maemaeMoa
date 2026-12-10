package com.maemaemoa.app.core

import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 서버가 오류로 답했을 때. detail은 서버의 한국어 문장(화면에 그대로 보여 줄 수 있다).
 * fromServer: 응답이 매매모아의 오류 꼴({"detail": "..."})이었는지. 아니면 detail은 앱이 지은 일반 문장이다.
 */
class ApiException(val status: Int, val detail: String, val fromServer: Boolean = false) : IOException("HTTP $status")

data class PairResult(val token: String, val deviceId: String, val deviceName: String)

/** 올리기 결과. assetId는 새로 생긴 사진일 때만(중복이면 null). */
data class UploadResult(val assetId: String?, val duplicate: Boolean)

/**
 * 매매모아 서버 API(계약 "기기 연결"). 안드로이드 API를 쓰지 않아 JVM 테스트에서 실제 서버에 붙여 볼 수 있다.
 *
 * 토큰·비밀번호는 로그에 남기지 않는다. 비밀번호는 [pair]에서 한 번 보내고 이 객체에 보관하지 않는다.
 */
/**
 * observer: 요청마다 결과를 알린다(응답 코드, 또는 닿지 못했으면 그 분류). 진단 화면의 "마지막 확인"에 쓴다.
 * 본문·토큰은 넘기지 않는다.
 */
class MoaApi(
    private val origin: String,
    private val token: String? = null,
    private val observer: ((status: Int?, failure: Failure?) -> Unit)? = null,
) : UploadServer {
    private val connectTimeoutMillis = 15_000
    private val readTimeoutMillis = 60_000

    fun pair(username: String, password: String, deviceName: String): PairResult {
        val body = MiniJson.write(mapOf("username" to username, "password" to password, "name" to deviceName))
        val json = MiniJson.parseObject(request("POST", "/api/devices/pair", body, auth = false).body)
        val device = json.obj("device") ?: throw ApiException(500, "서버 응답을 읽지 못했습니다.")
        return PairResult(json.string("token") ?: "", device.string("id") ?: "", device.string("name") ?: "")
    }

    fun me(): Map<String, Any?> = MiniJson.parseObject(request("GET", "/api/devices/me").body)

    /** 제보 확인을 요청한다. 본문·제보 내용은 보내지 않는다. */
    fun wake(): Boolean = wakeCall().execute()

    fun wakeCall(): WakeCall = WakeCall(open("POST", "/api/issues/wake", auth = true))

    /** 기기 토큰 요청 하나. 취소 뒤에는 전송을 시작하거나 결과를 반환하지 않는다. */
    inner class WakeCall internal constructor(private val connection: HttpURLConnection) {
        private val cancelled = AtomicBoolean(false)

        init {
            connection.connectTimeout = 8_000
            connection.readTimeout = 8_000
        }

        fun execute(): Boolean = observed {
            try {
                checkCancelled()
                val response = read(connection)
                checkCancelled()
                val json = MiniJson.parseObject(response.body)
                json["accepted"] as? Boolean ?: throw ApiException(500, "서버 응답을 읽지 못했습니다.")
            } finally {
                connection.disconnect()
            }
        }

        fun cancel() {
            if (!cancelled.compareAndSet(false, true)) return
            // disconnect가 소켓 읽기 종료를 기다려도 화면 스레드를 붙잡지 않는다.
            Thread({ runCatching { connection.disconnect() } }, "moa-wake-cancel").apply {
                isDaemon = true
                start()
            }
        }

        private fun checkCancelled() {
            if (cancelled.get() || Thread.currentThread().isInterrupted) throw InterruptedIOException("요청이 취소되었습니다.")
        }
    }

    /** 웹 화면용 세션을 받아 Set-Cookie 값을 돌려준다(WebView의 쿠키 저장소에 그대로 넣는다). */
    fun sessionCookie(): String {
        val response = request("POST", "/api/devices/session", "")
        return response.setCookie ?: throw ApiException(500, "서버가 세션을 주지 않았습니다.")
    }

    /** 웹 화면의 쿠키(Cookie 헤더 값)가 아직 로그인된 세션인지. /api/auth/status는 인증 없이 부를 수 있다. */
    fun sessionValid(cookieHeader: String?): Boolean {
        if (cookieHeader.isNullOrBlank() || "moa_session=" !in cookieHeader) return false
        val json = MiniJson.parseObject(request("GET", "/api/auth/status", auth = false, cookie = cookieHeader).body)
        return json["authenticated"] == true
    }

    /**
     * 이 기기의 연결을 서버에서도 끊는다. 기기 해제(DELETE /api/devices/{id})는 세션이 필요하므로
     * 토큰으로 잠깐 세션을 받아 해제하고, 그 세션도 닫는다.
     */
    fun unpairSelf(deviceId: String) {
        val cookie = sessionCookie().substringBefore(';')
        try {
            request("DELETE", "/api/devices/${encode(deviceId)}", auth = false, cookie = cookie)
        } finally {
            runCatching { request("POST", "/api/auth/logout", "", auth = false, cookie = cookie) }
        }
    }

    fun analysisStatus(): Map<String, Any?> = MiniJson.parseObject(request("GET", "/api/analysis/status").body)

    /** 그 사진의 자동 인식 상태(pending·running·done·failed·skipped). */
    override fun analysisState(assetId: String): String? {
        val asset = MiniJson.parseObject(request("GET", "/api/assets/${encode(assetId)}").body)
        return asset.obj("analysis")?.string("state")
    }

    /** 그 사진에서 읽은 거래 수. */
    override fun tradeCount(assetId: String): Int {
        val json = MiniJson.parseObject(request("GET", "/api/trades?asset_id=${encode(assetId)}&limit=1").body)
        return (json.long("total") ?: 0).toInt()
    }

    /** 사진 한 장을 올린다. 파일은 조각으로 흘려보낸다(메모리에 통째로 올리지 않는다). */
    override fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?, kind: String?): UploadResult =
        observed { uploadOnce(fileName, mimeType, input, origin, kind) }

    private fun uploadOnce(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?, kind: String?): UploadResult {
        val boundary = "moa-" + UUID.randomUUID().toString().replace("-", "")
        val connection = open("POST", "/api/assets", auth = true)
        connection.doOutput = true
        connection.setChunkedStreamingMode(64 * 1024)
        connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        val safeName = fileName.filter { it >= ' ' && it != '"' && it != '\\' }.ifEmpty { "screenshot.jpg" }
        try {
            connection.outputStream.use { out ->
                if (origin != null) {
                    out.write("--$boundary\r\nContent-Disposition: form-data; name=\"origin\"\r\n\r\n".toByteArray())
                    out.write(MiniJson.write(origin).toByteArray())
                    out.write("\r\n".toByteArray())
                }
                // 사용자가 고른 유형만 보낸다(F20). 폴더·편집 정보는 보내지 않는다.
                UploadKind.of(kind)?.let { chosen ->
                    out.write("--$boundary\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n".toByteArray())
                    out.write(MiniJson.write(mapOf("kind" to chosen.server)).toByteArray())
                    out.write("\r\n".toByteArray())
                }
                out.write(
                    ("--$boundary\r\nContent-Disposition: form-data; name=\"files\"; filename=\"$safeName\"\r\n" +
                        "Content-Type: $mimeType\r\n\r\n").toByteArray(),
                )
                input.copyTo(out, 64 * 1024)
                out.write("\r\n--$boundary--\r\n".toByteArray())
            }
            val json = MiniJson.parseObject(read(connection).body)
            val created = json.list("items").firstOrNull().asObject()
            val duplicate = json.list("duplicates").firstOrNull().asObject()
            return UploadResult(created?.string("id"), created == null && duplicate != null)
        } finally {
            connection.disconnect()
        }
    }

    // ── 공통 ──

    private class Response(val body: String, val setCookie: String?)

    /** 닿지 못한 실패(응답 코드가 없는 것)를 observer에 알리고 그대로 던진다. 응답 코드는 [read]가 알린다. */
    private fun <T> observed(block: () -> T): T = try {
        block()
    } catch (error: IOException) {
        if (error !is ApiException) observer?.invoke(null, Failures.kind(error))
        throw error
    }

    private fun request(method: String, path: String, body: String? = null, auth: Boolean = true, cookie: String? = null): Response =
        observed { requestOnce(method, path, body, auth, cookie) }

    private fun requestOnce(method: String, path: String, body: String?, auth: Boolean, cookie: String?): Response {
        val connection = open(method, path, auth)
        if (cookie != null) connection.setRequestProperty("Cookie", cookie)
        try {
            if (body != null) {
                // 작은 JSON은 스트리밍 모드로 보내지 않는다. 스트리밍 모드에서 401을 받으면 JDK의 HttpURLConnection이
                // 응답 본문을 버려(HttpRetryException) 서버의 한국어 문장(틀린 비밀번호 등)을 보여 줄 수 없다.
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toByteArray()) }
            }
            return read(connection)
        } finally {
            connection.disconnect()
        }
    }

    private fun open(method: String, path: String, auth: Boolean): HttpURLConnection {
        val connection = URL(origin + path).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.connectTimeout = connectTimeoutMillis
        connection.readTimeout = readTimeoutMillis
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.setRequestProperty("Accept", "application/json")
        if (auth && token != null) connection.setRequestProperty("Authorization", "Bearer $token")
        return connection
    }

    private fun read(connection: HttpURLConnection): Response {
        val status = connection.responseCode
        observer?.invoke(status, null)
        val stream = if (status in 200..299) connection.inputStream else connection.errorStream
        val text = stream?.use { input -> String(input.readNBytesCompat(4 * 1024 * 1024), Charsets.UTF_8) } ?: ""
        if (status !in 200..299) {
            val detail = runCatching { MiniJson.parseObject(text).string("detail") }.getOrNull()
            throw ApiException(status, detail ?: "서버가 요청을 처리하지 못했습니다(HTTP $status).", fromServer = detail != null)
        }
        val cookie = connection.headerFields.entries
            .firstOrNull { it.key.equals("Set-Cookie", ignoreCase = true) }
            ?.value?.firstOrNull { it.startsWith("moa_session=") }
        return Response(text, cookie)
    }

    private fun encode(value: String): String = java.net.URLEncoder.encode(value, "UTF-8")
}

/** InputStream.readNBytes는 API 33부터라 직접 둔다. limit까지만 읽는다. */
private fun InputStream.readNBytesCompat(limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(16 * 1024)
    while (out.size() < limit) {
        val read = read(buffer, 0, minOf(buffer.size, limit - out.size()))
        if (read < 0) break
        out.write(buffer, 0, read)
    }
    return out.toByteArray()
}
