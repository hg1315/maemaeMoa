package com.maemaemoa.app.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** 자르기 영역. 회전한 사진 기준 0~1 비율(왼·위·오른·아래). */
data class CropRect(val left: Double, val top: Double, val right: Double, val bottom: Double) {
    val width: Double get() = right - left
    val height: Double get() = bottom - top

    companion object {
        val FULL = CropRect(0.0, 0.0, 1.0, 1.0)
        private const val EPS = 1e-6
    }

    fun isFull(): Boolean = abs(left) < EPS && abs(top) < EPS && abs(right - 1) < EPS && abs(bottom - 1) < EPS
}

/** 편집 값(적용 전에는 이 값만 기억한다). rotation은 시계 방향 0·90·180·270. */
data class Edit(val rotation: Int = 0, val crop: CropRect = CropRect.FULL) {
    val isIdentity: Boolean get() = normalizedRotation() == 0 && crop.isFull()
    fun normalizedRotation(): Int = ((rotation % 360) + 360) % 360
}

/** 비율 칩. ratio는 너비/높이(원래 비율은 사진 크기로 정한다, 자유는 null). */
enum class Aspect(val label: String) { FREE("자유"), ORIGINAL("원래 비율"), SQUARE("1:1"), FOUR_THREE("4:3"), SIXTEEN_NINE("16:9") }

/** 끄는 자리: 틀 안(이동), 네 변, 네 모서리. */
enum class Handle { MOVE, LEFT, TOP, RIGHT, BOTTOM, TOP_LEFT, TOP_RIGHT, BOTTOM_LEFT, BOTTOM_RIGHT }

/**
 * 자르기 틀 계산. 안드로이드 API와 떨어진 순수 코드다. 계산은 픽셀 단위로 하고 결과는 0~1 비율로 돌려준다.
 * 틀은 사진 밖으로 나가지 않고 최소 크기([minPx], 사진이 그보다 작으면 사진 크기)를 지킨다.
 */
object CropMath {
    const val MIN_PX = 48.0

    /** 회전한 사진의 크기(너비, 높이). */
    fun rotatedSize(width: Int, height: Int, rotation: Int): Pair<Int, Int> =
        if (Edit(rotation).normalizedRotation() % 180 == 0) width to height else height to width

    /** 비율(너비/높이). 원래 비율은 회전한 사진의 비율이다. */
    fun ratioOf(aspect: Aspect, rotatedWidth: Int, rotatedHeight: Int): Double? = when (aspect) {
        Aspect.FREE -> null
        Aspect.ORIGINAL -> rotatedWidth.toDouble() / max(1, rotatedHeight)
        Aspect.SQUARE -> 1.0
        Aspect.FOUR_THREE -> 4.0 / 3.0
        Aspect.SIXTEEN_NINE -> 16.0 / 9.0
    }

    /** 시계 방향 90° 회전. 자르기 영역도 같이 돌린다. */
    fun rotate90(edit: Edit): Edit {
        val c = edit.crop
        return Edit((edit.normalizedRotation() + 90) % 360, CropRect(1 - c.bottom, c.left, 1 - c.top, c.right))
    }

    /** 고른 비율로 틀을 바꾼다: 지금 틀의 가운데를 기준으로, 사진 안에 들어가는 가장 큰 그 비율의 틀. */
    fun withRatio(rect: CropRect, width: Int, height: Int, ratio: Double?): CropRect {
        if (ratio == null) return clampRect(rect)
        val w = width.toDouble()
        val h = height.toDouble()
        var cw = w
        var ch = cw / ratio
        if (ch > h) {
            ch = h
            cw = ch * ratio
        }
        val cx = (rect.left + rect.right) / 2 * w
        val cy = (rect.top + rect.bottom) / 2 * h
        val l = (cx - cw / 2).coerceIn(0.0, w - cw)
        val t = (cy - ch / 2).coerceIn(0.0, h - ch)
        return CropRect(l / w, t / h, (l + cw) / w, (t + ch) / h)
    }

    /**
     * 손가락으로 끈 만큼(dx, dy: 사진 픽셀) 틀을 고친다. ratio가 있으면 그 비율을 지킨다.
     * 모서리는 맞은편 모서리를, 변은 맞은편 변과 가운데 줄을 기준으로 한다.
     */
    fun drag(rect: CropRect, handle: Handle, dx: Double, dy: Double, width: Int, height: Int, ratio: Double?, minPx: Double = MIN_PX): CropRect {
        val w = width.toDouble()
        val h = height.toDouble()
        val minW = min(minPx, w)
        val minH = min(minPx, h)
        var l = rect.left * w
        var t = rect.top * h
        var r = rect.right * w
        var b = rect.bottom * h
        if (handle == Handle.MOVE) {
            val bw = r - l
            val bh = b - t
            l = (l + dx).coerceIn(0.0, w - bw)
            t = (t + dy).coerceIn(0.0, h - bh)
            return toRect(l, t, l + bw, t + bh, w, h)
        }
        if (ratio == null) {
            if (handle in LEFTS) l = (l + dx).coerceIn(0.0, r - minW)
            if (handle in RIGHTS) r = (r + dx).coerceIn(l + minW, w)
            if (handle in TOPS) t = (t + dy).coerceIn(0.0, b - minH)
            if (handle in BOTTOMS) b = (b + dy).coerceIn(t + minH, h)
            return toRect(l, t, r, b, w, h)
        }
        val minBoxW = max(minW, minH * ratio).coerceAtMost(min(w, h * ratio))
        when (handle) {
            Handle.TOP_LEFT, Handle.TOP_RIGHT, Handle.BOTTOM_LEFT, Handle.BOTTOM_RIGHT -> {
                // 맞은편 모서리를 붙잡고, 손가락 쪽으로 비율을 지키며 늘리거나 줄인다.
                val toLeft = handle == Handle.TOP_LEFT || handle == Handle.BOTTOM_LEFT
                val toTop = handle == Handle.TOP_LEFT || handle == Handle.TOP_RIGHT
                val ax = if (toLeft) r else l
                val ay = if (toTop) b else t
                val px = (if (toLeft) l else r) + dx
                val py = (if (toTop) t else b) + dy
                val wantW = max(abs(ax - px), abs(ay - py) * ratio)
                val maxW = min(if (toLeft) ax else w - ax, (if (toTop) ay else h - ay) * ratio)
                val bw = wantW.coerceIn(minBoxW.coerceAtMost(maxW), maxW)
                val bh = bw / ratio
                l = if (toLeft) ax - bw else ax
                r = if (toLeft) ax else ax + bw
                t = if (toTop) ay - bh else ay
                b = if (toTop) ay else ay + bh
            }
            Handle.LEFT, Handle.RIGHT -> {
                val cy = (t + b) / 2
                val anchor = if (handle == Handle.LEFT) r else l
                val edge = (if (handle == Handle.LEFT) l else r) + dx
                val maxW = min(if (handle == Handle.LEFT) anchor else w - anchor, 2 * min(cy, h - cy) * ratio)
                val bw = abs(anchor - edge).coerceIn(minBoxW.coerceAtMost(maxW), maxW)
                val bh = bw / ratio
                l = if (handle == Handle.LEFT) anchor - bw else anchor
                r = if (handle == Handle.LEFT) anchor else anchor + bw
                t = cy - bh / 2
                b = cy + bh / 2
            }
            Handle.TOP, Handle.BOTTOM -> {
                val cx = (l + r) / 2
                val anchor = if (handle == Handle.TOP) b else t
                val edge = (if (handle == Handle.TOP) t else b) + dy
                val maxH = min(if (handle == Handle.TOP) anchor else h - anchor, 2 * min(cx, w - cx) / ratio)
                val bh = abs(anchor - edge).coerceIn((minBoxW / ratio).coerceAtMost(maxH), maxH)
                val bw = bh * ratio
                t = if (handle == Handle.TOP) anchor - bh else anchor
                b = if (handle == Handle.TOP) anchor else anchor + bh
                l = cx - bw / 2
                r = cx + bw / 2
            }
            Handle.MOVE -> Unit
        }
        return toRect(l, t, r, b, w, h)
    }

    /** 편집본의 픽셀 영역(회전한 사진 기준, 왼·위·너비·높이). 최소 1픽셀. */
    fun pixelBox(crop: CropRect, rotatedWidth: Int, rotatedHeight: Int): IntArray {
        val l = (crop.left * rotatedWidth).toInt().coerceIn(0, rotatedWidth - 1)
        val t = (crop.top * rotatedHeight).toInt().coerceIn(0, rotatedHeight - 1)
        val r = Math.round(crop.right * rotatedWidth).toInt().coerceIn(l + 1, rotatedWidth)
        val b = Math.round(crop.bottom * rotatedHeight).toInt().coerceIn(t + 1, rotatedHeight)
        return intArrayOf(l, t, r - l, b - t)
    }

    /** 편집본의 크기(너비, 높이). */
    fun outputSize(width: Int, height: Int, edit: Edit): Pair<Int, Int> {
        val (rw, rh) = rotatedSize(width, height, edit.rotation)
        val box = pixelBox(edit.crop, rw, rh)
        return box[2] to box[3]
    }

    private fun clampRect(rect: CropRect): CropRect {
        val l = rect.left.coerceIn(0.0, 1.0)
        val t = rect.top.coerceIn(0.0, 1.0)
        return CropRect(l, t, rect.right.coerceIn(l, 1.0), rect.bottom.coerceIn(t, 1.0))
    }

    private fun toRect(l: Double, t: Double, r: Double, b: Double, w: Double, h: Double): CropRect {
        // 계산 오차로 바깥으로 아주 조금 나가는 것을 막는다.
        val cl = l.coerceIn(0.0, w)
        val ct = t.coerceIn(0.0, h)
        return CropRect(cl / w, ct / h, r.coerceIn(cl, w) / w, b.coerceIn(ct, h) / h)
    }

    private val LEFTS = setOf(Handle.LEFT, Handle.TOP_LEFT, Handle.BOTTOM_LEFT)
    private val RIGHTS = setOf(Handle.RIGHT, Handle.TOP_RIGHT, Handle.BOTTOM_RIGHT)
    private val TOPS = setOf(Handle.TOP, Handle.TOP_LEFT, Handle.TOP_RIGHT)
    private val BOTTOMS = setOf(Handle.BOTTOM, Handle.BOTTOM_LEFT, Handle.BOTTOM_RIGHT)
}
