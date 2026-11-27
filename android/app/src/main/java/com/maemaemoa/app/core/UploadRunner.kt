package com.maemaemoa.app.core

import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.time.ZoneId

/** 서버 쪽(실제로는 [MoaApi]). */
interface UploadServer {
    fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?): UploadResult
    fun analysisState(assetId: String): String?
    fun tradeCount(assetId: String): Int
}

/** 기기의 사진 저장소 쪽(실제로는 MediaStore). */
interface Gallery {
    /** sinceSeconds(DATE_ADDED, 초) 이후에 저장된 스크린샷 폴더 후보, 오래된 것부터. */
    fun screenshotsSince(sinceSeconds: Long): List<ScreenshotCandidate>

    /** 사진을 연다. 지워졌으면 FileNotFoundException. */
    fun open(item: QueueItem): InputStream
    fun mimeType(item: QueueItem): String
}

/** 사용자에게 알릴 일(실제로는 알림). */
interface RunEvents {
    fun analysisFinished(assetId: String, text: String)
    fun disconnected()
}

data class UploadReport(
    val uploaded: Int = 0,
    val duplicates: Int = 0,
    val dropped: Int = 0,
    val retrying: Int = 0,
    /** 401을 받아 멈췄다. 대기열은 그대로 남는다. */
    val stopped: Boolean = false,
)

/**
 * 자동 올리기 한 번의 순서: 찾기 → 올리기 → 인식 결과 확인. 안드로이드 API와 떨어진 순수 코드다.
 * 대기열은 호출한 쪽이 저장한다(save는 한 장 처리할 때마다 불러 중간에 꺼져도 진행이 남게 한다).
 */
class UploadRunner(
    private val server: UploadServer,
    private val gallery: Gallery,
    private val events: RunEvents,
    private val clock: () -> Long,
    private val zone: ZoneId,
) {
    /**
     * 새 스크린샷을 찾아 대기열에 넣고, 다음에 살펴볼 시작점(초)을 돌려준다.
     * 자동 올리기가 꺼졌거나 고른 앱이 없어도 시작점은 앞으로 간다. 그동안 찍은 스샷은 나중에 켜도 자동으로 올리지 않는다
     * (지난 스샷 올리기로만 올린다).
     */
    fun scan(queue: UploadQueue, settings: UploadSettings, scannedUntilSeconds: Long): Long {
        val start = maxOf(scannedUntilSeconds, settings.pairedAtMillis / 1000) - SCAN_SLACK_SECONDS
        val found = gallery.screenshotsSince(start.coerceAtLeast(0))
        found.filter { UploadPolicy.shouldUpload(it, settings) }.forEach { queue.add(it) }
        val newest = found.maxOfOrNull { it.dateAddedMillis / 1000 } ?: return scannedUntilSeconds
        return maxOf(scannedUntilSeconds, newest)
    }

    /** "지난 스샷도 올리기": 연결 전 것까지 고른 앱의 스크린샷을 넣는다. 넣은 장수를 돌려준다. */
    fun addOlder(queue: UploadQueue, settings: UploadSettings): Int =
        gallery.screenshotsSince(0).count { UploadPolicy.shouldUpload(it, settings, includeOlder = true) && queue.add(it) }

    /** 때가 된 사진을 올린다. 401을 받으면 그 자리에서 멈추고 [RunEvents.disconnected]를 부른다. */
    fun uploadDue(queue: UploadQueue, isStopped: () -> Boolean, save: () -> Unit): UploadReport {
        var report = UploadReport()
        for (item in queue.due(clock())) {
            if (isStopped()) break
            val outcome: Outcome
            var assetId: String? = null
            try {
                val result = gallery.open(item).use { input ->
                    val candidate = ScreenshotCandidate(item.mediaId, item.displayName, item.relativePath, item.dateAddedMillis)
                    server.upload(item.displayName, gallery.mimeType(item), input, UploadPolicy.origin(candidate, zone))
                }
                outcome = Outcome.DONE
                assetId = result.assetId
                report = if (result.assetId == null) report.copy(duplicates = report.duplicates + 1) else report.copy(uploaded = report.uploaded + 1)
            } catch (_: FileNotFoundException) {
                // 올리기 전에 지운 사진.
                queue.record(item.mediaId, Outcome.DROP, clock())
                report = report.copy(dropped = report.dropped + 1)
                save()
                continue
            } catch (error: ApiException) {
                val classified = RetryPolicy.classify(error.status)
                if (classified == Outcome.STOP) {
                    events.disconnected()
                    return report.copy(stopped = true)
                }
                queue.record(item.mediaId, classified, clock())
                report = if (classified == Outcome.DROP) report.copy(dropped = report.dropped + 1) else report.copy(retrying = report.retrying + 1)
                save()
                continue
            } catch (_: IOException) {
                queue.record(item.mediaId, Outcome.RETRY, clock())
                report = report.copy(retrying = report.retrying + 1)
                save()
                continue
            } catch (_: SecurityException) {
                // 사진 권한이 그사이 거두어졌다. 권한이 돌아오면 다시 시도한다.
                queue.record(item.mediaId, Outcome.RETRY, clock())
                report = report.copy(retrying = report.retrying + 1)
                save()
                continue
            }
            queue.record(item.mediaId, outcome, clock(), assetId)
            save()
        }
        return report
    }

    /**
     * 올린 사진의 인식이 끝났는지 본다. 끝난 것은 알리고 대기열에서 뺀다.
     * @return 401을 받았으면 false(연결이 끊겼다)
     */
    fun checkAnalysis(queue: UploadQueue, save: () -> Unit): Boolean {
        for (item in queue.awaitingAnalysis()) {
            val assetId = item.assetId ?: continue
            try {
                val state = server.analysisState(assetId)
                val trades = if (state == "done") server.tradeCount(assetId) else 0
                val text = Notices.forAnalysis(state, trades) ?: continue
                events.analysisFinished(assetId, text)
                queue.finish(item.mediaId)
                save()
            } catch (error: ApiException) {
                when (error.status) {
                    401 -> {
                        events.disconnected()
                        return false
                    }
                    // 웹에서 지운 사진이다.
                    404 -> {
                        queue.finish(item.mediaId)
                        save()
                    }
                    else -> return true
                }
            } catch (_: IOException) {
                return true
            }
        }
        if (queue.expireAnalysis(clock()).isNotEmpty()) save()
        return true
    }

    companion object {
        /** DATE_ADDED는 초 단위이고, 저장 중이던 사진은 늦게 보인다. 시작점보다 조금 앞부터 다시 본다(중복은 대기열이 거른다). */
        const val SCAN_SLACK_SECONDS = 120L
    }
}
