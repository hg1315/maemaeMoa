package com.maemaemoa.app

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import com.maemaemoa.app.core.Aspect
import com.maemaemoa.app.core.CropMath
import com.maemaemoa.app.core.Edit

/**
 * 자르기·틀 조절(네 모서리 사각형 단추). 사진 파일은 바꾸지 않고 편집 값(회전·자르기 영역)만 돌려준다.
 * 비율 칩 자유/원래 비율/1:1/4:3/16:9, 90° 회전, 처음으로(편집 없앰), 취소, 완료.
 */
class CropActivity : ComponentActivity() {
    private lateinit var ui: Ui
    private lateinit var cropView: CropView
    private lateinit var chips: FrameLayout
    private var base: Bitmap? = null
    private var shown: Bitmap? = null
    private var edit = Edit()
    private var aspect = Aspect.FREE

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ui = Ui(this)
        edit = EditExtras.get(intent) ?: Edit()
        val page = ui.column(ui.dp(12f))
        val top = ui.row()
        top.addView(ui.textButton(Texts.CANCEL) { finish() })
        top.addView(ui.text(Texts.CROP, 17f, bold = true).apply { gravity = Gravity.CENTER }, ui.weight())
        top.addView(ui.textButton(Texts.FINISH) {
            setResult(RESULT_OK, EditExtras.put(Intent(), edit))
            finish()
        })
        page.addView(top, ui.full())
        cropView = CropView(this).apply {
            onChange = { crop -> edit = edit.copy(crop = crop) }
        }
        page.addView(cropView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        chips = FrameLayout(this)
        page.addView(chips, ui.full(8f))
        val tools = ui.row()
        tools.addView(ui.secondary(Texts.ROTATE) { rotate() }, ui.weight(endDp = 8f))
        tools.addView(ui.secondary(Texts.RESET) { reset() }, ui.weight())
        page.addView(tools, ui.full(8f))
        setContentView(page)
        fitSystemBars(page)
        renderChips()

        val uri = intent.getStringExtra(EXTRA_URI)?.let(Uri::parse)?.takeIf { it.scheme == "content" } ?: return finish()
        Thread {
            val bitmap = Previews.decode(this, uri, 1600)
            runOnUiThread {
                if (bitmap == null) {
                    Toast.makeText(this, Texts.READ_FAILED, Toast.LENGTH_SHORT).show()
                    finish()
                    return@runOnUiThread
                }
                base = bitmap
                showRotated()
            }
        }.start()
    }

    private fun renderChips() {
        chips.removeAllViews()
        chips.addView(ui.chipRow(Aspect.entries.map { option ->
            ui.chip(option.label, option == aspect) {
                aspect = option
                applyRatio()
                renderChips()
            }
        }))
    }

    /** 회전만 적용한 그림(자르기 틀은 그 위에 그린다). */
    private fun showRotated() {
        val source = base ?: return
        val rotated = Previews.apply(source, Edit(edit.rotation))
        if (shown !== source && shown !== rotated) shown?.recycle()
        shown = rotated
        cropView.bitmap = rotated
        cropView.crop = edit.crop
        applyRatio()
    }

    private fun applyRatio() {
        val bitmap = shown ?: return
        val ratio = CropMath.ratioOf(aspect, bitmap.width, bitmap.height)
        cropView.ratio = ratio
        if (ratio != null) edit = edit.copy(crop = CropMath.withRatio(edit.crop, bitmap.width, bitmap.height, ratio))
        cropView.crop = edit.crop
    }

    private fun rotate() {
        edit = CropMath.rotate90(edit)
        showRotated()
    }

    private fun reset() {
        edit = Edit()
        aspect = Aspect.FREE
        renderChips()
        showRotated()
    }

    companion object {
        private const val EXTRA_URI = "uri"

        fun intent(context: Context, uri: Uri, edit: Edit): Intent =
            EditExtras.put(Intent(context, CropActivity::class.java).putExtra(EXTRA_URI, uri.toString()), edit)

        fun editFrom(data: Intent?): Edit? = EditExtras.get(data)?.let { edit ->
            // 틀이 사진 안에 있고 크기가 있는지만 본다(이상하면 편집 없음).
            val c = edit.crop
            if (c.left < 0 || c.top < 0 || c.right > 1 || c.bottom > 1 || c.width <= 0 || c.height <= 0) Edit() else edit
        }
    }
}
