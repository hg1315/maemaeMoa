package com.maemaemoa.app.core

import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** 이미지 저장소(MediaStore)에서 찾은 사진 하나. relativePath는 "DCIM/Screenshots/"처럼 폴더 경로. */
data class ScreenshotCandidate(
    val mediaId: Long,
    val displayName: String,
    val relativePath: String,
    val dateAddedMillis: Long,
)

/** 자동 올리기 설정 중 "무엇을 올릴지"에 관한 것. */
data class UploadSettings(
    val enabled: Boolean,
    /** 사용자가 고른 앱 이름. 앱 이름 없는 파일은 [UploadPolicy.NO_APP] 키로 고른다. 처음에는 비어 있다(아무것도 안 올림). */
    val selectedApps: Set<String>,
    /** 기기를 연결한 시각. 이보다 먼저 저장된 스크린샷은 자동으로 올리지 않는다. */
    val pairedAtMillis: Long,
)

/**
 * 올릴지 말지 판정. 안드로이드 API와 떨어진 순수 코드다.
 *
 * 1. 스크린샷 폴더(`DCIM/Screenshots`, `Pictures/Screenshots`와 그 하위)의 이미지만. 카메라·다운로드 등은 어떤 설정에서도
 *    올리지 않는다. `Download/Screenshots`처럼 다운로드 아래에 같은 이름의 폴더가 있어도 올리지 않는다.
 * 2. 사용자가 고른 앱의 스크린샷만. 고른 앱이 없으면 아무것도 올리지 않는다.
 * 3. 연결한 시점 이후에 저장된 것만(지난 스샷 올리기를 누른 경우 [includeOlder]만 예외).
 */
object UploadPolicy {
    /** 앱 이름을 읽지 못한 스크린샷을 고를 때의 키. 실제 앱 이름은 비어 있지 않으므로 겹치지 않는다. */
    const val NO_APP = ""

    private val SCREENSHOT_ROOTS = setOf("dcim", "pictures")

    fun isScreenshotFolder(relativePath: String): Boolean {
        val parts = relativePath.replace('\\', '/').split('/').filter { it.isNotEmpty() }
        return parts.size >= 2 && parts[0].lowercase() in SCREENSHOT_ROOTS && parts[1].equals("Screenshots", ignoreCase = true)
    }

    fun appKey(displayName: String): String = ScreenshotName.parse(displayName).app ?: NO_APP

    fun shouldUpload(candidate: ScreenshotCandidate, settings: UploadSettings, includeOlder: Boolean = false): Boolean {
        if (!settings.enabled || settings.selectedApps.isEmpty()) return false
        if (!isScreenshotFolder(candidate.relativePath)) return false
        if (!ScreenshotName.isImage(candidate.displayName)) return false
        if (appKey(candidate.displayName) !in settings.selectedApps) return false
        if (!includeOlder && candidate.dateAddedMillis < settings.pairedAtMillis) return false
        return true
    }

    /** 올릴 때 함께 보내는 origin: {app, captured_at, path}. captured_at은 파일 이름의 시각(기기 시간대), 없으면 저장 시각. */
    fun origin(candidate: ScreenshotCandidate, zone: ZoneId): Map<String, String> {
        val info = ScreenshotName.parse(candidate.displayName)
        val captured = info.capturedAt ?: LocalDateTime.ofInstant(Instant.ofEpochMilli(candidate.dateAddedMillis), zone)
        val result = LinkedHashMap<String, String>()
        info.app?.let { result["app"] = it.take(200) }
        result["captured_at"] = captured.atZone(zone).withNano(0).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        result["path"] = candidate.relativePath.trimEnd('/').take(200)
        return result
    }
}
