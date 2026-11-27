package com.maemaemoa.app.core

/** 사진 권한 상태. 안드로이드 14 이상에서 "선택한 사진만"을 고르면 새 스크린샷을 볼 수 없다(PARTIAL). */
enum class PhotoAccess { FULL, PARTIAL, NONE }

object PhotoAccessRule {
    /**
     * @param sdk 기기의 안드로이드 API 수준
     * @param imagesGranted 13 이상은 READ_MEDIA_IMAGES, 그 아래는 READ_EXTERNAL_STORAGE
     * @param userSelectedGranted 14 이상의 READ_MEDIA_VISUAL_USER_SELECTED
     */
    fun of(sdk: Int, imagesGranted: Boolean, userSelectedGranted: Boolean): PhotoAccess = when {
        imagesGranted -> PhotoAccess.FULL
        sdk >= 34 && userSelectedGranted -> PhotoAccess.PARTIAL
        else -> PhotoAccess.NONE
    }
}
