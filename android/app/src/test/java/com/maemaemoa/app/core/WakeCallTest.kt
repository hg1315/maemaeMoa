package com.maemaemoa.app.core

import java.io.ByteArrayInputStream
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** 일시키기 취소: 실제 대기 없이 연결 제한·연결 종료·늦은 성공 응답 배제를 확인한다. */
class WakeCallTest {
    private class BlockedConnection : HttpURLConnection(URL("http://localhost/api/issues/wake")) {
        val reading = CountDownLatch(1)
        val disconnected = CountDownLatch(1)
        val release = CountDownLatch(1)
        val reads = AtomicInteger()

        override fun getResponseCode(): Int {
            reads.incrementAndGet()
            reading.countDown()
            assertTrue(release.await(3, TimeUnit.SECONDS))
            return 200
        }

        override fun getInputStream() = ByteArrayInputStream(
            """{"accepted":true,"requested_at":"2026-12-11T00:00:00Z"}""".toByteArray(),
        )

        override fun getHeaderFields(): Map<String, List<String>> = emptyMap()
        override fun connect() = Unit
        override fun usingProxy() = false
        override fun disconnect() {
            disconnected.countDown()
            release.countDown()
        }
    }

    @Test
    fun connectAndReadTimeoutsAreEightSeconds() {
        val connection = BlockedConnection()
        MoaApi("http://localhost").WakeCall(connection)
        assertEquals(8_000, connection.connectTimeout)
        assertEquals(8_000, connection.readTimeout)
    }

    @Test
    fun cancelledBeforeExecutionNeverSendsARequest() {
        val connection = BlockedConnection()
        val call = MoaApi("http://localhost").WakeCall(connection)
        call.cancel()
        val failure = runCatching { call.execute() }.exceptionOrNull()
        assertTrue(failure is InterruptedIOException)
        assertEquals(0, connection.reads.get())
        assertTrue(connection.disconnected.await(1, TimeUnit.SECONDS))
    }

    @Test
    fun cancellingDisconnectsBlockedConnectionAndDiscardsLateSuccess() {
        val connection = BlockedConnection()
        val call = MoaApi("http://localhost").WakeCall(connection)
        val executor = Executors.newSingleThreadExecutor()
        try {
            val result = executor.submit<Boolean> { call.execute() }
            assertTrue(connection.reading.await(1, TimeUnit.SECONDS))
            call.cancel()
            assertTrue(connection.disconnected.await(1, TimeUnit.SECONDS))
            try {
                result.get(2, TimeUnit.SECONDS)
                fail("취소된 요청은 뒤늦은 성공을 반환하면 안 됩니다.")
            } catch (error: ExecutionException) {
                assertTrue(error.cause is InterruptedIOException)
            }
        } finally {
            connection.release.countDown()
            executor.shutdownNow()
        }
    }
}
