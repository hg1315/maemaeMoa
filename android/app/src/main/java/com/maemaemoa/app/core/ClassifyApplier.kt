package com.maemaemoa.app.core

import java.io.IOException

/** 폰 파일 쪽(실제로는 MediaStore). 시험에서는 가짜를 넣는다. */
interface PhoneFiles {
    /** 원본 내용. 지워졌으면 FileNotFoundException. */
    fun read(shot: Shot): ByteArray
    fun mimeType(shot: Shot): String

    /** Documents/maemaemoa/와 .nomedia를 준비한다. */
    fun ensureRoot()

    /** Documents/maemaemoa/<folder>/에 새 파일을 만들고 다시 읽어 같은지 확인한다. 만든 파일의 MediaStore id. */
    fun saveToFolder(folder: String, name: String, mime: String, bytes: ByteArray): Long

    /** 쓰기 허가를 받은 원본을 지운다(옮기기의 마지막 단계). 지우지 못하면 false(휴지통 요청으로 대신한다). */
    fun deleteOriginal(shot: Shot): Boolean

    /** 앱 전용 사본(폴더 없이 올리기만 하는 편집본·공유본). 대기열 출처에 쓰는 이름을 돌려준다. */
    fun saveLocal(name: String, bytes: ByteArray): String
}

/** 편집본 만들기(실제로는 Bitmap). 형식은 PNG는 PNG, JPEG는 품질 95, 그 밖은 PNG. */
interface EditRenderer {
    fun render(bytes: ByteArray, mime: String, edit: Edit): Rendered
}

class Rendered(val bytes: ByteArray, val mime: String)

/** 대기열에 넣을 한 장(분류·공유로 고른 올리기). source: null=갤러리 원본, files:<id>=앱 폴더 파일, local:<이름>=앱 전용 사본. */
data class ManualUpload(
    val mediaId: Long,
    val displayName: String,
    val relativePath: String,
    val dateAddedMillis: Long,
    val dateTakenMillis: Long?,
    val kind: UploadKind,
    val source: String?,
)

interface UploadSink {
    fun enqueue(uploads: List<ManualUpload>)
}

/** 적용 중간 상태: 파일 작업과 올리기는 끝났고, 휴지통 요청 결과만 남았다. */
data class PendingApply(val outcome: ApplyOutcome, val trashChosen: List<Shot>, val trashExtra: List<Shot>) {
    /** 휴지통 확인 창에 묶을 원본(삭제를 고른 것 + 편집·이동의 원본 + 옮기지 못한 원본). */
    val trashRequests: List<Shot> get() = (trashChosen + trashExtra).distinctBy { it.mediaId }
}

/**
 * 정리 적용 순서. 안드로이드 API와 떨어진 순수 코드다(확인 창은 부르는 쪽이 띄우고 결과만 넘긴다).
 *
 * 1. (부르는 쪽) 매매모아로 이동이면 옮길 원본에 쓰기 허가 창을 한 번 띄운다.
 * 2. [execute]: 폴더 장은 사본(편집본)을 앱 폴더에 만들고, 옮기는 원본은 같은지 확인한 뒤 지운다. 허가를 취소했으면 옮기지 않는다
 *    (미정리로 남는다). 올리기 장은 대기열에 넣는다(폴더 사본·편집본이 있으면 그것을, 편집본만 보낸다). 폴더 정보는 보내지 않는다.
 * 3. (부르는 쪽) 휴지통 요청 창을 한 번 띄운다.
 * 4. [finish]: 취소하면 삭제를 고른 장은 미정리로 남는다.
 */
class ClassifyApplier(
    private val files: PhoneFiles,
    private val renderer: EditRenderer,
    private val sink: UploadSink,
    private val clock: () -> Long,
) {
    fun execute(plan: ApplyPlan, move: Boolean, writeGranted: Boolean): PendingApply {
        val moving = plan.moveTargets(move).map { it.shot.mediaId }.toSet()
        val uploaded = ArrayList<Shot>()
        val filed = ArrayList<Pair<Shot, FiledItem>>()
        val notMoved = ArrayList<Shot>()
        val failed = ArrayList<Shot>()
        val trashExtra = ArrayList<Shot>()
        val uploads = ArrayList<ManualUpload>()
        var rootFailed = false
        if (plan.foldered.isNotEmpty()) {
            try {
                files.ensureRoot()
            } catch (_: Exception) {
                rootFailed = true
            }
        }
        var localSeq = 0
        for (item in plan.uploads + plan.filedOnly) {
            val shot = item.shot
            val choice = item.choice
            val edit = choice.keptEdit
            try {
                var cached: Rendered? = null
                fun content(): Rendered = cached ?: run {
                    val original = Rendered(files.read(shot), files.mimeType(shot))
                    (if (edit != null) renderer.render(original.bytes, original.mime, edit) else original).also { cached = it }
                }
                var source: String? = null
                var uploadId = shot.mediaId
                val folder = choice.folder
                if (folder != null && !rootFailed) {
                    if (shot.mediaId in moving && !writeGranted) {
                        notMoved += shot
                    } else {
                        val rendered = content()
                        val name = fileName(shot.displayName, rendered.mime)
                        val id = files.saveToFolder(folder, name, rendered.mime, rendered.bytes)
                        filed += shot to FiledItem(id, folder, name, rendered.mime, clock())
                        source = "files:$id"
                        uploadId = id
                        if (shot.mediaId in moving) {
                            if (!files.deleteOriginal(shot)) trashExtra += shot
                        } else if (move && edit != null) {
                            // 편집본을 폴더에 두고, 원본은 옮기지 않고 휴지통 요청으로 보낸다(계약).
                            trashExtra += shot
                        }
                    }
                } else if (folder != null) {
                    failed += shot
                }
                if (choice.action == Action.UPLOAD) {
                    if (source == null && edit != null) {
                        val rendered = content()
                        source = "local:" + files.saveLocal(fileName(shot.displayName, rendered.mime), rendered.bytes)
                        uploadId = -(clock() * 1000 + (localSeq++ % 1000)) - 1
                    }
                    uploads += ManualUpload(uploadId, shot.displayName, shot.relativePath, shot.dateAddedMillis, shot.dateTakenMillis,
                        choice.kind ?: UploadKind.OTHER, source)
                    uploaded += shot
                }
            } catch (_: IOException) {
                failed += shot
            } catch (_: SecurityException) {
                failed += shot
            } catch (_: IllegalStateException) {
                failed += shot
            }
        }
        sink.enqueue(uploads)
        val outcome = ApplyOutcome(uploaded = uploaded, filed = filed, later = plan.later.map { it.shot }, notMoved = notMoved,
            failed = failed.distinctBy { it.mediaId })
        return PendingApply(outcome, plan.trash.map { it.shot }, trashExtra)
    }

    fun finish(pending: PendingApply, trashConfirmed: Boolean): ApplyOutcome =
        if (trashConfirmed) pending.outcome.copy(trashed = pending.trashChosen)
        else pending.outcome.copy(trashCancelled = pending.trashChosen)

    companion object {
        /** 편집본의 형식에 맞춘 파일 이름(원래 이름의 확장자만 바꾼다). */
        fun fileName(displayName: String, mime: String): String {
            val base = displayName.substringBeforeLast('.', displayName).ifBlank { "screenshot" }
            val ext = when (mime.lowercase()) {
                "image/png" -> "png"
                "image/jpeg", "image/jpg" -> "jpg"
                "image/webp" -> "webp"
                else -> displayName.substringAfterLast('.', "png")
            }
            return "$base.$ext"
        }

        /** 편집본 형식: PNG는 PNG, JPEG는 JPEG(품질 95), 그 밖은 PNG. */
        fun outputMime(mime: String): String = when (mime.lowercase()) {
            "image/jpeg", "image/jpg" -> "image/jpeg"
            else -> "image/png"
        }

        const val JPEG_QUALITY = 95
    }
}
