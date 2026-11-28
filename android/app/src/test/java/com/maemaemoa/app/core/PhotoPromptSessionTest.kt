package com.maemaemoa.app.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoPromptSessionTest {
    @Test fun permissionAndSettingsReturnsDoNotPromptAgain() {
        val session = PhotoPromptSession()
        session.enterForeground()
        assertTrue(session.begin())
        session.enterForeground() // 권한 창으로 멈췄다가 돌아온 경우
        assertFalse(session.begin())
        session.finish()
        assertFalse(session.begin()) // onResume 반복
        session.enterForeground() // 실제로 다시 앱을 연 경우
        assertTrue(session.begin())
        session.finish()
        session.openSettings()
        session.enterForeground()
        session.finish()
        assertFalse(session.begin())
    }
}
