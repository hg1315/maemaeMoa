package com.maemaemoa.app

import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import com.maemaemoa.app.core.AppChoice
import com.maemaemoa.app.core.AppChoices
import com.maemaemoa.app.core.PhotoAccess
import com.maemaemoa.app.core.UploadPolicy
import java.util.concurrent.Executors

/** 체크는 초안에만 반영한다. 적용 한 번으로 선택과 선택 시각을 함께 저장한다. */
class AppSelectionActivity : ComponentActivity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var settings: AppSettings
    private val draft = linkedSetOf<String>()
    private var choices: List<AppChoice> = emptyList()
    private var generation = 0
    private val photos = PhotoPermissionController(this) { if (::settings.isInitialized) loadChoices() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (ConnectionStore(this).load() == null) { finish(); return }
        settings = AppSettings(this)
        draft.addAll(savedInstanceState?.getStringArrayList("draft") ?: settings.selectedApps)
        setContentView(R.layout.activity_app_selection)
        fitSystemBars(findViewById(R.id.root))
        findViewById<EditText>(R.id.app_search).addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { renderChoices() }
            override fun afterTextChanged(s: Editable?) = Unit
        })
        findViewById<Button>(R.id.app_cancel).setOnClickListener { finish() }
        findViewById<Button>(R.id.app_apply).setOnClickListener {
            if (settings.replaceSelectedApps(draft, System.currentTimeMillis())) {
                Scheduler.schedule(this, replace = false)
                Scheduler.runNow(this)
                setResult(RESULT_OK)
                finish()
            } else Toast.makeText(this, R.string.apps_save_failed, Toast.LENGTH_SHORT).show()
        }
    }

    override fun onResume() {
        super.onResume()
        if (!::settings.isInitialized) return
        photos.onResume()
    }

    private fun loadChoices() {
        val request = ++generation
        val full = MediaScanner.access(this) == PhotoAccess.FULL
        val selected = settings.selectedApps + draft
        executor.execute {
            val recent = if (full) MediaScanner.recentScreenshots(this, 300) else emptyList()
            val result = AppChoices.from(recent, selected)
            runOnUiThread {
                if (isFinishing || isDestroyed || request != generation) return@runOnUiThread
                // 조회 중 권한을 거두었으면 새로 발견한 목록은 적용하지 않고 기존 선택·초안만 남긴다.
                choices = if (MediaScanner.access(this) == PhotoAccess.FULL) result
                    else AppChoices.from(emptyList(), settings.selectedApps + draft)
                renderChoices()
            }
        }
    }

    private fun renderChoices() {
        val list = findViewById<LinearLayout>(R.id.app_list)
        val query = findViewById<EditText>(R.id.app_search).text.toString().trim()
        list.removeAllViews()
        val visible = choices.filter { label(it).contains(query, ignoreCase = true) }
        visible.forEach { choice ->
            list.addView(CheckBox(this).apply {
                text = label(choice)
                isChecked = choice.key in draft
                minHeight = resources.getDimensionPixelSize(R.dimen.touch_target)
                textSize = 16f
                setOnCheckedChangeListener { _, checked ->
                    if (checked) draft.add(choice.key) else draft.remove(choice.key)
                }
            })
        }
        findViewById<TextView>(R.id.app_empty).apply {
            visibility = if (visible.isEmpty() || MediaScanner.access(this@AppSelectionActivity) != PhotoAccess.FULL) View.VISIBLE else View.GONE
            setText(when {
                MediaScanner.access(this@AppSelectionActivity) != PhotoAccess.FULL -> R.string.apps_need_permission
                query.isNotEmpty() -> R.string.apps_search_empty
                else -> R.string.apps_empty
            })
        }
    }

    private fun label(choice: AppChoice): String {
        val name = if (choice.key == UploadPolicy.NO_APP) getString(R.string.apps_no_name) else choice.key
        return if (choice.count > 0) getString(R.string.apps_choice, name, choice.count) else name
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putStringArrayList("draft", ArrayList(draft))
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        generation++
        executor.shutdownNow()
        super.onDestroy()
    }
}
