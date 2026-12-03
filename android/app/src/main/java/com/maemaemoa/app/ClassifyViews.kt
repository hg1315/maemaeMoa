package com.maemaemoa.app

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.maemaemoa.app.core.CropMath
import com.maemaemoa.app.core.CropRect
import com.maemaemoa.app.core.Handle
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 캡처 분류하기(F20) 화면의 작은 코드 빌더. 칩·격자처럼 개수가 바뀌는 곳이 많아 코드로 만든다.
 * 색은 기존 테마 색(moa_*)이라 밝게·어둡게가 values-night로 바뀐다. 글꼴은 기존과 같이 시스템 글꼴이다.
 */
class Ui(val context: Context) {
    fun dp(value: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()
    fun color(id: Int): Int = ContextCompat.getColor(context, id)

    fun rounded(fill: Int, radiusDp: Float = 20f, stroke: Int? = null): GradientDrawable = GradientDrawable().apply {
        cornerRadius = dp(radiusDp).toFloat()
        setColor(fill)
        if (stroke != null) setStroke(dp(1f), stroke)
    }

    fun column(padding: Int = 0): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(padding, padding, padding, padding)
    }

    fun row(): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
    }

    fun text(value: CharSequence, sizeSp: Float = 15f, bold: Boolean = false, colorId: Int = R.color.moa_text): TextView = TextView(context).apply {
        text = value
        textSize = sizeSp
        setTextColor(color(colorId))
        if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
        setLineSpacing(0f, 1.15f)
    }

    fun title(value: CharSequence): TextView = text(value, 26f, bold = true)
    fun muted(value: CharSequence): TextView = text(value, 14f, colorId = R.color.moa_muted)

    /** 큰 파란 단추(아래쪽 주요 동작). */
    fun primary(label: CharSequence, onClick: () -> Unit): Button = Button(context).apply {
        text = label
        isAllCaps = false
        textSize = 17f
        setTextColor(color(R.color.moa_on_blue))
        background = rounded(color(R.color.moa_blue), 16f)
        minHeight = dp(56f)
        setOnClickListener { onClick() }
    }

    /** 둥근 회색 단추(삭제·나중에 같은 큰 단추). */
    fun secondary(label: CharSequence, onClick: () -> Unit): Button = Button(context).apply {
        text = label
        isAllCaps = false
        textSize = 16f
        setTextColor(color(R.color.moa_text))
        background = rounded(color(R.color.moa_chip), 16f)
        minHeight = dp(52f)
        setOnClickListener { onClick() }
    }

    fun textButton(label: CharSequence, onClick: () -> Unit): Button = Button(context, null, android.R.attr.borderlessButtonStyle).apply {
        text = label
        isAllCaps = false
        textSize = 15f
        setTextColor(color(R.color.moa_blue))
        minHeight = dp(48f)
        minWidth = dp(48f)
        setOnClickListener { onClick() }
    }

    /** 칩(고르면 파랗게). */
    fun chip(label: CharSequence, selected: Boolean, onClick: () -> Unit): TextView = text(label, 15f).apply {
        gravity = Gravity.CENTER
        minHeight = dp(44f)
        setPadding(dp(16f), dp(8f), dp(16f), dp(8f))
        setTextColor(color(if (selected) R.color.moa_on_blue else R.color.moa_text))
        background = rounded(color(if (selected) R.color.moa_blue else R.color.moa_chip), 22f)
        isSelected = selected
        isClickable = true
        isFocusable = true
        setOnClickListener { onClick() }
    }

    /** 사진 위에 겹치는 둥근 아이콘 단추(44dp 이상). */
    fun floating(iconId: Int, description: CharSequence, onClick: () -> Unit): ImageButton = ImageButton(context).apply {
        setImageResource(iconId)
        contentDescription = description
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(color(R.color.moa_float))
        }
        minimumWidth = dp(48f)
        minimumHeight = dp(48f)
        setOnClickListener { onClick() }
    }

    fun card(): LinearLayout = column(dp(20f)).apply { background = rounded(color(R.color.moa_card), 24f) }

    /** 가로로 넘기는 칩 줄. */
    fun chipRow(chips: List<View>): HorizontalScrollView = HorizontalScrollView(context).apply {
        isHorizontalScrollBarEnabled = false
        addView(row().apply { chips.forEach { addView(it, gap(8f)) } })
    }

    fun gap(endDp: Float = 0f, topDp: Float = 0f): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginEnd = dp(endDp)
            topMargin = dp(topDp)
        }

    fun full(topDp: Float = 0f): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(topDp) }

    fun weight(weight: Float = 1f, endDp: Float = 0f): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weight).apply { marginEnd = dp(endDp) }

    /** 작은 사진(결과·격자). 크기를 지키도록 늘 틀(FrameLayout)에 넣는다. 첫 자식이 사진이다. */
    fun thumb(bitmap: Bitmap?, sizeDp: Float, marked: Boolean, onClick: () -> Unit): View {
        val image = ImageView(context).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            setImageBitmap(bitmap)
            background = rounded(color(R.color.moa_chip), 10f)
            clipToOutline = true
            contentDescription = if (marked) Texts.EDITED else null
            setOnClickListener { onClick() }
        }
        return android.widget.FrameLayout(context).apply {
            addView(image, android.widget.FrameLayout.LayoutParams(dp(sizeDp), dp(sizeDp)))
            if (!marked) return@apply
            addView(text(Texts.EDITED, 11f, bold = true, colorId = R.color.moa_on_blue).apply {
                background = rounded(color(R.color.moa_blue), 8f)
                setPadding(dp(6f), dp(2f), dp(6f), dp(2f))
            }, android.widget.FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.END).apply { setMargins(dp(4f), dp(4f), dp(4f), dp(4f)) })
        }
    }
}

/** 화면 문구(한국어). 다른 앱의 이름·상표는 쓰지 않는다. */
object Texts {
    const val TITLE = "캡처 분류하기"
    const val INTRO = "쌓인 스크린샷을 가볍게 정리해 볼까요?"
    const val UNSORTED = "미정리 스크린샷"
    const val HINT_BATCH = "50장부터 차근차근 정리해 보세요."
    const val NOTHING = "정리할 스크린샷이 없어요"
    const val NEWEST = "최신순"
    const val OLDEST = "오래된순"
    const val PARTIAL = "사진 권한이 '선택한 사진만'이라 일부 스크린샷만 보여요."
    const val NO_PHOTOS = "사진 권한이 없어 스크린샷을 볼 수 없어요."
    const val PHOTO_SETTINGS = "사진 권한 바꾸기"
    const val ARCHIVE = "보관함"
    const val NEW_BATCH = "새 묶음으로 시작"
    const val STOP = "중단"
    const val RESULT = "결과"
    const val PREVIOUS = "이전 장"
    const val GUIDE = "선택은 '정리 적용' 전까지 언제든 바꿀 수 있어요."
    const val TRASH = "삭제"
    const val LATER = "나중에"
    const val UPLOAD_KINDS = "매매모아에 올리기"
    const val FOLDERS = "폴더"
    const val NEW_FOLDER = "+ 새 폴더"
    const val ZOOM = "확대해서 보기"
    const val CROP = "자르기"
    const val CLOSE = "닫기"
    const val EDITED = "편집함"
    const val CONFIRM = "적용하기 전 마지막으로 확인해 주세요."
    const val EMPTY = "선택한 항목이 없어요."
    const val APPLY = "정리 적용하기 →"
    const val KEEP_CHOOSING = "계속 고르기"
    const val APPLYING = "정리하는 중이에요…"
    const val DONE = "정리를 마쳤어요"
    const val HOME = "처음으로"
    const val NOT_CONNECTED_UPLOAD = "서버에 연결하면 매매모아에 올릴 수 있어요."
    const val FOLDER_NAME_HINT = "폴더 이름(40자까지)"
    const val FOLDER_NAME_BAD = "폴더 이름에 쓸 수 없는 글자가 있거나 너무 길어요."
    const val FOLDER_EXISTS = "같은 이름의 폴더가 있어요."
    const val FOLDER_NOT_EMPTY = "폴더에 사진이 있어 지울 수 없어요. 보관함에서 먼저 옮기거나 지워 주세요."
    const val RENAME = "이름 바꾸기"
    const val DELETE_FOLDER = "폴더 지우기"
    const val SAVE_TO_GALLERY = "갤러리에 사본 저장"
    const val MOVE_FOLDER = "다른 폴더로"
    const val UPLOAD = "매매모아에 올리기"
    const val TO_TRASH = "휴지통으로"
    const val ROTATE = "90° 회전"
    const val RESET = "처음으로"
    const val CANCEL = "취소"
    const val FINISH = "완료"
    const val SHARE_TITLE = "매매모아에 정리"
    const val SHARE_APPLY = "정리하기"
    const val NO_UPLOAD = "올리지 않음"
    const val READ_FAILED = "사진을 열 수 없어요."

    fun start(count: Int): String = if (count >= 50) "50장 정리 시작 →" else "${count}장 정리 시작 →"
    fun resume(position: Int, size: Int): String = "이어서 정리하기 (${position} / $size) →"
    fun progress(position: Int, size: Int): String = "$position / $size"
    fun decided(count: Int): String = "${count}장 분류 완료"
    fun uploadGroup(kind: String, count: Int): String = "$kind(으)로 올리기 ${count}장"
    fun folderGroup(name: String, count: Int): String = "폴더 '$name' ${count}장"
    fun trashGroup(count: Int): String = "휴지통으로 ${count}장"
    fun laterGroup(count: Int): String = "나중에 ${count}장"
    fun archiveEntry(folders: Int, photos: Int): String = "보관함 · 폴더 ${folders}개 · 사진 ${photos}장 →"
    fun folderRow(name: String, count: Int): String = "$name · ${count}장"
    fun shareCount(count: Int): String = "사진 ${count}장"

    fun doneSummary(uploaded: Int, filed: Int, trashed: Int, later: Int): String =
        "올림 ${uploaded}장 · 폴더 ${filed}장 · 휴지통 ${trashed}장 · 나중에 ${later}장"

    fun doneNotes(notMoved: Int, trashCancelled: Int, failed: Int): List<String> = listOfNotNull(
        if (notMoved > 0) "옮기기를 취소해 ${notMoved}장은 미정리로 남겼어요." else null,
        if (trashCancelled > 0) "휴지통 이동을 취소해 ${trashCancelled}장은 그대로 두었어요." else null,
        if (failed > 0) "${failed}장은 파일을 읽거나 쓰지 못해 미정리로 남겼어요." else null,
    )
}

/**
 * 두 손가락으로 벌려 확대·이동, 두 번 눌러 확대/원래 크기. 확대하지 않았을 때 한 번 누르면 [onTap].
 * 확대 중에는 부모가 몸짓을 가로채지 않게 해 장 넘김과 섞이지 않는다.
 */
@SuppressLint("ClickableViewAccessibility")
class ZoomImageView(context: Context) : ImageView(context) {
    var onTap: (() -> Unit)? = null
    private val drawMatrix = Matrix()
    private var scale = 1f
    private val maxScale = 5f

    private val scaler = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            val next = (scale * detector.scaleFactor).coerceIn(1f, maxScale)
            val factor = next / scale
            scale = next
            drawMatrix.postScale(factor, factor, detector.focusX, detector.focusY)
            clampAndApply()
            return true
        }
    })

    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean = true

        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
            if (scale <= 1f) return false
            drawMatrix.postTranslate(-distanceX, -distanceY)
            clampAndApply()
            return true
        }

        override fun onDoubleTap(e: MotionEvent): Boolean {
            if (scale > 1f) reset() else {
                scale = 2.5f
                drawMatrix.postScale(2.5f, 2.5f, e.x, e.y)
                clampAndApply()
            }
            return true
        }

        override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
            if (scale <= 1f) {
                onTap?.invoke()
                performClick()
            }
            return true
        }
    })

    init {
        scaleType = ScaleType.MATRIX
    }

    override fun setImageBitmap(bm: Bitmap?) {
        super.setImageBitmap(bm)
        post { reset() }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        reset()
    }

    /** 원래 크기(화면에 맞춤)로. */
    fun reset() {
        val drawable = drawable ?: return
        if (width == 0 || height == 0) return
        val dw = drawable.intrinsicWidth.toFloat()
        val dh = drawable.intrinsicHeight.toFloat()
        if (dw <= 0 || dh <= 0) return
        val fit = min(width / dw, height / dh)
        drawMatrix.reset()
        drawMatrix.postScale(fit, fit)
        drawMatrix.postTranslate((width - dw * fit) / 2, (height - dh * fit) / 2)
        scale = 1f
        imageMatrix = drawMatrix
        parent?.requestDisallowInterceptTouchEvent(false)
    }

    private fun clampAndApply() {
        val drawable = drawable ?: return
        val rect = RectF(0f, 0f, drawable.intrinsicWidth.toFloat(), drawable.intrinsicHeight.toFloat())
        drawMatrix.mapRect(rect)
        var dx = 0f
        var dy = 0f
        if (rect.width() <= width) dx = (width - rect.width()) / 2 - rect.left
        else if (rect.left > 0) dx = -rect.left
        else if (rect.right < width) dx = width - rect.right
        if (rect.height() <= height) dy = (height - rect.height()) / 2 - rect.top
        else if (rect.top > 0) dy = -rect.top
        else if (rect.bottom < height) dy = height - rect.bottom
        drawMatrix.postTranslate(dx, dy)
        imageMatrix = drawMatrix
        parent?.requestDisallowInterceptTouchEvent(scale > 1f)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        scaler.onTouchEvent(event)
        gestures.onTouchEvent(event)
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }
}

/**
 * 자르기 틀. 사진을 화면에 맞춰 그리고 틀 밖은 어둡게 한다. 네 모서리·네 변을 끌어 틀을 고치고, 틀 안을 끌면 틀이 움직인다.
 * 계산은 [CropMath]가 한다(사진 밖으로 나가지 않고 최소 크기를 지킨다).
 */
@SuppressLint("ClickableViewAccessibility")
class CropView(context: Context) : View(context) {
    var bitmap: Bitmap? = null
        set(value) {
            field = value
            invalidate()
        }
    var crop: CropRect = CropRect.FULL
        set(value) {
            field = value
            invalidate()
        }
    var ratio: Double? = null
    var onChange: ((CropRect) -> Unit)? = null

    private val density = resources.displayMetrics.density
    private val image = RectF()
    private val frame = RectF()
    private val shade = Paint().apply { color = Color.argb(150, 0, 0, 0) }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeWidth = 2 * density
    }
    private val corner = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeWidth = 5 * density
    }
    private var handle: Handle? = null
    private var lastX = 0f
    private var lastY = 0f

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val bm = bitmap ?: return
        val pad = 24 * density
        val fit = min((width - 2 * pad) / bm.width, (height - 2 * pad) / bm.height)
        val w = bm.width * fit
        val h = bm.height * fit
        image.set((width - w) / 2, (height - h) / 2, (width + w) / 2, (height + h) / 2)
        canvas.drawBitmap(bm, null, image, null)
        frame.set(image.left + crop.left.toFloat() * w, image.top + crop.top.toFloat() * h,
            image.left + crop.right.toFloat() * w, image.top + crop.bottom.toFloat() * h)
        canvas.drawRect(image.left, image.top, image.right, frame.top, shade)
        canvas.drawRect(image.left, frame.bottom, image.right, image.bottom, shade)
        canvas.drawRect(image.left, frame.top, frame.left, frame.bottom, shade)
        canvas.drawRect(frame.right, frame.top, image.right, frame.bottom, shade)
        canvas.drawRect(frame, line)
        val arm = 18 * density
        for ((x, y) in listOf(frame.left to frame.top, frame.right to frame.top, frame.left to frame.bottom, frame.right to frame.bottom)) {
            val sx = if (x == frame.left) 1 else -1
            val sy = if (y == frame.top) 1 else -1
            canvas.drawLine(x, y, x + sx * arm, y, corner)
            canvas.drawLine(x, y, x, y + sy * arm, corner)
        }
    }

    private fun hit(x: Float, y: Float): Handle? {
        val touch = 28 * density
        val nearL = abs(x - frame.left) < touch
        val nearR = abs(x - frame.right) < touch
        val nearT = abs(y - frame.top) < touch
        val nearB = abs(y - frame.bottom) < touch
        val insideX = x > frame.left - touch && x < frame.right + touch
        val insideY = y > frame.top - touch && y < frame.bottom + touch
        return when {
            nearL && nearT -> Handle.TOP_LEFT
            nearR && nearT -> Handle.TOP_RIGHT
            nearL && nearB -> Handle.BOTTOM_LEFT
            nearR && nearB -> Handle.BOTTOM_RIGHT
            nearL && insideY -> Handle.LEFT
            nearR && insideY -> Handle.RIGHT
            nearT && insideX -> Handle.TOP
            nearB && insideX -> Handle.BOTTOM
            frame.contains(x, y) -> Handle.MOVE
            else -> null
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val bm = bitmap ?: return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                handle = hit(event.x, event.y)
                lastX = event.x
                lastY = event.y
                parent?.requestDisallowInterceptTouchEvent(handle != null)
                return handle != null
            }
            MotionEvent.ACTION_MOVE -> {
                val current = handle ?: return false
                val perPixel = bm.width / max(1f, image.width())
                val next = CropMath.drag(crop, current, ((event.x - lastX) * perPixel).toDouble(), ((event.y - lastY) * perPixel).toDouble(),
                    bm.width, bm.height, ratio)
                lastX = event.x
                lastY = event.y
                if (next != crop) {
                    crop = next
                    onChange?.invoke(next)
                }
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (handle != null && event.actionMasked == MotionEvent.ACTION_UP) performClick()
                handle = null
                return true
            }
        }
        return false
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }
}
