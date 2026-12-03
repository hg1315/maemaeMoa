package com.maemaemoa.app.testing

import android.content.ContentProvider
import android.content.ContentUris
import android.content.ContentValues
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException

/**
 * 시험용 이미지 저장소(MediaStore, 권한 "media"). 행은 메모리 SQLite에 두어, 앱이 보내는 조건문(LIKE·DATE_ADDED·정렬)을
 * 실제 SQL로 돌린다. 파일 내용은 임시 파일로 열어 준다.
 */
class FakeMediaStore : ContentProvider() {
    @Volatile var denyQueries = false
    private lateinit var db: SQLiteDatabase
    private val files = HashMap<Long, File>()
    private val types = HashMap<Long, String>()

    override fun onCreate(): Boolean {
        db = SQLiteDatabase.create(null)
        db.execSQL(
            "CREATE TABLE images (_id INTEGER PRIMARY KEY, _display_name TEXT, date_added INTEGER, datetaken INTEGER, relative_path TEXT, _data TEXT, mime_type TEXT, _size INTEGER, date_modified INTEGER)",
        )
        return true
    }

    /** 사진 한 장을 넣는다. addedSeconds는 MediaStore처럼 초 단위. 크기·수정 시각(F20 셈)은 내용 길이와 저장 시각을 기본값으로 둔다. */
    fun add(
        id: Long, name: String, relativePath: String, addedSeconds: Long, bytes: ByteArray, folder: File, takenMillis: Long? = null,
        modifiedSeconds: Long = addedSeconds,
    ) {
        val file = File(folder, "media-$id-${name.hashCode()}").apply { writeBytes(bytes) }
        files[id] = file
        val mime = if (name.lowercase().endsWith(".png")) "image/png" else "image/jpeg"
        types[id] = mime
        db.insert(
            "images", null,
            ContentValues().apply {
                put("_id", id)
                put("_display_name", name)
                put("date_added", addedSeconds)
                if (takenMillis != null) put("datetaken", takenMillis) else putNull("datetaken")
                put("relative_path", relativePath)
                put("_data", "/storage/emulated/0/$relativePath$name")
                put("mime_type", mime)
                put("_size", bytes.size.toLong())
                put("date_modified", modifiedSeconds)
            },
        )
    }

    fun remove(id: Long) {
        db.delete("images", "_id = ?", arrayOf(id.toString()))
        files.remove(id)?.delete()
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        if (denyQueries) throw SecurityException("시험용 사진 접근 거절")
        return db.query("images", projection, selection, selectionArgs, null, null, sortOrder)
    }

    override fun getType(uri: Uri): String? = types[ContentUris.parseId(uri)]

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        val file = files[ContentUris.parseId(uri)] ?: throw FileNotFoundException("지운 사진")
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}
