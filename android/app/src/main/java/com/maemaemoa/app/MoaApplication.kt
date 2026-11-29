package com.maemaemoa.app

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.maemaemoa.app.core.PhotoPromptSession

/** 프로세스의 전면 진입을 추적한다. 외부 라이브러리나 백그라운드 권한은 쓰지 않는다. */
class MoaApplication : Application(), Application.ActivityLifecycleCallbacks {
    val photoPrompt = PhotoPromptSession()
    private val handler = Handler(Looper.getMainLooper())
    private var started = 0
    private var foreground = false
    private val background = Runnable { if (started == 0) foreground = false }

    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(this)
    }

    override fun onActivityStarted(activity: Activity) {
        handler.removeCallbacks(background)
        if (started++ == 0 && !foreground) {
            photoPrompt.enterForeground()
            foreground = true
        }
    }

    override fun onActivityStopped(activity: Activity) {
        started = (started - 1).coerceAtLeast(0)
        // Activity 간 전환과 회전의 잠깐 빈 구간은 전면 이탈로 세지 않는다.
        if (started == 0 && !activity.isChangingConfigurations) handler.postDelayed(background, 700)
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
