package com.maemaemoa.app.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** 이미지 저장소(MediaStore)에서 찾은 사진 하나. relativePath는 "DCIM/Screenshots/"처럼 폴더 경로. */
data class ScreenshotCandidate(
    val mediaId: Long,
    val displayName: String,
    val relativePath: String,
    val dateAddedMillis: Long,
    /** MediaStore.DATE_TAKEN(epoch 밀리초). 없던 기존 자료는 null로 읽는다. */
    val dateTakenMillis: Long? = null,
)

/** [UploadPolicy.decide]의 답. UPLOAD가 아니면 올리지 않는 까닭이다. */
enum class Decision {
    UPLOAD,
    /** 자동 올리기가 꺼져 있다. */
    AUTO_UPLOAD_OFF,
    /** 경로에 Screenshots가 들었지만 DCIM/Screenshots·Pictures/Screenshots가 아니다(예: Download/Screenshots). */
    OUTSIDE_FOLDER,
    NOT_IMAGE,
    /** 고르지 않은 앱(앱을 하나도 고르지 않았을 때 포함). */
    APP_NOT_PICKED,
    /** 연결·자동 올리기를 켬·그 앱을 고름 가운데 가장 늦은 시각보다 먼저 저장됐다. */
    BEFORE_START,
}

/** 자동 올리기 설정 중 "무엇을 올릴지"에 관한 것. */
data class UploadSettings(
    val enabled: Boolean,
    /**
     * 사용자가 고른 앱 → 고른 시각(밀리초). 앱 이름 없는 파일은 [UploadPolicy.NO_APP] 키로 고른다.
     * 처음에는 비어 있다(아무것도 안 올림). 고르기 전에 저장된 그 앱의 스크린샷은 자동으로 올리지 않는다.
     */
    val selectedApps: Map<String, Long>,
    /** 기기를 연결한 시각. 이보다 먼저 저장된 스크린샷은 자동으로 올리지 않는다. */
    val pairedAtMillis: Long,
    /** 자동 올리기를 마지막으로 켠 시각(0이면 처음부터 켜져 있었다). 켜기 전에 저장된 스크린샷은 자동으로 올리지 않는다. */
    val enabledSinceMillis: Long = 0,
)

/**
 * 올릴지 말지 판정. 안드로이드 API와 떨어진 순수 코드다.
 *
 * 1. 스크린샷 폴더(`DCIM/Screenshots`, `Pictures/Screenshots`와 그 하위)의 이미지만. 카메라·다운로드 등은 어떤 설정에서도
 *    올리지 않는다. `Download/Screenshots`처럼 다운로드 아래에 같은 이름의 폴더가 있어도 올리지 않는다.
 * 2. 사용자가 고른 앱의 스크린샷만. 고른 앱이 없으면 아무것도 올리지 않는다.
 * 3. 연결한 시각, 자동 올리기를 켠 시각, 그 앱을 고른 시각 가운데 가장 늦은 것 이후에 저장된 것만.
 *    스캔이 언제 돌았는지와 상관없이 이 시각들로만 판정한다(네트워크 조건 때문에 스캔이 늦게 돌아도 같은 답).
 *    "지난 스샷도 올리기"를 누른 경우([includeOlder])만 시각을 보지 않는다. 시각은 초 단위로 비교한다(DATE_ADDED가 초 단위).
 */
object UploadPolicy {
    private val SEOUL = ZoneId.of("Asia/Seoul")
    fun canUpload(item: QueueItem, settings: UploadSettings): Boolean = shouldUpload(
        ScreenshotCandidate(item.mediaId, item.displayName, item.relativePath, item.dateAddedMillis, item.dateTakenMillis), settings, item.includeOlder,
    )

    /** 앱 이름을 읽지 못한 스크린샷을 고를 때의 키. 실제 앱 이름은 비어 있지 않으므로 겹치지 않는다. */
    const val NO_APP = ""

    private val SCREENSHOT_ROOTS = setOf("dcim", "pictures")

    fun isScreenshotFolder(relativePath: String): Boolean {
        val parts = relativePath.replace('\\', '/').split('/').filter { it.isNotEmpty() }
        return parts.size >= 2 && parts[0].lowercase() in SCREENSHOT_ROOTS && parts[1].equals("Screenshots", ignoreCase = true)
    }

    fun appKey(displayName: String): String = ScreenshotName.parse(displayName).app ?: NO_APP

    fun shouldUpload(candidate: ScreenshotCandidate, settings: UploadSettings, includeOlder: Boolean = false): Boolean =
        decide(candidate, settings, includeOlder) == Decision.UPLOAD

    /** 올릴지와, 올리지 않는다면 그 까닭(진단 화면의 "제외한 이유별 수"). 검사 순서가 곧 까닭의 우선순위다. */
    fun decide(candidate: ScreenshotCandidate, settings: UploadSettings, includeOlder: Boolean = false): Decision {
        if (!settings.enabled) return Decision.AUTO_UPLOAD_OFF
        if (!isScreenshotFolder(candidate.relativePath)) return Decision.OUTSIDE_FOLDER
        if (!ScreenshotName.isImage(candidate.displayName)) return Decision.NOT_IMAGE
        val selectedAt = settings.selectedApps[appKey(candidate.displayName)] ?: return Decision.APP_NOT_PICKED
        if (includeOlder) return Decision.UPLOAD
        return if (candidate.dateAddedMillis / 1000 >= startOf(settings, selectedAt) / 1000) Decision.UPLOAD else Decision.BEFORE_START
    }

    /** 그 앱의 스크린샷을 자동으로 올리기 시작하는 시각: 연결·켬·고름 가운데 가장 늦은 것. */
    fun startOf(settings: UploadSettings, selectedAtMillis: Long): Long =
        maxOf(settings.pairedAtMillis, settings.enabledSinceMillis, selectedAtMillis)

    /** origin 시각은 DATE_TAKEN → DATE_ADDED 메타데이터만 사용한다. 파일명은 앱 구분에만 쓴다. */
    fun origin(candidate: ScreenshotCandidate, zone: ZoneId, uploadedOn: LocalDate = LocalDate.now(SEOUL)): Map<String, String> {
        val info = ScreenshotName.parse(candidate.displayName)
        val captured = metadataTime(candidate.dateTakenMillis, zone, uploadedOn)
            ?: metadataTime(candidate.dateAddedMillis, zone, uploadedOn)
        val result = LinkedHashMap<String, String>()
        info.app?.let { result["app"] = it.take(200) }
        captured?.let { result["captured_at"] = it.withNano(0).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME) }
        result["path"] = candidate.relativePath.trimEnd('/').take(200)
        return result
    }

    private fun metadataTime(millis: Long?, zone: ZoneId, uploadedOn: LocalDate): ZonedDateTime? {
        if (millis == null || millis <= 0) return null
        return try {
            val instant = Instant.ofEpochMilli(millis)
            val day = instant.atZone(SEOUL).toLocalDate()
            // 출력 시간대와 무관하게 서버와 같은 한국 달력 날짜로 판정한다. 당일 시각 오차는 허용한다.
            instant.atZone(zone).takeIf { day.year in 1900..9999 && !day.isAfter(uploadedOn) }
        } catch (_: java.time.DateTimeException) {
            null
        }
    }
}
