package com.maemaemoa.app

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.maemaemoa.app.core.ClassifyState
import com.maemaemoa.app.core.Failure
import com.maemaemoa.app.core.FailureNote
import com.maemaemoa.app.core.ManualUpload
import com.maemaemoa.app.core.MiniJson
import com.maemaemoa.app.core.UploadKind
import com.maemaemoa.app.core.asObject
import com.maemaemoa.app.core.ScanStats
import com.maemaemoa.app.core.ServerCheck
import com.maemaemoa.app.core.UploadQueue
import com.maemaemoa.app.core.UploadSettings
import com.maemaemoa.app.core.long
import com.maemaemoa.app.core.string
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 연결 정보. 토큰은 이 앱 밖으로 나가지 않는다. */
data class Connection(
    val origin: String,
    val token: String,
    val deviceId: String,
    val deviceName: String,
    val pairedAtMillis: Long,
)

/**
 * 서버 주소와 기기 토큰을 안드로이드 키스토어의 AES-GCM 키로 감싸 앱 전용 저장소에 둔다.
 * 키는 기기 밖으로 나가지 않으므로, 백업·기기 이전으로 값이 옮겨져도 풀 수 없다(그때는 다시 연결한다).
 * 저장은 commit()으로 바로 쓴다: 연결 직후 백그라운드 작업이 다른 스레드에서 곧바로 읽는다.
 */
@SuppressLint("ApplySharedPref")
class ConnectionStore(context: Context) {
    private val prefs = context.getSharedPreferences("moa_connection", Context.MODE_PRIVATE)

    fun load(): Connection? {
        val blob = prefs.getString(KEY_BLOB, null) ?: return null
        return try {
            val json = MiniJson.parseObject(decrypt(blob))
            Connection(
                origin = json.string("origin") ?: return null,
                token = json.string("token") ?: return null,
                deviceId = json.string("device_id") ?: "",
                deviceName = json.string("device_name") ?: "",
                pairedAtMillis = json.long("paired_at") ?: 0,
            )
        } catch (_: Exception) {
            null
        }
    }

    fun save(connection: Connection) {
        val json = MiniJson.write(
            mapOf(
                "origin" to connection.origin, "token" to connection.token, "device_id" to connection.deviceId,
                "device_name" to connection.deviceName, "paired_at" to connection.pairedAtMillis,
            ),
        )
        prefs.edit().putString(KEY_BLOB, encrypt(json)).commit()
    }

    fun clear() {
        prefs.edit().clear().commit()
    }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(text: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = cipher.doFinal(text.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP)
    }

    private fun decrypt(blob: String): String {
        val (iv, sealed) = blob.split(':', limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(sealed), Charsets.UTF_8)
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "moa-connection"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val KEY_BLOB = "blob"
    }
}

/**
 * 자동 올리기 설정과 대기열. 비밀이 아닌 값만 둔다(토큰·주소는 [ConnectionStore]).
 * 대기열·멈춤 상태는 commit()으로 바로 쓴다: 백그라운드 작업은 끝나자마자 프로세스가 죽을 수 있고,
 * apply()로 미뤘다가 잃으면 같은 사진을 다시 올리거나 401 뒤에도 계속 시도한다.
 */
@SuppressLint("ApplySharedPref")
class AppSettings(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("moa_settings", Context.MODE_PRIVATE)

    /** 자동 올리기 켜기. 꺼져 있다가 켜면 그 시각을 남긴다(켜기 전에 찍은 스샷은 자동으로 올리지 않는다). */
    var autoUpload: Boolean
        get() = prefs.getBoolean("auto_upload", true)
        set(value) = setAutoUpload(value, System.currentTimeMillis())

    fun setAutoUpload(enabled: Boolean, nowMillis: Long) = synchronized(POLICY_LOCK) {
        val editor = prefs.edit().putBoolean("auto_upload", enabled)
        if (enabled && !autoUpload) editor.putLong("auto_upload_since", nowMillis)
        editor.commit()
        Unit
    }

    /** 자동 올리기를 마지막으로 켠 시각(처음부터 켜져 있었으면 0). */
    val autoUploadSinceMillis: Long get() = prefs.getLong("auto_upload_since", 0)

    var wifiOnly: Boolean
        get() = prefs.getBoolean("wifi_only", false)
        set(value) = prefs.edit().putBoolean("wifi_only", value).apply()

    /** 고른 앱. 처음에는 비어 있다(아무것도 올리지 않는다). */
    val selectedApps: Set<String> get() = selection().keys

    /**
     * 고른 앱 → 고른 시각(밀리초). 그 앱의 스크린샷은 고른 뒤에 찍은 것만 자동으로 올린다.
     * 예전 형식(앱 이름 목록)은 고른 시각 0(연결한 때부터)으로 읽는다.
     */
    fun selection(): Map<String, Long> = when (val raw = runCatching { MiniJson.parse(prefs.getString("selected_apps", "{}") ?: "{}") }.getOrNull()) {
        is Map<*, *> -> raw.entries.mapNotNull { (key, value) -> (key as? String)?.let { it to ((value as? Number)?.toLong() ?: 0L) } }.toMap()
        is List<*> -> raw.filterIsInstance<String>().associateWith { 0L }
        else -> emptyMap()
    }

    fun setAppSelected(app: String, selected: Boolean, nowMillis: Long) = synchronized(POLICY_LOCK) {
        val current = selection().toMutableMap()
        if (selected) current.putIfAbsent(app, nowMillis) else current.remove(app)
        prefs.edit().putString("selected_apps", MiniJson.write(current.toSortedMap())).commit()
        Unit
    }

    /** 초안 전체를 한 번에 적용한다. 남아 있는 앱은 선택 시각을 그대로 보존한다. */
    fun replaceSelectedApps(selected: Set<String>, nowMillis: Long): Boolean = synchronized(POLICY_LOCK) {
        val current = selection()
        val replacement = selected.sorted().associateWith { current[it] ?: nowMillis }
        prefs.edit().putString("selected_apps", MiniJson.write(replacement)).commit()
    }

    /** 401을 받아 멈춘 상태. 다시 연결하면 풀린다. */
    var disconnected: Boolean
        get() = prefs.getBoolean("disconnected", false)
        set(value) {
            prefs.edit().putBoolean("disconnected", value).commit()
        }

    /** 여기까지 저장된 스크린샷은 살펴봤다(MediaStore DATE_ADDED, 초). */
    var scannedUntilSeconds: Long
        get() = prefs.getLong("scanned_until", 0)
        set(value) = prefs.edit().putLong("scanned_until", value).apply()

    var lastResult: String
        get() = prefs.getString("last_result", "") ?: ""
        set(value) = prefs.edit().putString("last_result", value).apply()

    /** 설정 화면에서 "지난 스샷도 올리기"를 눌렀다. 대기열은 작업만 고치므로(한 번에 하나) 요청만 남긴다. */
    fun requestBacklog() {
        prefs.edit().putBoolean("backlog", true).commit()
    }

    fun takeBacklogRequest(): Boolean = takeFlag("backlog")

    /** 설정 화면에서 "지금 올리기"를 눌렀다: 다시 시도를 기다리던 사진도 바로 올린다. */
    fun requestRetryNow() {
        prefs.edit().putBoolean("retry_now", true).commit()
    }

    fun takeRetryNowRequest(): Boolean = takeFlag("retry_now")

    /**
     * 분류·공유로 고른 올리기(F20). 대기열은 작업만 고치므로(한 번에 하나) 여기 남기고, 작업이 시작할 때 대기열에 합친다.
     * 화면과 작업이 같은 프로세스에서 동시에 부를 수 있어 잠근다.
     */
    fun addPendingManual(uploads: List<ManualUpload>) = synchronized(POLICY_LOCK) {
        if (uploads.isEmpty()) return@synchronized
        val current = pendingManual() + uploads
        prefs.edit().putString("pending_manual", MiniJson.write(current.map(::manualToMap))).commit()
        Unit
    }

    fun takePendingManual(): List<ManualUpload> = synchronized(POLICY_LOCK) {
        val current = pendingManual()
        if (current.isNotEmpty()) prefs.edit().remove("pending_manual").commit()
        current
    }

    private fun pendingManual(): List<ManualUpload> = runCatching {
        (MiniJson.parse(prefs.getString("pending_manual", "[]") ?: "[]") as? List<*>).orEmpty().mapNotNull { raw ->
            val o = raw.asObject() ?: return@mapNotNull null
            ManualUpload(
                mediaId = o.long("id") ?: return@mapNotNull null,
                displayName = o.string("name") ?: "",
                relativePath = o.string("path") ?: "",
                dateAddedMillis = o.long("added") ?: 0,
                dateTakenMillis = o.long("taken"),
                kind = UploadKind.of(o.string("kind")) ?: return@mapNotNull null,
                source = o.string("source"),
            )
        }
    }.getOrDefault(emptyList())

    private fun manualToMap(upload: ManualUpload): Map<String, Any?> = mapOf(
        "id" to upload.mediaId, "name" to upload.displayName, "path" to upload.relativePath, "added" to upload.dateAddedMillis,
        "taken" to upload.dateTakenMillis, "kind" to upload.kind.server, "source" to upload.source,
    )

    private fun takeFlag(key: String): Boolean {
        if (!prefs.getBoolean(key, false)) return false
        prefs.edit().putBoolean(key, false).commit()
        return true
    }

    // ── 진단(설정 화면의 "진단" 구획). 비밀이 아닌 분류·건수·시각만 둔다. ──

    /** 서버에 물은 결과를 남긴다([MoaApi]의 observer로 넘긴다). */
    fun serverObserver(): (Int?, Failure?) -> Unit = { status, failure -> recordServer(status, failure, System.currentTimeMillis()) }

    fun recordServer(status: Int?, failure: Failure?, nowMillis: Long) {
        prefs.edit().putString("last_server", MiniJson.write(mapOf("at" to nowMillis, "status" to status, "failure" to failure?.name))).apply()
    }

    fun lastServer(): ServerCheck? = runCatching {
        val json = MiniJson.parseObject(prefs.getString("last_server", null) ?: return null)
        ServerCheck(json.long("at") ?: return null, json.long("status")?.toInt(), json.string("failure")?.let { name -> Failure.entries.firstOrNull { it.name == name } })
    }.getOrNull()

    /** 작업의 스캔과 "지금 스캔"은 따로 남긴다(작업은 새 것만 보아 찾은 수가 자주 0이다). */
    fun recordScan(stats: ScanStats) {
        prefs.edit().putString(if (stats.manual) "last_scan_manual" else "last_scan_auto", stats.serialize()).apply()
    }

    fun lastScan(manual: Boolean): ScanStats? = ScanStats.deserialize(prefs.getString(if (manual) "last_scan_manual" else "last_scan_auto", null))

    fun recordFailure(text: String, nowMillis: Long) {
        prefs.edit().putString("last_failure", MiniJson.write(mapOf("at" to nowMillis, "text" to text))).apply()
    }

    fun lastFailure(): FailureNote? = runCatching {
        val json = MiniJson.parseObject(prefs.getString("last_failure", null) ?: return null)
        FailureNote(json.long("at") ?: return null, json.string("text") ?: return null)
    }.getOrNull()

    fun loadQueue(): UploadQueue = UploadQueue.deserialize(prefs.getString("queue", null))

    fun saveQueue(queue: UploadQueue) {
        prefs.edit().putString("queue", queue.serialize()).commit()
    }

    fun uploadSettings(connection: Connection): UploadSettings = synchronized(POLICY_LOCK) { UploadSettings(
        enabled = autoUpload,
        selectedApps = selection(),
        pairedAtMillis = connection.pairedAtMillis,
        enabledSinceMillis = autoUploadSinceMillis,
    ) }

    /** 새로 연결할 때: 대기열과 멈춤 상태를 지우고, 연결한 시각부터 살핀다. 고른 앱과 켜기·Wi-Fi 설정은 남긴다. */
    fun startFresh(pairedAtMillis: Long) {
        prefs.edit()
            .remove("queue")
            .putBoolean("disconnected", false)
            .putLong("scanned_until", pairedAtMillis / 1000)
            .putString("last_result", "")
            .remove("last_server")
            .remove("last_scan_auto")
            .remove("last_scan_manual")
            .remove("last_failure")
            .commit()
    }

    fun clearAll() {
        prefs.edit().clear().commit()
    }

    private companion object {
        val POLICY_LOCK = Any()
    }
}

/** 캡처 분류하기(F20)의 폰 안 상태. 서버에는 보내지 않는다. 화면들이 같은 프로세스에서 고치므로 잠그고 바로 쓴다. */
@SuppressLint("ApplySharedPref")
class ClassifyStore(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("moa_classify", Context.MODE_PRIVATE)

    fun load(): ClassifyState = synchronized(LOCK) { ClassifyState.deserialize(prefs.getString("state", null)) }

    fun save(state: ClassifyState) = synchronized(LOCK) {
        prefs.edit().putString("state", state.serialize()).commit()
        Unit
    }

    /** 읽고 고쳐 쓰기를 한 번에. */
    fun update(change: (ClassifyState) -> ClassifyState): ClassifyState = synchronized(LOCK) {
        val next = change(load())
        save(next)
        next
    }

    private companion object {
        val LOCK = Any()
    }
}
