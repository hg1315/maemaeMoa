package com.maemaemoa.app

import android.Manifest
import android.os.Vibrator
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.graphics.drawable.AnimationDrawable
import android.graphics.drawable.VectorDrawable
import android.widget.ImageView
import android.widget.Button
import android.webkit.WebView
import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowToast
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Future
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** 계약 0.25.0 / Android 0.21.0: 기기 토큰 요청·결과 안내·연결 상태·터치 영역. */
class WakeButtonTest : RoboTestBase() {
    private fun runningWake(main: MainActivity): Future<*> = MainActivity::class.java.getDeclaredField("wakeFuture").let {
        it.isAccessible = true
        it.get(main) as Future<*>
    }
    private fun open(server: FakeMoaServer): MainActivity {
        connect(server.origin)
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idleUntil("웹앱 열기") { shadowOf(main.findViewById<WebView>(R.id.web)).lastLoadedUrl != null }
        return main
    }

    private fun wakeServer(status: Int = 200, body: String): FakeMoaServer = server { request ->
        if (request.path == "/api/issues/wake") FakeMoaServer.Response(status, body)
        else FakeMoaServer.happy(request)
    }

    private fun awaitToast(message: String) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(3))
        idleUntil("요청 결과 안내") { ShadowToast.getTextOfLatestToast() == message }
    }

    @Test
    fun buttonPostsOnlyDeviceTokenAndVibratesBriefly() {
        val server = wakeServer(body = """{"accepted":true,"requested_at":"2026-12-11T00:00:00Z"}""")
        val main = open(server)
        grant(Manifest.permission.VIBRATE)
        val button = main.findViewById<Button>(R.id.request_wake)
        assertEquals(View.VISIBLE, button.visibility)
        assertEquals("일 시키기", button.text.toString())
        assertEquals("제보 바로 확인 요청", button.contentDescription.toString())
        assertTrue(button.performClick())
        awaitToast("제보 확인을 요청했습니다. 곧 처리를 시작합니다")
        val request = server.requests.single { it.path == "/api/issues/wake" }
        assertEquals("POST", request.method)
        assertEquals("Bearer ${FakeMoaServer.TOKEN}", request.header("Authorization"))
        assertEquals(0, request.body.size)
        assertEquals(20L, shadowOf(main.getSystemService(Vibrator::class.java)).milliseconds)
        assertTrue(button.isEnabled)
    }

    @Test
    fun recentRequestShowsCooldownMessage() {
        val main = open(wakeServer(body = """{"accepted":false,"requested_at":"2026-12-11T00:00:00Z"}"""))
        main.findViewById<Button>(R.id.request_wake).performClick()
        awaitToast("방금 요청했습니다. 잠시 뒤 다시 눌러 주세요")
    }

    @Test
    fun failedRequestShowsConnectionMessageWithoutDiscardingConnection() {
        val server = wakeServer(401, """{"detail":"다시 로그인해 주세요."}""")
        val main = open(server)
        main.findViewById<Button>(R.id.request_wake).performClick()
        awaitToast("요청하지 못했습니다. 연결을 확인해 주세요")
        assertEquals(server.origin, ConnectionStore(app).load()?.origin)
        assertFalse(AppSettings(app).disconnected)
    }

    @Test
    fun malformedAcceptedValueShowsError() {
        val main = open(wakeServer(body = """{"accepted":"true"}"""))
        main.findViewById<Button>(R.id.request_wake).performClick()
        awaitToast("요청하지 못했습니다. 연결을 확인해 주세요")
    }

    @Test
    fun disconnectedScreenHidesButton() {
        val server = server { request ->
            if (request.path == "/api/devices/me") FakeMoaServer.Response(401)
            else FakeMoaServer.happy(request)
        }
        connect(server.origin)
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        assertEquals(View.GONE, main.findViewById<View>(R.id.wake_container).visibility)
        idleUntil("연결 해제") { AppSettings(app).disconnected }
        assertEquals(View.GONE, main.findViewById<View>(R.id.wake_container).visibility)
        assertFalse(server.paths().contains("POST /api/issues/wake"))
    }

    @Test
    fun buttonHasFortyEightDpTargetToTheLeftOfSettingsAtSmallWidth() {
        val main = open(server())
        val root = main.findViewById<View>(R.id.root)
        val density = main.resources.displayMetrics.density
        val height = (800 * density).toInt()
        for (widthDp in listOf(320, 360)) {
            val width = (widthDp * density).toInt()
            root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
            root.layout(0, 0, width, height)
            val button = main.findViewById<Button>(R.id.request_wake)
            val settings = main.findViewById<View>(R.id.open_settings)
            val target = (48 * density).toInt()
            assertTrue(button.width >= target)
            assertTrue(button.height >= target)
            assertTrue(button.left >= 0)
            assertTrue(button.right <= settings.left)
            assertTrue(settings.right <= width)
            assertEquals(1, button.lineCount)
            assertTrue("${widthDp}dp에서 버튼 글자가 잘리면 안 됩니다",
                button.paint.measureText("일 시키기") <= button.width - button.compoundPaddingLeft - button.compoundPaddingRight)
        }
    }

    @Test
    fun robotFramesRunQuicklyForAtLeastThreeSecondsWithoutChangingWidth() {
        val server = wakeServer(body = """{"accepted":true,"requested_at":"2026-12-11T00:00:00Z"}""")
        val main = open(server)
        val button = main.findViewById<Button>(R.id.request_wake)
        val container = main.findViewById<View>(R.id.wake_container)
        val originalWidth = container.layoutParams.width
        val started = SystemClock.uptimeMillis()
        button.performClick()
        val indicator = main.findViewById<ImageView>(R.id.wake_working)
        assertEquals("", button.text.toString())
        assertFalse(button.isEnabled)
        assertEquals(View.VISIBLE, indicator.visibility)
        val frames = indicator.drawable as AnimationDrawable
        assertTrue(frames.isRunning)
        assertFalse(frames.isOneShot)
        assertEquals(4, frames.numberOfFrames)
        for (index in 0 until frames.numberOfFrames) {
            assertTrue(frames.getFrame(index) is VectorDrawable)
            assertTrue(frames.getDuration(index) in 100..150)
        }
        // 프로그램 호출로 클릭해도 요청 중에는 중복 요청을 보내지 않는다.
        button.performClick()
        val untilBoundary = (2_999 - (SystemClock.uptimeMillis() - started)).coerceAtLeast(0)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(untilBoundary))
        assertFalse(button.isEnabled)
        assertEquals(View.VISIBLE, indicator.visibility)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1))
        idleUntil("버튼 복귀") { button.isEnabled }
        assertEquals("일 시키기", button.text.toString())
        assertEquals(View.GONE, indicator.visibility)
        assertFalse(frames.isRunning)
        assertEquals(originalWidth, container.layoutParams.width)
        assertEquals(1, server.requests.count { it.path == "/api/issues/wake" })
    }

    @Test
    fun slowResponseKeepsBusyIndicatorUntilReply() {
        val release = CountDownLatch(1)
        val server = server { request ->
            if (request.path == "/api/issues/wake") {
                release.await(5, TimeUnit.SECONDS)
                FakeMoaServer.Response(200, """{"accepted":true,"requested_at":"2026-12-11T00:00:00Z"}""")
            } else FakeMoaServer.happy(request)
        }
        val main = open(server)
        val button = main.findViewById<Button>(R.id.request_wake)
        try {
            button.performClick()
            idleUntil("요청 도착") { server.paths().contains("POST /api/issues/wake") }
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(4))
            assertFalse(button.isEnabled)
            assertEquals(View.VISIBLE, main.findViewById<View>(R.id.wake_working).visibility)
            release.countDown()
            idleUntil("늦은 응답 완료") { button.isEnabled }
            assertEquals("제보 확인을 요청했습니다. 곧 처리를 시작합니다", ShadowToast.getTextOfLatestToast())
        } finally {
            release.countDown()
        }
    }

    @Test
    fun waitingStopsAtTenSeconds() {
        val release = CountDownLatch(1)
        val server = server { request ->
            if (request.path == "/api/issues/wake") {
                release.await(5, TimeUnit.SECONDS)
                FakeMoaServer.Response(200, """{"accepted":true,"requested_at":"2026-12-11T00:00:00Z"}""")
            } else FakeMoaServer.happy(request)
        }
        val main = open(server)
        val button = main.findViewById<Button>(R.id.request_wake)
        try {
            button.performClick()
            idleUntil("요청 도착") { server.paths().contains("POST /api/issues/wake") }
            val future = runningWake(main)
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(10))
            assertTrue("화면 복귀와 함께 네트워크 Future도 취소한다", future.isCancelled)
            assertTrue(button.isEnabled)
            assertEquals("일 시키기", button.text.toString())
            assertEquals(View.GONE, main.findViewById<View>(R.id.wake_working).visibility)
            assertFalse((main.findViewById<ImageView>(R.id.wake_working).drawable as AnimationDrawable).isRunning)
            assertEquals("요청하지 못했습니다. 연결을 확인해 주세요", ShadowToast.getTextOfLatestToast())
        } finally {
            release.countDown()
        }
    }

    @Test
    fun wakeRequestDoesNotDelayServerMove() {
        val release = CountDownLatch(1)
        val previous = server { request ->
            if (request.path == "/api/issues/wake") {
                release.await(5, TimeUnit.SECONDS)
                FakeMoaServer.Response(200, """{"accepted":true}""")
            } else FakeMoaServer.happy(request)
        }
        val main = open(previous)
        val next = server()
        try {
            main.findViewById<Button>(R.id.request_wake).performClick()
            idleUntil("확인 요청 도착") { previous.paths().contains("POST /api/issues/wake") }
            main.switchServer(next.origin)
            idleUntil("확인 요청 응답 전 서버 이동", timeoutMillis = 3_000) {
                ConnectionStore(app).load()?.origin == next.origin
            }
            assertEquals(1L, release.count)
        } finally {
            release.countDown()
        }
    }

    @Test
    fun busyWakeWorkerDoesNotQueueAnotherRequest() {
        val server = server()
        val main = open(server)
        val worker = MainActivity::class.java.getDeclaredField("wakeExecutor").let {
            it.isAccessible = true
            it.get(main) as ThreadPoolExecutor
        }
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        try {
            worker.submit {
                entered.countDown()
                release.await(5, TimeUnit.SECONDS)
            }
            assertTrue(entered.await(1, TimeUnit.SECONDS))
            repeat(5) { main.findViewById<Button>(R.id.request_wake).performClick() }
            assertTrue(worker.queue.isEmpty())
            assertFalse(server.paths().contains("POST /api/issues/wake"))
        } finally {
            release.countDown()
        }
    }

    @Test
    fun destroyingScreenCancelsPendingWakeFuture() {
        val release = CountDownLatch(1)
        val server = server { request ->
            if (request.path == "/api/issues/wake") {
                release.await(5, TimeUnit.SECONDS)
                FakeMoaServer.Response(200, """{"accepted":true}""")
            } else FakeMoaServer.happy(request)
        }
        connect(server.origin)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val main = controller.get()
        try {
            idleUntil("웹앱 열기") { shadowOf(main.findViewById<WebView>(R.id.web)).lastLoadedUrl != null }
            main.findViewById<Button>(R.id.request_wake).performClick()
            idleUntil("요청 도착") { server.paths().contains("POST /api/issues/wake") }
            val future = runningWake(main)
            controller.pause().stop().destroy()
            assertTrue(future.isCancelled)
            assertFalse((main.findViewById<ImageView>(R.id.wake_working).drawable as AnimationDrawable).isRunning)
        } finally {
            release.countDown()
        }
    }
}
