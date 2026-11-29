package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

class PairDefaultsTest {
    @Test fun previousAddressWinsAndBuildDefaultMayBeEmpty() {
        assertEquals("http://localhost:8774", PairDefaults.server("http://localhost:8774", "https://example.invalid"))
        assertEquals("https://example.invalid", PairDefaults.server(null, " https://example.invalid "))
        assertEquals("", PairDefaults.server(null, ""))
    }
}
