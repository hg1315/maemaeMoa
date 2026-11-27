package com.maemaemoa.app

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.maemaemoa.app.core.Gallery
import com.maemaemoa.app.core.MoaApi
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.QueueItem
import com.maemaemoa.app.core.RunEvents
import com.maemaemoa.app.core.ScreenshotCandidate
import com.maemaemoa.app.core.UploadRunner
import java.io.FileNotFoundException
import java.io.InputStream
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/**
 * 자동 올리기 한 번. 트리거·주기·다시 시도 작업이 모두 이 작업을 부르고, 한 번에 하나만 돈다.
 * 로그를 남기지 않는다(파일 이름에 앱 이름이, 응답에 거래 내용이 있을 수 있다).
 */
class UploadWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val context = applicationContext
        if (inputData.getBoolean(Scheduler.KEY_WATCH, false)) Scheduler.rearmWatch(context)
        try {
            if (!LOCK.tryLock(9, TimeUnit.MINUTES)) return Result.success()
            try {
                runOnce(context)
            } finally {
                LOCK.unlock()
            }
        } catch (_: InterruptedException) {
            // 시스템이 작업을 멈췄다. 대기열은 한 장마다 저장했으므로 다음 실행이 이어 간다.
            Thread.currentThread().interrupt()
        }
        return Result.success()
    }

    private fun runOnce(context: Context) {
        val connection = ConnectionStore(context).load() ?: return
        val settings = AppSettings(context)
        if (settings.disconnected) return
        val runner = UploadRunner(MoaApi(connection.origin, connection.token), DeviceGallery(context), DeviceEvents(context), System::currentTimeMillis, ZoneId.systemDefault())
        val queue = settings.loadQueue()
        val save = { settings.saveQueue(queue) }
        val upload = settings.uploadSettings(connection)

        if (MediaScanner.access(context) == PhotoAccess.FULL) {
            settings.scannedUntilSeconds = runner.scan(queue, upload, settings.scannedUntilSeconds)
            if (settings.takeBacklogRequest()) runner.addOlder(queue, upload)
            save()
        }

        val report = runner.uploadDue(queue, { isStopped }, save)
        if (report.stopped) {
            stop(context, settings)
            return
        }
        if (report.uploaded + report.duplicates > 0) {
            val at = LocalDateTime.now().format(DateTimeFormatter.ofPattern("M월 d일 HH:mm"))
            settings.lastResult = context.getString(R.string.last_result_uploaded, at, report.uploaded + report.duplicates)
        }

        // 서버의 인식은 보통 몇 초 걸린다. 잠깐 기다려 보고, 덜 끝났으면 나중에 다시 본다.
        val deadline = System.currentTimeMillis() + ANALYSIS_WAIT_MILLIS
        while (queue.awaitingAnalysis().isNotEmpty() && !isStopped) {
            if (!runner.checkAnalysis(queue, save)) {
                stop(context, settings)
                return
            }
            if (queue.awaitingAnalysis().isEmpty() || System.currentTimeMillis() >= deadline) break
            Thread.sleep(ANALYSIS_POLL_MILLIS)
        }

        val retryAt = queue.nextWakeMillis()
        val laterDelay = listOfNotNull(
            retryAt?.let { it - System.currentTimeMillis() },
            if (queue.awaitingAnalysis().isNotEmpty()) ANALYSIS_FOLLOW_UP_MILLIS else null,
        ).minOrNull()
        if (laterDelay != null) Scheduler.runLater(context, laterDelay)
    }

    private fun stop(context: Context, settings: AppSettings) {
        settings.disconnected = true
        settings.lastResult = context.getString(R.string.last_result_disconnected)
        Scheduler.cancelAll(context)
    }

    private class DeviceGallery(private val context: Context) : Gallery {
        override fun screenshotsSince(sinceSeconds: Long): List<ScreenshotCandidate> =
            MediaScanner.screenshots(context, sinceSeconds, limit = SCAN_LIMIT, newestFirst = false)

        override fun open(item: QueueItem): InputStream =
            context.contentResolver.openInputStream(MediaScanner.contentUri(item.mediaId)) ?: throw FileNotFoundException()

        override fun mimeType(item: QueueItem): String = MediaScanner.mimeType(context, item.mediaId, item.displayName)
    }

    private class DeviceEvents(private val context: Context) : RunEvents {
        override fun analysisFinished(assetId: String, text: String) = Notifier.analysisResult(context, assetId, text)
        override fun disconnected() = Notifier.disconnected(context)
    }

    private companion object {
        val LOCK = ReentrantLock()
        const val SCAN_LIMIT = 500
        const val ANALYSIS_WAIT_MILLIS = 90_000L
        const val ANALYSIS_POLL_MILLIS = 5_000L
        const val ANALYSIS_FOLLOW_UP_MILLIS = 2 * 60_000L
    }
}
