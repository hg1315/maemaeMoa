package com.maemaemoa.app

import android.content.ContentUris
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.widget.FrameLayout
import android.widget.ScrollView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.IntentCompat
import com.maemaemoa.app.core.Action
import com.maemaemoa.app.core.ApplyPlan
import com.maemaemoa.app.core.Choice
import com.maemaemoa.app.core.ClassifyApplier
import com.maemaemoa.app.core.ClassifyRules
import com.maemaemoa.app.core.ClassifyState
import com.maemaemoa.app.core.FiledItem
import com.maemaemoa.app.core.ManualUpload
import com.maemaemoa.app.core.PendingApply
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.PlanItem
import com.maemaemoa.app.core.Shot
import com.maemaemoa.app.core.UploadKind
import com.maemaemoa.app.core.UploadSink
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 캡처 후 바로 정리하기(F20): 공유 목록에서 매매모아를 고르면 열리는 정리 시트. 폴더와 매매모아에 올리기 유형을 고른다(둘 다 가능).
 * 사용자가 직접 보낸 것이므로 확인 화면 없이 바로 적용한다. 스크린샷 폴더의 사진이면 정리 방식(원본 유지/이동)을 따르고,
 * 그 밖의 사진은 사본을 폴더(또는 올리기용 앱 전용 사본)에 둔다. 올리기로 고른 것만 서버로 간다. content:// 이미지만 받는다.
 */
class ShareActivity : ComponentActivity() {
    private lateinit var ui: Ui
    private lateinit var root: FrameLayout
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private val store by lazy { ClassifyStore(this) }
    private var state = ClassifyState()
    private var uris: List<Uri> = emptyList()
    private var folder: String? = null
    private var kind: UploadKind? = null
    private var plan: ApplyPlan? = null
    private var others: List<Uri> = emptyList()
    private var move = false
    private var pending: PendingApply? = null
    private var extraUploads = 0
    private var extraFiled = 0
    private var extraFailed = 0

    private val writeRequest = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { afterWrite(it.resultCode == RESULT_OK) }
    private val trashRequest = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { afterTrash(it.resultCode == RESULT_OK) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ui = Ui(this)
        root = FrameLayout(this)
        setContentView(root)
        fitSystemBars(root)
        uris = received(intent)
        if (uris.isEmpty()) {
            Toast.makeText(this, Texts.READ_FAILED, Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        state = store.load()
        render()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    /** 공유로 받은 사진(content:// 이미지만, 많아야 50장). */
    private fun received(intent: Intent?): List<Uri> {
        if (intent == null) return emptyList()
        val list = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> emptyList()
        }
        return list.filter { it.scheme == "content" && (contentResolver.getType(it)?.startsWith("image/") ?: true) }.distinct().take(MAX)
    }

    private fun render() {
        root.removeAllViews()
        val page = ui.column(ui.dp(20f))
        page.addView(ui.title(Texts.SHARE_TITLE), ui.full(8f))
        page.addView(ui.muted(Texts.shareCount(uris.size)), ui.full(4f))
        if (PhoneFolders.supported) {
            page.addView(ui.text(Texts.FOLDERS, 13f, bold = true, colorId = R.color.moa_muted), ui.full(20f))
            val chips = state.folders.map { name -> ui.chip(name, folder == name) { folder = if (folder == name) null else name; render() } } +
                ui.chip(Texts.NEW_FOLDER, false) {
                    FolderDialogs.create(this, state.folders) { name ->
                        state = store.update { it.copy(folders = it.folders + name) }
                        folder = name
                        render()
                    }
                }
            page.addView(ui.chipRow(chips), ui.full(4f))
        }
        page.addView(ui.text(Texts.UPLOAD_KINDS, 13f, bold = true, colorId = R.color.moa_muted), ui.full(16f))
        if (ConnectionStore(this).load() == null) {
            page.addView(ui.muted(Texts.NOT_CONNECTED_UPLOAD), ui.full(4f))
        } else {
            val chips = listOf(ui.chip(Texts.NO_UPLOAD, kind == null) { kind = null; render() }) +
                UploadKind.entries.map { option -> ui.chip(option.label, kind == option) { kind = option; render() } }
            page.addView(ui.chipRow(chips), ui.full(4f))
        }
        val ready = folder != null || kind != null
        page.addView(ui.primary(Texts.SHARE_APPLY) { applyShare() }.apply {
            isEnabled = ready
            alpha = if (ready) 1f else 0.4f
        }, ui.full(28f))
        page.addView(ui.textButton(Texts.CANCEL) { finish() }, ui.gap(topDp = 4f))
        root.addView(ScrollView(this).apply { addView(page) })
    }

    private fun applyShare() {
        root.removeAllViews()
        root.addView(ui.column(ui.dp(24f)).apply { addView(ui.text(Texts.APPLYING, 16f)) })
        val chosenFolder = folder
        val chosenKind = kind
        executor.execute {
            // 스크린샷 폴더의 갤러리 사진은 분류와 같은 규칙(정리 방식)으로, 그 밖은 사본으로 다룬다.
            val gallery = if (MediaScanner.access(this) != PhotoAccess.NONE) {
                MediaScanner.allScreenshots(this).filter(ClassifyRules::eligible).associateBy { it.mediaId }
            } else {
                emptyMap()
            }
            val shots = ArrayList<Shot>()
            val rest = ArrayList<Uri>()
            for (uri in uris) {
                val shot = mediaId(uri)?.let { gallery[it] }
                if (shot != null) shots += shot else rest += uri
            }
            val choice = Choice(if (chosenKind != null) Action.UPLOAD else Action.NONE, chosenKind, chosenFolder)
            val items = shots.map { PlanItem(it, choice) }
            val built = ApplyPlan(if (chosenKind != null) items else emptyList(), if (chosenKind == null) items else emptyList(), emptyList(), emptyList())
            val moving = state.moveOriginals && PhoneFolders.canTrash
            runOnUiThread {
                plan = built
                others = rest
                move = moving
                val targets = built.moveTargets(moving).map { MediaScanner.contentUri(it.shot.mediaId) }
                if (targets.isNotEmpty() && Build.VERSION.SDK_INT >= 30) launchWrite(targets) else afterWrite(true)
            }
        }
    }

    /** 공유받은 주소가 이 기기 갤러리(MediaStore)의 사진이면 그 id. */
    private fun mediaId(uri: Uri): Long? {
        if (uri.authority != MediaStore.AUTHORITY) return null
        return runCatching { ContentUris.parseId(uri) }.getOrNull()?.takeIf { it > 0 }
    }

    @RequiresApi(30)
    private fun launchWrite(targets: List<Uri>) {
        try {
            writeRequest.launch(IntentSenderRequest.Builder(MediaStore.createWriteRequest(contentResolver, targets).intentSender).build())
        } catch (_: RuntimeException) {
            afterWrite(false)
        }
    }

    @RequiresApi(30)
    private fun launchTrash(targets: List<Uri>) {
        try {
            trashRequest.launch(IntentSenderRequest.Builder(MediaStore.createTrashRequest(contentResolver, targets, true).intentSender).build())
        } catch (_: RuntimeException) {
            afterTrash(false)
        }
    }

    private fun afterWrite(granted: Boolean) {
        val built = plan ?: return finish()
        val rest = others
        val chosenFolder = folder
        val chosenKind = kind
        val moving = move
        val context = applicationContext
        executor.execute {
            val files = DevicePhoneFiles(context)
            val sink = object : UploadSink {
                override fun enqueue(uploads: List<ManualUpload>) = AppSettings(context).addPendingManual(uploads)
            }
            val result = ClassifyApplier(files, BitmapRenderer(), sink, System::currentTimeMillis).execute(built, moving, granted)
            // 갤러리 밖 사진(다른 앱이 공유): 사본을 폴더에, 올리기면 폴더 사본이나 앱 전용 사본을 보낸다.
            val filed = ArrayList<FiledItem>()
            val uploads = ArrayList<ManualUpload>()
            var failed = 0
            if (chosenFolder != null && rest.isNotEmpty()) runCatching { files.ensureRoot() }
            rest.forEachIndexed { index, uri ->
                try {
                    val bytes = (contentResolver.openInputStream(uri) ?: throw java.io.FileNotFoundException()).use(PhoneFolders::readLimited)
                    val mime = contentResolver.getType(uri)?.takeIf { it.startsWith("image/") } ?: "image/jpeg"
                    val name = ClassifyApplier.fileName(displayName(uri), mime)
                    var source: String? = null
                    var id = -(System.currentTimeMillis() * 1000 + index) - 1
                    if (chosenFolder != null && PhoneFolders.supported) {
                        val saved = files.saveToFolder(chosenFolder, name, mime, bytes)
                        filed += FiledItem(saved, chosenFolder, name, mime, System.currentTimeMillis())
                        source = "files:$saved"
                        id = saved
                    }
                    if (chosenKind != null) {
                        if (source == null) source = "local:" + files.saveLocal(name, bytes)
                        uploads += ManualUpload(id, name, "", System.currentTimeMillis(), null, chosenKind, source)
                    }
                } catch (_: Exception) {
                    failed++
                }
            }
            sink.enqueue(uploads)
            if (filed.isNotEmpty()) store.update { it.copy(filed = it.filed + filed, folders = (it.folders + listOfNotNull(chosenFolder)).distinct()) }
            runOnUiThread {
                pending = result
                extraUploads = uploads.size
                extraFiled = filed.size
                extraFailed = failed
                val trash = result.trashRequests.map { MediaScanner.contentUri(it.mediaId) }
                if (trash.isNotEmpty() && Build.VERSION.SDK_INT >= 30) launchTrash(trash) else afterTrash(true)
            }
        }
    }

    private fun afterTrash(confirmed: Boolean) {
        val current = pending ?: return finish()
        val context = applicationContext
        executor.execute {
            val outcome = ClassifyApplier(DevicePhoneFiles(context), BitmapRenderer(), object : UploadSink {
                override fun enqueue(uploads: List<ManualUpload>) = Unit
            }, System::currentTimeMillis).finish(current, confirmed && current.trashRequests.isNotEmpty())
            store.update { ClassifyRules.commit(it, outcome).copy(session = it.session) }
            val uploads = outcome.uploaded.size + extraUploads
            if (uploads > 0) Scheduler.runClassified(context)
            val summary = Texts.doneSummary(uploads, outcome.filed.size + extraFiled, 0, 0)
            val notes = Texts.doneNotes(outcome.notMoved.size, 0, outcome.failed.size + extraFailed)
            runOnUiThread {
                Toast.makeText(this, (listOf(summary) + notes).joinToString("\n"), Toast.LENGTH_LONG).show()
                finish()
            }
        }
    }

    private fun displayName(uri: Uri): String = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    }.getOrNull()?.takeIf { it.isNotBlank() } ?: "shared.jpg"

    private companion object {
        const val MAX = 50
    }
}
