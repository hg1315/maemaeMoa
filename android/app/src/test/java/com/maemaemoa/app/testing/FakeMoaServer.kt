package com.maemaemoa.app.testing

import com.maemaemoa.app.core.MiniJson
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList

/**
 * 시험용 작은 HTTP 서버(127.0.0.1, 빈 포트). 매매모아 서버 API를 흉내 내 앱의 화면·작업을 기기 없이 돌린다.
 * 받은 요청을 모두 기록한다. 본문은 Content-Length와 chunked 둘 다 읽는다.
 */
class FakeMoaServer(private val handler: (Request) -> Response = { happy(it) }) : Closeable {
    class Request(val method: String, val target: String, val headers: Map<String, String>, val body: ByteArray) {
        val path: String get() = target.substringBefore('?')
        val query: String get() = target.substringAfter('?', "")
        val text: String get() = String(body, Charsets.UTF_8)
        fun header(name: String): String? = headers[name.lowercase()]
    }

    class Response(val status: Int, val body: String = "{}", val headers: Map<String, String> = emptyMap())

    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val origin = "http://127.0.0.1:${socket.localPort}"
    val requests = CopyOnWriteArrayList<Request>()

    init {
        Thread {
            while (!socket.isClosed) {
                val client = try {
                    socket.accept()
                } catch (_: IOException) {
                    break
                }
                Thread { serve(client) }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
    }

    fun paths(): List<String> = requests.map { "${it.method} ${it.path}" }

    override fun close() {
        socket.close()
    }

    private fun serve(client: Socket) {
        client.use {
            val input = BufferedInputStream(it.getInputStream())
            val lines = readHead(input) ?: return
            val (method, target) = lines.first().split(' ').let { parts -> parts[0] to parts[1] }
            val headers = lines.drop(1).filter { line -> ':' in line }
                .associate { line -> line.substringBefore(':').trim().lowercase() to line.substringAfter(':').trim() }
            val body = when {
                headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true -> readChunked(input)
                headers["content-length"] != null -> readExactly(input, headers.getValue("content-length").toInt())
                else -> ByteArray(0)
            }
            val request = Request(method, target, headers, body)
            requests += request
            val response = handler(request)
            val bytes = response.body.toByteArray(Charsets.UTF_8)
            val head = StringBuilder("HTTP/1.1 ${response.status} X\r\n")
                .append("Content-Type: application/json; charset=utf-8\r\n")
                .append("Content-Length: ${bytes.size}\r\n")
            response.headers.forEach { (name, value) -> head.append("$name: $value\r\n") }
            head.append("Connection: close\r\n\r\n")
            it.getOutputStream().apply {
                write(head.toString().toByteArray(Charsets.UTF_8))
                write(bytes)
                flush()
            }
        }
    }

    private fun readHead(input: InputStream): List<String>? {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) return null
            out.write(b)
            val bytes = out.toByteArray()
            val n = bytes.size
            if (n >= 4 && bytes[n - 4] == '\r'.code.toByte() && bytes[n - 3] == '\n'.code.toByte() && bytes[n - 2] == '\r'.code.toByte() && bytes[n - 1] == '\n'.code.toByte()) {
                return String(bytes, Charsets.UTF_8).trimEnd().split("\r\n")
            }
        }
    }

    private fun readLine(input: InputStream): String {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0 || b == '\n'.code) break
            if (b != '\r'.code) out.write(b)
        }
        return String(out.toByteArray(), Charsets.US_ASCII)
    }

    private fun readExactly(input: InputStream, size: Int): ByteArray {
        val buffer = ByteArray(size)
        var read = 0
        while (read < size) {
            val n = input.read(buffer, read, size - read)
            if (n < 0) break
            read += n
        }
        return buffer
    }

    private fun readChunked(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        while (true) {
            val size = readLine(input).substringBefore(';').trim().toInt(16)
            if (size == 0) {
                readLine(input)
                return out.toByteArray()
            }
            out.write(readExactly(input, size))
            readLine(input)
        }
    }

    companion object {
        const val TOKEN = "fake-device-token-0123456789abcdefghijklmnop"
        const val SESSION = "moa_session=fake-session-value"

        fun json(value: Any?): String = MiniJson.write(value)

        fun device(uploads: Int = 0) = mapOf(
            "id" to "dev-1", "name" to "시험 폰", "created_at" to "2026-11-28T00:00:00Z", "last_used_at" to null, "uploads" to uploads,
        )

        /** 정상 서버: 연결·확인·세션·올리기가 모두 되고, 올린 사진은 바로 인식이 끝나 거래 2건을 읽는다. */
        fun happy(request: Request): Response {
            val bearer = request.header("authorization") == "Bearer $TOKEN"
            return when {
                request.method == "POST" && request.path == "/api/devices/pair" -> Response(200, json(mapOf("device" to device(), "token" to TOKEN)))
                request.path == "/api/auth/status" ->
                    Response(200, json(mapOf("setup_required" to false, "authenticated" to (request.header("cookie")?.contains(SESSION) == true))))
                !bearer -> Response(401, json(mapOf("detail" to "로그인이 필요합니다.")))
                request.path == "/api/devices/me" -> Response(200, json(device()))
                request.method == "POST" && request.path == "/api/devices/session" ->
                    Response(200, json(mapOf("username" to "owner")), mapOf("Set-Cookie" to "$SESSION; HttpOnly; Max-Age=1209600; Path=/; SameSite=Strict"))
                request.method == "POST" && request.path == "/api/assets" -> Response(200, json(mapOf("items" to listOf(mapOf("id" to "asset-1")), "duplicates" to emptyList<Any>())))
                request.path.startsWith("/api/assets/") -> Response(200, json(mapOf("id" to request.path.substringAfterLast('/'), "analysis" to mapOf("state" to "done"))))
                request.path == "/api/trades" -> Response(200, json(mapOf("items" to emptyList<Any>(), "total" to 2)))
                else -> Response(401, json(mapOf("detail" to "로그인이 필요합니다.")))
            }
        }

        /** 토큰이 폐기된 서버: 토큰을 쓰는 요청은 모두 401. */
        fun revoked(request: Request): Response = when (request.path) {
            "/api/auth/status" -> Response(200, json(mapOf("setup_required" to false, "authenticated" to false)))
            else -> Response(401, json(mapOf("detail" to "로그인이 필요합니다.")))
        }

        /** 아무도 듣지 않는 포트(연결이 거절된다). */
        fun closedOrigin(): String {
            val probe = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
            val port = probe.localPort
            probe.close()
            return "http://127.0.0.1:$port"
        }
    }
}
