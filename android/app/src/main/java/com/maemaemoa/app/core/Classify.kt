package com.maemaemoa.app.core

/** 매매모아에 올릴 때의 유형(서버 kind). */
enum class UploadKind(val server: String, val label: String) {
    TRADE("trade", "거래"), HOLDINGS("holdings", "보유 현황"), PROFIT("profit", "손익"), OTHER("other", "기타");

    companion object {
        fun of(server: String?): UploadKind? = entries.firstOrNull { it.server == server }
    }
}

/** 한 장에 고른 동작. 삭제·나중에·올리기는 하나만 고른다(삭제와 올리기를 함께 고를 수 없다). */
enum class Action { NONE, LATER, TRASH, UPLOAD }

/** 스크린샷 폴더의 사진 한 장. 크기·수정 시각(초)으로 같은 사진인지 본다(MediaStore id는 다시 쓰일 수 있다). */
data class Shot(
    val mediaId: Long,
    val displayName: String,
    val relativePath: String,
    val dateAddedMillis: Long,
    val dateTakenMillis: Long?,
    val size: Long,
    val modifiedSeconds: Long,
) {
    fun candidate(): ScreenshotCandidate = ScreenshotCandidate(mediaId, displayName, relativePath, dateAddedMillis, dateTakenMillis)
}

/** 한 장의 선택. 폴더는 한 장에 하나. 편집은 값만(적용 때 편집본을 만든다). */
data class Choice(
    val action: Action = Action.NONE,
    val kind: UploadKind? = null,
    val folder: String? = null,
    val edit: Edit? = null,
) {
    /** 분류한 것으로 세는가(결과 화면의 "N장 분류 완료"). */
    val decided: Boolean get() = action != Action.NONE || folder != null

    /** 적용 때 쓰는 편집(삭제·나중에면 버린다). */
    val keptEdit: Edit? get() = edit?.takeIf { !it.isIdentity && action != Action.TRASH && action != Action.LATER }
}

/** 진행 중인 묶음. index == ids.size면 결과 화면이다. 중단해도 이 기기에 남아 이어서 할 수 있다. */
data class Session(val ids: List<Long>, val index: Int, val choices: Map<Long, Choice>, val newestFirst: Boolean) {
    val size: Int get() = ids.size
    val atResult: Boolean get() = index >= ids.size
    fun current(): Long? = ids.getOrNull(index)
    fun choice(id: Long): Choice = choices[id] ?: Choice()

    fun goTo(position: Int): Session = copy(index = position.coerceIn(0, ids.size))
    fun back(): Session = goTo(index - 1)

    /** 삭제·나중에·올리기 유형을 고르면 다음 장으로 넘어간다. NONE은 고른 동작을 없앤다(넘어가지 않는다). */
    fun choose(action: Action, kind: UploadKind? = null): Session {
        val id = current() ?: return this
        val old = choice(id)
        val updated = when (action) {
            Action.UPLOAD -> old.copy(action = Action.UPLOAD, kind = kind ?: UploadKind.OTHER)
            Action.TRASH -> old.copy(action = Action.TRASH, kind = null, folder = null)
            Action.LATER -> old.copy(action = Action.LATER, kind = null, folder = null)
            Action.NONE -> old.copy(action = Action.NONE, kind = null)
        }
        val next = if (action == Action.NONE) index else (index + 1).coerceAtMost(ids.size)
        return copy(choices = choices + (id to updated), index = next)
    }

    /** 폴더 칩(넘어가지 않는다). 같은 폴더를 다시 누르면 뺀다. 삭제·나중에였으면 폴더를 고르는 순간 그 동작을 없앤다. */
    fun pickFolder(folder: String): Session {
        val id = current() ?: return this
        val old = choice(id)
        val updated = if (old.folder == folder) {
            old.copy(folder = null)
        } else {
            old.copy(folder = folder, action = if (old.action == Action.TRASH || old.action == Action.LATER) Action.NONE else old.action,
                kind = if (old.action == Action.UPLOAD) old.kind else null)
        }
        return copy(choices = choices + (id to updated))
    }

    fun setEdit(id: Long, edit: Edit?): Session = copy(choices = choices + (id to choice(id).copy(edit = edit?.takeIf { !it.isIdentity })))

    fun renameFolder(from: String, to: String): Session =
        copy(choices = choices.mapValues { (_, c) -> if (c.folder == from) c.copy(folder = to) else c })

    fun removeFolder(name: String): Session =
        copy(choices = choices.mapValues { (_, c) -> if (c.folder == name) c.copy(folder = null) else c })

    /** 사라진 사진(밖에서 지움)은 뺀다. 남은 것이 없으면 null. */
    fun keepOnly(present: Set<Long>): Session? {
        if (ids.all { it in present }) return this
        val currentId = current()
        val kept = ids.filter { it in present }
        if (kept.isEmpty()) return null
        val position = if (currentId != null && currentId in present) kept.indexOf(currentId) else kept.count { ids.indexOf(it) < index }
        return Session(kept, position.coerceIn(0, kept.size), choices.filterKeys { it in present }, newestFirst)
    }
}

/** 결과 화면의 묶음별 장수. */
data class Summary(
    val uploads: Map<UploadKind, List<Long>>,
    val folders: Map<String, List<Long>>,
    val trash: List<Long>,
    val later: List<Long>,
    val edited: Set<Long>,
    val decided: Int,
) {
    val hasWork: Boolean get() = decided > 0
}

/** 분류 결과(올림·폴더). 재시도 판정의 Outcome과 다르다. */
enum class Classified { UPLOADED, FILED }

data class Record(val size: Long, val modifiedSeconds: Long, val outcome: Classified)
data class LaterMark(val size: Long, val modifiedSeconds: Long, val seq: Long)

/** 보관함의 한 장(앱이 Documents/maemaemoa/<폴더>/에 만든 파일). id는 그 파일의 MediaStore id. */
data class FiledItem(val id: Long, val folder: String, val name: String, val mime: String, val savedAtMillis: Long)

/** 분류 상태 전체. 이 기기 안에만 둔다(서버에 보내지 않는다). */
data class ClassifyState(
    val records: Map<Long, Record> = emptyMap(),
    val later: Map<Long, LaterMark> = emptyMap(),
    val folders: List<String> = emptyList(),
    val filed: List<FiledItem> = emptyList(),
    val session: Session? = null,
    /** 정리 방식: true = 매매모아로 이동(기본), false = 원본 유지. */
    val moveOriginals: Boolean = true,
    val laterSeq: Long = 0,
) {
    fun counts(): Map<String, Int> = folders.associateWith { name -> filed.count { it.folder == name } }

    fun serialize(): String = MiniJson.write(
        mapOf(
            "v" to 1,
            "records" to records.map { (id, r) -> mapOf("id" to id, "size" to r.size, "mod" to r.modifiedSeconds, "out" to r.outcome.name) },
            "later" to later.map { (id, m) -> mapOf("id" to id, "size" to m.size, "mod" to m.modifiedSeconds, "seq" to m.seq) },
            "folders" to folders,
            "filed" to filed.map { mapOf("id" to it.id, "folder" to it.folder, "name" to it.name, "mime" to it.mime, "at" to it.savedAtMillis) },
            "session" to session?.let { s ->
                mapOf(
                    "ids" to s.ids, "index" to s.index, "newest" to s.newestFirst,
                    "choices" to s.choices.map { (id, c) ->
                        mapOf(
                            "id" to id, "action" to c.action.name, "kind" to c.kind?.server, "folder" to c.folder,
                            "edit" to c.edit?.let { e -> mapOf("rot" to e.normalizedRotation(), "l" to e.crop.left, "t" to e.crop.top, "r" to e.crop.right, "b" to e.crop.bottom) },
                        )
                    },
                )
            },
            "move" to moveOriginals,
            "later_seq" to laterSeq,
        ),
    )

    companion object {
        fun deserialize(text: String?): ClassifyState {
            if (text.isNullOrBlank()) return ClassifyState()
            return try {
                val root = MiniJson.parseObject(text)
                val records = root.list("records").mapNotNull { raw ->
                    val o = raw.asObject() ?: return@mapNotNull null
                    val id = o.long("id") ?: return@mapNotNull null
                    val outcome = runCatching { Classified.valueOf(o.string("out") ?: "") }.getOrNull() ?: return@mapNotNull null
                    id to Record(o.long("size") ?: -1, o.long("mod") ?: -1, outcome)
                }.toMap()
                val later = root.list("later").mapNotNull { raw ->
                    val o = raw.asObject() ?: return@mapNotNull null
                    val id = o.long("id") ?: return@mapNotNull null
                    id to LaterMark(o.long("size") ?: -1, o.long("mod") ?: -1, o.long("seq") ?: 0)
                }.toMap()
                val folders = root.list("folders").filterIsInstance<String>().mapNotNull(FolderName::clean).distinct()
                val filed = root.list("filed").mapNotNull { raw ->
                    val o = raw.asObject() ?: return@mapNotNull null
                    FiledItem(o.long("id") ?: return@mapNotNull null, o.string("folder") ?: return@mapNotNull null,
                        o.string("name") ?: "", o.string("mime") ?: "image/png", o.long("at") ?: 0)
                }
                val session = root.obj("session")?.let { s ->
                    val ids = s.list("ids").mapNotNull { (it as? Number)?.toLong() }
                    val choices = s.list("choices").mapNotNull { raw ->
                        val o = raw.asObject() ?: return@mapNotNull null
                        val id = o.long("id") ?: return@mapNotNull null
                        val edit = o.obj("edit")?.let { e ->
                            fun d(key: String, fallback: Double) = (e[key] as? Number)?.toDouble() ?: fallback
                            Edit((e.long("rot") ?: 0).toInt(), CropRect(d("l", 0.0), d("t", 0.0), d("r", 1.0), d("b", 1.0)))
                        }
                        id to Choice(
                            runCatching { Action.valueOf(o.string("action") ?: "") }.getOrDefault(Action.NONE),
                            UploadKind.of(o.string("kind")), o.string("folder"), edit,
                        )
                    }.toMap()
                    if (ids.isEmpty()) null else Session(ids, (s.long("index") ?: 0).toInt().coerceIn(0, ids.size), choices, s["newest"] != false)
                }
                ClassifyState(records, later, folders, filed, session, root["move"] != false, root.long("later_seq") ?: 0)
            } catch (_: MiniJson.ParseError) {
                ClassifyState()
            }
        }
    }
}

/** 폴더 이름 규칙: 파일 이름에 못 쓰는 글자·제어 문자·`..`를 지우고 앞뒤 공백을 자른 뒤 1~40자. 점으로 시작하면 숨김 폴더라 받지 않는다. */
object FolderName {
    const val MAX = 40
    private val FORBIDDEN = Regex("""[\\/:*?"<>|\u0000-\u001F\u007F]""")

    fun clean(raw: String): String? {
        var name = FORBIDDEN.replace(raw, "")
        while (".." in name) name = name.replace("..", "")
        name = name.trim()
        if (name.isEmpty() || name.length > MAX || name.startsWith(".")) return null
        return name
    }
}

/** 적용할 한 장. */
data class PlanItem(val shot: Shot, val choice: Choice)

/** 정리 적용 계획(결과 화면에서 확정한 선택). */
data class ApplyPlan(val uploads: List<PlanItem>, val filedOnly: List<PlanItem>, val trash: List<PlanItem>, val later: List<PlanItem>) {
    /** 폴더로 보내는 장(올리기 겸 폴더 포함). */
    val foldered: List<PlanItem> get() = (uploads + filedOnly).filter { it.choice.folder != null }

    /** 매매모아로 이동에서 원본을 옮길 장(편집하지 않은 폴더 장). 쓰기 허가 창 대상. */
    fun moveTargets(move: Boolean): List<PlanItem> = if (!move) emptyList() else foldered.filter { it.choice.keptEdit == null }
}

/** 적용 뒤 실제로 된 것(상태 반영과 요약에 쓴다). */
data class ApplyOutcome(
    val uploaded: List<Shot> = emptyList(),
    val filed: List<Pair<Shot, FiledItem>> = emptyList(),
    val trashed: List<Shot> = emptyList(),
    val trashCancelled: List<Shot> = emptyList(),
    val later: List<Shot> = emptyList(),
    /** 쓰기 허가를 취소해 옮기지 않은(미정리로 남는) 장. */
    val notMoved: List<Shot> = emptyList(),
    /** 실패한 장(파일을 읽거나 쓰지 못함). 미정리로 남는다. */
    val failed: List<Shot> = emptyList(),
)

object ClassifyRules {
    const val BATCH = 50

    fun eligible(shot: Shot): Boolean = UploadPolicy.isScreenshotFolder(shot.relativePath) && ScreenshotName.isImage(shot.displayName)

    private fun Record.matches(shot: Shot) = size == shot.size && modifiedSeconds == shot.modifiedSeconds
    private fun LaterMark.matches(shot: Shot) = size == shot.size && modifiedSeconds == shot.modifiedSeconds

    /** 미정리: 스크린샷 폴더의 이미지 가운데 이미 분류한 것(같은 크기·수정 시각)과 이미 올린 것을 뺀다. */
    fun unsorted(all: List<Shot>, state: ClassifyState, uploaded: (Long) -> Boolean): List<Shot> =
        all.filter { shot -> eligible(shot) && !uploaded(shot.mediaId) && state.records[shot.mediaId]?.matches(shot) != true }

    /** 정렬(최신순·오래된순)대로 놓고 '나중에' 표시한 사진은 같은 정렬로 뒤쪽에 둔다. */
    fun ordered(unsorted: List<Shot>, state: ClassifyState, newestFirst: Boolean): List<Shot> {
        val ascending = compareBy<Shot>({ it.dateAddedMillis }, { it.mediaId })
        val order = if (newestFirst) ascending.reversed() else ascending
        val (later, fresh) = unsorted.partition { state.later[it.mediaId]?.matches(it) == true }
        return fresh.sortedWith(order) + later.sortedWith(order)
    }

    fun startSession(unsorted: List<Shot>, state: ClassifyState, newestFirst: Boolean): Session? {
        val batch = ordered(unsorted, state, newestFirst).take(BATCH)
        return if (batch.isEmpty()) null else Session(batch.map { it.mediaId }, 0, emptyMap(), newestFirst)
    }

    fun summary(session: Session): Summary {
        val uploads = LinkedHashMap<UploadKind, MutableList<Long>>()
        val folders = LinkedHashMap<String, MutableList<Long>>()
        val trash = ArrayList<Long>()
        val later = ArrayList<Long>()
        val edited = HashSet<Long>()
        var decided = 0
        for (id in session.ids) {
            val c = session.choice(id)
            if (c.decided) decided++
            when (c.action) {
                Action.UPLOAD -> uploads.getOrPut(c.kind ?: UploadKind.OTHER) { ArrayList() }.add(id)
                Action.TRASH -> trash += id
                Action.LATER -> later += id
                Action.NONE -> Unit
            }
            c.folder?.let { folders.getOrPut(it) { ArrayList() }.add(id) }
            if (c.keptEdit != null) edited += id
        }
        return Summary(uploads, folders, trash, later, edited, decided)
    }

    /**
     * 적용 계획. shots에 없는 장(그사이 지워짐)은 뺀다.
     * @param canTrash Android 11 이상(휴지통 요청)
     * @param canFolder Android 10 이상(앱 폴더에 쓰기)
     */
    fun plan(session: Session, shots: Map<Long, Shot>, canTrash: Boolean, canFolder: Boolean): ApplyPlan {
        val uploads = ArrayList<PlanItem>()
        val filed = ArrayList<PlanItem>()
        val trash = ArrayList<PlanItem>()
        val later = ArrayList<PlanItem>()
        for (id in session.ids) {
            val shot = shots[id] ?: continue
            var c = session.choice(id)
            if (!canFolder && c.folder != null) c = c.copy(folder = null)
            when (c.action) {
                Action.UPLOAD -> uploads += PlanItem(shot, c)
                Action.TRASH -> if (canTrash) trash += PlanItem(shot, c)
                Action.LATER -> later += PlanItem(shot, c)
                Action.NONE -> if (c.folder != null) filed += PlanItem(shot, c)
            }
        }
        return ApplyPlan(uploads, filed, trash, later)
    }

    /** 적용 결과를 상태에 반영하고 진행 중 묶음을 비운다. */
    fun commit(state: ClassifyState, outcome: ApplyOutcome): ClassifyState {
        val records = state.records.toMutableMap()
        val later = state.later.toMutableMap()
        var seq = state.laterSeq
        fun classified(shot: Shot, result: Classified) {
            records[shot.mediaId] = Record(shot.size, shot.modifiedSeconds, result)
            later.remove(shot.mediaId)
        }
        outcome.uploaded.forEach { classified(it, Classified.UPLOADED) }
        outcome.filed.forEach { (shot, _) -> classified(shot, Classified.FILED) }
        outcome.trashed.forEach { records.remove(it.mediaId); later.remove(it.mediaId) }
        for (shot in outcome.later) {
            if (records[shot.mediaId] != null) continue
            later[shot.mediaId] = LaterMark(shot.size, shot.modifiedSeconds, ++seq)
        }
        val filed = state.filed + outcome.filed.map { it.second }
        return state.copy(records = records, later = later, filed = filed, session = null, laterSeq = seq)
    }
}
