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
import com.maemaemoa.app.core.Shot
import java.io.File
import java.io.FileInputStream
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

    /**
     * 분류하기(F20)의 셈: 경로에 Screenshots가 든 이미지 전부(크기·수정 시각 포함). 스크린샷 폴더·이미지 확인과 이미 분류·올린 것
     * 빼기는 [com.maemaemoa.app.core.ClassifyRules]가 한다. 휴지통·작성 중 파일은 MediaStore가 기본으로 뺀다.
     */
    fun allScreenshots(context: Context): List<Shot> {
        val scoped = Build.VERSION.SDK_INT >= 29
        val pathColumn = pathColumn()
        val projection = arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.Images.ImageColumns.DATE_TAKEN, pathColumn, MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED)
        val root = if (scoped) "" else legacyRoot()
        val result = ArrayList<Shot>()
        try {
            context.contentResolver.query(IMAGES, projection, "$pathColumn LIKE ?", arrayOf("%Screenshots%"),
                "${MediaStore.MediaColumns.DATE_ADDED} DESC, ${MediaStore.MediaColumns._ID} DESC")?.use { cursor ->
                val id = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val name = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val added = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED)
                val taken = cursor.getColumnIndex(MediaStore.Images.ImageColumns.DATE_TAKEN)
                val path = cursor.getColumnIndexOrThrow(pathColumn)
                val size = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
                val modified = cursor.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED)
                while (cursor.moveToNext()) {
                    val rawPath = cursor.getString(path) ?: ""
                    result += Shot(
                        mediaId = cursor.getLong(id),
                        displayName = cursor.getString(name) ?: "",
                        relativePath = if (scoped) rawPath else MediaPaths.relativeFromAbsolute(rawPath, root),
                        dateAddedMillis = cursor.getLong(added) * 1000,
                        dateTakenMillis = if (taken >= 0 && !cursor.isNull(taken)) cursor.getLong(taken) else null,
                        size = if (size >= 0 && !cursor.isNull(size)) cursor.getLong(size) else -1,
                        modifiedSeconds = if (modified >= 0 && !cursor.isNull(modified)) cursor.getLong(modified) else -1,
                    )
                }
            }
        } catch (_: SecurityException) {
            result.clear()
        }
        return result
    }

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

/**
 * 기기의 이미지 저장소를 [Gallery]로 보여 준다(감지 작업과 설정 화면이 같이 쓴다).
 * 분류·공유로 고른 올리기(F20)는 출처에 따라 앱 폴더 파일(files:<id>)이나 앱 전용 사본(local:<이름>)을 연다.
 */
class DeviceGallery(private val context: Context) : Gallery {
    override fun screenshotsAfter(after: ScanPosition, limit: Int): List<ScreenshotCandidate> = MediaScanner.screenshotsAfter(context, after, limit)

    override fun open(item: QueueItem): InputStream {
        val source = item.source
        return when {
            source == null -> context.contentResolver.openInputStream(MediaScanner.contentUri(item.mediaId)) ?: throw FileNotFoundException()
            source.startsWith("files:") -> {
                val id = source.removePrefix("files:").toLongOrNull() ?: throw FileNotFoundException()
                context.contentResolver.openInputStream(PhoneFolders.fileUri(id)) ?: throw FileNotFoundException()
            }
            source.startsWith("local:") -> FileInputStream(localFile(context, source.removePrefix("local:")) ?: throw FileNotFoundException())
            else -> throw FileNotFoundException()
        }
    }

    override fun mimeType(item: QueueItem): String {
        val source = item.source
        return when {
            source == null -> MediaScanner.mimeType(context, item.mediaId, item.displayName)
            source.startsWith("files:") ->
                source.removePrefix("files:").toLongOrNull()?.let { context.contentResolver.getType(PhoneFolders.fileUri(it)) } ?: guess(item.displayName)
            else -> guess(source)
        }
    }

    private fun guess(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "png" -> "image/png"
        "webp" -> "image/webp"
        else -> "image/jpeg"
    }

    companion object {
        const val LOCAL_DIR = "classify-uploads"

        /** 앱 전용 사본. 이름은 앱이 만든 것만(경로 구분자·점으로 시작 거절). */
        fun localFile(context: Context, name: String): File? {
            if (name.isEmpty() || name.startsWith(".") || '/' in name || '\\' in name) return null
            return File(File(context.filesDir, LOCAL_DIR), name)
        }

        /**
         * 대기열에 남지 않은 앱 전용 사본을 지운다(올리기가 끝난 것). 막 만들어 아직 대기열에 넣기 전인 사본을 지우지 않게
         * 한 시간이 지난 것만 지운다.
         */
        fun cleanLocal(context: Context, queue: com.maemaemoa.app.core.UploadQueue, nowMillis: Long = System.currentTimeMillis()) {
            val keep = queue.all().mapNotNull { it.source?.takeIf { s -> s.startsWith("local:") }?.removePrefix("local:") }.toSet()
            File(context.filesDir, LOCAL_DIR).listFiles()?.forEach {
                if (it.name !in keep && nowMillis - it.lastModified() > 60 * 60 * 1000L) it.delete()
            }
        }
    }
}
