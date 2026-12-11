package com.morbeez.driver.data.sync

import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Why what's on this phone isn't reaching the office, when the office is
 * reachable but won't take it (the client, 12 Dec 2026: "Not syncing" —
 * three records waited for hours while the Sync screen said "Nothing is
 * stuck"). Losing signal never lands here: the screen already shows offline.
 *
 * [Kind.READ_ONLY]: the business's free trial ended (402) — nothing is
 * wrong with the records; they go once the owner renews.
 * [Kind.OFFICE_ERROR]: the office answered with an error it may get over
 * (a 5xx, a timeout, a session it refused) — tried again by itself.
 *
 * Noted by the sync engine on every pass that is held up this way, and
 * cleared as soon as anything gets through. Kept across restarts, so the
 * reason shows the moment the app opens.
 */
@Singleton
class SyncNotice @Inject constructor(@ApplicationContext context: Context) {

    enum class Kind { READ_ONLY, OFFICE_ERROR }

    data class Notice(val kind: Kind, val reason: String, val at: Long)

    private val prefs = context.getSharedPreferences("morbeez_sync_notice", Context.MODE_PRIVATE)
    private val state = MutableStateFlow(load())

    val current: StateFlow<Notice?> = state.asStateFlow()

    fun note(kind: Kind, reason: String, at: Long = System.currentTimeMillis()) {
        val notice = Notice(kind, reason.take(300), at)
        if (state.value?.let { it.kind == notice.kind && it.reason == notice.reason } == true) return
        prefs.edit().putString(KEY_KIND, kind.name).putString(KEY_REASON, notice.reason).putLong(KEY_AT, at).apply()
        state.value = notice
    }

    fun clear() {
        if (state.value == null) return
        prefs.edit().clear().apply()
        state.value = null
    }

    private fun load(): Notice? {
        val kind = prefs.getString(KEY_KIND, null)?.let { runCatching { Kind.valueOf(it) }.getOrNull() } ?: return null
        return Notice(kind, prefs.getString(KEY_REASON, null).orEmpty(), prefs.getLong(KEY_AT, 0))
    }

    private companion object {
        const val KEY_KIND = "kind"
        const val KEY_REASON = "reason"
        const val KEY_AT = "at"
    }
}
