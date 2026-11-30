package com.maemaemoa.app

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import com.maemaemoa.app.core.ClassifyApplier
import com.maemaemoa.app.core.CropMath
import com.maemaemoa.app.core.Edit
import com.maemaemoa.app.core.EditRenderer
import com.maemaemoa.app.core.PhoneFiles
import com.maemaemoa.app.core.Rendered
import com.maemaemoa.app.core.Shot
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID

/**
 * 폰 안 `Documents/maemaemoa/<폴더>/`(F20). 앱이 만든 파일이라 권한 없이 쓰고 읽는다(Android 10 이상).
 * `Documents/maemaemoa/.nomedia`로 갤러리에 보이지 않게 한다. 갤러리 사본은 `Pictures/maemaemoa/`에 둔다.
 * Android 9 이하는 공용 폴더 쓰기에 새 권한(WRITE_EXTERNAL_STORAGE)이 필요해 폴더 기능을 숨긴다.
 */
object PhoneFolders {
    const val ROOT = "Documents/maemaemoa/"
    const val GALLERY = "Pictures/maemaemoa/"
    const val MAX_BYTES = 64L * 1024 * 1024

    /** 폴더 분류·보관함·공유의 폴더 저장(Android 10 이상). */
    val supported: Boolean get() = Build.VERSION.SDK_INT >= 29

    /** 휴지통 요청·쓰기 허가 창(Android 11 이상). */
    val canTrash: Boolean get() = Build.VERSION.SDK_INT >= 30

    fun filesCollection(): Uri =
        if (Build.VERSION.SDK_INT >= 29) MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL) else MediaStore.Files.getContentUri("external")

    fun fileUri(id: Long): Uri = ContentUris.withAppendedId(filesCollection(), id)

    /** 들어온 크기를 넘지 않게 읽는다(너무 큰 파일은 거절). */
    fun readLimited(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            if (total > MAX_BYTES) throw IOException("너무 큰 사진")
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

/** [PhoneFiles]의 실제 구현(MediaStore). */
class DevicePhoneFiles(private val context: Context) : PhoneFiles {
    private val resolver get() = context.contentResolver
    private val prefs get() = context.getSharedPreferences("moa_classify_files", Context.MODE_PRIVATE)

    override fun read(shot: Shot): ByteArray =
        (resolver.openInputStream(MediaScanner.contentUri(shot.mediaId)) ?: throw FileNotFoundException()).use(PhoneFolders::readLimited)

    override fun mimeType(shot: Shot): String = MediaScanner.mimeType(context, shot.mediaId, shot.displayName)

    override fun ensureRoot() {
        if (Build.VERSION.SDK_INT < 29) throw IOException("이 안드로이드 판에서는 폴더를 만들 수 없습니다")
        if (prefs.getBoolean("nomedia", false)) return
        ensureNoMedia()
        prefs.edit().putBoolean("nomedia", true).apply()
    }

    @RequiresApi(29)
    private fun ensureNoMedia() {
        val existing = resolver.query(PhoneFolders.filesCollection(), arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} = ?", arrayOf(PhoneFolders.ROOT, ".nomedia"), null)
            ?.use { it.count > 0 } ?: false
        if (existing) return
        try {
            insert(PhoneFolders.ROOT, ".nomedia", "application/octet-stream", ByteArray(0))
        } catch (_: IllegalStateException) {
            // 이미 있는 이름(같은 폴더에 .nomedia)이면 MediaStore가 거절할 수 있다. 있는 것으로 본다.
        }
    }

    override fun saveToFolder(folder: String, name: String, mime: String, bytes: ByteArray): Long {
        if (Build.VERSION.SDK_INT < 29) throw IOException("이 안드로이드 판에서는 폴더에 저장할 수 없습니다")
        return insert(PhoneFolders.ROOT + folder + "/", name, mime, bytes, verify = true)
    }

    /** 앱 폴더 파일을 다른 폴더로 옮긴다(앱이 만든 파일이라 허가 창 없이 된다). */
    fun moveFiled(id: Long, folder: String): Boolean {
        if (Build.VERSION.SDK_INT < 29) return false
        val values = ContentValues().apply { put(MediaStore.MediaColumns.RELATIVE_PATH, PhoneFolders.ROOT + folder + "/") }
        return try {
            resolver.update(PhoneFolders.fileUri(id), values, null, null) > 0
        } catch (_: RuntimeException) {
            false
        }
    }

    /** 보관함 사진을 갤러리에 보이는 Pictures/maemaemoa/에 사본으로 저장한다. */
    fun copyToGallery(id: Long, name: String, mime: String): Boolean {
        if (Build.VERSION.SDK_INT < 29) return false
        return try {
            val bytes = (resolver.openInputStream(PhoneFolders.fileUri(id)) ?: return false).use(PhoneFolders::readLimited)
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, PhoneFolders.GALLERY)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL), values) ?: return false
            try {
                (resolver.openOutputStream(uri) ?: throw IOException()).use { it.write(bytes) }
                resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                true
            } catch (error: IOException) {
                resolver.delete(uri, null, null)
                false
            }
        } catch (_: IOException) {
            false
        } catch (_: RuntimeException) {
            false
        }
    }

    override fun deleteOriginal(shot: Shot): Boolean = try {
        resolver.delete(MediaScanner.contentUri(shot.mediaId), null, null) > 0
    } catch (_: SecurityException) {
        false
    } catch (_: RuntimeException) {
        false
    }

    override fun saveLocal(name: String, bytes: ByteArray): String {
        val folder = File(context.filesDir, DeviceGallery.LOCAL_DIR).apply { mkdirs() }
        val safe = name.filter { it.isLetterOrDigit() || it == '.' || it == '_' || it == '-' }.trimStart('.').ifEmpty { "photo.png" }
        val fileName = UUID.randomUUID().toString().replace("-", "").take(12) + "-" + safe.takeLast(80)
        File(folder, fileName).writeBytes(bytes)
        return fileName
    }

    /** 새 파일을 쓰는 동안은 IS_PENDING=1로 두어 다른 앱이 반쯤 쓴 파일을 보지 않게 한다. verify면 다시 읽어 같은지 확인한다. */
    @RequiresApi(29)
    private fun insert(relativePath: String, name: String, mime: String, bytes: ByteArray, verify: Boolean = false): Long {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(PhoneFolders.filesCollection(), values) ?: throw IOException("폴더에 파일을 만들지 못했습니다")
        try {
            (resolver.openOutputStream(uri) ?: throw IOException()).use { it.write(bytes) }
            resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            if (verify) {
                val written = (resolver.openInputStream(uri) ?: throw IOException()).use(PhoneFolders::readLimited)
                if (PhoneFolders.sha256(written) != PhoneFolders.sha256(bytes)) throw IOException("저장한 파일이 원본과 다릅니다")
            }
            return ContentUris.parseId(uri)
        } catch (error: IOException) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }
}

/** 편집본 만들기(회전 → 자르기). PNG는 PNG, JPEG는 품질 95, 그 밖은 PNG. */
class BitmapRenderer : EditRenderer {
    override fun render(bytes: ByteArray, mime: String, edit: Edit): Rendered {
        val source = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: throw IOException("사진을 읽지 못했습니다")
        val edited = Previews.apply(source, edit)
        val outMime = ClassifyApplier.outputMime(mime)
        val out = ByteArrayOutputStream()
        val format = if (outMime == "image/jpeg") Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG
        if (!edited.compress(format, if (outMime == "image/jpeg") ClassifyApplier.JPEG_QUALITY else 100, out)) throw IOException("편집본을 만들지 못했습니다")
        if (edited !== source) edited.recycle()
        source.recycle()
        return Rendered(out.toByteArray(), outMime)
    }
}

/** 미리보기 그림 읽기. 큰 사진은 줄여 읽는다(메모리). */
object Previews {
    fun decode(context: Context, uri: Uri, maxSide: Int): Bitmap? = try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            null
        } else {
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
            val options = BitmapFactory.Options().apply { inSampleSize = sample }
            context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        }
    } catch (_: Exception) {
        null
    }

    /** 원래 크기(너비, 높이). 모르면 null. */
    fun size(context: Context, uri: Uri): Pair<Int, Int>? = try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth > 0 && bounds.outHeight > 0) bounds.outWidth to bounds.outHeight else null
    } catch (_: Exception) {
        null
    }

    /** 편집(회전 → 자르기)을 그림에 적용한다. 편집이 없으면 그대로 돌려준다. */
    fun apply(source: Bitmap, edit: Edit?): Bitmap {
        if (edit == null || edit.isIdentity) return source
        val rotation = edit.normalizedRotation()
        val rotated = if (rotation == 0) source else Bitmap.createBitmap(source, 0, 0, source.width, source.height,
            Matrix().apply { postRotate(rotation.toFloat()) }, true)
        val box = CropMath.pixelBox(edit.crop, rotated.width, rotated.height)
        if (box[0] == 0 && box[1] == 0 && box[2] == rotated.width && box[3] == rotated.height) return rotated
        val cropped = Bitmap.createBitmap(rotated, box[0], box[1], box[2], box[3])
        if (rotated !== source && rotated !== cropped) rotated.recycle()
        return cropped
    }
}
