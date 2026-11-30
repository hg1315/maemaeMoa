package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.FileNotFoundException

/**
 * 정리 적용 순서(F20, 가짜 폰 파일·가짜 편집·가짜 대기열): 고른 것만 올리고 폴더 정보는 보내지 않는다, 원본 유지·이동(쓰기 허가 취소 포함)·
 * 대체 경로, 편집본만 올리기, 폴더+이동+편집은 원본 휴지통, 휴지통 취소는 미정리로 남김.
 */
class ClassifyApplierTest {
    private class FakeFiles : PhoneFiles {
        val originals = HashMap<Long, ByteArray>()
        val folders = LinkedHashMap<Long, Triple<String, String, ByteArray>>()
        val locals = LinkedHashMap<String, ByteArray>()
        val deleted = ArrayList<Long>()
        var canDelete = true
        var rootMade = 0
        private var nextId = 1000L

        override fun read(shot: Shot): ByteArray = originals[shot.mediaId] ?: throw FileNotFoundException()
        override fun mimeType(shot: Shot): String = if (shot.displayName.endsWith(".jpg")) "image/jpeg" else "image/png"
        override fun ensureRoot() {
            rootMade++
        }

        override fun saveToFolder(folder: String, name: String, mime: String, bytes: ByteArray): Long {
            val id = nextId++
            folders[id] = Triple(folder, name, bytes)
            return id
        }

        override fun deleteOriginal(shot: Shot): Boolean {
            if (!canDelete) return false
            deleted += shot.mediaId
            originals.remove(shot.mediaId)
            return true
        }

        override fun saveLocal(name: String, bytes: ByteArray): String {
            val key = "local-${locals.size}-$name"
            locals[key] = bytes
            return key
        }
    }

    /** 편집본: 원본 바이트 앞에 "E"를 붙인다(형식은 계약대로). */
    private class FakeRenderer : EditRenderer {
        val calls = ArrayList<Edit>()
        override fun render(bytes: ByteArray, mime: String, edit: Edit): Rendered {
            calls += edit
            return Rendered(byteArrayOf('E'.code.toByte()) + bytes, ClassifyApplier.outputMime(mime))
        }
    }

    private class FakeSink : UploadSink {
        val uploads = ArrayList<ManualUpload>()
        override fun enqueue(uploads: List<ManualUpload>) {
            this.uploads += uploads
        }
    }

    private val files = FakeFiles()
    private val renderer = FakeRenderer()
    private val sink = FakeSink()
    private val applier = ClassifyApplier(files, renderer, sink) { 1_000L }

    private fun shot(id: Long, name: String = "Screenshot_20261128_0215${"%02d".format(id)}_M-STOCK.png"): Shot =
        Shot(id, name, "DCIM/Screenshots/", id * 1000, null, 10, id).also { files.originals[id] = byteArrayOf(id.toByte(), 1, 2) }

    private fun plan(vararg items: Pair<Shot, Choice>): ApplyPlan {
        val list = items.map { PlanItem(it.first, it.second) }
        return ApplyPlan(
            uploads = list.filter { it.choice.action == Action.UPLOAD },
            filedOnly = list.filter { it.choice.action == Action.NONE && it.choice.folder != null },
            trash = list.filter { it.choice.action == Action.TRASH },
            later = list.filter { it.choice.action == Action.LATER },
        )
    }

    @Test
    fun onlyChosenUploadsAreQueuedWithKindAndNoFolderInfo() {
        val a = shot(1)
        val b = shot(2)
        val c = shot(3)
        val pending = applier.execute(plan(
            a to Choice(Action.UPLOAD, UploadKind.TRADE),
            b to Choice(Action.LATER),
            c to Choice(Action.NONE, null, "배당"),
        ), move = false, writeGranted = true)
        assertEquals(listOf(1L), sink.uploads.map { it.mediaId })
        val upload = sink.uploads.single()
        assertEquals(UploadKind.TRADE, upload.kind)
        assertEquals(null, upload.source)
        assertEquals("원래 스크린샷 폴더 경로만(폴더 이름 없음)", "DCIM/Screenshots/", upload.relativePath)
        assertTrue(sink.uploads.none { "배당" in it.relativePath || "배당" in it.displayName })
        assertEquals(listOf(b), pending.outcome.later)
        assertEquals("원본 유지: 사본만 만들고 원본은 그대로", emptyList<Long>(), files.deleted)
        assertEquals("배당", files.folders.values.single().first)
        assertEquals(1, files.rootMade)
    }

    @Test
    fun moveCopiesThenDeletesOriginalAndUploadsTheCopy() {
        val a = shot(1)
        val pending = applier.execute(plan(a to Choice(Action.UPLOAD, UploadKind.HOLDINGS, "A")), move = true, writeGranted = true)
        val copyId = files.folders.keys.single()
        assertEquals(listOf(1L), files.deleted)
        assertEquals("files:$copyId", sink.uploads.single().source)
        assertEquals(copyId, sink.uploads.single().mediaId)
        assertEquals(listOf(a), pending.outcome.filed.map { it.first })
        assertTrue(pending.trashRequests.isEmpty())
    }

    @Test
    fun cancelledWritePermissionLeavesFolderPhotosUnsorted() {
        val a = shot(1)
        val b = shot(2)
        val pending = applier.execute(plan(a to Choice(Action.NONE, null, "A"), b to Choice(Action.UPLOAD, UploadKind.OTHER, "A")),
            move = true, writeGranted = false)
        assertTrue("옮기지 않는다(사본도 만들지 않는다)", files.folders.isEmpty())
        assertTrue(files.deleted.isEmpty())
        assertEquals(setOf(a, b), pending.outcome.notMoved.toSet())
        assertEquals("올리기는 그대로 원본을 보낸다", listOf(2L), sink.uploads.map { it.mediaId })
        val state = ClassifyRules.commit(ClassifyState(), applier.finish(pending, trashConfirmed = false))
        assertEquals(listOf(1L), ClassifyRules.unsorted(listOf(a, b), state) { false }.map { it.mediaId })
    }

    @Test
    fun whenOriginalCannotBeDeletedItGoesToTheTrashRequest() {
        files.canDelete = false
        val a = shot(1)
        val pending = applier.execute(plan(a to Choice(Action.NONE, null, "A")), move = true, writeGranted = true)
        assertEquals(1, files.folders.size)
        assertEquals(listOf(a), pending.trashRequests)
        // 휴지통도 취소하면 사본만 남는다(분류한 것으로 본다).
        val outcome = applier.finish(pending, trashConfirmed = false)
        assertEquals(listOf(a), outcome.filed.map { it.first })
    }

    @Test
    fun editedUploadSendsOnlyTheEditedCopy() {
        val a = shot(1)
        val edit = Edit(90, CropRect(0.0, 0.0, 0.5, 0.5))
        applier.execute(plan(a to Choice(Action.UPLOAD, UploadKind.PROFIT, null, edit)), move = true, writeGranted = true)
        assertEquals(listOf(edit), renderer.calls)
        val upload = sink.uploads.single()
        assertTrue("앱 전용 사본(편집본)", upload.source!!.startsWith("local:"))
        assertTrue("대기열 id는 갤러리 id와 겹치지 않게 음수", upload.mediaId < 0)
        val bytes = files.locals.values.single()
        assertEquals('E'.code.toByte(), bytes[0])
        assertTrue("원본은 지우지 않는다", files.deleted.isEmpty())
    }

    @Test
    fun editedFolderWithMoveKeepsEditedCopyAndTrashesOriginal() {
        val a = shot(1, "Screenshot_20261128_021501_M-STOCK.jpg")
        val edit = Edit(0, CropRect(0.1, 0.1, 0.9, 0.9))
        val pending = applier.execute(plan(a to Choice(Action.NONE, null, "A", edit)), move = true, writeGranted = true)
        val saved = files.folders.values.single()
        assertEquals("형식 유지(JPEG는 JPEG)", "Screenshot_20261128_021501_M-STOCK.jpg", saved.second)
        assertEquals('E'.code.toByte(), saved.third[0])
        assertTrue("원본은 옮기지 않는다", files.deleted.isEmpty())
        assertEquals("원본은 휴지통 요청으로", listOf(a), pending.trashRequests)
        // 원본 유지면 휴지통 요청이 없다.
        val keep = ClassifyApplier(FakeFiles().also { it.originals[1] = byteArrayOf(1) }, renderer, FakeSink()) { 1L }
            .execute(plan(a to Choice(Action.NONE, null, "A", edit)), move = false, writeGranted = true)
        assertTrue(keep.trashRequests.isEmpty())
    }

    @Test
    fun trashCancelLeavesChosenPhotosUnsorted() {
        val a = shot(1)
        val b = shot(2)
        val pending = applier.execute(plan(a to Choice(Action.TRASH), b to Choice(Action.TRASH)), move = true, writeGranted = true)
        assertEquals(listOf(a, b), pending.trashRequests)
        val cancelled = applier.finish(pending, trashConfirmed = false)
        assertEquals(listOf(a, b), cancelled.trashCancelled)
        assertTrue(cancelled.trashed.isEmpty())
        val state = ClassifyRules.commit(ClassifyState(), cancelled)
        assertEquals(2, ClassifyRules.unsorted(listOf(a, b), state) { false }.size)
        val confirmed = applier.finish(pending, trashConfirmed = true)
        assertEquals(listOf(a, b), confirmed.trashed)
        assertTrue("삭제·휴지통은 아무것도 올리지 않는다", sink.uploads.isEmpty())
    }

    @Test
    fun unreadablePhotoFailsWithoutStoppingOthers() {
        val a = shot(1)
        val b = shot(2)
        files.originals.remove(1L)
        val pending = applier.execute(plan(a to Choice(Action.NONE, null, "A"), b to Choice(Action.NONE, null, "A")), move = false, writeGranted = true)
        assertEquals(listOf(a), pending.outcome.failed)
        assertEquals(listOf(b), pending.outcome.filed.map { it.first })
    }

    @Test
    fun fileNamesFollowOutputFormat() {
        assertEquals("a.png", ClassifyApplier.fileName("a.png", "image/png"))
        assertEquals("a.jpg", ClassifyApplier.fileName("a.jpeg", "image/jpeg"))
        assertEquals("a.png", ClassifyApplier.fileName("a.webp", ClassifyApplier.outputMime("image/webp")))
        assertEquals("image/jpeg", ClassifyApplier.outputMime("image/jpeg"))
        assertEquals("image/png", ClassifyApplier.outputMime("image/png"))
    }
}
