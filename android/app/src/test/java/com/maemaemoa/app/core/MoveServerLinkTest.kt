package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder

/** 서버 옮기기 앱 주소(계약 F37): `maemaemoa://move-server?to=<URL 인코딩한 출처>`의 `to` 검사. */
class MoveServerLinkTest {
    private val current = "https://old.example.ts.net"

    private fun link(to: String) = "maemaemoa://move-server?to=" + URLEncoder.encode(to, "UTF-8")

    @Test
    fun recognisesOnlyTheMoveServerLink() {
        assertTrue(MoveServerLink.isLink("maemaemoa://move-server?to=x"))
        assertTrue(MoveServerLink.isLink("MAEMAEMOA://move-server"))
        assertFalse(MoveServerLink.isLink("maemaemoa://classify"))
        assertFalse(MoveServerLink.isLink("maemaemoa://move-servers?to=x"))
        assertFalse(MoveServerLink.isLink("https://move-server?to=x"))
    }

    @Test
    fun acceptsHttpsOriginsDifferentFromTheCurrentOne() {
        assertEquals("https://maemae-nas.example.ts.net", MoveServerLink.target(link("https://maemae-nas.example.ts.net"), current))
        assertEquals("https://maemae-nas.example.ts.net", MoveServerLink.target(link("https://maemae-nas.example.ts.net/"), current))
        assertEquals("https://maemae-nas.example.ts.net:8443", MoveServerLink.target(link("https://Maemae-NAS.example.ts.net:8443"), current))
        assertEquals("인코딩하지 않은 값도 같은 규칙", "https://new.example.ts.net",
            MoveServerLink.target("maemaemoa://move-server?to=https://new.example.ts.net", current))
    }

    @Test
    fun rejectsEverythingElse() {
        val bad = listOf(
            link("http://maemae-nas.example.ts.net"),
            link("https://maemae-nas.example.ts.net/moa"),
            link("https://maemae-nas.example.ts.net/?a=1"),
            link("https://maemae-nas.example.ts.net?"),
            link("https://maemae-nas.example.ts.net#top"),
            link("https://user@maemae-nas.example.ts.net"),
            link("https://"),
            link("maemae-nas.example.ts.net"),
            link("javascript:alert(1)"),
            link(current),
            link("https://OLD.example.ts.net:443/"),
            link(""),
            "maemaemoa://move-server",
            "maemaemoa://move-server?from=https%3A%2F%2Fnew.example.ts.net",
            link("https://a.example.ts.net") + "&to=" + URLEncoder.encode("https://b.example.ts.net", "UTF-8"),
            "maemaemoa://move-server/x?to=https%3A%2F%2Fnew.example.ts.net",
            "maemaemoa://classify?to=https%3A%2F%2Fnew.example.ts.net",
        )
        for (url in bad) assertNull(url, MoveServerLink.target(url, current))
    }
}
