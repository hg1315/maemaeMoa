package com.maemaemoa.app.core

/** 화면 최초 생성 때만 사용한다. 이후 사용자 입력과 복원된 초안은 덮어쓰지 않는다. */
object PairDefaults {
    fun server(previous: String?, configured: String): String =
        previous?.takeIf { it.isNotBlank() } ?: configured.trim()
}
