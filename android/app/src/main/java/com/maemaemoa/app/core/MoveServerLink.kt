package com.maemaemoa.app.core

import java.net.URI
import java.net.URLDecoder

/**
 * 서버 옮기기 원클릭 전환(계약 F37). 웹의 `변경 적용하기`가 `maemaemoa://move-server?to=<URL 인코딩한 출처>`를 연다.
 *
 * `to` 검사: https, 호스트 있음, 경로 없음(`/`만 허용), 쿼리·조각·사용자 정보 없음, 지금 출처와 다름.
 * 어긋나면 null(아무것도 바꾸지 않는다). `to`가 없거나 둘 이상이어도 null이다.
 */
object MoveServerLink {
    const val SCHEME_HOST = "maemaemoa://move-server"

    /** 이 앱 전용 주소인지(뒤의 `to`가 맞는지는 [target]이 본다). */
    fun isLink(url: String): Boolean {
        if (!url.regionMatches(0, SCHEME_HOST, 0, SCHEME_HOST.length, ignoreCase = true)) return false
        val rest = url.substring(SCHEME_HOST.length)
        return rest.isEmpty() || rest[0] == '?' || rest[0] == '/'
    }

    /** 옮겨 갈 출처(`https://host[:port]`, 호스트는 소문자). 올바르지 않으면 null. */
    fun target(url: String, currentOrigin: String): String? {
        if (!isLink(url)) return null
        val link = runCatching { URI(url) }.getOrNull() ?: return null
        if (link.rawFragment != null) return null
        val path = link.rawPath
        if (!path.isNullOrEmpty() && path != "/") return null
        val values = (link.rawQuery ?: return null).split('&')
            .filter { it.substringBefore('=') == "to" }
            .map { it.substringAfter('=', "") }
        if (values.size != 1) return null
        val raw = runCatching { URLDecoder.decode(values[0], "UTF-8") }.getOrNull()?.trim() ?: return null
        val origin = origin(raw) ?: return null
        if (Links.sameOrigin(currentOrigin, origin)) return null
        return origin
    }

    private fun origin(text: String): String? {
        if (text.isEmpty() || text.any { it.isWhitespace() || it.code < 0x21 }) return null
        val uri = runCatching { URI(text) }.getOrNull() ?: return null
        if (!"https".equals(uri.scheme, ignoreCase = true)) return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
        if ('?' in text || '#' in text) return null
        val path = uri.rawPath
        if (!path.isNullOrEmpty() && path != "/") return null
        val port = uri.port
        if (port == 0 || port > 65535) return null
        return "https://$host" + if (port == -1) "" else ":$port"
    }
}
