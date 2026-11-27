package com.maemaemoa.app.core

import java.time.LocalDateTime

/** 스크린샷 파일 이름에서 읽은 것: 찍은 앱(없으면 null)과 찍은 시각(읽을 수 없으면 null). */
data class ScreenshotInfo(val app: String?, val capturedAt: LocalDateTime?)

/**
 * 스크린샷 파일 이름 해석.
 *
 * - 갤럭시: `Screenshot_20261128_021500_M-STOCK.jpg`. 마지막 밑줄 다음이 앱 이름이고, 앱 이름에는 공백·한글·밑줄이
 *   들어갈 수 있다(`Screenshot_20261128_021500_키움 영웅문_S.jpg`의 앱은 `키움 영웅문_S`).
 * - 앱 이름이 없는 갤럭시 구버전: `Screenshot_20261128-021500.png`, `Screenshot_20261128_021500.jpg`.
 * - 다른 제조사: `Screenshot_2026-11-28-02-15-00.png`, `Screenshot_2026-11-28-02-15-00-123_com.foo.jpg`(앱 이름으로 보지 않는다).
 * 앱 이름을 읽지 못하면 app은 null이고, 설정에서는 "앱 이름 없음"으로 묶는다.
 */
object ScreenshotName {
    private val EXTENSIONS = setOf("jpg", "jpeg", "png", "webp")
    private val GALAXY = Regex("""^Screenshot_(\d{8})[_-](\d{6})(?:_(.+))?$""", RegexOption.IGNORE_CASE)
    private val DASHED = Regex("""^Screenshot_(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})(?:[-_].*)?$""", RegexOption.IGNORE_CASE)

    fun extension(fileName: String): String = fileName.substringAfterLast('.', "").lowercase()

    fun isImage(fileName: String): Boolean = extension(fileName) in EXTENSIONS

    fun parse(fileName: String): ScreenshotInfo {
        val base = fileName.substringBeforeLast('.')
        GALAXY.matchEntire(base)?.let { match ->
            val (day, time, app) = match.destructured
            val at = dateTime(day.substring(0, 4), day.substring(4, 6), day.substring(6, 8), time.substring(0, 2), time.substring(2, 4), time.substring(4, 6))
            return ScreenshotInfo(app.trim().ifEmpty { null }, at)
        }
        DASHED.matchEntire(base)?.let { match ->
            val (y, mo, d, h, mi, s) = match.destructured
            return ScreenshotInfo(null, dateTime(y, mo, d, h, mi, s))
        }
        return ScreenshotInfo(null, null)
    }

    private fun dateTime(y: String, mo: String, d: String, h: String, mi: String, s: String): LocalDateTime? =
        try {
            LocalDateTime.of(y.toInt(), mo.toInt(), d.toInt(), h.toInt(), mi.toInt(), s.toInt())
        } catch (_: Exception) {
            null
        }
}
