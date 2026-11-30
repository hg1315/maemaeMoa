package com.maemaemoa.app

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.util.LruCache
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import com.maemaemoa.app.core.Action
import com.maemaemoa.app.core.ApplyOutcome
import com.maemaemoa.app.core.ApplyPlan
import com.maemaemoa.app.core.ClassifyApplier
import com.maemaemoa.app.core.ClassifyRules
import com.maemaemoa.app.core.ClassifyState
import com.maemaemoa.app.core.CropRect
import com.maemaemoa.app.core.Edit
import com.maemaemoa.app.core.FolderName
import com.maemaemoa.app.core.ManualUpload
import com.maemaemoa.app.core.PendingApply
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.Session
import com.maemaemoa.app.core.Shot
import com.maemaemoa.app.core.UploadKind
import com.maemaemoa.app.core.UploadSink
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 캡처 분류하기(F20): 첫 화면 → 한 장씩 → 결과 → 적용 요약. 사진은 폰 안에서만 보이고, '정리 적용하기' 전에는 서버 전송·삭제·
 * 이동·편집본 생성이 없다. 고른 것은 이 기기에 남아(중단해도) 다시 들어오면 이어서 한다.
 */
class ClassifyActivity : ComponentActivity() {
    private enum class Screen { HOME, CARD, RESULT, APPLYING, DONE }

    private lateinit var ui: Ui
    private lateinit var root: FrameLayout
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private val store by lazy { ClassifyStore(this) }
    private val previews = object : LruCache<Long, Bitmap>(6) {}
    private var shots: Map<Long, Shot> = emptyMap()
    private var unsortedCount = 0
    private var unsorted: List<Shot> = emptyList()
    private var state = ClassifyState()
    private var newestFirst = true
    private var screen = Screen.HOME
    private var applyPlan: ApplyPlan? = null
    private var applyMove = false
    private var pending: PendingApply? = null
    private var editingId: Long? = null
    private val photos = PhotoPermissionController(this) { if (screen == Screen.HOME) reload() }

    private val writeRequest = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        afterWrite(result.resultCode == RESULT_OK)
    }
    private val trashRequest = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        afterTrash(result.resultCode == RESULT_OK)
    }
    private val cropLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val id = editingId ?: return@registerForActivityResult
        editingId = null
        if (result.resultCode != RESULT_OK) return@registerForActivityResult
        val edit = CropActivity.editFrom(result.data) ?: return@registerForActivityResult
        updateSession { it.setEdit(id, edit) }
        render()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ui = Ui(this)
        root = FrameLayout(this)
        setContentView(root)
        fitSystemBars(root)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })
        reload()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun back() {
        when (screen) {
            Screen.CARD -> goHome()
            Screen.RESULT -> {
                updateSession { it.goTo(it.size - 1) }
                render()
            }
            Screen.APPLYING -> Unit
            Screen.HOME, Screen.DONE -> finish()
        }
    }

    // ── 자료 ─────────────────────────────────────────────────────────

    /** 스크린샷 폴더를 다시 세고 첫 화면을 그린다. */
    private fun reload() {
        executor.execute {
            val all = MediaScanner.allScreenshots(this)
            val queue = AppSettings(this).loadQueue()
            val loaded = store.update { current ->
                val kept = current.session?.keepOnly(all.map { it.mediaId }.toSet())
                current.copy(session = kept)
            }
            val left = ClassifyRules.unsorted(all, loaded, queue::hasSeen)
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                shots = all.associateBy { it.mediaId }
                unsorted = left
                unsortedCount = left.size
                state = loaded
                newestFirst = loaded.session?.newestFirst ?: newestFirst
                screen = if (loaded.session == null) Screen.HOME else screen.takeIf { it != Screen.DONE && it != Screen.APPLYING } ?: Screen.HOME
                if (screen != Screen.HOME && loaded.session == null) screen = Screen.HOME
                render()
            }
        }
    }

    private fun updateSession(change: (Session) -> Session) {
        state = store.update { current -> current.session?.let { current.copy(session = change(it)) } ?: current }
    }

    private fun goHome() {
        screen = Screen.HOME
        reload()
    }

    // ── 그리기 ───────────────────────────────────────────────────────

    private fun render() {
        val session = state.session
        if ((screen == Screen.CARD || screen == Screen.RESULT) && session != null) {
            screen = if (session.atResult) Screen.RESULT else Screen.CARD
        }
        root.removeAllViews()
        when (screen) {
            Screen.HOME -> root.addView(home())
            Screen.CARD -> root.addView(card(session ?: return goHome()))
            Screen.RESULT -> root.addView(result(session ?: return goHome()))
            Screen.APPLYING -> root.addView(applying())
            Screen.DONE -> Unit // done()이 직접 그린다
        }
    }

    private fun scroll(content: View): ScrollView = ScrollView(this).apply {
        isFillViewport = true
        addView(content)
    }

    private fun home(): View {
        val page = ui.column(ui.dp(20f))
        page.addView(ui.text(Texts.TITLE, 14f, bold = true, colorId = R.color.moa_blue), ui.full(8f))
        page.addView(ui.title(Texts.INTRO), ui.full(8f))
        val card = ui.card()
        card.addView(ui.muted(Texts.UNSORTED))
        card.addView(ui.text(unsortedCount.toString(), 44f, bold = true), ui.full(4f))
        card.addView(ui.muted(if (unsortedCount == 0) Texts.NOTHING else Texts.HINT_BATCH), ui.full(4f))
        page.addView(card, ui.full(24f))

        when (MediaScanner.access(this)) {
            PhotoAccess.PARTIAL -> page.addView(notice(Texts.PARTIAL), ui.full(12f))
            PhotoAccess.NONE -> page.addView(notice(Texts.NO_PHOTOS), ui.full(12f))
            PhotoAccess.FULL -> Unit
        }

        page.addView(ui.chipRow(listOf(
            ui.chip(Texts.NEWEST, newestFirst) { newestFirst = true; render() },
            ui.chip(Texts.OLDEST, !newestFirst) { newestFirst = false; render() },
        )), ui.full(20f))

        val session = state.session
        if (session != null) {
            page.addView(ui.primary(Texts.resume(minOf(session.index + 1, session.size), session.size)) {
                screen = Screen.CARD
                render()
            }, ui.full(16f))
            page.addView(ui.textButton(Texts.NEW_BATCH) { startBatch() }, ui.gap(topDp = 4f))
        } else if (unsortedCount > 0) {
            page.addView(ui.primary(Texts.start(unsortedCount)) { startBatch() }, ui.full(16f))
        }

        if (PhoneFolders.supported) {
            val counts = state.counts()
            page.addView(ui.textButton(Texts.archiveEntry(state.folders.size, counts.values.sum())) {
                startActivity(Intent(this, ArchiveActivity::class.java))
            }, ui.gap(topDp = 16f))
        }
        return scroll(page)
    }

    private fun notice(message: String): View = ui.column().apply {
        addView(ui.text(message, 14f, colorId = R.color.moa_warn))
        addView(ui.textButton(Texts.PHOTO_SETTINGS) { photos.requestFromButton() })
    }

    private fun startBatch() {
        val session = ClassifyRules.startSession(unsorted, state, newestFirst) ?: return
        state = store.update { it.copy(session = session) }
        screen = Screen.CARD
        render()
    }

    private fun card(session: Session): View {
        val id = session.current() ?: return result(session)
        val choice = session.choice(id)
        val page = ui.column(ui.dp(16f))

        val top = ui.row()
        top.addView(ui.textButton(Texts.STOP) { goHome() })
        top.addView(ui.text(Texts.progress(session.index + 1, session.size), 16f, bold = true).apply { gravity = Gravity.CENTER },
            ui.weight())
        top.addView(ui.textButton(Texts.RESULT) {
            updateSession { it.goTo(it.size) }
            render()
        })
        page.addView(top, ui.full())
        page.addView(ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = session.size
            progress = session.index + 1
        }, ui.full(4f))
        page.addView(ui.muted(Texts.GUIDE).apply { gravity = Gravity.CENTER }, ui.full(6f))

        // 가운데 큰 사진 + 오른쪽 아래 둥근 단추 둘(돋보기, 네 모서리 사각형).
        val frame = FrameLayout(this).apply {
            background = ui.rounded(ui.color(R.color.moa_card), 24f)
            clipToOutline = true
        }
        val image = ZoomImageView(this).apply { onTap = { openViewer(id, choice.edit) } }
        frame.addView(image, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val buttons = ui.row()
        buttons.addView(ui.floating(R.drawable.ic_zoom, Texts.ZOOM) { openViewer(id, choice.edit) }, ui.gap(8f))
        buttons.addView(ui.floating(R.drawable.ic_crop, Texts.CROP) { openCrop(id, choice.edit) })
        frame.addView(buttons, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.END).apply { setMargins(ui.dp(12f), ui.dp(12f), ui.dp(12f), ui.dp(12f)) })
        if (choice.keptEdit != null) {
            frame.addView(ui.text(Texts.EDITED, 12f, bold = true, colorId = R.color.moa_on_blue).apply {
                background = ui.rounded(ui.color(R.color.moa_blue), 10f)
                setPadding(ui.dp(8f), ui.dp(4f), ui.dp(8f), ui.dp(4f))
            }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.START)
                .apply { setMargins(ui.dp(12f), ui.dp(12f), 0, 0) })
        }
        page.addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f).apply { topMargin = ui.dp(8f) })
        loadPreview(id, choice.edit) { bitmap -> image.setImageBitmap(bitmap) }

        val actions = ui.row()
        if (PhoneFolders.canTrash) {
            actions.addView(choiceButton(Texts.TRASH, choice.action == Action.TRASH) { choose(Action.TRASH) }, ui.weight(endDp = 8f))
        }
        actions.addView(choiceButton(Texts.LATER, choice.action == Action.LATER) { choose(Action.LATER) }, ui.weight())
        page.addView(actions, ui.full(12f))

        page.addView(ui.text(Texts.UPLOAD_KINDS, 13f, bold = true, colorId = R.color.moa_muted), ui.full(10f))
        if (ConnectionStore(this).load() == null) {
            page.addView(ui.muted(Texts.NOT_CONNECTED_UPLOAD), ui.full(4f))
        } else {
            page.addView(ui.chipRow(UploadKind.entries.map { kind ->
                val selected = choice.action == Action.UPLOAD && choice.kind == kind
                ui.chip(kind.label, selected) { if (selected) choose(Action.NONE) else choose(Action.UPLOAD, kind) }
            }), ui.full(4f))
        }

        if (PhoneFolders.supported) {
            page.addView(ui.text(Texts.FOLDERS, 13f, bold = true, colorId = R.color.moa_muted), ui.full(10f))
            val chips = state.folders.map { name ->
                ui.chip(name, choice.folder == name) {
                    updateSession { it.pickFolder(name) }
                    render()
                }.apply {
                    setOnLongClickListener {
                        FolderDialogs.manage(this@ClassifyActivity, name, state.counts()[name] ?: 0) { reloadState() }
                        true
                    }
                }
            } + ui.chip(Texts.NEW_FOLDER, false) {
                FolderDialogs.create(this, state.folders) { name ->
                    state = store.update { it.copy(folders = it.folders + name) }
                    updateSession { it.pickFolder(name) }
                    render()
                }
            }
            page.addView(ui.chipRow(chips), ui.full(4f))
        }

        if (session.index > 0) {
            page.addView(ui.textButton(Texts.PREVIOUS) {
                updateSession { it.back() }
                render()
            }, ui.gap(topDp = 4f))
        }
        return page
    }

    private fun choiceButton(label: String, selected: Boolean, onClick: () -> Unit): View =
        if (selected) ui.primary(label, onClick) else ui.secondary(label, onClick)

    private fun choose(action: Action, kind: UploadKind? = null) {
        updateSession { it.choose(action, kind) }
        render()
    }

    private fun reloadState() {
        state = store.load()
        render()
    }

    private fun result(session: Session): View {
        val summary = ClassifyRules.summary(session)
        val page = ui.column(ui.dp(20f))
        page.addView(ui.text("✓", 30f, bold = true, colorId = R.color.moa_on_blue).apply {
            gravity = Gravity.CENTER
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.OVAL
                setColor(ui.color(R.color.moa_blue))
            }
        }, LinearLayout.LayoutParams(ui.dp(64f), ui.dp(64f)).apply { topMargin = ui.dp(16f) })
        page.addView(ui.title(Texts.decided(summary.decided)), ui.full(16f))
        page.addView(ui.muted(Texts.CONFIRM), ui.full(4f))

        fun group(label: String, ids: List<Long>) {
            if (ids.isEmpty()) return
            page.addView(ui.text(label, 15f, bold = true), ui.full(20f))
            val thumbs = ids.map { id ->
                val view = ui.thumb(null, 64f, id in summary.edited) {
                    updateSession { it.goTo(it.ids.indexOf(id)) }
                    render()
                }
                loadPreview(id, session.choice(id).keptEdit, maxSide = 256) { bitmap ->
                    val image = (view as? FrameLayout)?.getChildAt(0) as? android.widget.ImageView ?: view as? android.widget.ImageView
                    image?.setImageBitmap(bitmap)
                }
                view
            }
            page.addView(ui.chipRow(thumbs), ui.full(8f))
        }
        summary.uploads.forEach { (kind, ids) -> group(Texts.uploadGroup(kind.label, ids.size), ids) }
        summary.folders.forEach { (name, ids) -> group(Texts.folderGroup(name, ids.size), ids) }
        group(Texts.trashGroup(summary.trash.size), summary.trash)
        group(Texts.laterGroup(summary.later.size), summary.later)
        if (!summary.hasWork) page.addView(ui.text(Texts.EMPTY, 16f, colorId = R.color.moa_muted), ui.full(24f))

        page.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
        page.addView(ui.primary(Texts.APPLY) { applyChoices(session) }.apply {
            isEnabled = summary.hasWork
            alpha = if (summary.hasWork) 1f else 0.4f
        }, ui.full(24f))
        page.addView(ui.textButton(Texts.KEEP_CHOOSING) {
            val firstOpen = session.ids.indexOfFirst { !session.choice(it).decided }
            updateSession { it.goTo(if (firstOpen >= 0) firstOpen else 0) }
            render()
        }, ui.gap(topDp = 4f))
        return scroll(page)
    }

    private fun applying(): View = ui.column(ui.dp(24f)).apply {
        gravity = Gravity.CENTER
        addView(ProgressBar(this@ClassifyActivity))
        addView(ui.text(Texts.APPLYING, 16f).apply { gravity = Gravity.CENTER }, ui.full(16f))
    }

    private fun done(outcome: ApplyOutcome) {
        screen = Screen.DONE
        root.removeAllViews()
        val page = ui.column(ui.dp(20f))
        page.addView(ui.title(Texts.DONE), ui.full(24f))
        page.addView(ui.text(Texts.doneSummary(outcome.uploaded.size, outcome.filed.size, outcome.trashed.size, outcome.later.size), 16f),
            ui.full(12f))
        Texts.doneNotes(outcome.notMoved.size, outcome.trashCancelled.size, outcome.failed.size).forEach { note ->
            page.addView(ui.text(note, 14f, colorId = R.color.moa_warn), ui.full(8f))
        }
        page.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
        page.addView(ui.primary(Texts.HOME) { goHome() }, ui.full(24f))
        page.addView(ui.textButton(Texts.CLOSE) { finish() }, ui.gap(topDp = 4f))
        root.addView(scroll(page))
    }

    // ── 사진 ─────────────────────────────────────────────────────────

    private fun loadPreview(id: Long, edit: Edit?, maxSide: Int = 1600, show: (Bitmap?) -> Unit) {
        executor.execute {
            val base = previews.get(id) ?: Previews.decode(this, MediaScanner.contentUri(id), maxSide)?.also { if (maxSide >= 1600) previews.put(id, it) }
            val shown = base?.let { Previews.apply(it, edit) }
            runOnUiThread { if (!isFinishing && !isDestroyed) show(shown) }
        }
    }

    private fun openViewer(id: Long, edit: Edit?) {
        startActivity(PhotoViewerActivity.intent(this, MediaScanner.contentUri(id), edit))
    }

    private fun openCrop(id: Long, edit: Edit?) {
        editingId = id
        cropLauncher.launch(CropActivity.intent(this, MediaScanner.contentUri(id), edit ?: Edit()))
    }

    // ── 정리 적용 ─────────────────────────────────────────────────────

    private fun applyChoices(session: Session) {
        val plan = ClassifyRules.plan(session, shots, canTrash = PhoneFolders.canTrash, canFolder = PhoneFolders.supported)
        applyPlan = plan
        applyMove = state.moveOriginals && PhoneFolders.canTrash
        screen = Screen.APPLYING
        render()
        val targets = plan.moveTargets(applyMove).map { MediaScanner.contentUri(it.shot.mediaId) }
        if (targets.isNotEmpty() && Build.VERSION.SDK_INT >= 30) launchWrite(targets) else afterWrite(true)
    }

    @RequiresApi(30)
    private fun launchWrite(uris: List<Uri>) {
        try {
            writeRequest.launch(IntentSenderRequest.Builder(MediaStore.createWriteRequest(contentResolver, uris).intentSender).build())
        } catch (_: RuntimeException) {
            afterWrite(false)
        }
    }

    @RequiresApi(30)
    private fun launchTrash(uris: List<Uri>) {
        try {
            trashRequest.launch(IntentSenderRequest.Builder(MediaStore.createTrashRequest(contentResolver, uris, true).intentSender).build())
        } catch (_: RuntimeException) {
            afterTrash(false)
        }
    }

    private fun applier(context: Context): ClassifyApplier = ClassifyApplier(DevicePhoneFiles(context), BitmapRenderer(), object : UploadSink {
        override fun enqueue(uploads: List<ManualUpload>) = AppSettings(context).addPendingManual(uploads)
    }, System::currentTimeMillis)

    private fun afterWrite(granted: Boolean) {
        val plan = applyPlan ?: return goHome()
        val move = applyMove
        val context = applicationContext
        executor.execute {
            val result = applier(context).execute(plan, move, granted)
            runOnUiThread {
                pending = result
                val uris = result.trashRequests.map { MediaScanner.contentUri(it.mediaId) }
                if (uris.isNotEmpty() && Build.VERSION.SDK_INT >= 30) launchTrash(uris) else afterTrash(true)
            }
        }
    }

    private fun afterTrash(confirmed: Boolean) {
        val current = pending ?: return goHome()
        val context = applicationContext
        executor.execute {
            val outcome = applier(context).finish(current, confirmed && current.trashRequests.isNotEmpty())
            val next = store.update { ClassifyRules.commit(it, outcome) }
            if (outcome.uploaded.isNotEmpty()) Scheduler.runClassified(context)
            runOnUiThread {
                state = next
                pending = null
                applyPlan = null
                if (!isFinishing && !isDestroyed) done(outcome)
            }
        }
    }

    companion object {
        /** 웹이 여는 앱 전용 주소(본 화면 WebView만 가로챈다). */
        const val LINK = "maemaemoa://classify"

        fun isLink(url: String): Boolean = url.trimEnd('/').equals(LINK, ignoreCase = true)
    }
}

/** 폴더 만들기·이름 바꾸기·지우기 대화상자(분류 화면·보관함·공유 시트가 같이 쓴다). */
object FolderDialogs {
    fun create(activity: ComponentActivity, existing: List<String>, done: (String) -> Unit) =
        ask(activity, "", existing) { name -> done(name) }

    /** 길게 누른 폴더: 이름 바꾸기 / 지우기(비었을 때만). 앱 폴더 파일도 새 이름으로 옮긴다. */
    fun manage(activity: ComponentActivity, name: String, count: Int, changed: () -> Unit) {
        AlertDialog.Builder(activity)
            .setTitle(name)
            .setItems(arrayOf(Texts.RENAME, Texts.DELETE_FOLDER)) { _, which ->
                val store = ClassifyStore(activity)
                if (which == 0) {
                    ask(activity, name, store.load().folders - name) { renamed -> rename(activity, name, renamed, changed) }
                } else if (count > 0) {
                    Toast.makeText(activity, Texts.FOLDER_NOT_EMPTY, Toast.LENGTH_LONG).show()
                } else {
                    store.update { s -> s.copy(folders = s.folders - name, session = s.session?.removeFolder(name)) }
                    changed()
                }
            }
            .show()
    }

    private fun rename(activity: ComponentActivity, from: String, to: String, changed: () -> Unit) {
        val context = activity.applicationContext
        Thread {
            val files = DevicePhoneFiles(context)
            val state = ClassifyStore(context).update { s ->
                val moved = s.filed.map { item -> if (item.folder == from && files.moveFiled(item.id, to)) item.copy(folder = to) else item }
                val folders = s.folders.map { if (it == from) to else it }.let { list -> if (moved.any { it.folder == from }) list + from else list }
                s.copy(folders = folders.distinct(), filed = moved, session = s.session?.renameFolder(from, to))
            }
            activity.runOnUiThread { if (state.folders.isNotEmpty()) changed() }
        }.start()
    }

    private fun ask(activity: ComponentActivity, initial: String, existing: List<String>, done: (String) -> Unit) {
        val input = EditText(activity).apply {
            setText(initial)
            hint = Texts.FOLDER_NAME_HINT
            setSingleLine()
        }
        val pad = (20 * activity.resources.displayMetrics.density).toInt()
        val holder = FrameLayout(activity).apply {
            setPadding(pad, pad / 2, pad, 0)
            addView(input)
        }
        AlertDialog.Builder(activity)
            .setTitle(if (initial.isEmpty()) Texts.NEW_FOLDER.removePrefix("+ ") else Texts.RENAME)
            .setView(holder)
            .setPositiveButton(Texts.FINISH) { _, _ ->
                val name = FolderName.clean(input.text.toString())
                when {
                    name == null -> Toast.makeText(activity, Texts.FOLDER_NAME_BAD, Toast.LENGTH_LONG).show()
                    existing.any { it.equals(name, ignoreCase = true) } -> Toast.makeText(activity, Texts.FOLDER_EXISTS, Toast.LENGTH_LONG).show()
                    else -> done(name)
                }
            }
            .setNegativeButton(Texts.CANCEL, null)
            .show()
    }
}

/** 편집 값을 Intent에 담고 꺼낸다. */
object EditExtras {
    private const val ROT = "edit_rotation"
    private const val BOX = "edit_crop"

    fun put(intent: Intent, edit: Edit?): Intent {
        if (edit == null) return intent
        return intent.putExtra(ROT, edit.normalizedRotation())
            .putExtra(BOX, doubleArrayOf(edit.crop.left, edit.crop.top, edit.crop.right, edit.crop.bottom))
    }

    fun get(intent: Intent?): Edit? {
        val box = intent?.getDoubleArrayExtra(BOX) ?: return null
        if (box.size != 4) return null
        return Edit(intent.getIntExtra(ROT, 0), CropRect(box[0], box[1], box[2], box[3]))
    }
}

/** 한 장 사진 확대 보기(돋보기 단추). 화면 가득, 닫기 단추. 편집이 있으면 편집본 미리보기. */
class PhotoViewerActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val ui = Ui(this)
        val root = FrameLayout(this).apply { setBackgroundColor(android.graphics.Color.BLACK) }
        val image = ZoomImageView(this)
        root.addView(image, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(android.widget.ImageButton(this).apply {
            setImageResource(R.drawable.ic_close)
            contentDescription = Texts.CLOSE
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.OVAL
                setColor(android.graphics.Color.argb(120, 0, 0, 0))
            }
            minimumWidth = ui.dp(48f)
            minimumHeight = ui.dp(48f)
            setOnClickListener { finish() }
        }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END)
            .apply { setMargins(ui.dp(12f), ui.dp(12f), ui.dp(12f), ui.dp(12f)) })
        setContentView(root)
        fitSystemBars(root)
        val uri = intent.getStringExtra(EXTRA_URI)?.let(Uri::parse)?.takeIf { it.scheme == "content" } ?: return finish()
        val edit = EditExtras.get(intent)
        Thread {
            val bitmap = Previews.decode(this, uri, 2400)?.let { Previews.apply(it, edit) }
            runOnUiThread {
                if (bitmap == null) {
                    Toast.makeText(this, Texts.READ_FAILED, Toast.LENGTH_SHORT).show()
                    finish()
                } else {
                    image.setImageBitmap(bitmap)
                }
            }
        }.start()
    }

    companion object {
        private const val EXTRA_URI = "uri"

        fun intent(context: Context, uri: Uri, edit: Edit?): Intent =
            EditExtras.put(Intent(context, PhotoViewerActivity::class.java).putExtra(EXTRA_URI, uri.toString()), edit)
    }
}
