package com.maemaemoa.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 캡처 분류하기(F20)의 순수 규칙: 셈·묶음·정렬·선택 바꾸기·결과 묶음·적용 계획·상태 반영·폴더 이름·자르기 계산. */
class ClassifyTest {
    private fun shot(id: Long, added: Long = id * 1000, path: String = "DCIM/Screenshots/", name: String = "Screenshot_20261128_0215${"%02d".format(id % 60)}.png", size: Long = 100 + id, mod: Long = id) =
        Shot(id, name, path, added, null, size, mod)

    // ── 셈 ────────────────────────────────────────────────────────────

    @Test
    fun unsortedExcludesOtherFoldersNonImagesUploadedAndClassified() {
        val all = listOf(
            shot(1), shot(2), shot(3, path = "Download/Screenshots/"), shot(4, name = "clip.mp4"), shot(5), shot(6), shot(7, path = "Pictures/Screenshots/"),
        )
        val state = ClassifyState(records = mapOf(5L to Record(105, 5, Classified.FILED), 6L to Record(999, 6, Classified.UPLOADED)))
        val left = ClassifyRules.unsorted(all, state) { it == 2L }
        // 1: 남음, 2: 이미 올림, 3: 폴더 밖, 4: 이미지 아님, 5: 같은 사진을 분류함, 6: 같은 id지만 크기가 달라 다른 사진, 7: Pictures/Screenshots
        assertEquals(listOf(1L, 6L, 7L), left.map { it.mediaId })
    }

    @Test
    fun batchIsFiftyInChosenOrderWithLaterAtTheEnd() {
        val all = (1L..120L).map { shot(it) }
        val state = ClassifyState(later = mapOf(120L to LaterMark(220, 120, 1), 119L to LaterMark(219, 119, 2)))
        val newest = ClassifyRules.ordered(all, state, newestFirst = true)
        assertEquals(listOf(118L, 117L), newest.take(2).map { it.mediaId })
        assertEquals(listOf(120L, 119L), newest.takeLast(2).map { it.mediaId })
        val oldest = ClassifyRules.startSession(all, state, newestFirst = false)!!
        assertEquals(50, oldest.size)
        assertEquals(1L, oldest.ids.first())
        assertEquals(50L, oldest.ids.last())
        assertNull(ClassifyRules.startSession(emptyList(), state, true))
        // 나중에 표시가 있어도 크기·시각이 다르면(다른 사진) 앞쪽으로 센다.
        val changed = ClassifyRules.ordered(listOf(shot(120, size = 1), shot(1)), state, true)
        assertEquals(listOf(120L, 1L), changed.map { it.mediaId })
    }

    // ── 선택 바꾸기 ─────────────────────────────────────────────────────

    @Test
    fun choosingTrashLaterOrKindAdvancesButFolderDoesNot() {
        var s = Session(listOf(1L, 2L, 3L), 0, emptyMap(), true)
        s = s.pickFolder("배당")
        assertEquals(0, s.index)
        assertEquals("배당", s.choice(1).folder)
        s = s.choose(Action.UPLOAD, UploadKind.HOLDINGS)
        assertEquals(1, s.index)
        assertEquals(Choice(Action.UPLOAD, UploadKind.HOLDINGS, "배당"), s.choice(1))
        s = s.choose(Action.TRASH)
        assertEquals(2, s.index)
        s = s.back().choose(Action.UPLOAD, UploadKind.TRADE)
        assertEquals("삭제를 올리기로 바꾸면 삭제는 없어진다", Action.UPLOAD, s.choice(2).action)
        s = s.goTo(1).choose(Action.TRASH)
        assertEquals("삭제와 올리기는 함께 고를 수 없다", null, s.choice(2).kind)
        assertNull("삭제하면 폴더도 뺀다", s.choice(2).folder)
        s = s.choose(Action.LATER)
        assertTrue(s.atResult)
        assertEquals(3, s.index)
        // 같은 폴더를 다시 누르면 뺀다. 나중에였던 장에 폴더를 고르면 나중에가 없어진다.
        s = s.goTo(2).pickFolder("A").pickFolder("A")
        assertNull(s.choice(3).folder)
        s = s.pickFolder("A")
        assertEquals(Action.NONE, s.choice(3).action)
        assertTrue(s.choice(3).decided)
    }

    @Test
    fun editIsKeptOnlyForKeptActionsAndIdentityIsDropped() {
        var s = Session(listOf(1L, 2L), 0, emptyMap(), true)
        val edit = Edit(90, CropRect(0.1, 0.1, 0.9, 0.9))
        s = s.setEdit(1, edit).setEdit(2, Edit())
        assertNull("편집 없음(처음으로)은 기억하지 않는다", s.choice(2).edit)
        assertEquals(edit, s.choice(1).keptEdit)
        s = s.choose(Action.TRASH)
        assertNull("삭제를 고른 장의 편집은 버린다", s.choice(1).keptEdit)
        s = s.back().choose(Action.LATER)
        assertNull("나중에를 고른 장의 편집은 버린다", s.choice(1).keptEdit)
        s = s.back().choose(Action.UPLOAD, UploadKind.OTHER)
        assertEquals(edit, s.choice(1).keptEdit)
    }

    @Test
    fun summaryGroupsAndEmptyState() {
        val session = Session(listOf(1L, 2L, 3L, 4L, 5L), 5, mapOf(
            1L to Choice(Action.UPLOAD, UploadKind.TRADE),
            2L to Choice(Action.UPLOAD, UploadKind.TRADE, "배당", Edit(90)),
            3L to Choice(Action.TRASH),
            4L to Choice(Action.LATER),
        ), true)
        val summary = ClassifyRules.summary(session)
        assertEquals(listOf(1L, 2L), summary.uploads[UploadKind.TRADE])
        assertEquals(listOf(2L), summary.folders["배당"])
        assertEquals(listOf(3L), summary.trash)
        assertEquals(listOf(4L), summary.later)
        assertEquals(setOf(2L), summary.edited)
        assertEquals(4, summary.decided)
        assertFalse(ClassifyRules.summary(Session(listOf(1L), 1, emptyMap(), true)).hasWork)
    }

    @Test
    fun keepOnlyDropsVanishedPhotos() {
        val s = Session(listOf(1L, 2L, 3L), 2, mapOf(1L to Choice(Action.LATER), 2L to Choice(Action.TRASH)), true)
        val kept = s.keepOnly(setOf(1L, 3L))!!
        assertEquals(listOf(1L, 3L), kept.ids)
        assertEquals(1, kept.index)
        assertEquals(setOf(1L), kept.choices.keys)
        assertNull(s.keepOnly(emptySet()))
    }

    // ── 적용 계획과 상태 ─────────────────────────────────────────────────

    @Test
    fun planHonoursAndroidLimits() {
        val session = Session(listOf(1L, 2L, 3L, 4L), 4, mapOf(
            1L to Choice(Action.UPLOAD, UploadKind.PROFIT, "A"),
            2L to Choice(Action.NONE, null, "A"),
            3L to Choice(Action.TRASH),
            4L to Choice(Action.LATER),
        ), true)
        val shots = (1L..4L).associateWith { shot(it) }
        val full = ClassifyRules.plan(session, shots, canTrash = true, canFolder = true)
        assertEquals(listOf(1L), full.uploads.map { it.shot.mediaId })
        assertEquals(listOf(2L), full.filedOnly.map { it.shot.mediaId })
        assertEquals(listOf(3L), full.trash.map { it.shot.mediaId })
        assertEquals(listOf(1L, 2L), full.moveTargets(move = true).map { it.shot.mediaId })
        assertTrue(full.moveTargets(move = false).isEmpty())
        val old = ClassifyRules.plan(session, shots, canTrash = false, canFolder = false)
        assertTrue("휴지통은 Android 11 이상", old.trash.isEmpty())
        assertTrue("폴더는 Android 10 이상", old.filedOnly.isEmpty() && old.uploads.single().choice.folder == null)
        val gone = ClassifyRules.plan(session, shots - 1L, canTrash = true, canFolder = true)
        assertTrue("그사이 지운 사진은 뺀다", gone.uploads.isEmpty())
    }

    @Test
    fun commitRecordsClassifiedAndKeepsCancelledTrashUnsorted() {
        val state = ClassifyState(folders = listOf("A"), later = mapOf(1L to LaterMark(101, 1, 3)), laterSeq = 3,
            session = Session(listOf(1L), 0, emptyMap(), true))
        val filedItem = FiledItem(900, "A", "x.png", "image/png", 5)
        val next = ClassifyRules.commit(state, ApplyOutcome(
            uploaded = listOf(shot(1)), filed = listOf(shot(2) to filedItem), trashCancelled = listOf(shot(3)), later = listOf(shot(4)),
        ))
        assertNull(next.session)
        assertEquals(Classified.UPLOADED, next.records[1]?.outcome)
        assertEquals(Classified.FILED, next.records[2]?.outcome)
        assertNull("휴지통을 취소한 사진은 미정리", next.records[3])
        assertNull("분류하면 나중에 표시가 없어진다", next.later[1])
        assertEquals(4L, next.later[4]?.seq)
        assertEquals(listOf(filedItem), next.filed)
        val left = ClassifyRules.unsorted((1L..4L).map { shot(it) }, next) { false }
        assertEquals(listOf(3L, 4L), left.map { it.mediaId })
    }

    @Test
    fun stateRoundTrips() {
        val state = ClassifyState(
            records = mapOf(1L to Record(10, 20, Classified.FILED)),
            later = mapOf(2L to LaterMark(11, 21, 7)),
            folders = listOf("배당", "손절"),
            filed = listOf(FiledItem(300, "배당", "a.png", "image/png", 99)),
            session = Session(listOf(5L, 6L), 1, mapOf(5L to Choice(Action.UPLOAD, UploadKind.HOLDINGS, "배당", Edit(270, CropRect(0.1, 0.2, 0.8, 0.9)))), false),
            moveOriginals = false,
            laterSeq = 7,
        )
        assertEquals(state, ClassifyState.deserialize(state.serialize()))
        assertEquals(ClassifyState(), ClassifyState.deserialize("{깨진"))
        assertTrue("기본 정리 방식은 매매모아로 이동", ClassifyState().moveOriginals)
    }

    @Test
    fun folderNamesAreFiltered() {
        assertEquals("배당 모음", FolderName.clean("  배당 모음  "))
        assertEquals("ab", FolderName.clean("a/b"))
        assertEquals("ab", FolderName.clean("a\\:*?\"<>|b"))
        assertEquals("ab", FolderName.clean("a..b"))
        assertEquals("abc", FolderName.clean("a\u0001b\nc"))
        assertNull(FolderName.clean("   "))
        assertNull(FolderName.clean(".."))
        assertNull("점으로 시작하면 숨김 폴더", FolderName.clean(".hidden"))
        assertNotNull(FolderName.clean("가".repeat(40)))
        assertNull(FolderName.clean("가".repeat(41)))
    }

    // ── 자르기 계산 ─────────────────────────────────────────────────────

    @Test
    fun rotateTurnsTheCropWithThePhoto() {
        val turned = CropMath.rotate90(Edit(0, CropRect(0.1, 0.2, 0.5, 0.6)))
        assertEquals(90, turned.rotation)
        assertRect(CropRect(0.4, 0.1, 0.8, 0.5), turned.crop)
        assertEquals("네 번 돌리면 처음", Edit(0, CropRect(0.1, 0.2, 0.5, 0.6)).crop.left,
            (1..4).fold(Edit(0, CropRect(0.1, 0.2, 0.5, 0.6))) { e, _ -> CropMath.rotate90(e) }.crop.left, 1e-9)
        assertEquals(1080 to 2400, CropMath.rotatedSize(2400, 1080, 90))
    }

    @Test
    fun ratioFitsInsideThePhoto() {
        val square = CropMath.withRatio(CropRect.FULL, 1000, 2000, 1.0)
        assertEquals(1000.0, square.width * 1000, 1e-6)
        assertEquals(1000.0, square.height * 2000, 1e-6)
        assertEquals("가운데", 0.25, square.top, 1e-9)
        val wide = CropMath.withRatio(CropRect.FULL, 1000, 2000, 16.0 / 9.0)
        assertEquals(16.0 / 9.0, (wide.width * 1000) / (wide.height * 2000), 1e-6)
        assertEquals(1000.0 / 2000.0, CropMath.ratioOf(Aspect.ORIGINAL, 1000, 2000)!!, 1e-9)
        assertNull(CropMath.ratioOf(Aspect.FREE, 1000, 2000))
    }

    @Test
    fun dragStaysInBoundsKeepsMinimumAndRatio() {
        // 자유: 밖으로 못 나가고 최소 크기를 지킨다.
        val out = CropMath.drag(CropRect.FULL, Handle.TOP_LEFT, -500.0, -500.0, 1000, 2000, null)
        assertRect(CropRect.FULL, out)
        val tiny = CropMath.drag(CropRect.FULL, Handle.RIGHT, -5000.0, 0.0, 1000, 2000, null)
        assertEquals(CropMath.MIN_PX, tiny.width * 1000, 1e-6)
        // 틀 이동은 크기를 바꾸지 않고 안쪽에서 멈춘다.
        val box = CropRect(0.2, 0.2, 0.6, 0.4)
        val moved = CropMath.drag(box, Handle.MOVE, 10_000.0, 10_000.0, 1000, 2000, null)
        assertEquals(box.width, moved.width, 1e-9)
        assertEquals(1.0, moved.right, 1e-9)
        assertEquals(1.0, moved.bottom, 1e-9)
        // 비율 고정: 모서리·변 어느 쪽을 끌어도 비율이 그대로다.
        val start = CropMath.withRatio(CropRect.FULL, 1000, 2000, 4.0 / 3.0)
        for (handle in listOf(Handle.TOP_LEFT, Handle.BOTTOM_RIGHT, Handle.LEFT, Handle.TOP)) {
            val next = CropMath.drag(start, handle, 120.0, 80.0, 1000, 2000, 4.0 / 3.0)
            assertEquals("$handle", 4.0 / 3.0, (next.width * 1000) / (next.height * 2000), 1e-6)
            assertTrue("$handle 안쪽", next.left >= 0 && next.top >= 0 && next.right <= 1 && next.bottom <= 1)
        }
    }

    @Test
    fun outputSizeFollowsRotationAndCrop() {
        assertEquals(540 to 1200, CropMath.outputSize(1080, 2400, Edit(0, CropRect(0.0, 0.0, 0.5, 0.5))))
        assertEquals(1200 to 540, CropMath.outputSize(1080, 2400, Edit(90, CropRect(0.0, 0.0, 0.5, 0.5))))
        assertEquals(1080 to 2400, CropMath.outputSize(1080, 2400, Edit()))
        assertTrue(Edit(360).isIdentity)
    }

    private fun assertRect(expected: CropRect, actual: CropRect) {
        assertEquals(expected.left, actual.left, 1e-9)
        assertEquals(expected.top, actual.top, 1e-9)
        assertEquals(expected.right, actual.right, 1e-9)
        assertEquals(expected.bottom, actual.bottom, 1e-9)
    }
}
