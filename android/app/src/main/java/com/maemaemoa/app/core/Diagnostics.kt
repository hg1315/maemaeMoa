package com.maemaemoa.app.core

import java.io.IOException
import java.net.SocketTimeoutException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import javax.net.ssl.SSLException

/** 서버에 묻다가 실패한 까닭의 분류(사람에게 읽어 줄 수 있는 정도만, 내부 문장·경로는 담지 않는다). */
enum class Failure { UNREACHABLE, TIMEOUT, TLS, NOT_MOA, HTTP, OTHER }

/** 서버에 마지막으로 물었을 때: 응답 코드(받았으면) 또는 닿지 못한 까닭. */
data class ServerCheck(val atMillis: Long, val status: Int?, val failure: Failure?)

/** 마지막 올리기 실패 한 줄("HTTP 503", "연결 안 됨" 같은 분류만). */
data class FailureNote(val atMillis: Long, val text: String)

object Failures {
    fun kind(error: Throwable): Failure = when (error) {
        is ApiException -> Failure.HTTP
        is MiniJson.ParseError -> Failure.NOT_MOA
        is SSLException -> Failure.TLS
        is SocketTimeoutException -> Failure.TIMEOUT
        is IOException -> Failure.UNREACHABLE
        else -> Failure.OTHER
    }

    fun label(failure: Failure?): String = when (failure) {
        Failure.UNREACHABLE -> "연결 안 됨"
        Failure.TIMEOUT -> "시간 초과"
        Failure.TLS -> "인증서 문제"
        Failure.NOT_MOA -> "매매모아 응답 아님"
        Failure.HTTP -> "HTTP 오류"
        Failure.OTHER, null -> "알 수 없는 오류"
    }

    /** 진단에 남기는 한 줄. HTTP 응답이면 코드만. */
    fun short(error: Throwable): String = if (error is ApiException) "HTTP ${error.status}" else label(kind(error))
}

/** 연결 화면에 보여 줄 실패 이유: 분류(사용자가 그대로 읽어 줄 짧은 말)와 무엇을 해 볼지. */
data class PairFailure(val category: String, val advice: String) {
    override fun toString() = "$category\n$advice"
}

object PairErrors {
    const val UNREACHABLE = "주소에 닿지 않음"
    const val NOT_MOA = "서버는 닿았지만 매매모아가 아님"
    const val WRONG_LOGIN = "아이디·비밀번호 틀림"
    const val RATE_LIMITED = "시도 제한"
    const val HTTP_NOT_ALLOWED = "http가 허용되지 않는 주소"
    const val BAD_ADDRESS = "주소 모양이 틀림"
    const val TIMEOUT = "응답 없음(시간 초과)"
    const val TLS = "인증서 문제"
    const val REFUSED = "서버가 연결을 받지 않음"
    const val TOO_MANY_DEVICES = "연결한 기기가 너무 많음"
    const val OLD_SERVER = "서버가 기기 연결을 모르는 버전"
    const val SERVER_ERROR = "서버 오류"

    /** 주소를 보내기 전에 거절한 경우. */
    fun address(rejection: ServerAddress.Result.Rejected): PairFailure =
        PairFailure(if (rejection.httpNotAllowed) HTTP_NOT_ALLOWED else BAD_ADDRESS, rejection.reason)

    fun describe(error: Throwable): PairFailure = when (error) {
        is ApiException -> http(error)
        is MiniJson.ParseError -> PairFailure(NOT_MOA, "서버가 답했지만 매매모아의 응답이 아닙니다. 주소와 포트(예: :8765)를 확인해 주세요.")
        is SSLException -> PairFailure(TLS, "서버의 인증서를 확인하지 못했습니다. 공인 인증서가 있는 https 주소를 쓰거나, 집 안에서는 http://주소:포트를 써 주세요.")
        is SocketTimeoutException -> PairFailure(TIMEOUT, "서버가 제때 답하지 않았습니다. 같은 Wi-Fi(또는 Tailscale)인지, 서버가 켜져 있는지 확인해 주세요.")
        is IOException -> PairFailure(
            UNREACHABLE,
            "폰과 서버가 같은 Wi-Fi(또는 Tailscale)에 있는지, 주소와 포트가 맞는지, 서버가 켜져 있는지 확인해 주세요. PC 서버는 .\\start.ps1 -Lan으로 켜야 폰에서 열립니다.",
        )
        else -> PairFailure(UNREACHABLE, "연결하지 못했습니다. 다시 해 보세요.")
    }

    private fun http(error: ApiException): PairFailure {
        val status = error.status
        val server = if (error.fromServer) " 서버의 말: ${error.detail}" else ""
        return when {
            status in 300..399 -> PairFailure(NOT_MOA, "서버가 다른 주소로 보냈습니다(HTTP $status). 매매모아 서버 주소인지, http와 https가 맞는지 확인해 주세요.")
            !error.fromServer -> PairFailure(NOT_MOA, "서버가 답했지만 매매모아의 응답이 아닙니다(HTTP $status). 주소와 포트를 확인해 주세요.")
            status == 401 -> PairFailure(WRONG_LOGIN, "웹에서 로그인할 때와 같은 사용자 이름과 비밀번호를 넣어 주세요.")
            status == 429 -> PairFailure(RATE_LIMITED, "여러 번 틀려 잠시 막혔습니다. 잠시 뒤에 다시 해 보세요.$server")
            status == 409 -> PairFailure(TOO_MANY_DEVICES, "웹의 기기 목록에서 쓰지 않는 기기를 지운 뒤 다시 해 보세요.$server")
            status == 404 -> PairFailure(OLD_SERVER, "매매모아 서버이지만 기기 연결을 지원하지 않는 버전입니다. 서버를 새 버전으로 바꿔 주세요.")
            status >= 500 -> PairFailure(SERVER_ERROR, "서버에 오류가 났습니다(HTTP $status). 잠시 뒤에 다시 해 보세요.")
            else -> PairFailure(REFUSED, "HTTP $status.$server")
        }
    }
}

/**
 * 한 번의 스캔에서 본 것. 찾은 스크린샷(경로에 Screenshots가 든 이미지) 수, 조건에 맞은 수, 제외한 이유별 수.
 * [manual]은 설정 화면의 "지금 스캔"으로 본 것(작업이 본 것과 구분한다).
 */
data class ScanStats(
    val atMillis: Long,
    val manual: Boolean,
    val permissionMissing: Boolean = false,
    val found: Int = 0,
    /** 조건에 맞고 아직 대기열에 없던 것(작업은 넣었고, 지금 스캔은 넣을 것). */
    val toUpload: Int = 0,
    /** 조건에 맞지만 이미 대기열에 있거나 처리한 것. */
    val alreadyHandled: Int = 0,
    val excluded: Map<Decision, Int> = emptyMap(),
) {
    val matched: Int get() = toUpload + alreadyHandled

    fun serialize(): String = MiniJson.write(
        mapOf(
            "at" to atMillis, "manual" to manual, "no_permission" to permissionMissing, "found" to found,
            "to_upload" to toUpload, "already" to alreadyHandled, "excluded" to excluded.mapKeys { it.key.name },
        ),
    )

    companion object {
        fun permissionMissing(atMillis: Long, manual: Boolean) = ScanStats(atMillis, manual, permissionMissing = true)

        fun deserialize(text: String?): ScanStats? {
            if (text.isNullOrBlank()) return null
            return try {
                val json = MiniJson.parseObject(text)
                ScanStats(
                    atMillis = json.long("at") ?: return null,
                    manual = json["manual"] == true,
                    permissionMissing = json["no_permission"] == true,
                    found = (json.long("found") ?: 0).toInt(),
                    toUpload = (json.long("to_upload") ?: 0).toInt(),
                    alreadyHandled = (json.long("already") ?: 0).toInt(),
                    excluded = json.obj("excluded").orEmpty().mapNotNull { (key, value) ->
                        val decision = runCatching { Decision.valueOf(key) }.getOrNull() ?: return@mapNotNull null
                        decision to ((value as? Number)?.toInt() ?: 0)
                    }.toMap(),
                )
            } catch (_: MiniJson.ParseError) {
                null
            }
        }
    }
}

/** 진단 화면의 최근 스크린샷 한 장: 파일 이름에서 읽은 앱(없으면 null), 폴더(상대 경로), 숫자를 가린 파일 이름 꼴. */
data class RecentShot(val app: String?, val folder: String, val pattern: String)

/** 진단 내용을 만드는 데 필요한 것. 토큰·비밀번호·금액·전체 경로는 들어 있지 않다. */
data class DiagSnapshot(
    val nowMillis: Long,
    val appVersion: String,
    val androidVersion: String,
    val device: String,
    val server: String,
    val deviceName: String,
    val disconnected: Boolean,
    val lastServer: ServerCheck?,
    val photoAccess: PhotoAccess,
    /** null이면 알림 권한이 따로 없는 안드로이드(12 이하). */
    val notificationsAllowed: Boolean?,
    val autoUpload: Boolean,
    val wifiOnly: Boolean,
    val selectedApps: List<String>,
    val batteryExempt: Boolean,
    /** 감지 작업이 마지막으로 본 것(새로 저장된 것과 그 앞 2분만 본다). */
    val autoScan: ScanStats?,
    /** "지금 스캔"으로 마지막으로 본 것(연결한 뒤 저장된 것 전부). */
    val manualScan: ScanStats?,
    val waiting: Int,
    val awaitingAnalysis: Int,
    val stalled: Int,
    val lastFailure: FailureNote?,
    val recent: List<RecentShot>,
)

/** 진단 글. 화면에 보이는 것과 "진단 내용 복사"로 복사되는 것이 같다. */
object DiagnosticsReport {
    private val DIGIT = Regex("[0-9]")

    /** 파일 이름의 숫자를 가린다(찍은 시각이 드러나지 않게, 이름 꼴만 보이게). */
    fun pattern(displayName: String): String = DIGIT.replace(displayName, "#")

    fun recent(candidates: List<ScreenshotCandidate>, limit: Int = 5): List<RecentShot> =
        candidates.take(limit).map { RecentShot(ScreenshotName.parse(it.displayName).app, it.relativePath.trimEnd('/'), pattern(it.displayName)) }

    fun appName(key: String): String = if (key == UploadPolicy.NO_APP) "앱 이름 없음" else key

    fun render(s: DiagSnapshot, zone: ZoneId): String {
        val time = DateTimeFormatter.ofPattern("M월 d일 HH:mm:ss").withZone(zone)
        fun at(millis: Long) = time.format(Instant.ofEpochMilli(millis))
        val lines = ArrayList<String>()
        lines += "[매매모아 진단] ${at(s.nowMillis)}"
        lines += "앱 ${s.appVersion} · ${s.androidVersion} · ${s.device}"
        lines += "서버: ${s.server} · 기기 이름: ${s.deviceName}"
        lines += "연결: " + connection(s, ::at)
        lines += "사진 권한: " + when (s.photoAccess) {
            PhotoAccess.FULL -> "전체 허용"
            PhotoAccess.PARTIAL -> "선택한 사진만(새 스크린샷을 볼 수 없음)"
            PhotoAccess.NONE -> "없음"
        }
        lines += "알림 권한: " + when (s.notificationsAllowed) {
            true -> "허용"
            false -> "꺼짐"
            null -> "필요 없음(안드로이드 12 이하)"
        }
        lines += "자동 올리기: ${if (s.autoUpload) "켜짐" else "꺼짐"} · Wi-Fi에서만: ${if (s.wifiOnly) "예" else "아니오"}"
        lines += "고른 앱: " + if (s.selectedApps.isEmpty()) "없음(아무것도 올리지 않음)" else s.selectedApps.joinToString(", ") { appName(it) }
        lines += "절전 예외: ${if (s.batteryExempt) "예" else "아니오(배터리 최적화 켜짐)"}"
        lines += "자동 스캔(새 것만 봄): " + scan(s.autoScan, ::at)
        lines += "지금 스캔(연결 뒤 전부): " + scan(s.manualScan, ::at)
        lines += "대기열: 올릴 사진 ${s.waiting} · 인식 기다림 ${s.awaitingAnalysis} · 오래 못 올림 ${s.stalled}"
        lines += "마지막 실패: " + (s.lastFailure?.let { "${at(it.atMillis)} ${it.text}" } ?: "없음")
        lines += "최근 스크린샷(앱 · 폴더 · 이름 꼴):"
        if (s.recent.isEmpty()) {
            lines += "  없음" + if (s.photoAccess == PhotoAccess.FULL) "" else "(사진 권한이 없어 볼 수 없음)"
        } else {
            s.recent.forEachIndexed { index, shot ->
                lines += "  ${index + 1}. ${shot.app ?: "앱 이름 없음"} · ${shot.folder.ifEmpty { "(폴더 모름)" }} · ${shot.pattern}"
            }
        }
        return lines.joinToString("\n")
    }

    private fun connection(s: DiagSnapshot, at: (Long) -> String): String {
        val check = s.lastServer ?: return if (s.disconnected) "끊김(다시 연결 필요) · 확인한 적 없음" else "아직 확인한 적 없음"
        val result = when {
            check.status == 401 -> "응답 401(토큰이 폐기됨: 다시 연결 필요)"
            check.status != null && check.status in 200..299 -> "응답 ${check.status}(정상)"
            check.status != null -> "응답 ${check.status}"
            else -> Failures.label(check.failure)
        }
        val state = if (s.disconnected) "끊김(다시 연결 필요) · " else ""
        return "${state}마지막 확인 ${at(check.atMillis)} · $result"
    }

    private fun scan(stats: ScanStats?, at: (Long) -> String): String {
        stats ?: return "아직 없음"
        if (stats.permissionMissing) return "${at(stats.atMillis)} · 사진 권한이 없어 보지 못함"
        val reasons = listOf(
            Decision.APP_NOT_PICKED to "고르지 않은 앱",
            Decision.BEFORE_START to "연결·켬·고름 전",
            Decision.OUTSIDE_FOLDER to "폴더 밖",
            Decision.NOT_IMAGE to "이미지 아님",
            Decision.AUTO_UPLOAD_OFF to "자동 올리기 꺼짐",
        ).mapNotNull { (decision, label) -> stats.excluded[decision]?.takeIf { it > 0 }?.let { "$label $it" } }
        return "${at(stats.atMillis)} · 찾음 ${stats.found} · 조건에 맞음 ${stats.matched}" +
            "(새로 올릴 것 ${stats.toUpload}, 이미 대기·처리 ${stats.alreadyHandled})" +
            " · 제외: " + reasons.ifEmpty { listOf("없음") }.joinToString(", ")
    }
}
