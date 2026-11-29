package com.maemaemoa.app.core

/**
 * 이미지 저장소에서의 자리: (DATE_ADDED 초, MediaStore id) 순서에서 "이 다음부터".
 * 같은 초에 저장된 사진이 많아도 id로 이어 받으므로 쪽 경계에서 빠지거나 겹치지 않는다.
 */
data class ScanPosition(val addedSeconds: Long, val mediaId: Long) {
    companion object {
        /** seconds 초와 그 뒤에 저장된 모든 사진(그 초의 첫 사진부터). */
        fun from(seconds: Long) = ScanPosition(seconds, -1)
    }
}

/** 스캔 결과: 다음 시작점(초)과 본 것의 집계. */
data class ScanResult(val scannedUntilSeconds: Long, val stats: ScanStats)

/**
 * 스크린샷 폴더 후보를 쪽(page) 단위로 끝까지 훑는다. 안드로이드 API와 떨어진 순수 코드다.
 *
 * 한 번에 [pageSize]장씩 (DATE_ADDED, id) 순으로 받아, 받은 마지막 사진 다음부터 다시 받는다. 예전처럼 "오래된 500장"에서
 * 멈추지 않으므로, 같은 몇 초에 수백 장이 한꺼번에 저장돼도 그 뒤 스크린샷을 찾는다(AND-2). "지난 스샷도 올리기"의
 * 확인 창과 실제 작업도 같은 [olderScreenshots]를 써서 센 것과 넣는 것이 같다(AND-3).
 */
class ScreenshotScan(
    private val gallery: Gallery,
    private val pageSize: Int = PAGE_SIZE,
    private val maxPages: Int = MAX_PAGES,
) {
    /** fromSeconds 초부터 끝까지, 오래된 순으로 하나씩 넘긴다. */
    fun forEach(fromSeconds: Long, block: (ScreenshotCandidate) -> Unit) {
        var position = ScanPosition.from(fromSeconds.coerceAtLeast(0))
        repeat(maxPages) {
            val page = gallery.screenshotsAfter(position, pageSize)
            page.forEach(block)
            if (page.size < pageSize) return
            val last = page.last()
            val next = ScanPosition(last.dateAddedMillis / 1000, last.mediaId)
            // 저장소가 자리를 무시하고 같은 쪽을 돌려주면 끝없이 돌지 않게 멈춘다.
            if (next == position) return
            position = next
        }
    }

    /**
     * 새 스크린샷을 대기열에 넣고 다음 시작점(초)을 돌려준다. 시작점보다 [SLACK_SECONDS] 앞부터 다시 본다
     * (저장 중이던 사진은 늦게 보인다. 이미 넣었거나 처리한 사진은 대기열이 거른다).
     */
    fun addNew(queue: UploadQueue, settings: UploadSettings, scannedUntilSeconds: Long): Long =
        scanNew(queue, settings, scannedUntilSeconds, nowMillis = 0).scannedUntilSeconds

    /** [addNew]과 같고, 본 것을 이유별로 센 [ScanStats]도 돌려준다(진단 화면의 "마지막 스캔"). */
    fun scanNew(queue: UploadQueue, settings: UploadSettings, scannedUntilSeconds: Long, nowMillis: Long): ScanResult {
        var newest = scannedUntilSeconds
        val tally = Tally()
        val start = maxOf(scannedUntilSeconds, settings.pairedAtMillis / 1000) - SLACK_SECONDS
        forEach(start) { candidate ->
            val decision = UploadPolicy.decide(candidate, settings)
            tally.add(decision, added = decision == Decision.UPLOAD && queue.add(candidate))
            newest = maxOf(newest, candidate.dateAddedMillis / 1000)
        }
        return ScanResult(newest, tally.stats(nowMillis, manual = false))
    }

    /**
     * "지금 스캔": 연결한 뒤 저장된 스크린샷을 모두 보고 이유별로 센다. 대기열은 바꾸지 않는다
     * (대기열은 작업만 고친다. 실제로 넣고 올리는 것은 뒤따르는 작업이 한다).
     */
    fun preview(queue: UploadQueue, settings: UploadSettings, nowMillis: Long): ScanStats {
        val tally = Tally()
        forEach(settings.pairedAtMillis / 1000) { candidate ->
            val decision = UploadPolicy.decide(candidate, settings)
            tally.add(decision, added = decision == Decision.UPLOAD && !queue.hasSeen(candidate.mediaId))
        }
        return tally.stats(nowMillis, manual = true)
    }

    private class Tally {
        var found = 0
        var toUpload = 0
        var already = 0
        val excluded = LinkedHashMap<Decision, Int>()

        fun add(decision: Decision, added: Boolean) {
            found++
            when {
                decision != Decision.UPLOAD -> excluded[decision] = (excluded[decision] ?: 0) + 1
                added -> toUpload++
                else -> already++
            }
        }

        fun stats(nowMillis: Long, manual: Boolean) = ScanStats(nowMillis, manual, false, found, toUpload, already, excluded.toMap())
    }

    /** "지난 스샷도 올리기"로 넣을 사진: 고른 앱의 스크린샷 가운데 아직 대기열에 없고 처리하지 않은 것 전부. */
    fun olderScreenshots(queue: UploadQueue, settings: UploadSettings): List<ScreenshotCandidate> {
        val found = ArrayList<ScreenshotCandidate>()
        val paused = queue.all().filter {
            it.state == QueueItem.State.WAITING && !it.includeOlder && !UploadPolicy.canUpload(it, settings)
        }.mapTo(HashSet()) { it.mediaId }
        forEach(0) { candidate ->
            if (UploadPolicy.shouldUpload(candidate, settings, includeOlder = true) &&
                (!queue.hasSeen(candidate.mediaId) || candidate.mediaId in paused)) found += candidate
        }
        return found
    }

    companion object {
        const val PAGE_SIZE = 500

        /** 한 번에 보는 최대 쪽 수(500장 × 400 = 20만 장). 넘으면 다음 실행이 이어서 본다. */
        const val MAX_PAGES = 400

        const val SLACK_SECONDS = 120L
    }
}
