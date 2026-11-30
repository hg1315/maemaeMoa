package com.maemaemoa.app

import android.app.Activity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 앱 설정 화면의 "캡처 분류하기" 구획(F20): 정리 방식(매매모아로 이동 / 원본 유지, 기본 이동)과 접는 안내 카드 둘
 * ("캡처 후 바로 정리하기", "정리한 원본은 어디에 있나요?").
 */
object ClassifySettings {
    const val SECTION = "캡처 분류하기"
    const val MODE = "정리 방식"
    const val MOVE = "매매모아로 이동"
    const val KEEP = "원본 유지"
    const val MOVE_HELP = "원본을 폰의 Documents/maemaemoa/<폴더>로 옮겨 갤러리에는 보이지 않게 해요. 처음 옮길 때 Android가 허락을 한 번 물어요."
    const val KEEP_HELP = "폴더에는 사본을 두고 원본은 갤러리 원래 자리에 그대로 둬요."
    const val OLD_ANDROID = "이 Android 판에서는 원본 유지로만 정리해요(옮기기는 Android 11 이상)."
    const val NO_FOLDERS = "이 Android 판(9 이하)에서는 폴더 정리를 쓸 수 없어요. 올리기·나중에는 쓸 수 있어요."

    const val SHARE_TITLE = "캡처 후 바로 정리하기"
    val SHARE_BODY = listOf(
        "1. 화면을 캡처한 뒤 공유 단추를 눌러요.",
        "2. 공유 목록에서 매매모아를 골라요.",
        "3. 저장할 폴더(와 매매모아에 올릴 유형)를 고르면 바로 정리돼요.",
    ).joinToString("\n")

    const val WHERE_TITLE = "정리한 원본은 어디에 있나요?"
    val WHERE_BODY = listOf(
        "· 원본 유지: 원본은 갤러리 원래 자리에 있고, 폴더에는 사본이 있어요.",
        "· 매매모아로 이동: 원본은 이 폰의 Documents/maemaemoa/<폴더>에 보관되고 갤러리에는 보이지 않아요.",
        "· 보관함에서 사진을 열고 '갤러리에 사본 저장'을 누르면 갤러리(Pictures/maemaemoa)에서 다시 볼 수 있어요.",
        "· 앱을 지워도 Documents/maemaemoa의 파일은 폰에 남아요.",
    ).joinToString("\n")

    fun bind(activity: Activity, container: LinearLayout) {
        val ui = Ui(activity)
        val store = ClassifyStore(activity)
        container.removeAllViews()
        container.addView(ui.text(SECTION, 14f, bold = true, colorId = R.color.moa_blue), ui.full(24f))
        if (!PhoneFolders.supported) {
            container.addView(ui.muted(NO_FOLDERS), ui.full(6f))
        } else {
            container.addView(ui.text(MODE, 15f), ui.full(6f))
            val help = ui.muted("")
            val chips = LinearLayout(activity)
            fun refresh() {
                val move = store.load().moveOriginals && PhoneFolders.canTrash
                chips.removeAllViews()
                chips.addView(ui.chipRow(listOfNotNull(
                    if (PhoneFolders.canTrash) ui.chip(MOVE, move) { store.update { it.copy(moveOriginals = true) }; refresh() } else null,
                    ui.chip(KEEP, !move) { store.update { it.copy(moveOriginals = false) }; refresh() },
                )))
                help.text = when {
                    !PhoneFolders.canTrash -> OLD_ANDROID
                    move -> MOVE_HELP
                    else -> KEEP_HELP
                }
            }
            refresh()
            container.addView(chips, ui.full(6f))
            container.addView(help, ui.full(6f))
        }
        container.addView(foldable(ui, SHARE_TITLE, SHARE_BODY), ui.full(12f))
        container.addView(foldable(ui, WHERE_TITLE, WHERE_BODY), ui.full(10f))
    }

    /** 제목을 누르면 펼치고 접는 둥근 카드. */
    private fun foldable(ui: Ui, title: String, body: String): View {
        val card = ui.card()
        val head = ui.text("$title  ▾", 15f, bold = true).apply {
            isClickable = true
            isFocusable = true
            minHeight = ui.dp(44f)
        }
        val text: TextView = ui.text(body, 14f, colorId = R.color.moa_muted).apply { visibility = View.GONE }
        head.setOnClickListener {
            val open = text.visibility != View.VISIBLE
            text.visibility = if (open) View.VISIBLE else View.GONE
            head.text = if (open) "$title  ▴" else "$title  ▾"
        }
        card.addView(head)
        card.addView(text, ui.full(6f))
        return card
    }
}
