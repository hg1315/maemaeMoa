package com.maemaemoa.app.core

import java.net.URI

/** 알림 문구. 금액·종목은 쓰지 않는다(잠금 화면에 보인다). */
object Notices {
    const val TITLE = "매매모아"

    /** 인식 상태가 끝났으면 알릴 문장, 아직이면 null. */
    fun forAnalysis(state: String?, trades: Int): String? = when (state) {
        "done" -> if (trades > 0) "거래 ${trades}건을 읽었습니다" else "거래를 찾지 못했습니다"
        "failed" -> "캡처를 올렸습니다. 자동 인식은 하지 못했습니다"
        "skipped" -> "캡처를 올렸습니다. 서버의 자동 인식이 꺼져 있습니다"
        else -> null
    }

    const val DISCONNECTED = "서버와의 연결이 끊겼습니다. 앱을 열어 다시 연결해 주세요"

    /** 오래 올리지 못한 사진(버리지 않고 계속 시도한다). */
    fun stalled(count: Int): String = "사진 ${count}장을 아직 올리지 못했습니다. 서버가 켜져 있는지 확인해 주세요. 계속 다시 시도합니다"
}

/** 본 화면 윗줄에 보이는 자동 올리기 상태 한 줄. */
object StatusLine {
    fun of(autoUpload: Boolean, selectedApps: Int, access: PhotoAccess, waiting: Int): String = when {
        !autoUpload -> "자동 올리기 꺼짐"
        access == PhotoAccess.NONE -> "사진 권한 필요"
        access == PhotoAccess.PARTIAL -> "사진 권한: 선택한 사진만"
        selectedApps == 0 -> "올릴 앱을 고르세요"
        waiting > 0 -> "${waiting}장 올리는 중"
        else -> "자동 올리기 켜짐"
    }
}

/** WebView가 열 주소와 밖으로 보낼 주소. */
object Links {
    private val ASSET_HASH = Regex("""^#/asset/[A-Za-z0-9_-]{1,64}$""")

    /** 연결한 서버와 같은 출처(scheme·host·port)인지. */
    fun sameOrigin(origin: String, url: String): Boolean {
        val a = parts(origin) ?: return false
        val b = parts(url) ?: return false
        return a == b
    }

    /** 다른 출처 중 기본 브라우저로 넘겨도 되는 것(http·https만; intent:·file:·javascript: 등은 막는다). */
    fun openExternally(url: String): Boolean {
        val scheme = runCatching { URI(url).scheme?.lowercase() }.getOrNull()
        return scheme == "https" || scheme == "http"
    }

    fun assetHash(assetId: String): String = "#/asset/$assetId"

    /** 알림에서 받은 화면 경로가 안전한 모양인지(사진 상세 하나만 허용). */
    fun isSafeHash(hash: String?): Boolean = hash != null && ASSET_HASH.matches(hash)

    private fun parts(url: String): Triple<String, String, Int>? = try {
        val uri = URI(url)
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        val port = when {
            uri.port != -1 -> uri.port
            scheme == "https" -> 443
            scheme == "http" -> 80
            else -> return null
        }
        Triple(scheme, host, port)
    } catch (_: Exception) {
        null
    }
}

/** 설정 화면의 "올릴 앱" 한 줄. key가 [UploadPolicy.NO_APP]이면 "앱 이름 없음". */
data class AppChoice(val key: String, val count: Int, val selected: Boolean)

object AppChoices {
    /** 최근 스크린샷에서 보인 앱(많이 찍은 순)과, 이미 골랐지만 최근에 보이지 않은 앱. */
    fun from(recent: List<ScreenshotCandidate>, selected: Set<String>): List<AppChoice> {
        val counts = recent.filter { UploadPolicy.isScreenshotFolder(it.relativePath) && ScreenshotName.isImage(it.displayName) }
            .groupingBy { UploadPolicy.appKey(it.displayName) }
            .eachCount()
        val seen = counts.entries
            .sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key == UploadPolicy.NO_APP }.thenBy { it.key.lowercase() })
            .map { AppChoice(it.key, it.value, it.key in selected) }
        val missing = selected.filter { it !in counts }.sorted().map { AppChoice(it, 0, true) }
        return seen + missing
    }
}

/** 안드로이드 9 이하의 MediaStore DATA(절대 경로)를 10 이상의 RELATIVE_PATH 모양("DCIM/Screenshots/")으로 바꾼다. */
object MediaPaths {
    fun relativeFromAbsolute(absolutePath: String, storageRoot: String): String {
        val folder = absolutePath.replace('\\', '/').substringBeforeLast('/', "")
        val root = storageRoot.replace('\\', '/').trimEnd('/')
        val relative = if (root.isNotEmpty() && folder.startsWith("$root/")) folder.removePrefix("$root/") else folder.trimStart('/')
        return if (relative.isEmpty()) "" else "$relative/"
    }
}
