package com.maemaemoa.app

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.widget.Button
import android.widget.EditText
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import com.maemaemoa.app.core.MiniJson
import com.maemaemoa.app.core.MoaApi
import com.maemaemoa.app.core.PairErrors
import com.maemaemoa.app.core.PairResult
import com.maemaemoa.app.core.PairDefaults
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.ServerAddress
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 연결 화면: 서버 주소·사용자 이름·비밀번호·기기 이름으로 기기 토큰을 받는다.
 * 비밀번호는 요청 한 번에 쓰고 입력칸에서 바로 지운다(저장하지 않는다).
 */
class PairActivity : ComponentActivity() {
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private lateinit var server: EditText
    private lateinit var username: EditText
    private lateinit var password: EditText
    private lateinit var deviceName: EditText
    private lateinit var serverHint: TextView
    private lateinit var error: TextView
    private lateinit var connect: Button
    private lateinit var progress: ProgressBar
    private val photos = PhotoPermissionController(this) { refreshPhotoAccess() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_pair)
        fitSystemBars(findViewById(R.id.root))
        server = findViewById(R.id.server)
        username = findViewById(R.id.username)
        password = findViewById(R.id.password)
        deviceName = findViewById(R.id.device_name)
        serverHint = findViewById(R.id.server_hint)
        error = findViewById(R.id.error)
        connect = findViewById(R.id.connect)
        progress = findViewById(R.id.progress)
        findViewById<Button>(R.id.photo_action).setOnClickListener { photos.requestFromButton() }

        val previous = ConnectionStore(this).load()
        if (savedInstanceState == null) {
            server.setText(PairDefaults.server(previous?.origin, BuildConfig.DEFAULT_SERVER_URL))
            deviceName.setText(previous?.deviceName?.takeIf { it.isNotBlank() } ?: defaultDeviceName())
        }
        val disconnected = intent.getBooleanExtra(EXTRA_DISCONNECTED, false) || AppSettings(this).disconnected
        findViewById<TextView>(R.id.notice).visibility = if (disconnected) View.VISIBLE else View.GONE

        server.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) = showServerHint()
        })
        showServerHint()
        connect.setOnClickListener { submit() }
        password.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_DONE) {
                submit()
                true
            } else {
                false
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (::server.isInitialized) photos.onResume()
    }

    private fun refreshPhotoAccess() {
        if (!::server.isInitialized) return
        findViewById<Button>(R.id.photo_action).apply {
            visibility = if (MediaScanner.access(this@PairActivity) == PhotoAccess.FULL) View.GONE else View.VISIBLE
            setText(if (photos.requiresSettings()) R.string.photo_open_settings else R.string.photo_allow)
        }
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun showServerHint() {
        val text = server.text.toString()
        val result = if (text.isBlank()) null else ServerAddress.check(text)
        val message = when (result) {
            is ServerAddress.Result.Ok -> result.warning
            is ServerAddress.Result.Rejected -> result.reason
            null -> null
        }
        serverHint.text = message ?: ""
        serverHint.visibility = if (message == null) View.GONE else View.VISIBLE
    }

    private fun submit() {
        if (!connect.isEnabled) return
        error.visibility = View.GONE
        val origin = when (val check = ServerAddress.check(server.text.toString())) {
            is ServerAddress.Result.Ok -> check.origin
            is ServerAddress.Result.Rejected -> return showError(PairErrors.address(check).toString())
        }
        val user = username.text.toString().trim()
        if (user.isEmpty()) return showError(getString(R.string.pair_need_username))
        val secret = password.text.toString()
        password.text.clear()
        if (secret.isEmpty()) return showError(getString(R.string.pair_need_password))
        val name = deviceName.text.toString().trim().ifEmpty { defaultDeviceName() }.take(40)

        setBusy(true)
        executor.execute {
            val result = runCatching { MoaApi(origin).pair(user, secret, name) }
            runOnUiThread { finishPairing(origin, result) }
        }
    }

    private fun finishPairing(origin: String, result: Result<PairResult>) {
        if (isFinishing || isDestroyed) return
        setBusy(false)
        // 실패 이유는 분류(사용자가 그대로 읽어 줄 짧은 말)와 해 볼 일로 나눠 보여 준다.
        val paired = result.getOrElse { return showError(PairErrors.describe(it).toString()) }
        if (paired.token.isEmpty()) return showError(PairErrors.describe(MiniJson.ParseError("토큰 없음")).toString())
        val now = System.currentTimeMillis()
        ConnectionStore(this).save(Connection(origin, paired.token, paired.deviceId, paired.deviceName, now))
        AppSettings(this).startFresh(now)
        Notifier.clearDisconnected(this)
        // 예전 서버의 세션 쿠키를 쓰지 않도록 비운다. 본 화면이 토큰으로 새 세션을 받는다.
        CookieManager.getInstance().removeAllCookies(null)
        Scheduler.schedule(this, replace = true)
        startActivities(
            arrayOf(
                Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
                Intent(this, SettingsActivity::class.java),
            ),
        )
        finish()
    }

    private fun showError(message: String) {
        error.text = message
        error.visibility = View.VISIBLE
    }

    private fun setBusy(busy: Boolean) {
        connect.isEnabled = !busy
        progress.visibility = if (busy) View.VISIBLE else View.GONE
    }

    private fun defaultDeviceName(): String =
        (Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: android.os.Build.MODEL ?: "안드로이드").trim().take(40)

    companion object {
        const val EXTRA_DISCONNECTED = "disconnected"
    }
}
