package com.maemaemoa.app

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import com.maemaemoa.app.core.PhotoAccess

/** 본 화면·설정·앱 선택이 같은 요청 상태와 영구 거절 이력을 사용한다. */
class PhotoPermissionController(private val activity: ComponentActivity, private val changed: () -> Unit) {
    private val session get() = (activity.application as MoaApplication).photoPrompt
    private val prefs get() = activity.getSharedPreferences("moa_photo_permission", 0)
    private val launcher = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        session.finish()
        refresh()
    }
    private val settingsLauncher = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        session.finish()
        refresh()
    }

    fun requiresSettings(): Boolean =
        MediaScanner.access(activity) == PhotoAccess.NONE && prefs.getBoolean("requested", false) &&
            !activity.shouldShowRequestPermissionRationale(MediaScanner.imagePermissions().first())

    fun onResume() {
        changed()
        if (MediaScanner.access(activity) != PhotoAccess.FULL && session.begin()) requestOrExplain()
    }

    fun requestFromButton() {
        if (MediaScanner.access(activity) == PhotoAccess.FULL) return
        if (session.systemUiOpen) return
        session.openSettings()
        requestOrExplain(openSettingsWhenBlocked = true)
    }

    private fun requestOrExplain(openSettingsWhenBlocked: Boolean = false) {
        if (requiresSettings()) {
            session.finish()
            if (openSettingsWhenBlocked) openSettings()
            return // 상시 안내 버튼에서만 설정으로 이동한다. onResume에서는 자동 이동하지 않는다.
        }
        if (activity.shouldShowRequestPermissionRationale(MediaScanner.imagePermissions().first())) {
            AlertDialog.Builder(activity)
                .setMessage(R.string.photo_request_reason)
                .setPositiveButton(R.string.photo_allow) { _, _ -> launch() }
                .setNegativeButton(android.R.string.cancel) { _, _ -> session.finish() }
                .setOnCancelListener { session.finish() }
                .show()
        } else launch()
    }

    private fun launch() {
        prefs.edit().putBoolean("requested", true).commit()
        launcher.launch(MediaScanner.imagePermissions())
    }

    private fun openSettings() {
        session.openSettings()
        try {
            settingsLauncher.launch(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
        } catch (_: ActivityNotFoundException) {
            session.finish()
        }
    }

    private fun refresh() {
        changed()
        if (MediaScanner.access(activity) == PhotoAccess.FULL) Scheduler.schedule(activity, replace = false)
    }
}
