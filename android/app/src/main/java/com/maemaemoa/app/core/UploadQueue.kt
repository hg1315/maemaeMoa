package com.maemaemoa.app.core

/** 대기열의 한 장. 파일 내용은 넣지 않는다(MediaStore id로 그때그때 연다). */
data class QueueItem(
    val mediaId: Long,
    val displayName: String,
    val relativePath: String,
    val dateAddedMillis: Long,
    val state: State = State.WAITING,
    val attempts: Int = 0,
    val nextAttemptAtMillis: Long = 0,
    /** 올린 뒤 받은 사진 id(인식 결과를 물어볼 때 쓴다). */
    val assetId: String? = null,
    /** 올린 시각. 인식 결과를 너무 오래 기다리지 않게 한다. */
    val uploadedAtMillis: Long = 0,
    /** 오래 올리지 못했다고 이미 알렸다(같은 사진으로 다시 알리지 않는다). */
    val warned: Boolean = false,
    /** 사용자가 "지난 스샷도 올리기"로 시각 제한만 명시적으로 해제했다. */
    val includeOlder: Boolean = false,
    val dateTakenMillis: Long? = null,
    /** 사용자가 분류·공유로 고른 올리기 유형(서버 kind). 있으면 자동 올리기 설정과 관계없이 보낸다(F20). */
    val kind: String? = null,
    /** 파일을 여는 곳: null=갤러리(MediaStore 이미지), files:<id>=앱 폴더 파일, local:<이름>=앱 전용 사본. */
    val source: String? = null,
) {
    /** 사용자가 직접 고른 올리기(F20). */
    val manual: Boolean get() = kind != null

    enum class State {
        /** 아직 올리지 않았다(실패했으면 nextAttemptAt 뒤에 다시). 네트워크·서버 문제로는 버리지 않는다. */
        WAITING,
        /** 올렸고 인식이 끝나기를 기다린다. */
        UPLOADED,
    }
}

/**
 * 올리기 대기열. 안드로이드 API와 떨어진 순수 코드이고, 기기에는 [serialize]한 글자로 저장한다.
 *
 * 같은 사진(MediaStore id)은 한 번만 넣는다. 한 번 처리한 사진은 [seen]에 남겨 다시 넣지 않는다.
 * 네트워크·서버 문제(다시 시도)로는 사진을 버리지 않는다. 오래 실패하면 상한 간격(6시간)으로 계속 시도하고 한 번 알린다.
 */
class UploadQueue(items: List<QueueItem> = emptyList(), seen: Set<Long> = emptySet()) {
    private val items = LinkedHashMap<Long, QueueItem>().apply { items.forEach { put(it.mediaId, it) } }
    private val seen = LinkedHashSet(seen)

    val size: Int get() = items.size
    fun all(): List<QueueItem> = items.values.toList()
    fun hasSeen(mediaId: Long): Boolean = mediaId in seen || mediaId in items

    /** 새로 넣었으면 true. 이미 대기 중이거나 예전에 처리한 사진이면 false. */
    fun add(candidate: ScreenshotCandidate, includeOlder: Boolean = false): Boolean {
        if (hasSeen(candidate.mediaId)) return false
        items[candidate.mediaId] = QueueItem(candidate.mediaId, candidate.displayName, candidate.relativePath,
            candidate.dateAddedMillis, includeOlder = includeOlder, dateTakenMillis = candidate.dateTakenMillis)
        return true
    }

    /**
     * 분류·공유로 고른 올리기를 넣는다. 이미 처리한(올린) 사진이면 넣지 않는다. 자동 올리기로 기다리던 같은 사진이면
     * 고른 유형으로 바꿔 바로 보낼 수 있게 한다. 새로 넣거나 바꿨으면 true.
     */
    fun addManual(upload: ManualUpload, nowMillis: Long): Boolean {
        if (upload.mediaId in seen) return false
        val existing = items[upload.mediaId]
        if (existing != null) {
            if (existing.state != QueueItem.State.WAITING) return false
            items[upload.mediaId] = existing.copy(kind = upload.kind.server, source = upload.source ?: existing.source, nextAttemptAtMillis = nowMillis)
            return true
        }
        items[upload.mediaId] = QueueItem(upload.mediaId, upload.displayName, upload.relativePath, upload.dateAddedMillis,
            nextAttemptAtMillis = nowMillis, dateTakenMillis = upload.dateTakenMillis, kind = upload.kind.server, source = upload.source)
        return true
    }

    fun approveOlder(mediaId: Long): Boolean {
        val item = items[mediaId] ?: return false
        if (item.state != QueueItem.State.WAITING || item.includeOlder) return false
        items[mediaId] = item.copy(includeOlder = true)
        return true
    }

    fun due(nowMillis: Long): List<QueueItem> =
        items.values.filter { it.state == QueueItem.State.WAITING && it.nextAttemptAtMillis <= nowMillis }

    fun awaitingAnalysis(): List<QueueItem> = items.values.filter { it.state == QueueItem.State.UPLOADED }

    /** 다음에 깨어나야 할 시각(대기 중인 것이 없으면 null). */
    fun nextWakeMillis(eligible: (QueueItem) -> Boolean = { true }): Long? =
        items.values.filter { it.state == QueueItem.State.WAITING && eligible(it) }.minOfOrNull { it.nextAttemptAtMillis }

    /** 올리기 결과를 반영한다. assetId는 새로 만든 사진의 id(중복이면 null이라 인식 결과를 기다리지 않는다). */
    fun record(mediaId: Long, outcome: Outcome, nowMillis: Long, assetId: String? = null) {
        val item = items[mediaId] ?: return
        when (outcome) {
            Outcome.DONE -> if (assetId != null) {
                items[mediaId] = item.copy(state = QueueItem.State.UPLOADED, assetId = assetId, uploadedAtMillis = nowMillis)
            } else {
                finish(mediaId)
            }
            Outcome.DROP -> finish(mediaId)
            Outcome.RETRY -> {
                val attempts = item.attempts + 1
                items[mediaId] = item.copy(attempts = attempts, nextAttemptAtMillis = nowMillis + RetryPolicy.delayMillis(attempts))
            }
            // 연결이 끊기면 대기열은 그대로 두고 멈춘다(다시 연결하면 이어서 올린다).
            Outcome.STOP -> Unit
        }
    }

    /** 오래 올리지 못한 사진 수([RetryPolicy.WARN_AFTER_ATTEMPTS]번 넘게 실패한 것). */
    fun stalledCount(): Int = items.values.count { it.state == QueueItem.State.WAITING && RetryPolicy.shouldWarn(it.attempts) }

    /** 오래 올리지 못했는데 아직 알리지 않은 사진. */
    fun needsWarning(): List<QueueItem> =
        items.values.filter { it.state == QueueItem.State.WAITING && RetryPolicy.shouldWarn(it.attempts) && !it.warned }

    fun markWarned(list: List<QueueItem>) {
        list.forEach { item -> items[item.mediaId]?.let { items[item.mediaId] = it.copy(warned = true) } }
    }

    /** 기다리던 사진을 지금 바로 올리게 한다(실패 횟수는 그대로라, 또 실패하면 간격은 이어서 늘어난다). except는 건드리지 않는다. */
    fun wake(nowMillis: Long, except: Set<Long> = emptySet()) {
        for ((id, item) in items) {
            if (item.state == QueueItem.State.WAITING && id !in except && item.nextAttemptAtMillis > nowMillis) {
                items[id] = item.copy(nextAttemptAtMillis = nowMillis)
            }
        }
    }

    /** 올린 지 [ANALYSIS_WAIT_MILLIS]가 지나도 인식이 끝나지 않은 사진은 더 기다리지 않는다(알림 없이 끝). */
    fun expireAnalysis(nowMillis: Long): List<QueueItem> {
        val expired = awaitingAnalysis().filter { nowMillis - it.uploadedAtMillis >= ANALYSIS_WAIT_MILLIS }
        expired.forEach { finish(it.mediaId) }
        return expired
    }

    /** 처리가 끝난 사진(인식 결과를 알렸거나, 이미 있던 사진이거나, 서버가 받지 않는 파일). 다시 넣지 않도록 기억한다. */
    fun finish(mediaId: Long) {
        items.remove(mediaId)
        seen.add(mediaId)
        // 기억은 최근 SEEN_LIMIT장까지만(그보다 오래된 사진은 스캔 시작점보다 앞이라 다시 찾지 않는다).
        while (seen.size > SEEN_LIMIT) seen.remove(seen.first())
    }

    fun serialize(): String = MiniJson.write(
        mapOf(
            "items" to items.values.map {
                mapOf(
                    "media_id" to it.mediaId, "name" to it.displayName, "path" to it.relativePath, "added" to it.dateAddedMillis,
                    "state" to it.state.name, "attempts" to it.attempts, "next" to it.nextAttemptAtMillis,
                    "asset_id" to it.assetId, "uploaded" to it.uploadedAtMillis, "warned" to it.warned,
                    "include_older" to it.includeOlder,
                    "taken" to it.dateTakenMillis,
                    "kind" to it.kind,
                    "source" to it.source,
                )
            },
            "seen" to seen.toList(),
        ),
    )

    companion object {
        const val ANALYSIS_WAIT_MILLIS = 30 * 60 * 1000L
        const val SEEN_LIMIT = 2000

        fun deserialize(text: String?): UploadQueue {
            if (text.isNullOrBlank()) return UploadQueue()
            return try {
                val root = MiniJson.parseObject(text)
                val items = root.list("items").mapNotNull { raw ->
                    val item = raw.asObject() ?: return@mapNotNull null
                    QueueItem(
                        mediaId = item.long("media_id") ?: return@mapNotNull null,
                        displayName = item.string("name") ?: "",
                        relativePath = item.string("path") ?: "",
                        dateAddedMillis = item.long("added") ?: 0,
                        state = runCatching { QueueItem.State.valueOf(item.string("state") ?: "") }.getOrDefault(QueueItem.State.WAITING),
                        attempts = (item.long("attempts") ?: 0).toInt(),
                        nextAttemptAtMillis = item.long("next") ?: 0,
                        assetId = item.string("asset_id"),
                        uploadedAtMillis = item.long("uploaded") ?: 0,
                        warned = item["warned"] == true,
                        includeOlder = item["include_older"] == true,
                        dateTakenMillis = item.long("taken"),
                        kind = UploadKind.of(item.string("kind"))?.server,
                        source = item.string("source")?.takeIf { it.startsWith("files:") || it.startsWith("local:") },
                    )
                }
                val seen = root.list("seen").mapNotNull { (it as? Number)?.toLong() }.toSet()
                UploadQueue(items, seen)
            } catch (_: MiniJson.ParseError) {
                UploadQueue()
            }
        }
    }
}
