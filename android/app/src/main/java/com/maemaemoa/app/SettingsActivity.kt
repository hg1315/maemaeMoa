package com.maemaemoa.app

import android.Manifest
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.widget.Button
import android.widget.CheckBox
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import com.maemaemoa.app.core.AppChoice
import com.maemaemoa.app.core.AppChoices
import com.maemaemoa.app.core.DiagSnapshot
import com.maemaemoa.app.core.DiagnosticsReport
import com.maemaemoa.app.core.MoaApi
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.QueueItem
import com.maemaemoa.app.core.ScanStats
import com.maemaemoa.app.core.ScreenshotScan
import com.maemaemoa.app.core.UploadPolicy
import java.net.URI
import java.time.ZoneId
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** 자동 올리기 설정: 권한, 켜기·Wi-Fi, 올릴 앱 고르기, 대기열, 절전, 연결 해제. */
class SettingsActivity : ComponentActivity() {
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private lateinit var connection: Connection
    private lateinit var settings: AppSettings
    private var photoAsked = false
    private var notifyAsked = false

    private val askPhotos = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        photoAsked = true
        refresh()
        if (MediaScanner.access(this) == PhotoAccess.FULL) Scheduler.schedule(this, replace = false)
        loadApps()
    }

    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        notifyAsked = true
        refresh()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        connection = ConnectionStore(this).load() ?: return finish()
        settings = AppSettings(this)
        setContentView(R.layout.activity_settings)
        fitSystemBars(findViewById(R.id.root))
        findViewById<ImageButton>(R.id.back).setOnClickListener { finish() }

        val host = runCatching { URI(connection.origin).authority }.getOrNull() ?: connection.origin
        findViewById<TextView>(R.id.connection_info).text = getString(R.string.settings_connection_info, host, connection.deviceName)

        findViewById<Switch>(R.id.auto_upload).apply {
            isChecked = settings.autoUpload
            setOnCheckedChangeListener { _, checked ->
                settings.autoUpload = checked
                refresh()
            }
        }
        findViewById<Switch>(R.id.wifi_only).apply {
            isChecked = settings.wifiOnly
            setOnCheckedChangeListener { _, checked ->
                settings.wifiOnly = checked
                Scheduler.schedule(this@SettingsActivity, replace = true)
            }
        }
        findViewById<Button>(R.id.photo_button).setOnClickListener { askPhotoAccess() }
        findViewById<Button>(R.id.notify_button).setOnClickListener { askNotificationAccess() }
        findViewById<Button>(R.id.upload_now).setOnClickListener {
            // 다시 시도를 기다리던 사진도 지금 올린다(대기열은 작업만 고치므로 요청만 남긴다).
            settings.requestRetryNow()
            Scheduler.runNow(this)
            Toast.makeText(this, R.string.settings_upload_now_started, Toast.LENGTH_SHORT).show()
        }
        findViewById<Button>(R.id.backlog).setOnClickListener { confirmBacklog() }
        findViewById<Button>(R.id.battery_button).setOnClickListener {
            open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
        findViewById<Button>(R.id.unpair).setOnClickListener { confirmUnpair() }
        findViewById<Button>(R.id.diag_scan).setOnClickListener { scanNow() }
        findViewById<Button>(R.id.diag_copy).setOnClickListener { copyDiagnostics() }
    }

    override fun onResume() {
        super.onResume()
        if (!::connection.isInitialized) return
        refresh()
        loadApps()
    }

    // ── 진단 ──

    /** 화면에 보이는 진단 글. "진단 내용 복사"는 이 글을 그대로 복사한다. */
    private var diagnostics: String = ""

    private fun refreshDiagnostics() {
        val view = findViewById<TextView>(R.id.diag_text)
        val current = connection
        executor.execute {
            val text = DiagnosticsReport.render(snapshot(current), ZoneId.systemDefault())
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                diagnostics = text
                view.text = text
            }
        }
    }

    /** 진단에 쓸 것만 모은다(백그라운드 스레드). 토큰은 넣지 않는다. */
    private fun snapshot(current: Connection): DiagSnapshot {
        val access = MediaScanner.access(this)
        val queue = settings.loadQueue()
        return DiagSnapshot(
            nowMillis = System.currentTimeMillis(),
            appVersion = BuildConfig.VERSION_NAME,
            androidVersion = "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})",
            device = "${Build.MANUFACTURER} ${Build.MODEL}",
            server = current.origin,
            deviceName = current.deviceName,
            disconnected = settings.disconnected,
            lastServer = settings.lastServer(),
            photoAccess = access,
            notificationsAllowed = if (Build.VERSION.SDK_INT >= 33) Notifier.canNotify(this) else null,
            autoUpload = settings.autoUpload,
            wifiOnly = settings.wifiOnly,
            selectedApps = settings.selection().keys.sorted(),
            batteryExempt = getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(packageName) == true,
            autoScan = settings.lastScan(manual = false),
            manualScan = settings.lastScan(manual = true),
            waiting = queue.all().count { it.state == QueueItem.State.WAITING },
            awaitingAnalysis = queue.awaitingAnalysis().size,
            stalled = queue.stalledCount(),
            lastFailure = settings.lastFailure(),
            recent = if (access == PhotoAccess.FULL) DiagnosticsReport.recent(MediaScanner.recentScreenshots(this, RECENT_SHOWN)) else emptyList(),
        )
    }

    /**
     * "지금 스캔": 연결한 뒤 저장된 스크린샷을 이유별로 세고(대기열은 바꾸지 않는다), 서버에 연결을 확인하고,
     * 실제로 넣고 올리는 작업을 바로 돌린다.
     */
    private fun scanNow() {
        val button = findViewById<Button>(R.id.diag_scan)
        button.isEnabled = false
        val current = connection
        executor.execute {
            val now = System.currentTimeMillis()
            val stats = if (MediaScanner.access(this) == PhotoAccess.FULL) {
                ScreenshotScan(DeviceGallery(this)).preview(settings.loadQueue(), settings.uploadSettings(current), now)
            } else {
                ScanStats.permissionMissing(now, manual = true)
            }
            settings.recordScan(stats)
            runCatching { MoaApi(current.origin, current.token, settings.serverObserver()).me() }
            Scheduler.runNow(this)
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                button.isEnabled = true
                refresh()
                Toast.makeText(this, R.string.diag_scanned, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun copyDiagnostics() {
        val text = diagnostics.ifEmpty { return }
        getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(getString(R.string.section_diagnostics), text))
        Toast.makeText(this, R.string.diag_copied, Toast.LENGTH_SHORT).show()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun refresh() {
        val access = MediaScanner.access(this)
        findViewById<TextView>(R.id.photo_status).setText(
            when (access) {
                PhotoAccess.FULL -> R.string.photo_full
                PhotoAccess.PARTIAL -> R.string.photo_partial
                PhotoAccess.NONE -> R.string.photo_none
            },
        )
        findViewById<Button>(R.id.photo_button).apply {
            visibility = if (access == PhotoAccess.FULL) View.GONE else View.VISIBLE
            setText(if (access == PhotoAccess.PARTIAL || photoAsked) R.string.photo_open_settings else R.string.photo_allow)
        }

        val notifySection = findViewById<View>(R.id.notify_section)
        if (Build.VERSION.SDK_INT >= 33) {
            notifySection.visibility = View.VISIBLE
            val allowed = Notifier.canNotify(this)
            findViewById<TextView>(R.id.notify_status).setText(if (allowed) R.string.notify_on else R.string.notify_off)
            findViewById<Button>(R.id.notify_button).apply {
                visibility = if (allowed) View.GONE else View.VISIBLE
                setText(if (notifyAsked) R.string.photo_open_settings else R.string.notify_allow)
            }
        } else {
            notifySection.visibility = View.GONE
        }

        val queue = settings.loadQueue()
        val stalled = queue.stalledCount()
        val status = getString(
            R.string.settings_queue_status,
            queue.all().count { it.state == QueueItem.State.WAITING },
            queue.all().count { it.state == QueueItem.State.UPLOADED },
        )
        findViewById<TextView>(R.id.queue_status).text = if (stalled > 0) status + "\n" + getString(R.string.settings_queue_stalled, stalled) else status
        val last = settings.lastResult
        findViewById<TextView>(R.id.last_result).apply {
            text = last
            visibility = if (last.isEmpty()) View.GONE else View.VISIBLE
        }

        val ignoring = getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(packageName) == true
        findViewById<TextView>(R.id.battery_status).setText(if (ignoring) R.string.battery_ignored else R.string.battery_optimized)
        // 권한·켜기·대기열이 바뀌면 진단 글도 다시 만든다.
        refreshDiagnostics()
    }

    private fun askPhotoAccess() {
        if (MediaScanner.access(this) == PhotoAccess.PARTIAL || photoAsked) openAppDetails() else askPhotos.launch(MediaScanner.imagePermissions())
    }

    private fun askNotificationAccess() {
        if (Build.VERSION.SDK_INT < 33) return
        if (notifyAsked) {
            open(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        } else {
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    /** 최근 스크린샷에서 앱 이름을 모아 고르게 한다. */
    private fun loadApps() {
        val list = findViewById<LinearLayout>(R.id.app_list)
        val empty = findViewById<TextView>(R.id.app_empty)
        val access = MediaScanner.access(this)
        val selected = settings.selectedApps
        executor.execute {
            val recent = if (access == PhotoAccess.FULL) MediaScanner.recentScreenshots(this, RECENT_LIMIT) else emptyList()
            val choices = AppChoices.from(recent, selected)
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                list.removeAllViews()
                choices.forEach { list.addView(choiceView(it)) }
                empty.setText(if (access == PhotoAccess.FULL) R.string.apps_empty else R.string.apps_need_permission)
                empty.visibility = if (choices.isEmpty()) View.VISIBLE else View.GONE
            }
        }
    }

    private fun choiceView(choice: AppChoice): View = CheckBox(this).apply {
        val name = if (choice.key == UploadPolicy.NO_APP) getString(R.string.apps_no_name) else choice.key
        text = if (choice.count > 0) getString(R.string.apps_choice, name, choice.count) else name
        isChecked = choice.selected
        minHeight = resources.getDimensionPixelSize(R.dimen.touch_target)
        setOnCheckedChangeListener { _, checked ->
            // 고른 시각을 남긴다: 고르기 전에 찍은 그 앱의 스샷은 자동으로 올리지 않는다(지난 스샷 올리기로만).
            settings.setAppSelected(choice.key, checked, System.currentTimeMillis())
            refreshDiagnostics()
        }
    }

    private fun confirmBacklog() {
        val upload = settings.uploadSettings(connection)
        if (upload.selectedApps.isEmpty()) {
            Toast.makeText(this, R.string.backlog_need_apps, Toast.LENGTH_SHORT).show()
            return
        }
        if (MediaScanner.access(this) != PhotoAccess.FULL) {
            Toast.makeText(this, R.string.apps_need_permission, Toast.LENGTH_SHORT).show()
            return
        }
        val queue = settings.loadQueue()
        executor.execute {
            // 감지 작업이 실제로 넣을 때와 같은 함수로 센다(확인 창의 숫자와 올라가는 장수가 같다).
            val count = ScreenshotScan(DeviceGallery(this)).olderScreenshots(queue, upload).size
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (count == 0) {
                    Toast.makeText(this, R.string.backlog_none, Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                AlertDialog.Builder(this)
                    .setMessage(getString(R.string.backlog_confirm, count))
                    .setPositiveButton(R.string.backlog_ok) { _, _ ->
                        settings.requestBacklog()
                        Scheduler.runNow(this)
                    }
                    .setNegativeButton(android.R.string.cancel, null)
                    .show()
            }
        }
    }

    private fun confirmUnpair() {
        AlertDialog.Builder(this)
            .setMessage(R.string.unpair_confirm)
            .setPositiveButton(R.string.unpair) { _, _ -> unpair() }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun unpair() {
        val current = connection
        executor.execute {
            val serverDone = runCatching { MoaApi(current.origin, current.token).unpairSelf(current.deviceId) }.isSuccess
            runOnUiThread {
                Scheduler.cancelAll(this)
                ConnectionStore(this).clear()
                settings.clearAll()
                CookieManager.getInstance().removeAllCookies(null)
                WebStorage.getInstance().deleteAllData()
                if (!serverDone) Toast.makeText(this, R.string.unpair_server_failed, Toast.LENGTH_LONG).show()
                startActivity(Intent(this, PairActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
                finish()
            }
        }
    }

    private fun openAppDetails() = open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

    private fun open(intent: Intent) {
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.settings_open_failed, Toast.LENGTH_SHORT).show()
        }
    }

    private companion object {
        const val RECENT_LIMIT = 300
        const val RECENT_SHOWN = 5
    }
}
