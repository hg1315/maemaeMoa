package com.maemaemoa.app.core

/** 시스템 창 복귀·화면 전환·회전은 같은 전면 진입으로 취급한다. */
class PhotoPromptSession {
    private var handled = false
    var systemUiOpen = false
        private set

    fun enterForeground() {
        if (!systemUiOpen) handled = false
    }

    fun begin(): Boolean {
        if (handled || systemUiOpen) return false
        handled = true
        systemUiOpen = true
        return true
    }

    fun finish() { systemUiOpen = false }
    fun openSettings() { handled = true; systemUiOpen = true }
}
