package com.maemaemoa.app

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import com.maemaemoa.app.core.MediaPaths
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.PhotoAccessRule
import com.maemaemoa.app.core.ScreenshotCandidate

/** 이미지 저장소(MediaStore)에서 스크린샷 폴더의 사진을 찾는다. 파일 내용은 읽지 않는다. */
object MediaScanner {
    private val IMAGES: Uri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI

    /** 안드로이드 9 이하에는 RELATIVE_PATH가 없어 절대 경로(DATA)로 폴더를 본다. */
    @Suppress("DEPRECATION")
    private const val LEGACY_DATA = MediaStore.MediaColumns.DATA

    @Suppress("DEPRECATION")
    private fun legacyRoot(): String = Environment.getExternalStorageDirectory().path

    fun contentUri(mediaId: Long): Uri = ContentUris.withAppendedId(IMAGES, mediaId)

    fun imagePermissions(): Array<String> = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
        else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }

    fun access(context: Context): PhotoAccess {
        fun granted(permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
        val images = if (Build.VERSION.SDK_INT >= 33) {
            granted(Manifest.permission.READ_MEDIA_IMAGES)
        } else {
            granted(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        val selected = Build.VERSION.SDK_INT >= 34 && granted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        return PhotoAccessRule.of(Build.VERSION.SDK_INT, images, selected)
    }

    /**
     * 스크린샷 폴더 후보(경로에 Screenshots가 든 이미지). 최종 판정은 [com.maemaemoa.app.core.UploadPolicy]가 한다.
     * @param sinceSeconds 이 시각(DATE_ADDED, 초) 이후에 저장된 것만
     * @param newestFirst true면 최근 것부터 limit장(설정 화면의 앱 목록용), false면 오래된 것부터(올리기용)
     */
    fun screenshots(context: Context, sinceSeconds: Long, limit: Int, newestFirst: Boolean): List<ScreenshotCandidate> {
        val scoped = Build.VERSION.SDK_INT >= 29
        val pathColumn = if (scoped) MediaStore.MediaColumns.RELATIVE_PATH else LEGACY_DATA
        val projection = arrayOf(
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.DATE_ADDED,
            pathColumn,
        )
        val selection = "$pathColumn LIKE ? AND ${MediaStore.MediaColumns.DATE_ADDED} >= ?"
        val args = arrayOf("%Screenshots%", sinceSeconds.toString())
        val order = "${MediaStore.MediaColumns.DATE_ADDED} ${if (newestFirst) "DESC" else "ASC"}, ${MediaStore.MediaColumns._ID} ASC"
        val root = if (scoped) "" else legacyRoot()
        val result = ArrayList<ScreenshotCandidate>()
        try {
            context.contentResolver.query(IMAGES, projection, selection, args, order)?.use { cursor ->
                val id = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val name = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val added = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED)
                val path = cursor.getColumnIndexOrThrow(pathColumn)
                while (cursor.moveToNext() && result.size < limit) {
                    val rawPath = cursor.getString(path) ?: continue
                    val relative = if (scoped) rawPath else MediaPaths.relativeFromAbsolute(rawPath, root)
                    result.add(ScreenshotCandidate(cursor.getLong(id), cursor.getString(name) ?: continue, relative, cursor.getLong(added) * 1000))
                }
            }
        } catch (_: SecurityException) {
            // 권한이 없거나 거두어졌다. 빈 목록으로 다룬다.
        }
        return result
    }

    fun mimeType(context: Context, mediaId: Long, displayName: String): String =
        context.contentResolver.getType(contentUri(mediaId))
            ?: when (displayName.substringAfterLast('.', "").lowercase()) {
                "png" -> "image/png"
                "webp" -> "image/webp"
                else -> "image/jpeg"
            }
}
