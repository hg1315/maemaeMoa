package com.maemaemoa.app

import android.Manifest
import android.content.pm.PackageManager
import android.provider.Settings
import android.view.View
import android.widget.Button
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.maemaemoa.app.testing.FakeMoaServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf

/** 권한 요청이 무엇을 묻고 결과가 화면에 어떻게 반영되는지, 화면 가장자리 여백, 본 화면 윗줄의 상태 문구. */
class PermissionAndLayoutTest : RoboTestBase() {
    @Test
    fun photoButtonAsksForImagesAndSelectedPhotosThenRefreshes() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        mediaStore()
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        settings.findViewById<Button>(R.id.photo_button).performClick()
        val asked = shadowOf(settings).lastRequestedPermission
        assertEquals(
            "14 이상은 \"선택한 사진만\"을 알아보려고 함께 묻는다",
            listOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED),
            asked.requestedPermissions.toList(),
        )
        // 사용자가 "모두 허용"을 눌렀다.
        grant(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        settings.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, IntArray(2) { PackageManager.PERMISSION_GRANTED })
        idleUntil("화면 갱신") { settings.text(R.id.photo_status) == app.getString(R.string.photo_full) }
        assertFalse(settings.visible(R.id.photo_button))
        assertEquals("권한을 받으면 감지 작업을 건다", 1, activeWorks("moa-watch").size)
    }

    @Test
    fun afterARefusalTheButtonOpensAppSettings() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        settings.findViewById<Button>(R.id.photo_button).performClick()
        val asked = shadowOf(settings).lastRequestedPermission
        settings.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, IntArray(2) { PackageManager.PERMISSION_DENIED })
        idleUntil("단추 문구 바뀜") { settings.text(R.id.photo_button) == app.getString(R.string.photo_open_settings) }
        assertEquals(app.getString(R.string.photo_none), settings.text(R.id.photo_status))
        settings.findViewById<Button>(R.id.photo_button).performClick()
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(settings).nextStartedActivity.action)
    }

    @Test
    fun notificationButtonAsksForNotifications() {
        connect(FakeMoaServer.closedOrigin())
        deny(Manifest.permission.POST_NOTIFICATIONS)
        val settings = Robolectric.buildActivity(SettingsActivity::class.java).setup().get()
        settings.findViewById<Button>(R.id.notify_button).performClick()
        assertEquals(listOf(Manifest.permission.POST_NOTIFICATIONS), shadowOf(settings).lastRequestedPermission.requestedPermissions.toList())
    }

    @Test
    fun screensKeepClearOfSystemBarsAndKeyboard() {
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        val root = pair.findViewById<View>(R.id.root)
        val insets = WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 72, 0, 0))
            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, 48))
            .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, 900))
            .build()
        ViewCompat.dispatchApplyWindowInsets(root, insets)
        assertEquals(72, root.paddingTop)
        assertEquals("키보드가 올라오면 키보드 높이만큼 비운다", 900, root.paddingBottom)
    }

    @Test
    fun topLineTellsWhatAutoUploadIsMissing() {
        val server = server()
        connect(server.origin)
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val main = controller.get()
        assertEquals("사진 권한 필요", main.text(R.id.status))
        assertEquals("v" + BuildConfig.VERSION_NAME, main.text(R.id.app_version))

        grant(Manifest.permission.READ_MEDIA_IMAGES)
        controller.pause().resume()
        assertEquals("올릴 앱을 고르세요", main.text(R.id.status))

        pick("M-STOCK")
        controller.pause().resume()
        assertEquals("자동 올리기 켜짐", main.text(R.id.status))

        AppSettings(app).autoUpload = false
        controller.pause().resume()
        assertEquals("자동 올리기 꺼짐", main.text(R.id.status))
        idleUntil("웹앱 열기") { shadowOf(main.findViewById<android.webkit.WebView>(R.id.web)).lastLoadedUrl != null }
        assertTrue(main.findViewById<View>(R.id.open_settings).performClick())
        val popup = org.robolectric.shadows.ShadowPopupMenu.getLatestPopupMenu()
        shadowOf(popup).onMenuItemClickListener.onMenuItemClick(popup.menu.findItem(MainActivity.MENU_UPLOAD))
        assertEquals(SettingsActivity::class.java.name, shadowOf(main).nextStartedActivity.component?.className)
    }
}
