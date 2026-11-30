package com.maemaemoa.app.core

import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.time.ZoneId

/** 서버 쪽(실제로는 [MoaApi]). */
interface UploadServer {
    /** kind가 있으면 metadata {"kind": kind}로 함께 보낸다(F20 분류·공유로 고른 유형). */
    fun upload(fileName: String, mimeType: String, input: InputStream, origin: Map<String, String>?, kind: String?): UploadResult
    fun analysisState(assetId: String): String?
    fun tradeCount(assetId: String): Int
}

/** 기기의 사진 저장소 쪽(실제로는 MediaStore). */
interface Gallery {
    /** 스크린샷 폴더 후보를 (DATE_ADDED, id) 순으로 after 다음부터 최대 limit장. */
    fun screenshotsAfter(after: ScanPosition, limit: Int): List<ScreenshotCandidate>

    /** 사진을 연다. 지워졌으면 FileNotFoundException. */
    fun open(item: QueueItem): InputStream
    fun mimeType(item: QueueItem): String
}

/** 사용자에게 알릴 일(실제로는 알림). */
interface RunEvents {
    fun analysisFinished(assetId: String, text: String)
    fun disconnected()

    /** 오래 올리지 못한 사진 수가 바뀌었다(0이면 다 올라갔다). 새로 오래된 사진이 생길 때와 0이 될 때만 부른다. */
    fun stalled(count: Int)
}

data class UploadReport(
    val uploaded: Int = 0,
    val duplicates: Int = 0,
    val dropped: Int = 0,
    val retrying: Int = 0,
    /** 401을 받아 멈췄다. 대기열은 그대로 남는다. */
    val stopped: Boolean = false,
    /** 이번에 마지막으로 실패한 까닭 한 줄("HTTP 503", "연결 안 됨", "사진 파일 없음" 같은 분류만). */
    val lastFailure: String? = null,
    /** 사용자 정책 또는 사진 권한 때문에 쉬는 중이다. 실패·재시도 횟수에 더하지 않는다. */
    val paused: Boolean = false,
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
    private val scanner = ScreenshotScan(gallery)

    /**
     * 새 스크린샷을 찾아 대기열에 넣고, 다음에 살펴볼 시작점(초)을 돌려준다.
     * 무엇을 넣을지는 [UploadPolicy.shouldUpload]가 연결·켬·고름 시각으로 정하므로, 스캔이 늦게 돌아도 답이 같다.
     */
    fun scan(queue: UploadQueue, settings: UploadSettings, scannedUntilSeconds: Long): Long =
        scanner.addNew(queue, settings, scannedUntilSeconds)

    /** [scan]과 같고, 본 것을 이유별로 센 집계도 돌려준다. */
    fun scanWithStats(queue: UploadQueue, settings: UploadSettings, scannedUntilSeconds: Long): ScanResult =
        scanner.scanNew(queue, settings, scannedUntilSeconds, clock())

    /** "지난 스샷도 올리기": 고른 앱의 스크린샷을 시각과 상관없이 넣는다. 넣은 장수를 돌려준다(확인 창이 센 수와 같다). */
    fun addOlder(queue: UploadQueue, settings: UploadSettings): Int {
        return scanner.olderScreenshots(queue, settings).count { candidate ->
            queue.approveOlder(candidate.mediaId) || queue.add(candidate, includeOlder = true)
        }
    }

    /**
     * 때가 된 사진을 올린다. 401을 받으면 그 자리에서 멈추고 [RunEvents.disconnected]를 부른다.
     * 한 장이라도 올라가면 서버가 다시 응답하는 것이므로, 다시 시도를 기다리던 사진도 이번에 함께 올린다.
     * 끝나면 오래 올리지 못한 사진이 새로 생겼는지 보고 [RunEvents.stalled]로 알린다(포기하지 않는다).
     */
    fun uploadDue(
        queue: UploadQueue, isStopped: () -> Boolean,
        currentSettings: (() -> UploadSettings)? = null,
        photoAccess: () -> PhotoAccess = { PhotoAccess.FULL },
        /** 자동 올리기 항목을 지금 보내도 되는가(Wi-Fi 전용인데 데이터 통신이면 false). 사용자가 고른 올리기는 보지 않는다. */
        autoAllowed: () -> Boolean = { true },
        save: () -> Unit,
    ): UploadReport {
        var report = UploadReport()
        val hadStalled = queue.stalledCount() > 0
        val tried = HashSet<Long>()
        fun eligible(item: QueueItem): Boolean = canSend(item, photoAccess(), currentSettings?.invoke(), autoAllowed())
        while (!isStopped()) {
            if (photoAccess() == PhotoAccess.NONE && queue.due(clock()).none { it.manual && it.source != null && it.mediaId !in tried }) {
                return report.copy(paused = true)
            }
            val item = queue.due(clock()).firstOrNull { it.mediaId !in tried } ?: break
            tried += item.mediaId
            if (!eligible(item)) {
                report = report.copy(paused = true)
                continue
            }
            val outcome: Outcome
            var assetId: String? = null
            try {
                val result = gallery.open(item).use { input ->
                    // 파일을 여는 사이 권한·설정이 바뀐 경우도 전송 전에 다시 확인한다.
                    if (isStopped() || !eligible(item)) return report.copy(paused = true)
                    val candidate = ScreenshotCandidate(item.mediaId, item.displayName, item.relativePath,
                        item.dateAddedMillis, item.dateTakenMillis)
                    val uploadedOn = java.time.Instant.ofEpochMilli(clock()).atZone(ZoneId.of("Asia/Seoul")).toLocalDate()
                    server.upload(item.displayName, gallery.mimeType(item), input, UploadPolicy.origin(candidate, zone, uploadedOn), item.kind)
                }
                outcome = Outcome.DONE
                assetId = result.assetId
                report = if (result.assetId == null) report.copy(duplicates = report.duplicates + 1) else report.copy(uploaded = report.uploaded + 1)
            } catch (_: FileNotFoundException) {
                // 올리기 전에 지운 사진.
                queue.record(item.mediaId, Outcome.DROP, clock())
                report = report.copy(dropped = report.dropped + 1, lastFailure = "사진 파일 없음(지워짐)")
                save()
                continue
            } catch (error: ApiException) {
                val classified = RetryPolicy.classify(error.status)
                if (classified == Outcome.STOP) {
                    events.disconnected()
                    return report.copy(stopped = true, lastFailure = Failures.short(error))
                }
                queue.record(item.mediaId, classified, clock())
                report = if (classified == Outcome.DROP) report.copy(dropped = report.dropped + 1) else report.copy(retrying = report.retrying + 1)
                report = report.copy(lastFailure = Failures.short(error))
                save()
                continue
            } catch (error: IOException) {
                queue.record(item.mediaId, Outcome.RETRY, clock())
                report = report.copy(retrying = report.retrying + 1, lastFailure = Failures.short(error))
                save()
                continue
            } catch (_: MiniJson.ParseError) {
                // 200으로 답했지만 매매모아의 응답이 아니다(Wi-Fi 로그인 페이지, 다른 서버). 작업이 죽지 않게 다시 시도로 다룬다.
                queue.record(item.mediaId, Outcome.RETRY, clock())
                report = report.copy(retrying = report.retrying + 1, lastFailure = Failures.label(Failure.NOT_MOA))
                save()
                continue
            } catch (_: SecurityException) {
                // 권한 거절은 서버 실패가 아니다. 대기열과 재시도 횟수를 그대로 보존한다.
                return report.copy(paused = true)
            }
            queue.record(item.mediaId, outcome, clock(), assetId)
            queue.wake(clock(), except = tried)
            save()
        }
        val newlyStalled = queue.needsWarning().filter(::eligible)
        if (newlyStalled.isNotEmpty()) {
            queue.markWarned(newlyStalled)
            events.stalled(queue.all().count { it.state == QueueItem.State.WAITING && RetryPolicy.shouldWarn(it.attempts) && eligible(it) })
            save()
        } else if (hadStalled && queue.stalledCount() == 0) {
            events.stalled(0)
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
            } catch (_: MiniJson.ParseError) {
                return true
            }
        }
        if (queue.expireAnalysis(clock()).isNotEmpty()) save()
        return true
    }

    companion object {
        /**
         * 이 항목을 지금 보내도 되는가.
         * - 사용자가 분류·공유로 고른 올리기(kind 있음): 자동 올리기 설정·앱 선택·시각·Wi-Fi와 관계없다. 갤러리 원본은 사진 권한
         *   (전체 또는 '선택한 사진만')이 있어야 열 수 있고, 앱 폴더 파일·앱 전용 사본은 권한 없이 연다.
         * - 자동 올리기: 전체 사진 접근, 지금 보내도 되는 네트워크, 현재 정책([UploadPolicy.canUpload])을 모두 지켜야 한다.
         */
        fun canSend(item: QueueItem, access: PhotoAccess, settings: UploadSettings?, autoAllowed: Boolean): Boolean =
            if (item.manual) {
                item.source != null || access != PhotoAccess.NONE
            } else {
                access == PhotoAccess.FULL && autoAllowed && (settings?.let { UploadPolicy.canUpload(item, it) } ?: true)
            }
    }
}
