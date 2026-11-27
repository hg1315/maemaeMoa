package com.maemaemoa.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.maemaemoa.app.core.Links
import com.maemaemoa.app.core.Notices

/** 알림. 문구는 [Notices]에서만 가져온다(금액·종목을 쓰지 않는다). */
object Notifier {
    private const val RESULTS = "results"
    private const val CONNECTION = "connection"
    private const val DISCONNECTED_ID = 1

    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(RESULTS, context.getString(R.string.channel_results), NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = context.getString(R.string.channel_results_description)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CONNECTION, context.getString(R.string.channel_connection), NotificationManager.IMPORTANCE_DEFAULT),
        )
    }

    fun canNotify(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    /** 인식 결과. 누르면 그 캡처의 상세 화면으로 간다. */
    fun analysisResult(context: Context, assetId: String, text: String) {
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(MainActivity.EXTRA_HASH, Links.assetHash(assetId))
        val id = 1000 + (assetId.hashCode() and 0x3fffffff) % 100_000
        post(context, id, RESULTS, text, PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }

    fun disconnected(context: Context) {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        post(
            context, DISCONNECTED_ID, CONNECTION, Notices.DISCONNECTED,
            PendingIntent.getActivity(context, DISCONNECTED_ID, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
        )
    }

    fun clearDisconnected(context: Context) {
        NotificationManagerCompat.from(context).cancel(DISCONNECTED_ID)
    }

    private fun post(context: Context, id: Int, channel: String, text: String, tap: PendingIntent) {
        if (!canNotify(context)) return
        // 재부팅 뒤 앱을 열기 전에 작업이 먼저 돌 수도 있다. 채널 만들기는 여러 번 불러도 된다.
        createChannels(context)
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_moa)
            .setContentTitle(Notices.TITLE)
            .setContentText(text)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (_: SecurityException) {
            // 알림 권한이 그사이 거두어졌다.
        }
    }
}
