package com.maemaemoa.app

import android.Manifest
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Robolectric

class AppSelectionTest : RoboTestBase() {
    @Test fun revokedGalleryQueryKeepsStoredChoicesAndDoesNotCrashThePage() {
        connect(server().origin)
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val store = mediaStore()
        store.denyQueries = true
        pick("M-STOCK", atMillis = 1234)
        val page = Robolectric.buildActivity(AppSelectionActivity::class.java).setup().get()
        val list = page.findViewById<LinearLayout>(R.id.app_list)
        idleUntil("조회 거절 뒤 기존 선택 유지") { list.childCount == 1 }
        assertTrue((list.getChildAt(0) as CheckBox).isChecked)
        page.findViewById<Button>(R.id.app_cancel).performClick()
        assertEquals(mapOf("M-STOCK" to 1234L), AppSettings(app).selection())
    }

    @Test fun cancelAndSearchDoNotChangeStoredSelectionOrItsTime() {
        connect(server().origin)
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        mediaStore()
        pick("M-STOCK", "", atMillis = 1234)
        val before = AppSettings(app).selection()
        val page = Robolectric.buildActivity(AppSelectionActivity::class.java).setup().get()
        val list = page.findViewById<LinearLayout>(R.id.app_list)
        idleUntil("기존 선택도 목록에 남음") { list.childCount == 2 }
        (list.getChildAt(0) as CheckBox).performClick()
        page.findViewById<EditText>(R.id.app_search).setText("없는 앱")
        assertEquals(0, list.childCount)
        page.findViewById<Button>(R.id.app_cancel).performClick()
        assertEquals(before, AppSettings(app).selection())
    }

    @Test fun atomicApplyPreservesRetainedTimestampsAndUsesOneTimeForNewApps() {
        val settings = AppSettings(app)
        settings.setAppSelected("M-STOCK", true, 1234)
        settings.setAppSelected("old", true, 2345)
        assertTrue(settings.replaceSelectedApps(setOf("M-STOCK", "NAVER", ""), 9999))
        assertEquals(mapOf("M-STOCK" to 1234L, "NAVER" to 9999L, "" to 9999L), settings.selection())
    }
}
