package com.maemaemoa.app

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.View
import android.view.animation.Animation
import android.view.animation.LinearInterpolator
import android.view.animation.RotateAnimation
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import android.widget.PopupMenu
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import com.maemaemoa.app.core.ApiException
import com.maemaemoa.app.core.Links
import com.maemaemoa.app.core.MoaApi
import com.maemaemoa.app.core.MoveServerLink
import com.maemaemoa.app.core.QueueItem
import com.maemaemoa.app.core.StatusLine
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * 본 화면: 연결한 서버의 웹앱을 그대로 띄운다. 띄우기 전에 기기 토큰으로 웹 세션을 받아 로그인된 상태로 만든다.
 * 서버 출처 밖의 주소는 열지 않고 기본 브라우저로 넘긴다.
 */
class MainActivity : ComponentActivity() {
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    // 일시키기는 재연결·서버 이동과 분리하고, 실행 중 작업 뒤에 새 요청을 쌓지 않는다.
    private val wakeExecutor = ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, SynchronousQueue())
    private var wakeFuture: Future<*>? = null
    private var wakeCall: MoaApi.WakeCall? = null
    private lateinit var connection: Connection
    private lateinit var web: WebView
    private lateinit var errorPanel: View
    private lateinit var errorText: TextView
    private lateinit var progress: ProgressBar
    private lateinit var status: TextView
    private lateinit var wakeButton: Button
    private lateinit var wakeWorking: ImageView
    private val wakeHandler = Handler(Looper.getMainLooper())
    private var waking = false
    private var wakeGeneration = 0
    private var pendingHash: String? = null
    private var loaded = false
    private var moving = false
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val photos = PhotoPermissionController(this) { refreshPhotoStatus() }

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        val data = result.data
        val uris = if (result.resultCode != Activity.RESULT_OK || data == null) {
            null
        } else {
            val clip = data.clipData
            when {
                clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
        }
        callback.onReceiveValue(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Notifier.createChannels(this)
        val stored = ConnectionStore(this).load()
        if (stored == null || AppSettings(this).disconnected) {
            openPairing()
            return
        }
        connection = stored
        setContentView(R.layout.activity_main)
        fitSystemBars(findViewById(R.id.root))
        web = findViewById(R.id.web)
        errorPanel = findViewById(R.id.error_panel)
        errorText = findViewById(R.id.error_text)
        progress = findViewById(R.id.progress)
        status = findViewById(R.id.status)
        wakeButton = findViewById(R.id.request_wake)
        wakeWorking = findViewById(R.id.wake_working)
        wakeButton.setOnClickListener { requestWake() }
        findViewById<TextView>(R.id.app_version).text = "v" + BuildConfig.VERSION_NAME
        findViewById<Button>(R.id.photo_action).setOnClickListener { photos.requestFromButton() }
        findViewById<ImageButton>(R.id.open_settings).setOnClickListener { anchor ->
            PopupMenu(this, anchor).apply {
                menu.add(0, MENU_UPLOAD, 0, R.string.open_settings)
                menu.add(0, MENU_WEB_SETTINGS, 1, R.string.open_web_settings)
                menu.add(0, MENU_REPORT, 2, R.string.open_report)
                setOnMenuItemClickListener { item ->
                    when (item.itemId) {
                        MENU_UPLOAD -> startActivity(Intent(this@MainActivity, SettingsActivity::class.java))
                        MENU_WEB_SETTINGS -> openInternal("#/settings")
                        MENU_REPORT -> openInternal("#/issues")
                        else -> return@setOnMenuItemClickListener false
                    }
                    true
                }
                show()
            }
        }
        findViewById<Button>(R.id.retry).setOnClickListener { openSession() }
        configureWebView()
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (::web.isInitialized && web.canGoBack()) web.goBack() else finish()
                }
            },
        )
        pendingHash = intent.getStringExtra(EXTRA_HASH)?.takeIf(Links::isSafeHash)
        Scheduler.schedule(this, replace = false)
        openSession()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val hash = intent.getStringExtra(EXTRA_HASH)?.takeIf(Links::isSafeHash) ?: return
        if (loaded) web.loadUrl(connection.origin + "/" + hash) else pendingHash = hash
    }

    override fun onResume() {
        super.onResume()
        if (!::connection.isInitialized) return
        if (AppSettings(this).disconnected || ConnectionStore(this).load() == null) {
            openPairing()
            return
        }
        photos.onResume()
    }

    private fun refreshPhotoStatus() {
        if (!::status.isInitialized) return
        val settings = AppSettings(this)
        val waiting = settings.loadQueue().all().count { it.state == QueueItem.State.WAITING }
        status.text = StatusLine.of(settings.autoUpload, settings.selectedApps.size, MediaScanner.access(this), waiting)
        findViewById<Button>(R.id.photo_action).apply {
            visibility = if (MediaScanner.access(this@MainActivity) == com.maemaemoa.app.core.PhotoAccess.FULL) View.GONE else View.VISIBLE
            setText(if (photos.requiresSettings()) R.string.photo_open_settings else R.string.photo_allow)
        }
    }

    private fun requestWake() {
        if (waking || wakeExecutor.activeCount > 0) return
        if (AppSettings(this).disconnected || ConnectionStore(this).load() == null) {
            findViewById<View>(R.id.wake_container).visibility = View.GONE
            return
        }
        waking = true
        val generation = ++wakeGeneration
        val started = SystemClock.uptimeMillis()
        wakeButton.isEnabled = false
        wakeButton.text = ""
        wakeButton.contentDescription = getString(R.string.wake_working)
        wakeWorking.visibility = View.VISIBLE
        wakeWorking.startAnimation(RotateAnimation(
            0f, 360f, Animation.RELATIVE_TO_SELF, 0.5f, Animation.RELATIVE_TO_SELF, 0.5f,
        ).apply {
            duration = 500
            repeatCount = Animation.INFINITE
            interpolator = LinearInterpolator()
        })
        // 응답을 기다려도 최대 10초에 복귀하고, 늦게 도착한 결과는 요청 번호로 구분해 무시한다.
        wakeHandler.postDelayed({
            cancelWake()
            finishWake(generation, Result.failure(IOException()))
        }, 10_000)
        runCatching {
            getSystemService(Vibrator::class.java)?.vibrate(VibrationEffect.createOneShot(20, VibrationEffect.DEFAULT_AMPLITUDE))
        }
        val current = connection
        val call = MoaApi(current.origin, current.token).wakeCall()
        wakeCall = call
        try {
            wakeFuture = wakeExecutor.submit {
                val outcome = runCatching { call.execute() }
                runOnUiThread {
                    if (isFinishing || isDestroyed || !waking || generation != wakeGeneration) return@runOnUiThread
                    val remaining = (3_000 - (SystemClock.uptimeMillis() - started)).coerceAtLeast(0)
                    wakeHandler.postDelayed({ finishWake(generation, outcome) }, remaining)
                }
            }
        } catch (_: RejectedExecutionException) {
            cancelWake()
            wakeHandler.postDelayed({ finishWake(generation, Result.failure(IOException())) }, 3_000)
        }
    }

    private fun cancelWake() {
        wakeFuture?.cancel(true)
        wakeFuture = null
        wakeCall?.cancel()
        wakeCall = null
    }

    private fun finishWake(generation: Int, outcome: Result<Boolean>) {
        if (isFinishing || isDestroyed || !waking || generation != wakeGeneration) return
        waking = false
        wakeFuture = null
        wakeCall = null
        wakeHandler.removeCallbacksAndMessages(null)
        wakeWorking.clearAnimation()
        wakeWorking.visibility = View.GONE
        wakeButton.setText(R.string.wake_button)
        wakeButton.contentDescription = getString(R.string.wake_description)
        wakeButton.isEnabled = true
        val message = when {
            outcome.isFailure -> R.string.wake_failed
            outcome.getOrNull() == true -> R.string.wake_accepted
            else -> R.string.wake_limited
        }
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    override fun onDestroy() {
        waking = false
        cancelWake()
        wakeExecutor.shutdownNow()
        wakeHandler.removeCallbacksAndMessages(null)
        if (::wakeWorking.isInitialized) wakeWorking.clearAnimation()
        executor.shutdownNow()
        fileCallback?.onReceiveValue(null)
        fileCallback = null
        if (::web.isInitialized) {
            web.stopLoading()
            web.destroy()
        }
        super.onDestroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        WebView.setWebContentsDebuggingEnabled(false)
        web.settings.apply {
            // 기존 표식 MaemaeMoaAndroid/1(웹의 앱 판별)은 그대로 두고, 그 뒤에 설치된 앱 버전 토큰을 더한다(업데이트 알림 준비).
            userAgentString = userAgentString + " MaemaeMoaAndroid/1 MaemaeMoaApp/" + BuildConfig.VERSION_NAME
            // 웹앱이 자바스크립트로 동작한다. 연결한 서버의 출처만 열고, 앱 쪽 기능을 자바스크립트에 내주지 않는다(addJavascriptInterface 없음).
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            setGeolocationEnabled(false)
            mediaPlaybackRequiresUserGesture = true
        }
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(web, false)

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                // 캡처 분류하기(F20)는 0.20.1에서 뺐다(앱 제보 19). 옛 웹의 maemaemoa://classify는 아래에서 막기만 한다.
                // 새 소식 시트의 '변경 적용하기'(F37): 앱 전용 주소를 이 WebView에서만 가로챈다.
                if (MoveServerLink.isLink(url)) {
                    val target = MoveServerLink.target(url, connection.origin)
                    if (target == null) {
                        Toast.makeText(this@MainActivity, R.string.move_invalid, Toast.LENGTH_LONG).show()
                    } else {
                        switchServer(target)
                    }
                    return true
                }
                if (Links.sameOrigin(connection.origin, url)) return false
                if (Links.openExternally(url)) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url).addCategory(Intent.CATEGORY_BROWSABLE))
                    } catch (_: ActivityNotFoundException) {
                        // 열 앱이 없다.
                    }
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                progress.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) showError(getString(R.string.error_network))
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // 화면 엔진이 죽었다. 이 WebView는 더 쓸 수 없으므로 화면을 새로 만든다.
                recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val intent = params.createIntent()
                if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                return try {
                    pickFiles.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    fileCallback = null
                    callback.onReceiveValue(null)
                    true
                }
            }
        }
        web.setDownloadListener { url, _, contentDisposition, mimeType, _ -> download(url, contentDisposition, mimeType) }
    }

    /** 토큰으로 연결을 확인하고, 웹 세션이 없으면 받아서 웹앱을 연다. */
    private fun openSession() {
        findViewById<View>(R.id.wake_container).visibility = View.GONE
        errorPanel.visibility = View.GONE
        progress.visibility = View.VISIBLE
        val origin = connection.origin
        val cookie = CookieManager.getInstance().getCookie(origin)
        val api = MoaApi(origin, connection.token, AppSettings(this).serverObserver())
        executor.execute {
            val outcome: Result<String?> = runCatching {
                api.me()
                if (api.sessionValid(cookie)) null else api.sessionCookie()
            }
            runOnUiThread { afterSession(outcome) }
        }
    }

    private fun afterSession(outcome: Result<String?>) {
        if (isFinishing || isDestroyed) return
        val failure = outcome.exceptionOrNull()
        if (failure is ApiException && failure.status == 401) {
            AppSettings(this).disconnected = true
            Scheduler.cancelAll(this)
            openPairing()
            return
        }
        if (failure != null) {
            showError(if (failure is ApiException) failure.detail else getString(if (failure is IOException) R.string.error_network else R.string.error_not_moa))
            return
        }
        findViewById<View>(R.id.wake_container).visibility = View.VISIBLE
        val setCookie = outcome.getOrNull()
        if (setCookie == null) {
            load()
            return
        }
        val cookies = CookieManager.getInstance()
        cookies.setCookie(connection.origin, setCookie) {
            cookies.flush()
            load()
        }
    }

    /**
     * 서버 옮기기(F37). 추가 확인 없이 같은 기기 토큰으로 새 출처의 me를 확인하고, 성공하면 저장된 연결의 origin만 바꾼다
     * (토큰·기기 정보 그대로). 그 뒤 새 출처로 웹 세션을 받아 홈을 연다. 실패하면(401 포함) 지금 연결을 그대로 둔다.
     * 확인 요청은 진단의 "마지막 확인"에 남기지 않는다(아직 옛 서버에 연결된 상태다).
     */
    internal fun switchServer(target: String) {
        if (moving) return
        moving = true
        errorPanel.visibility = View.GONE
        progress.visibility = View.VISIBLE
        Toast.makeText(this, R.string.move_connecting, Toast.LENGTH_SHORT).show()
        val previous = connection
        executor.execute {
            val outcome = runCatching { MoaApi(target, previous.token).me() }
            runOnUiThread { afterMove(previous, target, outcome.isSuccess) }
        }
    }

    private fun afterMove(previous: Connection, target: String, verified: Boolean) {
        moving = false
        if (isFinishing || isDestroyed) return
        if (!verified) {
            progress.visibility = View.GONE
            Toast.makeText(this, R.string.move_failed, Toast.LENGTH_LONG).show()
            return
        }
        val moved = previous.copy(origin = target)
        ConnectionStore(this).save(moved)
        connection = moved
        Toast.makeText(this, R.string.move_done, Toast.LENGTH_SHORT).show()
        openSession()
    }

    private fun load() {
        val hash = pendingHash ?: ""
        pendingHash = null
        loaded = true
        web.loadUrl(connection.origin + "/" + hash)
    }

    /** 네이티브 메뉴의 고정 경로만 연다. 외부 Intent의 허용 범위는 늘리지 않는다. */
    private fun openInternal(hash: String) {
        if (hash != "#/settings" && hash != "#/issues") return
        if (loaded) web.loadUrl(connection.origin + "/" + hash) else pendingHash = hash
    }

    private fun showError(message: String) {
        progress.visibility = View.GONE
        errorText.text = message
        errorPanel.visibility = View.VISIBLE
    }

    /** 원본 받기·CSV·백업. 같은 출처만, 웹 세션 쿠키를 붙여 기기의 다운로드 관리자로 받는다. */
    private fun download(url: String, contentDisposition: String?, mimeType: String?) {
        if (!Links.sameOrigin(connection.origin, url)) return
        val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
        val request = DownloadManager.Request(Uri.parse(url)).apply {
            CookieManager.getInstance().getCookie(url)?.let { addRequestHeader("Cookie", it) }
            if (!mimeType.isNullOrBlank()) setMimeType(mimeType)
            setTitle(name)
            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (Build.VERSION.SDK_INT >= 29) {
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            } else {
                setDestinationInExternalFilesDir(this@MainActivity, Environment.DIRECTORY_DOWNLOADS, name)
            }
        }
        try {
            getSystemService(DownloadManager::class.java)?.enqueue(request)
            Toast.makeText(this, R.string.download_started, Toast.LENGTH_SHORT).show()
        } catch (_: RuntimeException) {
            Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show()
        }
    }

    private fun openPairing() {
        startActivity(
            Intent(this, PairActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                .putExtra(PairActivity.EXTRA_DISCONNECTED, AppSettings(this).disconnected),
        )
        finish()
    }

    companion object {
        const val EXTRA_HASH = "hash"
        const val MENU_UPLOAD = 1
        const val MENU_WEB_SETTINGS = 2
        const val MENU_REPORT = 3
    }
}
