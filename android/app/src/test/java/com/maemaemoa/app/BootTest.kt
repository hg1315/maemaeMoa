package com.maemaemoa.app

import android.content.Intent
import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 재부팅·앱 업데이트 뒤에 자동 감지가 다시 걸리는지. */
class BootTest : RoboTestBase() {
    @Test
    fun receiverIsDeclaredForBootAndUpdate() {
        for (action in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) {
            val receivers = app.packageManager.queryBroadcastReceivers(Intent(action).setPackage(app.packageName), 0)
            assertTrue(action, receivers.any { it.activityInfo.name == BootReceiver::class.java.name })
        }
    }

    @Test
    fun bootRearmsDetectionOnceWhenConnected() {
        connect(FakeMoaServer.closedOrigin())
        assertTrue(activeWorks("moa-watch").isEmpty())
        BootReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
        val watch = activeWorks("moa-watch").map { it.id }
        val periodic = activeWorks("moa-periodic").map { it.id }
        assertEquals(1, watch.size)
        assertEquals(1, periodic.size)
        // 여러 번 와도 이미 걸린 작업을 바꾸거나 늘리지 않는다.
        BootReceiver().onReceive(app, Intent(Intent.ACTION_MY_PACKAGE_REPLACED))
        assertEquals(watch, activeWorks("moa-watch").map { it.id })
        assertEquals(periodic, activeWorks("moa-periodic").map { it.id })
    }

    @Test
    fun bootDoesNothingWithoutConnectionOrAfterDisconnect() {
        BootReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertTrue(activeWorks("moa-watch").isEmpty())
        connect(FakeMoaServer.closedOrigin())
        AppSettings(app).disconnected = true
        BootReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertTrue(activeWorks("moa-watch").isEmpty())
        assertTrue(activeWorks("moa-periodic").isEmpty())
    }

    @Test
    fun otherBroadcastsAreIgnored() {
        connect(FakeMoaServer.closedOrigin())
        BootReceiver().onReceive(app, Intent(Intent.ACTION_TIME_CHANGED))
        assertTrue(activeWorks("moa-watch").isEmpty())
    }
}
