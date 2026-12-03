package com.maemaemoa.app

import android.content.Context
import android.provider.MediaStore
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import java.time.Duration
import java.util.concurrent.TimeUnit

/**
 * 백그라운드 작업 예약(WorkManager). 앱이 꺼져 있어도 돈다.
 *
 * - 저장소 변경 트리거: 이미지 저장소가 바뀌면 깨어난다. 한 번 울리면 끝나는 방식이라 돌 때마다 다시 건다.
 * - 15분 주기: 트리거가 놓친 것을 줍는 보조.
 * - 다시 시도·인식 결과 확인: 정해진 시각에 한 번.
 */
object Scheduler {
    private const val WATCH = "moa-watch"
    private const val PERIODIC = "moa-periodic"
    private const val LATER = "moa-later"
    private const val NOW = "moa-now"
    private const val CLASSIFY = "moa-classify"
    const val KEY_WATCH = "watch"
    const val KEY_CLASSIFY = "classify"

    private fun network(context: Context): Constraints.Builder =
        Constraints.Builder().setRequiredNetworkType(if (AppSettings(context).wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)

    private fun active(context: Context): Boolean = ConnectionStore(context).load() != null && !AppSettings(context).disconnected

    /** 연결돼 있으면 트리거와 주기 작업을 건다. 설정이 바뀌었으면 replace=true로 새 조건을 반영한다. */
    fun schedule(context: Context, replace: Boolean) {
        if (!active(context)) {
            cancelAll(context)
            return
        }
        armWatch(context, if (replace) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP)
        val periodic = PeriodicWorkRequestBuilder<UploadWorker>(15, TimeUnit.MINUTES)
            .setConstraints(network(context).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            PERIODIC,
            if (replace) ExistingPeriodicWorkPolicy.UPDATE else ExistingPeriodicWorkPolicy.KEEP,
            periodic,
        )
    }

    /** 트리거 작업 안에서 다음 변경을 기다리도록 다시 건다(지금 도는 작업 뒤에 이어 붙는다). */
    fun rearmWatch(context: Context) {
        if (active(context)) armWatch(context, ExistingWorkPolicy.APPEND_OR_REPLACE)
    }

    private fun armWatch(context: Context, policy: ExistingWorkPolicy) {
        val constraints = network(context)
            .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
            .setTriggerContentUpdateDelay(Duration.ofSeconds(5))
            .setTriggerContentMaxDelay(Duration.ofSeconds(30))
            .build()
        val request = OneTimeWorkRequestBuilder<UploadWorker>()
            .setConstraints(constraints)
            .setInputData(workDataOf(KEY_WATCH to true))
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(WATCH, policy, request)
    }

    /** 다시 시도할 시각이나 인식 결과를 볼 시각에 한 번 깨운다. */
    fun runLater(context: Context, delayMillis: Long) {
        if (!active(context)) return
        val request = OneTimeWorkRequestBuilder<UploadWorker>()
            .setConstraints(network(context).build())
            .setInitialDelay(delayMillis.coerceAtLeast(0), TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(LATER, ExistingWorkPolicy.REPLACE, request)
    }

    /** 설정 화면의 "지금 올리기". */
    fun runNow(context: Context) {
        if (!active(context)) return
        val request = OneTimeWorkRequestBuilder<UploadWorker>().setConstraints(network(context).build()).build()
        WorkManager.getInstance(context).enqueueUniqueWork(NOW, ExistingWorkPolicy.KEEP, request)
    }

    /**
     * 분류·공유로 고른 올리기(F20): Wi-Fi 설정과 관계없이 연결만 되면 한 번 시도한다. 그 실행에서 Wi-Fi 전용인 자동 올리기는
     * 데이터 통신이면 보내지 않는다([KEY_CLASSIFY]). 실패는 대기열의 다시 시도 규칙(평소 조건)을 따른다.
     */
    fun runClassified(context: Context) {
        if (!active(context)) return
        val request = OneTimeWorkRequestBuilder<UploadWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setInputData(workDataOf(KEY_CLASSIFY to true))
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(CLASSIFY, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    fun cancelAll(context: Context) {
        val manager = WorkManager.getInstance(context)
        listOf(WATCH, PERIODIC, LATER, NOW, CLASSIFY).forEach { manager.cancelUniqueWork(it) }
    }
}
