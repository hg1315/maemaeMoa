package com.maemaemoa.app

import android.app.Activity
import android.app.Application
import android.os.Looper
import android.util.Log
import android.view.View
import android.widget.TextView
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.maemaemoa.app.testing.FakeAndroidKeyStore
import com.maemaemoa.app.testing.FakeMediaStore
import com.maemaemoa.app.testing.FakeMoaServer
import com.maemaemoa.app.testing.RecordingShadowWebView
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Robolectric(JVM에서 도는 안드로이드 흉내) 시험의 공통 준비.
 * 키스토어·이미지 저장소·서버를 흉내 내고, WorkManager는 시험용(조건이 맞았다고 알려 주기 전에는 돌지 않는다)으로 둔다.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], shadows = [RecordingShadowWebView::class])
abstract class RoboTestBase {
    @get:Rule
    val folder = TemporaryFolder()

    protected val app: Application get() = RuntimeEnvironment.getApplication()
    private val servers = mutableListOf<FakeMoaServer>()

    @Before
    fun setUpRobolectric() {
        FakeAndroidKeyStore.install()
        RecordingShadowWebView.debugging = null
        val config = Configuration.Builder().setMinimumLoggingLevel(Log.ERROR).setExecutor(SynchronousExecutor()).build()
        WorkManagerTestInitHelper.initializeTestWorkManager(app, config)
    }

    @After
    fun closeServers() {
        servers.forEach { it.close() }
    }

    protected fun server(handler: (FakeMoaServer.Request) -> FakeMoaServer.Response = { FakeMoaServer.happy(it) }): FakeMoaServer =
        FakeMoaServer(handler).also { servers += it }

    /** 연결된 상태로 만든다(연결 화면을 거친 것과 같다). */
    protected fun connect(origin: String, pairedAtMillis: Long = PAIRED_AT): Connection {
        val connection = Connection(origin, FakeMoaServer.TOKEN, "dev-1", "시험 폰", pairedAtMillis)
        ConnectionStore(app).save(connection)
        AppSettings(app).startFresh(pairedAtMillis)
        return connection
    }

    /** 올릴 앱을 고른다(연결한 때 고른 것으로). */
    protected fun pick(vararg apps: String, atMillis: Long = PAIRED_AT) = apps.forEach { AppSettings(app).setAppSelected(it, true, atMillis) }

    protected fun grant(vararg permissions: String) = shadowOf(app).grantPermissions(*permissions)

    protected fun deny(vararg permissions: String) = shadowOf(app).denyPermissions(*permissions)

    protected fun mediaStore(): FakeMediaStore = Robolectric.setupContentProvider(FakeMediaStore::class.java, "media")

    protected fun works(name: String): List<WorkInfo> = WorkManager.getInstance(app).getWorkInfosForUniqueWork(name).get()

    protected fun activeWorks(name: String): List<WorkInfo> = works(name).filter { !it.state.isFinished }

    /** 백그라운드 스레드(네트워크)가 끝나고 화면 스레드에 결과를 넘길 때까지 기다린다. */
    protected fun idleUntil(what: String, timeoutMillis: Long = 15_000, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMillis
        while (true) {
            shadowOf(Looper.getMainLooper()).idle()
            if (condition()) return
            if (System.currentTimeMillis() > deadline) throw AssertionError("기다렸지만 일어나지 않았습니다: $what")
            Thread.sleep(20)
        }
    }

    protected fun Activity.text(id: Int): String = findViewById<TextView>(id).text.toString()

    protected fun Activity.visible(id: Int): Boolean = findViewById<View>(id).visibility == View.VISIBLE

    protected fun png(seed: Int): ByteArray = ByteArray(64) { (it * 31 + seed).toByte() }

    companion object {
        /** 연결한 시각(2026-11-28 00:00 UTC 부근). */
        const val PAIRED_AT = 1_795_910_400_000L
        const val SECOND = 1000L
    }
}
