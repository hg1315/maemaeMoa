package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerAddressTest {
    private fun ok(input: String): ServerAddress.Result.Ok {
        val result = ServerAddress.check(input)
        assertTrue("$input → $result", result is ServerAddress.Result.Ok)
        return result as ServerAddress.Result.Ok
    }

    private fun rejected(input: String) {
        val result = ServerAddress.check(input)
        assertTrue("$input → $result", result is ServerAddress.Result.Rejected)
        assertTrue((result as ServerAddress.Result.Rejected).reason.isNotBlank())
    }

    @Test
    fun httpsIsAcceptedWithoutWarning() {
        val result = ok("https://nas.tail1234.ts.net")
        assertEquals("https://nas.tail1234.ts.net", result.origin)
        assertNull(result.warning)
        assertEquals("https://nas.example.com:8443", ok(" HTTPS://NAS.Example.com:8443/ ").origin)
        assertEquals("https://nas.example.com", ok("nas.example.com").origin)
    }

    @Test
    fun privateHttpIsAcceptedWithWarning() {
        for (input in listOf(
            "http://192.168.0.10:8765", "http://10.0.0.5:8765", "http://172.16.1.1", "http://172.31.255.255:80",
            "http://127.0.0.1:8765", "http://localhost:8765", "http://100.101.102.103:8765", "http://[::1]:8765", "http://[fd7a:115c:a1e0::1]:8765",
        )) {
            val result = ok(input)
            assertNotNull(input, result.warning)
        }
        assertEquals("http://192.168.0.10:8765", ok("http://192.168.0.10:8765/").origin)
        assertEquals("http://[::1]:8765", ok("http://[::1]:8765").origin)
    }

    @Test
    fun publicHttpIsRejected() {
        for (input in listOf(
            "http://8.8.8.8", "http://172.32.0.1", "http://192.169.0.1", "http://100.128.0.1", "http://11.0.0.1",
            "http://nas.example.com:8765", "http://192.168.0.1.example.com", "http://[2001:db8::1]:8765", "http://localhost.example.com",
        )) {
            rejected(input)
        }
    }

    @Test
    fun otherShapesAreRejected() {
        for (input in listOf(
            "", "   ", "ftp://nas.example.com", "file:///sdcard/a", "javascript:alert(1)", "https://", "https://nas.example.com/moa",
            "https://nas.example.com/?a=1", "https://nas.example.com/#x", "https://user:pw@nas.example.com", "https://nas example.com",
        )) {
            rejected(input)
        }
    }

    @Test
    fun ipv4NeedsFourSmallNumbers() {
        assertTrue(ServerAddress.isPrivate("192.168.1.1"))
        assertFalse(ServerAddress.isPrivate("192.168.1"))
        assertFalse(ServerAddress.isPrivate("192.168.1.256"))
        assertFalse(ServerAddress.isPrivate("192.168.1.0001"))
    }
}
