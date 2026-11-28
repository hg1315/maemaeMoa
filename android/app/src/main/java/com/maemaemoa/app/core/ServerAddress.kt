package com.maemaemoa.app.core

import java.net.URI

/**
 * 서버 주소 판정.
 *
 * - `https://`는 받는다.
 * - `http://`는 사설 주소(10.x, 172.16~31.x, 192.168.x, 127.x, ::1, fc00::/7), `localhost`, Tailscale 등이 쓰는
 *   100.64~127.x(공유 주소 공간)일 때만 경고와 함께 받는다. 공인 주소·도메인 이름의 http는 받지 않는다
 *   (비밀번호와 토큰이 평문으로 지나간다).
 * - 주소는 출처(scheme://host[:port])만 쓴다. 경로·쿼리·조각은 받지 않는다.
 */
object ServerAddress {
    sealed class Result {
        data class Ok(val origin: String, val warning: String?) : Result()
        /** httpNotAllowed: 모양은 맞지만 공인 주소의 http라 거절했다(연결 화면의 "http가 허용되지 않는 주소"). */
        data class Rejected(val reason: String, val httpNotAllowed: Boolean = false) : Result()
    }

    fun check(input: String): Result {
        val text = input.trim()
        if (text.isEmpty()) return Result.Rejected("서버 주소를 입력해 주세요.")
        val uri = try {
            URI(if ("://" in text) text else "https://$text")
        } catch (_: Exception) {
            return Result.Rejected("서버 주소의 모양이 올바르지 않습니다.")
        }
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase()?.removePrefix("[")?.removeSuffix("]")
        if (host.isNullOrEmpty() || (scheme != "https" && scheme != "http")) {
            return Result.Rejected("https:// 로 시작하는 서버 주소를 입력해 주세요.")
        }
        if (!uri.rawPath.isNullOrEmpty() && uri.rawPath != "/" || uri.rawQuery != null || uri.rawFragment != null || uri.rawUserInfo != null) {
            return Result.Rejected("서버 주소에는 경로를 붙이지 않습니다(예: https://nas.example.com).")
        }
        val port = if (uri.port == -1) "" else ":${uri.port}"
        val shownHost = if (':' in host) "[$host]" else host
        val origin = "$scheme://$shownHost$port"
        if (scheme == "https") return Result.Ok(origin, null)
        return if (isPrivate(host)) {
            Result.Ok(origin, "암호화되지 않은 http 주소입니다. 집 안 네트워크에서만 쓰고, 밖에서는 https 주소를 쓰세요.")
        } else {
            Result.Rejected("http 주소는 집 안의 사설 주소(192.168.x.x 등)일 때만 쓸 수 있습니다. https 주소를 입력해 주세요.", httpNotAllowed = true)
        }
    }

    fun isPrivate(host: String): Boolean {
        if (host == "localhost") return true
        ipv4(host)?.let { (a, b) ->
            return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 100 && b in 64..127)
        }
        if (':' in host) {
            val lower = host.lowercase()
            return lower == "::1" || lower.startsWith("fc") || lower.startsWith("fd")
        }
        return false
    }

    private fun ipv4(host: String): Pair<Int, Int>? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val numbers = parts.map { part -> part.toIntOrNull()?.takeIf { part.length in 1..3 && it in 0..255 } ?: return null }
        return numbers[0] to numbers[1]
    }
}
