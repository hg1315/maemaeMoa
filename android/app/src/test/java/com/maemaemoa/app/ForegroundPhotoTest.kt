package com.maemaemoa.app

import android.Manifest
import android.content.pm.PackageManager
import android.provider.Settings
import android.widget.Button
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf

class ForegroundPhotoTest : RoboTestBase() {
    @Test fun pairingChecksPhotoAccessBeforeAnyConnectionExists() {
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val pair = Robolectric.buildActivity(PairActivity::class.java).setup().get()
        assertTrue(pair.visible(R.id.photo_action))
        assertEquals(MediaScanner.imagePermissions().toList(), shadowOf(pair).lastRequestedPermission.requestedPermissions.toList())
        assertEquals(null, ConnectionStore(app).load())
    }

    @Test fun missingAccessIsRequestedOnEntryAndRefusalDoesNotLoop() {
        connect(server().origin)
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val main = controller.get()
        val asked = shadowOf(main).lastRequestedPermission
        assertEquals(MediaScanner.imagePermissions().toList(), asked.requestedPermissions.toList())
        main.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, IntArray(asked.requestedPermissions.size) { PackageManager.PERMISSION_DENIED })
        controller.pause().resume()
        assertFalse((app as MoaApplication).photoPrompt.begin())
        assertEquals(app.getString(R.string.photo_open_settings), main.text(R.id.photo_action))
        main.findViewById<Button>(R.id.photo_action).performClick()
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(main).nextStartedActivity.action)
    }

    @Test fun fullAccessDoesNotAskAndRestorationUpdatesNotice() {
        connect(server().origin)
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val main = controller.get()
        assertFalse(main.visible(R.id.photo_action))
        deny(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        controller.pause().resume()
        assertTrue(main.visible(R.id.photo_action))
        grant(Manifest.permission.READ_MEDIA_IMAGES)
        controller.pause().resume()
        assertFalse(main.visible(R.id.photo_action))
    }
}
