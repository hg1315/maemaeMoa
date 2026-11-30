package com.maemaemoa.app

import android.app.AlertDialog
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import com.maemaemoa.app.core.ClassifyState
import com.maemaemoa.app.core.FiledItem
import com.maemaemoa.app.core.ManualUpload
import com.maemaemoa.app.core.UploadKind
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 보관함(F20): 폴더 목록(장수) → 사진 격자 → 사진 보기. 사진 보기에서 갤러리에 사본 저장(Pictures/maemaemoa), 다른 폴더로,
 * 매매모아에 올리기(유형 고르기), 휴지통으로. 사진은 앱이 Documents/maemaemoa/<폴더>/에 만든 파일이다.
 */
class ArchiveActivity : ComponentActivity() {
    private enum class Screen { FOLDERS, GRID, PHOTO }

    private lateinit var ui: Ui
    private lateinit var root: FrameLayout
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private val store by lazy { ClassifyStore(this) }
    private var state = ClassifyState()
    private var screen = Screen.FOLDERS
    private var folder: String? = null
    private var item: FiledItem? = null

    private val trashRequest = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        val trashed = item ?: return@registerForActivityResult
        if (result.resultCode == RESULT_OK) {
            state = store.update { s -> s.copy(filed = s.filed.filterNot { it.id == trashed.id }) }
            item = null
            screen = Screen.GRID
            render()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ui = Ui(this)
        root = FrameLayout(this)
        setContentView(root)
        fitSystemBars(root)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when (screen) {
                    Screen.PHOTO -> { screen = Screen.GRID; render() }
                    Screen.GRID -> { screen = Screen.FOLDERS; render() }
                    Screen.FOLDERS -> finish()
                }
            }
        })
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    private fun refresh() {
        state = store.load()
        render()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun render() {
        root.removeAllViews()
        when (screen) {
            Screen.FOLDERS -> root.addView(folders())
            Screen.GRID -> root.addView(grid(folder ?: return showFolders()))
            Screen.PHOTO -> root.addView(photo(item ?: return showFolders()))
        }
    }

    private fun showFolders() {
        screen = Screen.FOLDERS
        render()
    }

    private fun header(title: String, back: () -> Unit): View = ui.row().apply {
        addView(ui.textButton(Texts.CLOSE.takeIf { screen == Screen.FOLDERS } ?: "←") { back() })
        addView(ui.text(title, 20f, bold = true), ui.weight())
    }

    private fun folders(): View {
        val page = ui.column(ui.dp(20f))
        page.addView(header(Texts.ARCHIVE) { finish() }, ui.full())
        val counts = state.counts()
        if (state.folders.isEmpty()) page.addView(ui.muted(EMPTY_ARCHIVE), ui.full(16f))
        state.folders.forEach { name ->
            page.addView(ui.card().apply {
                addView(ui.text(Texts.folderRow(name, counts[name] ?: 0), 17f, bold = true))
                isClickable = true
                setOnClickListener {
                    folder = name
                    screen = Screen.GRID
                    render()
                }
                setOnLongClickListener {
                    FolderDialogs.manage(this@ArchiveActivity, name, counts[name] ?: 0) { refresh() }
                    true
                }
            }, ui.full(12f))
        }
        page.addView(ui.secondary(Texts.NEW_FOLDER) {
            FolderDialogs.create(this, state.folders) { name ->
                state = store.update { it.copy(folders = it.folders + name) }
                render()
            }
        }, ui.full(16f))
        return ScrollView(this).apply { addView(page) }
    }

    private fun grid(name: String): View {
        val page = ui.column(ui.dp(16f))
        page.addView(header(name) { showFolders() }, ui.full())
        val items = state.filed.filter { it.folder == name }.sortedByDescending { it.savedAtMillis }
        if (items.isEmpty()) page.addView(ui.muted(EMPTY_FOLDER), ui.full(16f))
        val size = (resources.displayMetrics.widthPixels - ui.dp(48f)) / 3
        items.chunked(3).forEach { rowItems ->
            val row = ui.row()
            rowItems.forEach { filed ->
                val image = ImageView(this).apply {
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    background = ui.rounded(ui.color(R.color.moa_chip), 10f)
                    clipToOutline = true
                    contentDescription = filed.name
                    setOnClickListener {
                        item = filed
                        screen = Screen.PHOTO
                        render()
                    }
                }
                row.addView(image, LinearLayout.LayoutParams(size, size).apply { marginEnd = ui.dp(8f) })
                load(PhoneFolders.fileUri(filed.id), 320) { image.setImageBitmap(it) }
            }
            page.addView(row, ui.full(8f))
        }
        return ScrollView(this).apply { addView(page) }
    }

    private fun photo(filed: FiledItem): View {
        val page = ui.column(ui.dp(16f))
        page.addView(header(filed.folder) { screen = Screen.GRID; render() }, ui.full())
        val image = ZoomImageView(this)
        page.addView(image, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f).apply { topMargin = ui.dp(8f) })
        load(PhoneFolders.fileUri(filed.id), 2000) { image.setImageBitmap(it) }
        val first = ui.row()
        first.addView(ui.secondary(Texts.SAVE_TO_GALLERY) { saveToGallery(filed) }, ui.weight(endDp = 8f))
        first.addView(ui.secondary(Texts.MOVE_FOLDER) { moveToFolder(filed) }, ui.weight())
        page.addView(first, ui.full(12f))
        val second = ui.row()
        if (ConnectionStore(this).load() != null) second.addView(ui.secondary(Texts.UPLOAD) { upload(filed) }, ui.weight(endDp = 8f))
        if (Build.VERSION.SDK_INT >= 30) second.addView(ui.secondary(Texts.TO_TRASH) { trash(filed) }, ui.weight())
        page.addView(second, ui.full(8f))
        return page
    }

    private fun load(uri: Uri, maxSide: Int, show: (Bitmap) -> Unit) {
        executor.execute {
            val bitmap = Previews.decode(this, uri, maxSide)
            runOnUiThread { if (bitmap != null && !isFinishing && !isDestroyed) show(bitmap) }
        }
    }

    private fun saveToGallery(filed: FiledItem) {
        val context = applicationContext
        executor.execute {
            val ok = DevicePhoneFiles(context).copyToGallery(filed.id, filed.name, filed.mime)
            runOnUiThread { Toast.makeText(this, if (ok) SAVED else FAILED, Toast.LENGTH_SHORT).show() }
        }
    }

    private fun moveToFolder(filed: FiledItem) {
        val others = state.folders.filter { it != filed.folder }
        if (others.isEmpty()) {
            Toast.makeText(this, NO_OTHER_FOLDER, Toast.LENGTH_SHORT).show()
            return
        }
        AlertDialog.Builder(this).setTitle(Texts.MOVE_FOLDER).setItems(others.toTypedArray()) { _, which ->
            val target = others[which]
            val context = applicationContext
            executor.execute {
                val ok = DevicePhoneFiles(context).moveFiled(filed.id, target)
                val next = if (ok) store.update { s -> s.copy(filed = s.filed.map { if (it.id == filed.id) it.copy(folder = target) else it }) } else null
                runOnUiThread {
                    if (next == null) {
                        Toast.makeText(this, FAILED, Toast.LENGTH_SHORT).show()
                    } else {
                        state = next
                        item = next.filed.firstOrNull { it.id == filed.id }
                        render()
                    }
                }
            }
        }.show()
    }

    private fun upload(filed: FiledItem) {
        val kinds = UploadKind.entries
        AlertDialog.Builder(this).setTitle(Texts.UPLOAD).setItems(kinds.map { it.label }.toTypedArray()) { _, which ->
            // 폴더 이름은 보내지 않는다(경로 없이, 유형만).
            AppSettings(this).addPendingManual(listOf(ManualUpload(filed.id, filed.name, "", filed.savedAtMillis, null, kinds[which], "files:${filed.id}")))
            Scheduler.runClassified(this)
            Toast.makeText(this, QUEUED, Toast.LENGTH_SHORT).show()
        }.show()
    }

    private fun trash(filed: FiledItem) {
        if (Build.VERSION.SDK_INT >= 30) launchTrash(PhoneFolders.fileUri(filed.id))
    }

    @RequiresApi(30)
    private fun launchTrash(uri: Uri) {
        try {
            trashRequest.launch(IntentSenderRequest.Builder(MediaStore.createTrashRequest(contentResolver, listOf(uri), true).intentSender).build())
        } catch (_: RuntimeException) {
            Toast.makeText(this, FAILED, Toast.LENGTH_SHORT).show()
        }
    }

    private companion object {
        const val EMPTY_ARCHIVE = "아직 폴더가 없어요. 분류하기나 공유로 사진을 폴더에 넣어 보세요."
        const val EMPTY_FOLDER = "이 폴더에 사진이 없어요."
        const val SAVED = "갤러리(Pictures/maemaemoa)에 사본을 저장했어요."
        const val FAILED = "처리하지 못했어요. 잠시 뒤 다시 해 주세요."
        const val NO_OTHER_FOLDER = "옮길 다른 폴더가 없어요."
        const val QUEUED = "매매모아에 올리기 대기열에 넣었어요."
    }
}
