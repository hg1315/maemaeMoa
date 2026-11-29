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
import com.maemaemoa.app.core.QueueItem
import com.maemaemoa.app.core.ScanPosition
import com.maemaemoa.app.core.ScreenshotCandidate
import com.maemaemoa.app.core.Gallery
import java.io.FileNotFoundException
import java.io.InputStream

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
     * 스크린샷 폴더 후보(경로에 Screenshots가 든 이미지)를 (DATE_ADDED, _ID) 순으로 after 다음부터 최대 limit장.
     * 최종 판정은 [com.maemaemoa.app.core.UploadPolicy]가 한다. 쪽 넘기기는 [com.maemaemoa.app.core.ScreenshotScan]이 한다.
     */
    fun screenshotsAfter(context: Context, after: ScanPosition, limit: Int): List<ScreenshotCandidate> {
        val added = MediaStore.MediaColumns.DATE_ADDED
        val id = MediaStore.MediaColumns._ID
        return query(
            context,
            "${pathColumn()} LIKE ? AND ($added > ? OR ($added = ? AND $id > ?))",
            arrayOf("%Screenshots%", after.addedSeconds.toString(), after.addedSeconds.toString(), after.mediaId.toString()),
            "$added ASC, $id ASC",
            limit,
        )
    }

    /** 최근 스크린샷 폴더 후보 limit장(설정 화면의 "올릴 앱" 목록용). */
    fun recentScreenshots(context: Context, limit: Int): List<ScreenshotCandidate> =
        query(context, "${pathColumn()} LIKE ?", arrayOf("%Screenshots%"), "${MediaStore.MediaColumns.DATE_ADDED} DESC, ${MediaStore.MediaColumns._ID} DESC", limit)

    private fun pathColumn(): String = if (Build.VERSION.SDK_INT >= 29) MediaStore.MediaColumns.RELATIVE_PATH else LEGACY_DATA

    private fun query(context: Context, selection: String, args: Array<String>, order: String, limit: Int): List<ScreenshotCandidate> {
        val scoped = Build.VERSION.SDK_INT >= 29
        val pathColumn = pathColumn()
        val projection = arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.DATE_ADDED, MediaStore.Images.ImageColumns.DATE_TAKEN, pathColumn)
        val root = if (scoped) "" else legacyRoot()
        val result = ArrayList<ScreenshotCandidate>()
        try {
            context.contentResolver.query(IMAGES, projection, selection, args, order)?.use { cursor ->
                val id = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val name = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val added = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED)
                val taken = cursor.getColumnIndex(MediaStore.Images.ImageColumns.DATE_TAKEN)
                val path = cursor.getColumnIndexOrThrow(pathColumn)
                // 한 쪽을 다 채울 때까지 읽는다. 이름·경로가 빈 행도 자리는 넘겨야 하므로 건너뛰되 센다.
                var read = 0
                while (read < limit && cursor.moveToNext()) {
                    read++
                    val rawPath = cursor.getString(path) ?: ""
                    val relative = if (scoped) rawPath else MediaPaths.relativeFromAbsolute(rawPath, root)
                    val dateTaken = if (taken >= 0 && !cursor.isNull(taken)) cursor.getLong(taken) else null
                    result.add(ScreenshotCandidate(cursor.getLong(id), cursor.getString(name) ?: "", relative,
                        cursor.getLong(added) * 1000, dateTaken))
                }
            }
        } catch (_: SecurityException) {
            // 권한이 없거나 거두어졌다. 빈 목록으로 다룬다.
            result.clear()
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

/** 기기의 이미지 저장소를 [Gallery]로 보여 준다(감지 작업과 설정 화면이 같이 쓴다). */
class DeviceGallery(private val context: Context) : Gallery {
    override fun screenshotsAfter(after: ScanPosition, limit: Int): List<ScreenshotCandidate> = MediaScanner.screenshotsAfter(context, after, limit)

    override fun open(item: QueueItem): InputStream =
        context.contentResolver.openInputStream(MediaScanner.contentUri(item.mediaId)) ?: throw FileNotFoundException()

    override fun mimeType(item: QueueItem): String = MediaScanner.mimeType(context, item.mediaId, item.displayName)
}
