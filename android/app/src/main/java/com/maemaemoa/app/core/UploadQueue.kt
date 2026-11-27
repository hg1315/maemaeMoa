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
) {
    enum class State {
        /** 아직 올리지 않았다(실패했으면 nextAttemptAt 뒤에 다시). */
        WAITING,
        /** 올렸고 인식이 끝나기를 기다린다. */
        UPLOADED,
    }
}

/**
 * 올리기 대기열. 안드로이드 API와 떨어진 순수 코드이고, 기기에는 [serialize]한 글자로 저장한다.
 *
 * 같은 사진(MediaStore id)은 한 번만 넣는다. 한 번 처리한 사진은 [seen]에 남겨 다시 넣지 않는다.
 */
class UploadQueue(items: List<QueueItem> = emptyList(), seen: Set<Long> = emptySet()) {
    private val items = LinkedHashMap<Long, QueueItem>().apply { items.forEach { put(it.mediaId, it) } }
    private val seen = LinkedHashSet(seen)

    val size: Int get() = items.size
    fun all(): List<QueueItem> = items.values.toList()
    fun hasSeen(mediaId: Long): Boolean = mediaId in seen || mediaId in items

    /** 새로 넣었으면 true. 이미 대기 중이거나 예전에 처리한 사진이면 false. */
    fun add(candidate: ScreenshotCandidate): Boolean {
        if (hasSeen(candidate.mediaId)) return false
        items[candidate.mediaId] = QueueItem(candidate.mediaId, candidate.displayName, candidate.relativePath, candidate.dateAddedMillis)
        return true
    }

    fun due(nowMillis: Long): List<QueueItem> =
        items.values.filter { it.state == QueueItem.State.WAITING && it.nextAttemptAtMillis <= nowMillis }

    fun awaitingAnalysis(): List<QueueItem> = items.values.filter { it.state == QueueItem.State.UPLOADED }

    /** 다음에 깨어나야 할 시각(대기 중인 것이 없으면 null). */
    fun nextWakeMillis(): Long? = items.values.filter { it.state == QueueItem.State.WAITING }.minOfOrNull { it.nextAttemptAtMillis }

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
                if (RetryPolicy.gaveUp(attempts)) {
                    finish(mediaId)
                } else {
                    items[mediaId] = item.copy(attempts = attempts, nextAttemptAtMillis = nowMillis + RetryPolicy.delayMillis(attempts))
                }
            }
            // 연결이 끊기면 대기열은 그대로 두고 멈춘다(다시 연결하면 이어서 올린다).
            Outcome.STOP -> Unit
        }
    }

    /** 올린 지 [ANALYSIS_WAIT_MILLIS]가 지나도 인식이 끝나지 않은 사진은 더 기다리지 않는다(알림 없이 끝). */
    fun expireAnalysis(nowMillis: Long): List<QueueItem> {
        val expired = awaitingAnalysis().filter { nowMillis - it.uploadedAtMillis >= ANALYSIS_WAIT_MILLIS }
        expired.forEach { finish(it.mediaId) }
        return expired
    }

    /** 처리가 끝난 사진(인식 결과를 알렸거나, 버렸거나, 포기한 것). 다시 넣지 않도록 기억한다. */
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
                    "asset_id" to it.assetId, "uploaded" to it.uploadedAtMillis,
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
