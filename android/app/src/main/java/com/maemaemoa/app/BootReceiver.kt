package com.maemaemoa.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * 재부팅·앱 업데이트 뒤에 자동 감지를 다시 건다.
 *
 * 저장소 변경 트리거 작업은 안드로이드 JobScheduler가 재부팅 뒤까지 남기지 않는 종류이고, WorkManager의 부팅 수신기는
 * 안드로이드 6 이상에서 꺼져 있다. 이것이 없으면 재부팅 뒤 15분 주기 작업이 앱을 깨울 때까지(절전이면 더 늦게)
 * 새 스크린샷을 놓친다. WorkManager를 깨우면 빠진 작업을 다시 등록하고, KEEP이라 이미 있는 작업은 건드리지 않는다.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Scheduler.schedule(context.applicationContext, replace = false)
        }
    }
}
