package com.maemaemoa.app

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.maemaemoa.app.core.MoaApi
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.RunEvents
import com.maemaemoa.app.core.ScanStats
import com.maemaemoa.app.core.UploadRunner
import com.maemaemoa.app.core.UploadPolicy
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
        val api = MoaApi(connection.origin, connection.token, settings.serverObserver())
        val runner = UploadRunner(api, DeviceGallery(context), DeviceEvents(context), System::currentTimeMillis, ZoneId.systemDefault())
        val queue = settings.loadQueue()
        val save = { settings.saveQueue(queue) }
        val upload = settings.uploadSettings(connection)

        // 분류·공유로 고른 올리기(F20)를 대기열에 합친다. 사진 권한과 관계없이(앱 폴더 파일·앱 전용 사본은 권한 없이 연다).
        val manual = settings.takePendingManual()
        if (manual.isNotEmpty()) {
            val now = System.currentTimeMillis()
            manual.forEach { queue.addManual(it, now) }
            save()
        }
        // 분류 직후 실행은 Wi-Fi 설정과 관계없이 돈다. 그때 Wi-Fi 전용인 자동 올리기는 데이터 통신이면 보내지 않는다.
        val classifyRun = inputData.getBoolean(Scheduler.KEY_CLASSIFY, false)
        val autoAllowed = { !(classifyRun && settings.wifiOnly && metered(context)) }

        if (MediaScanner.access(context) == PhotoAccess.FULL) {
            val scanned = runner.scanWithStats(queue, upload, settings.scannedUntilSeconds)
            settings.scannedUntilSeconds = scanned.scannedUntilSeconds
            settings.recordScan(scanned.stats)
            if (settings.takeBacklogRequest()) runner.addOlder(queue, upload)
            save()
        } else {
            settings.recordScan(ScanStats.permissionMissing(System.currentTimeMillis(), manual = false))
        }
        // "지금 올리기": 다시 시도를 기다리던 사진도 지금 올린다.
        if (settings.takeRetryNowRequest()) {
            queue.wake(System.currentTimeMillis())
            save()
        }

        val report = runner.uploadDue(queue, { isStopped || settings.disconnected }, save = save,
            currentSettings = { settings.uploadSettings(connection) }, photoAccess = { MediaScanner.access(context) }, autoAllowed = autoAllowed)
        if (report.paused) settings.lastResult = context.getString(
            if (MediaScanner.access(context) == PhotoAccess.FULL) R.string.last_result_paused_policy else R.string.last_result_paused_photos)
        if (report.paused) Notifier.stalled(context, 0)
        report.lastFailure?.let { settings.recordFailure(it, System.currentTimeMillis()) }
        if (report.stopped) {
            stop(context, settings)
            return
        }
        if (!report.paused && report.uploaded + report.duplicates > 0) {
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

        val retryAt = queue.nextWakeMillis { item ->
            UploadRunner.canSend(item, MediaScanner.access(context), settings.uploadSettings(connection), autoAllowed = true)
        }
        DeviceGallery.cleanLocal(context, queue)
        val laterDelay = listOfNotNull(
            retryAt?.let { it - System.currentTimeMillis() },
            if (queue.awaitingAnalysis().isNotEmpty()) ANALYSIS_FOLLOW_UP_MILLIS else null,
        ).minOrNull()
        if (laterDelay != null) Scheduler.runLater(context, laterDelay)
    }

    private fun metered(context: Context): Boolean =
        context.getSystemService(android.net.ConnectivityManager::class.java)?.isActiveNetworkMetered ?: true

    private fun stop(context: Context, settings: AppSettings) {
        settings.disconnected = true
        settings.lastResult = context.getString(R.string.last_result_disconnected)
        Scheduler.cancelAll(context)
    }

    private class DeviceEvents(private val context: Context) : RunEvents {
        override fun analysisFinished(assetId: String, text: String) = Notifier.analysisResult(context, assetId, text)
        override fun disconnected() = Notifier.disconnected(context)
        override fun stalled(count: Int) = Notifier.stalled(context, count)
    }

    private companion object {
        val LOCK = ReentrantLock()
        const val ANALYSIS_WAIT_MILLIS = 90_000L
        const val ANALYSIS_POLL_MILLIS = 5_000L
        const val ANALYSIS_FOLLOW_UP_MILLIS = 2 * 60_000L
    }
}
