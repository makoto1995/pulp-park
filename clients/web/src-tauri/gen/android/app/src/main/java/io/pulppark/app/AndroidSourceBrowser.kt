package io.pulppark.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.CookieManagerCompat
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.OutputStreamWriter
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

private const val BRIDGE_TOKEN_HEADER = "X-Park-Bridge-Token"
private const val BRIDGE_HANDSHAKE_FILENAME = "android-browser-bridge.json"
private const val BLANK_DOCUMENT_PATH = "/.park-read"

internal fun sanitizeAndroidBrowserUserAgent(raw: String): String {
  return raw
    .replace("; wv)", ")")
    .replace("; wv", "")
    .replace(Regex("\\sVersion/\\d+(?:\\.\\d+)*"), "")
    .replace(Regex("\\s{2,}"), " ")
    .trim()
}

private fun isCloudflareChallengeResource(raw: String): Boolean = runCatching {
  val uri = URI(raw)
  uri.scheme.equals("https", true) &&
    uri.host.equals("challenges.cloudflare.com", true) &&
    uri.rawUserInfo == null &&
    uri.port in listOf(-1, 443)
}.getOrDefault(false)

/**
 * Manages a small bounded pool of isolated WebView profiles so cookies and site storage remain
 * strictly partitioned across sources, anonymous requests, and external links without leaking
 * unbounded Chromium `SandboxedProcessService` renderers on Android 14–16 WebView.
 */
internal object BrowserProfiles {
  private const val LEGACY_PREFIX = "park_source_browser_"
  private const val EXTLINK_SLOT = "park_extlink_slot"
  private val SOURCE_SLOTS = listOf(
    "park_source_slot_0",
    "park_source_slot_1",
    "park_source_slot_2",
    "park_source_slot_3",
  )

  internal data class ProfileLease(val name: String, val needsWipe: Boolean)

  private val inUse = mutableSetOf<String>()
  private val slotOwner = mutableMapOf<String, String>()
  private val lruOrder = ArrayDeque<String>(SOURCE_SLOTS)
  private var legacyCleaned = false

  fun cleanup(context: Context, scan: Boolean = false) {
    val prefs = context.getSharedPreferences("park_browser_profiles", Context.MODE_PRIVATE)
    if ((!scan && !prefs.getBoolean("pending", false)) ||
      !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
    ) {
      return
    }
    val profiles = runCatching { ProfileStore.getInstance() }.getOrNull() ?: return
    val legacy = runCatching {
      profiles.allProfileNames.filter { it.startsWith(LEGACY_PREFIX) && it !in inUse }
    }.getOrDefault(emptyList())
    for (name in legacy) {
      try {
        profiles.deleteProfile(name)
      } catch (_: Throwable) {
        // Profile deletion may be deferred until WebView teardown completes.
      }
    }
    val stillHasLegacy = runCatching {
      profiles.allProfileNames.any { it.startsWith(LEGACY_PREFIX) }
    }.getOrDefault(false)
    if (!stillHasLegacy) {
      prefs.edit().remove("pending").apply()
    }
  }

  private fun cleanupLegacyOnce(context: Context) {
    if (legacyCleaned) return
    legacyCleaned = true
    cleanup(context, scan = true)
  }

  private fun touchSlot(slot: String) {
    lruOrder.remove(slot)
    lruOrder.addLast(slot)
  }

  fun openSlot(
    view: WebView,
    bucket: String,
    anonymous: Boolean,
    forceWipe: Boolean = false,
  ): ProfileLease? {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return null
    val context = view.context.applicationContext
    cleanupLegacyOnce(context)
    val chosen = (if (!anonymous && !forceWipe) {
      SOURCE_SLOTS.firstOrNull { it !in inUse && slotOwner[it] == bucket }
    } else {
      null
    })
      ?: SOURCE_SLOTS.firstOrNull { it !in inUse && slotOwner[it] == null }
      ?: lruOrder.firstOrNull { it !in inUse }
      ?: return null

    val prevOwner = slotOwner[chosen]
    val needsWipe = forceWipe || anonymous || (prevOwner != null && prevOwner != bucket)
    return try {
      WebViewCompat.setProfile(view, chosen)
      inUse.add(chosen)
      slotOwner[chosen] = bucket
      touchSlot(chosen)
      ProfileLease(chosen, needsWipe)
    } catch (_: Throwable) {
      null
    }
  }

  /** Dedicated isolated profile for standalone ExternalLinkActivity sessions. */
  fun open(view: WebView): String? {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return null
    val context = view.context.applicationContext
    cleanupLegacyOnce(context)
    val name = if (EXTLINK_SLOT !in inUse) EXTLINK_SLOT else "${EXTLINK_SLOT}_2"
    return try {
      WebViewCompat.setProfile(view, name)
      val profile = WebViewCompat.getProfile(view)
      runCatching { profile.cookieManager.removeAllCookies(null) }
      runCatching { profile.webStorage.deleteAllData() }
      inUse.add(name)
      name
    } catch (_: Throwable) {
      null
    }
  }

  fun release(name: String?, context: Context, clearOwner: Boolean = false) {
    if (name == null) return
    inUse.remove(name)
    if (clearOwner) {
      slotOwner.remove(name)
    }
    if (name.startsWith(LEGACY_PREFIX)) {
      Handler(Looper.getMainLooper()).post { cleanup(context) }
    }
  }

  /** Marks every pooled slot previously owned by `source` for full wipe on next reuse. */
  fun invalidateSourceOwners(source: String) {
    val prefix = "$source\u0000"
    val keys = slotOwner.entries
      .filter { it.value.startsWith(prefix) }
      .map { it.key }
    for (slot in keys) {
      slotOwner.remove(slot)
    }
  }
}

/**
 * Native Android WebView implementation of `SourceBrowser` for browser-mode sources
 * (e.g. Hanime1, MissAV, Tik.porn, Jable, SupJav, Iwara) and `imageNetwork: { mode: 'browser' }`.
 *
 * Security & compliance invariants:
 * - Preserves full Android TLS certificate verification (never overrides `onReceivedSslError`).
 * - Enforces public-HTTPS and declared plugin `domains` / `documentDomains` boundaries.
 * - Isolates cookies per source/session profile and never sends site cookies when `credentials == "omit"`.
 * - Never clicks, solves, or bypasses CAPTCHA / Cloudflare Turnstile challenges; surfaces
 *   `confirmationRequired: true` promptly so the user can complete verification visibly.
 */
internal object AndroidBrowserHost {
  @Volatile private var current: AndroidSourceBrowser? = null

  fun register(browser: AndroidSourceBrowser) {
    current = browser
  }

  fun unregister(browser: AndroidSourceBrowser) {
    if (current === browser) current = null
  }

  fun attach(owner: Activity) {
    current?.attach(owner)
  }

  fun detach(owner: Activity) {
    current?.detach(owner)
  }
}

internal class AndroidSourceBrowser(
  private val context: Context,
  private val confirmationScriptProvider: () -> String?,
) {
  private val maxEntries = 4
  private val idleEvictMs = 60_000L
  private val handler = Handler(Looper.getMainLooper())
  private val defaultCleanUa: String by lazy {
    runCatching { sanitizeAndroidBrowserUserAgent(WebSettings.getDefaultUserAgent(context)) }
      .getOrDefault("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
  }

  @Volatile private var backgroundSince = 0L
  @Volatile private var hiddenMillis = 0L
  @Volatile private var foregroundEpoch = 0L
  @Volatile private var closed = false
  private var activityRef: WeakReference<Activity>? = null

  private val entries = LinkedHashMap<String, Entry>(8, 0.75f, true)
  private val pending = ConcurrentHashMap<String, CompletableFuture<String>>()
  private val pendingTasks = ConcurrentHashMap<String, (String) -> Unit>()
  private val activeRequests = ConcurrentHashMap<String, CompletableFuture<String>>()
  private val earlyCancellations = ConcurrentHashMap.newKeySet<String>()
  private val closedMediaSessions = ConcurrentHashMap.newKeySet<String>()
  private val admission = ArrayDeque<Admission>()
  private var drainingAdmission = false
  private val reapRunnable = Runnable { reapIdle() }

  private fun visibleTime(): Long =
    (backgroundSince.takeIf { it != 0L } ?: SystemClock.elapsedRealtime()) - hiddenMillis

  private data class Admission(
    val source: String,
    val input: JSONObject,
    val result: CompletableFuture<String>,
    val deadline: AtomicLong,
  )

  private data class PageTask(
    val domains: JSONArray,
    val result: CompletableFuture<String>,
    val run: () -> Unit,
    val fail: (String) -> Unit,
  )

  private data class Entry(
    val key: String,
    val source: String,
    val mediaSession: String?,
    val view: WebView,
    val profile: String?,
    var needsProfileWipe: Boolean = false,
    var origin: String? = null,
    var userAgent: String? = null,
    var lastSeedSignature: String? = null,
    var seeding: Boolean = false,
    var mediaReadyGeneration: Long = -1,
    val reads: LinkedHashMap<CompletableFuture<String>, () -> Unit> = linkedMapOf(),
    var ready: Boolean = false,
    var loading: Boolean = false,
    var refreshing: Boolean = false,
    var generation: Long = 0,
    var documentRequest: String? = null,
    var navigationUrl: String? = null,
    var documentStatus: Int = 200,
    val documentStatuses: ConcurrentHashMap<String, Int> = ConcurrentHashMap(),
    var documentConsumed: Boolean = false,
    var documentDomains: JSONArray? = null,
    @Volatile var blankDocument: Boolean = false,
    var inFlight: Int = 0,
    var lastUsedAt: Long = SystemClock.elapsedRealtime(),
    val waiting: MutableList<PageTask> = mutableListOf(),
    val requests: MutableSet<CompletableFuture<String>> = mutableSetOf(),
  )

  fun attach(owner: Activity) {
    handler.post {
      if (closed) return@post
      if (backgroundSince != 0L) {
        hiddenMillis += SystemClock.elapsedRealtime() - backgroundSince
        backgroundSince = 0L
        foregroundEpoch++
      }
      activityRef = WeakReference(owner)
      entries.values.toList().forEach { mount(it.view) }
    }
  }

  fun detach(owner: Activity? = null) {
    handler.post {
      if (owner != null && activityRef?.get() != null && activityRef?.get() !== owner) {
        return@post
      }
      if (backgroundSince == 0L) backgroundSince = SystemClock.elapsedRealtime()
      entries.values.forEach { (it.view.parent as? ViewGroup)?.removeView(it.view) }
      activityRef = null
    }
  }

  private fun mount(view: WebView) {
    val root = activityRef?.get()?.findViewById<ViewGroup>(android.R.id.content) ?: return
    if (view.parent === root) return
    (view.parent as? ViewGroup)?.removeView(view)
    root.addView(view, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  private fun cookieManagerFor(entry: Entry): CookieManager {
    return if (entry.profile != null && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      WebViewCompat.getProfile(entry.view).cookieManager
    } else {
      CookieManager.getInstance()
    }
  }

  private fun extractSessionCookies(entry: Entry, address: String): List<String> {
    val uri = runCatching { URI(address) }.getOrNull() ?: return emptyList()
    val host = uri.host ?: return emptyList()
    val manager = cookieManagerFor(entry)
    if (WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO)) {
      val info = runCatching { CookieManagerCompat.getCookieInfo(manager, address) }.getOrNull()
      if (!info.isNullOrEmpty()) {
        return info.map { header ->
          header.split(';').filterIndexed { index, field ->
            val hostOnlyDomain =
              field.substringBefore('=').trim().equals("domain", ignoreCase = true) &&
                field.substringAfter('=', "").trim().equals(host, ignoreCase = true)
            index == 0 || !hostOnlyDomain
          }.joinToString(";")
        }
      }
    }
    val raw = runCatching { manager.getCookie(address) }.getOrNull().orEmpty()
    if (raw.isBlank()) return emptyList()
    return raw.split(';').mapNotNull { pair ->
      val trimmed = pair.trim()
      val eq = trimmed.indexOf('=')
      if (eq <= 0) null else "$trimmed; Path=/"
    }
  }

  private fun hasRequiredConfirmationCookies(entry: Entry, url: String, conf: JSONObject): Boolean {
    val required = conf.optJSONArray("requiredCookies") ?: return false
    if (required.length() == 0) return false
    val present = extractSessionCookies(entry, url).mapNotNull { line ->
      val pair = line.substringBefore(';')
      val name = pair.substringBefore('=').trim()
      val value = pair.substringAfter('=', "").trim()
      name.takeIf { it.isNotEmpty() && value.isNotEmpty() }
    }.toSet()
    return (0 until required.length()).all { idx ->
      val name = required.optString(idx)
      name.isNotEmpty() && name in present
    }
  }

  private fun confirmationStateReady(entry: Entry, url: String, conf: JSONObject): Boolean =
    (conf.optJSONArray("requiredCookies")?.length() ?: 0) == 0 ||
      hasRequiredConfirmationCookies(entry, url, conf)

  fun request(source: String, payload: String): String {
    val input = runCatching { JSONObject(payload) }.getOrNull() ?: return """{"error":"CONFIG"}"""

    if (input.optBoolean("clearSource")) {
      handler.post {
        entries.entries
          .filter { it.value.source == source }
          .map { it.key }
          .forEach { key -> entries.remove(key)?.let { destroyEntry(it, clearOwner = true) } }
        BrowserProfiles.invalidateSourceOwners(source)
        drainAdmission()
      }
      return "{}"
    }

    val closeSession = input.optString("closeSession")
    if (closeSession.isNotEmpty()) {
      val sessionKey = "$source\u0000$closeSession"
      closedMediaSessions.add(sessionKey)
      handler.post {
        entries.entries
          .filter { it.value.source == source && it.value.mediaSession == closeSession }
          .map { it.key }
          .forEach { key -> entries.remove(key)?.let { destroyEntry(it) } }
        handler.postDelayed({ closedMediaSessions.remove(sessionKey) }, 60_000L)
      }
      return "{}"
    }

    val cancelId = input.optString("cancelRequest")
    if (cancelId.isNotEmpty()) {
      if (activeRequests[cancelId]?.complete("""{"error":"CANCELLED"}""") != true) {
        earlyCancellations.add(cancelId)
        handler.postDelayed({ earlyCancellations.remove(cancelId) }, 60_000L)
      }
      return """{"error":"CANCELLED"}"""
    }

    if (closed) return """{"error":"CANCELLED"}"""

    val id = input.optString("requestId")
    val result = CompletableFuture<String>()
    if (id.isNotEmpty()) {
      activeRequests[id] = result
      if (earlyCancellations.remove(id)) result.complete("""{"error":"CANCELLED"}""")
    }

    try {
      if (result.isDone) return result.get()
      if (closed) return """{"error":"CANCELLED"}"""

      val deadline = AtomicLong(0L)
      val epoch = foregroundEpoch
      val mayRecover = input.optBoolean("foregroundRecovery") && !input.has("mediaSession")

      fun submit(retry: Boolean) {
        if (result.isDone || closed) {
          result.complete("""{"error":"CANCELLED"}""")
          return
        }
        if (retry && backgroundSince != 0L) {
          handler.postDelayed({ submit(true) }, 100L)
          return
        }
        val attempt = CompletableFuture<String>()
        result.thenAccept { attempt.complete(it) }
        attempt.thenAccept { raw ->
          val interrupted = mayRecover && !retry && (epoch != foregroundEpoch || backgroundSince != 0L)
          val code = if (interrupted) runCatching { JSONObject(raw).optString("error") }.getOrNull() else null
          if (!result.isDone && code in setOf("NETWORK", "CONNECTION", "RECEIVE_TIMEOUT", "TIMEOUT")) {
            handler.post { submit(true) }
          } else {
            result.complete(raw)
          }
        }
        execute(source, input, attempt, deadline)
      }

      if (!handler.post { submit(false) }) return """{"error":"NETWORK"}"""

      val hasAutoConfirmation = input.optJSONObject("confirmation")?.optJSONObject("auto") != null
      val reqTimeout = input.optLong("timeoutMs", 30_000L).coerceIn(5_000L, 60_000L)
      val hardBudget = maxOf(reqTimeout + 12_000L, if (hasAutoConfirmation) 55_000L else 45_000L)
      val hardLimit = SystemClock.elapsedRealtime() + hardBudget

      while (!result.isDone) {
        val until = deadline.get()
        val remaining = minOf(
          if (until == 0L) 250L else until - visibleTime(),
          hardLimit - SystemClock.elapsedRealtime(),
        )
        if (remaining <= 0L) {
          result.complete("""{"error":"TIMEOUT"}""")
          break
        }
        try {
          return result.get(remaining, TimeUnit.MILLISECONDS)
        } catch (_: java.util.concurrent.TimeoutException) {
          // Recheck foreground time budget.
        } catch (_: InterruptedException) {
          Thread.currentThread().interrupt()
          result.complete("""{"error":"CANCELLED"}""")
        }
      }
      return result.get()
    } finally {
      if (id.isNotEmpty()) activeRequests.remove(id, result)
    }
  }

  private fun execute(
    source: String,
    input: JSONObject,
    result: CompletableFuture<String>,
    deadline: AtomicLong,
  ) {
    if (result.isDone) return
    if (closed) {
      result.complete("""{"error":"CANCELLED"}""")
      return
    }
    try {
      val origin = input.getString("origin")
      val domains = input.optJSONArray("documentDomains")
        ?: input.optJSONArray("domains")
        ?: JSONArray()
      val host = Uri.parse(origin).host
      if (host.isNullOrBlank() || !allowedHost(host, domains)) {
        result.complete("""{"error":"BLOCKED"}""")
        return
      }

      val mediaSession = input.optString("mediaSession").takeIf { it.isNotEmpty() }
      if (mediaSession != null && closedMediaSessions.contains("$source\u0000$mediaSession")) {
        result.complete("""{"error":"CANCELLED"}""")
        return
      }

      val credentials = input.optString("credentials", "include").let {
        if (it in setOf("omit", "same-origin", "include")) it else "include"
      }
      val hasApiHeaders = hasApiRequestHeaders(input)
      val crossOriginFetch = run {
        val targetHost = runCatching { Uri.parse(input.optString("url")).host }.getOrNull()
        !targetHost.isNullOrBlank() && !targetHost.equals(host, ignoreCase = true)
      }
      val blankDocument = !input.optBoolean("allowDocument", true) ||
        (mediaSession == null && input.optString("redirect") == "error") ||
        credentials == "omit" ||
        (mediaSession == null && (hasApiHeaders || crossOriginFetch))

      val baseKey = "$source\u0000${origin.lowercase()}" + when {
        mediaSession != null -> "\u0000media:$mediaSession"
        credentials == "omit" -> "\u0000anon"
        blankDocument -> "\u0000blank"
        input.has("documentDomains") -> "\u0000image"
        else -> ""
      }

      val reset = input.optBoolean("resetContext")
      val old = entries[baseKey]
      if (reset && old != null) {
        if (old.inFlight > 0 || old.seeding) {
          if (admission.none { it.result === result }) {
            admission.addLast(Admission(source, input, result, deadline))
          }
          return
        }
        entries.remove(baseKey)
        destroyEntry(old, clearOwner = true)
      }

      val entry = entries[baseKey] ?: run {
        evictExcess()
        if (entries.size >= maxEntries) {
          if (admission.none { it.result === result }) {
            admission.addLast(Admission(source, input, result, deadline))
          }
          return
        }
        createEntry(baseKey, source, mediaSession, forceWipe = reset).also { entries[baseKey] = it }
      }

      entry.inFlight++
      entry.requests.add(result)
      entry.lastUsedAt = SystemClock.elapsedRealtime()

      val hasAutoConfirmation = input.optJSONObject("confirmation")?.optJSONObject("auto") != null
      val reqTimeout = input.optLong("timeoutMs", 30_000L).coerceIn(5_000L, 60_000L)
      val readBudget = maxOf(reqTimeout + 5_000L, if (hasAutoConfirmation) 45_000L else 35_000L)

      // Anonymous blank-document image/resource fetches can execute concurrently once the
      // same-origin blank document is ready, avoiding serialization stalls on image grids.
      val concurrentBlankFetch = blankDocument &&
        credentials == "omit" &&
        entry.ready &&
        !entry.loading &&
        !entry.seeding &&
        sameOriginReady(entry, origin, mediaSession, domains)

      result.whenComplete { _, _ ->
        handler.post {
          entry.requests.remove(result)
          val wasFirst = entry.reads.keys.firstOrNull() === result
          entry.reads.remove(result)
          entry.waiting.removeAll { it.result === result }
          finishEntry(entry)
          if (!wasFirst || entries[baseKey] !== entry) {
            drainAdmission()
            return@post
          }
          if (entry.loading) {
            entry.loading = false
            entry.ready = false
            entry.view.stopLoading()
          }
          startNext(entry)
          drainAdmission()
        }
      }

      if (concurrentBlankFetch) {
        deadline.compareAndSet(0L, visibleTime() + readBudget)
        fetch(
          entry,
          input,
          domains,
          result,
          allowConfirmation = false,
          allowChallenge = false,
          requestDeadline = deadline.get(),
        )
        return
      }

      entry.reads[result] = {
        deadline.compareAndSet(0L, visibleTime() + readBudget)
        startRead(entry, input, domains, blankDocument, result, deadline.get())
      }
      if (entry.reads.size == 1) startNext(entry)
    } catch (_: Exception) {
      result.complete("""{"error":"CONFIG"}""")
    }
  }

  private fun sameOriginReady(
    entry: Entry,
    origin: String,
    mediaSession: String?,
    domains: JSONArray,
  ): Boolean {
    if (!entry.ready) return false
    val originUri = runCatching { Uri.parse(origin) }.getOrNull() ?: return false
    val current = entry.view.url
    if (entry.blankDocument && (current == null || current == "about:blank")) {
      val base = entry.origin?.let { runCatching { Uri.parse(it) }.getOrNull() } ?: return false
      return base.scheme.equals("https", true) &&
        base.port in listOf(-1, 443) &&
        base.host.equals(originUri.host, true)
    }
    if (current == null) return false
    val cur = runCatching { Uri.parse(current) }.getOrNull() ?: return false
    return cur.scheme.equals("https", true) &&
      cur.port in listOf(-1, 443) &&
      (cur.host.equals(originUri.host, true) ||
        (mediaSession != null && allowedHost(cur.host.orEmpty(), domains)))
  }

  private fun startNext(entry: Entry) {
    if (closed || entry.seeding || entries[entry.key] !== entry) return
    val next = entry.reads.entries.firstOrNull() ?: return
    if (!next.key.isDone) next.value()
  }

  private fun startRead(
    entry: Entry,
    input: JSONObject,
    domains: JSONArray,
    blankDocument: Boolean,
    result: CompletableFuture<String>,
    deadline: Long,
  ) {
    try {
      entry.documentDomains = domains
      val mediaSession = entry.mediaSession
      val origin = input.getString("origin")
      val credentials = input.optString("credentials", "include").let {
        if (it in setOf("omit", "same-origin", "include")) it else "include"
      }
      val desiredUa = input.optString("userAgent").takeIf { it.isNotBlank() } ?: defaultCleanUa
      if (desiredUa != entry.userAgent) {
        entry.view.settings.userAgentString = desiredUa
        entry.userAgent = desiredUa
        entry.ready = false
      }
      val cookies = if (credentials == "omit") null else input.optJSONArray("cookies")
      injectCookies(entry, cookies, domains, credentials, result) {
        if (closed || result.isDone) return@injectCookies
        val task = PageTask(
          domains,
          result,
          {
            when {
              mediaSession == null -> readDocumentOrFetch(
                entry,
                input,
                domains,
                result,
                minOf(visibleTime() + 25_000L, deadline - 2_000L),
                deadline,
              )
              entry.ready && entry.mediaReadyGeneration == entry.generation -> fetch(
                entry,
                input,
                domains,
                result,
                allowConfirmation = false,
                allowChallenge = false,
                requestDeadline = deadline,
              )
              else -> waitForMediaDocument(entry, input, domains, result, deadline)
            }
          },
          { err -> result.complete("""{"error":"$err"}""") },
        )
        val originUri = Uri.parse(origin)
        val sameOrigin = sameOriginReady(entry, origin, mediaSession, domains)
        val loadingSameOrigin = entry.loading && entry.origin?.let { loadingUrl ->
          Uri.parse(loadingUrl).host.equals(originUri.host, true)
        } == true

        when {
          sameOrigin && mediaSession == null && input.optBoolean("document") && canReadDocument(input) ->
            navigateForTask(entry, input.getString("url"), task)
          sameOrigin -> task.run()
          loadingSameOrigin -> entry.waiting += task
          else -> {
            val navTarget = when {
              mediaSession != null -> origin.trimEnd('/') + "/robots.txt"
              canReadDocument(input) -> input.optString("url")
              else -> origin
            }
            navigateForTask(entry, navTarget, task, blankDocument = blankDocument)
          }
        }
      }
    } catch (_: Exception) {
      result.complete("""{"error":"CONFIG"}""")
    }
  }

  private fun injectCookies(
    entry: Entry,
    cookies: JSONArray?,
    domains: JSONArray,
    credentials: String,
    result: CompletableFuture<String>,
    onDone: () -> Unit,
  ) {
    val manager = cookieManagerFor(entry)

    fun applySeedCookies() {
      if (closed || entries[entry.key] !== entry) return
      if (credentials == "omit") {
        onDone()
        return
      }
      val signature = cookies?.toString().orEmpty()
      if (signature == entry.lastSeedSignature) {
        onDone()
        return
      }
      val clearing = cookies == null || cookies.length() == 0
      fun seeded(success: Boolean) {
        if (closed || entries[entry.key] !== entry) return
        runCatching { manager.flush() }
        entry.seeding = false
        if (success) {
          // Force a fresh document navigation when cookies were cleared; post-verification
          // entries already have ready=false from requireConfirmation().
          if (clearing && entry.lastSeedSignature != null) {
            entry.ready = false
          }
          entry.lastSeedSignature = signature
        } else {
          entry.lastSeedSignature = null
        }
        when {
          entry.reads.keys.firstOrNull() !== result -> startNext(entry)
          result.isDone -> return
          !success -> result.complete("""{"error":"NETWORK"}""")
          else -> onDone()
        }
      }

      if (cookies == null || cookies.length() == 0) {
        if (entry.profile != null) {
          entry.seeding = true
          try {
            manager.removeAllCookies { seeded(true) }
          } catch (_: RuntimeException) {
            seeded(false)
          }
        } else {
          entry.lastSeedSignature = signature
          onDone()
        }
        return
      }

      val items = buildList {
        for (i in 0 until cookies.length()) {
          val row = cookies.optJSONObject(i) ?: continue
          val url = row.optString("url")
          val header = row.optString("header")
          val uri = runCatching { Uri.parse(url) }.getOrNull() ?: continue
          if (uri.scheme.equals("https", true) && allowedHost(uri.host.orEmpty(), domains) && header.isNotEmpty()) {
            add(url to header)
          }
        }
      }
      if (items.isEmpty()) {
        entry.lastSeedSignature = signature
        onDone()
        return
      }
      var remaining = items.size
      var appliedCount = 0
      entry.seeding = true
      fun applied(success: Boolean) {
        if (success) appliedCount++
        remaining--
        if (remaining == 0) seeded(appliedCount > 0)
      }
      for ((url, header) in items) {
        try {
          manager.setCookie(url, header) { applied(it) }
        } catch (_: RuntimeException) {
          applied(false)
        }
      }
    }

    if (entry.needsProfileWipe && entry.profile != null) {
      entry.needsProfileWipe = false
      entry.seeding = true
      entry.lastSeedSignature = null
      entry.ready = false
      if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
        runCatching { WebViewCompat.getProfile(entry.view).webStorage.deleteAllData() }
      }
      runCatching { entry.view.clearCache(true) }
      runCatching { entry.view.clearFormData() }
      try {
        manager.removeAllCookies {
          if (closed || entries[entry.key] !== entry) return@removeAllCookies
          runCatching { manager.flush() }
          entry.seeding = false
          when {
            entry.reads.keys.firstOrNull() !== result -> startNext(entry)
            result.isDone -> return@removeAllCookies
            else -> applySeedCookies()
          }
        }
      } catch (_: RuntimeException) {
        entry.seeding = false
        applySeedCookies()
      }
      return
    }

    applySeedCookies()
  }

  private fun documentKey(url: String): String = url.substringBefore('#')

  private fun navigateForTask(
    entry: Entry,
    targetUrl: String,
    task: PageTask,
    blankDocument: Boolean = false,
  ) {
    val resolvedTarget = if (blankDocument) {
      val uri = runCatching { Uri.parse(targetUrl) }.getOrNull()
      val host = uri?.host
      if (uri != null && uri.scheme.equals("https", true) && !host.isNullOrBlank()) {
        "https://$host$BLANK_DOCUMENT_PATH"
      } else {
        targetUrl
      }
    } else {
      targetUrl
    }
    val switching = entry.origin != null
    entry.mediaReadyGeneration = -1
    entry.origin = resolvedTarget
    entry.documentRequest = resolvedTarget
    entry.navigationUrl = resolvedTarget
    entry.documentStatus = 200
    entry.documentStatuses.remove(documentKey(resolvedTarget))
    entry.documentConsumed = false
    entry.blankDocument = blankDocument
    entry.refreshing = false
    entry.ready = false
    entry.loading = true
    entry.waiting += task
    if (switching) entry.view.stopLoading()
    // Use a real HTTPS virtual document (/.park-read intercepted locally in shouldInterceptRequest)
    // instead of loadDataWithBaseURL so Chromium assigns a true first-party Origin & SiteForCookies
    // for same-site CORS and credentialed same-origin fetches.
    entry.view.loadUrl(resolvedTarget)
  }

  private fun drainWaiting(entry: Entry, failCode: String? = null) {
    if (entry.waiting.isEmpty()) return
    val tasks = entry.waiting.toList()
    entry.waiting.clear()
    for (task in tasks) {
      if (task.result.isDone) continue
      if (failCode == null) task.run() else task.fail(failCode)
    }
  }

  private fun finishEntry(entry: Entry) {
    entry.inFlight = (entry.inFlight - 1).coerceAtLeast(0)
    entry.lastUsedAt = SystemClock.elapsedRealtime()
    scheduleReap()
    drainAdmission()
  }

  private fun drainAdmission() {
    if (closed || drainingAdmission) return
    drainingAdmission = true
    try {
      while (admission.isNotEmpty()) {
        evictExcess()
        if (entries.size >= maxEntries) break
        val next = admission.removeFirst()
        if (!next.result.isDone) execute(next.source, next.input, next.result, next.deadline)
      }
    } finally {
      drainingAdmission = false
    }
  }

  private fun evictExcess() {
    if (entries.size < maxEntries) return
    val candidate = entries.values.firstOrNull { it.inFlight == 0 && !it.loading }
    if (candidate != null) {
      entries.remove(candidate.key)
      destroyEntry(candidate)
    }
  }

  private fun reapIdle() {
    val now = SystemClock.elapsedRealtime()
    val it = entries.entries.iterator()
    while (it.hasNext()) {
      val candidate = it.next().value
      if (candidate.inFlight == 0 && !candidate.loading && now - candidate.lastUsedAt >= idleEvictMs) {
        it.remove()
        destroyEntry(candidate)
      }
    }
    drainAdmission()
    scheduleReap()
  }

  private fun scheduleReap() {
    handler.removeCallbacks(reapRunnable)
    if (closed) return
    val oldest = entries.values
      .filter { it.inFlight == 0 && !it.loading }
      .minOfOrNull { it.lastUsedAt } ?: return
    handler.postDelayed(reapRunnable, (oldest + idleEvictMs - SystemClock.elapsedRealtime()).coerceAtLeast(1L))
  }

  private fun destroyEntry(entry: Entry, clearOwner: Boolean = false) {
    drainWaiting(entry, failCode = "CANCELLED")
    entry.requests.toList().forEach { it.complete("""{"error":"CANCELLED"}""") }
    entry.requests.clear()
    entry.reads.clear()
    entry.loading = false
    entry.ready = false
    val shouldClear = clearOwner || entry.key.endsWith("\u0000anon")
    if (shouldClear && entry.profile != null && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      runCatching {
        val p = WebViewCompat.getProfile(entry.view)
        p.cookieManager.removeAllCookies(null)
        p.cookieManager.flush()
        p.webStorage.deleteAllData()
      }
    }
    runCatching { entry.view.stopLoading() }
    runCatching { entry.view.loadUrl("about:blank") }
    (entry.view.parent as? ViewGroup)?.removeView(entry.view)
    runCatching { entry.view.destroy() }
    BrowserProfiles.release(entry.profile, context, clearOwner = shouldClear)
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun createEntry(
    entryKey: String,
    source: String,
    mediaSession: String?,
    forceWipe: Boolean = false,
  ): Entry {
    val view = WebView(context)
    val isAnon = entryKey.endsWith("\u0000anon")
    val parts = entryKey.split('\u0000')
    val originHost = parts.getOrNull(1)
      ?.let { runCatching { Uri.parse(it).host?.lowercase() }.getOrNull() }
      .orEmpty()
    val bucket = "$source\u0000$originHost\u0000${if (isAnon) "anon" else "auth"}"
    val lease = BrowserProfiles.openSlot(view, bucket, anonymous = isAnon, forceWipe = forceWipe)
    val profile = lease?.name
    lateinit var entry: Entry

    view.visibility = View.VISIBLE
    view.alpha = 0.01f
    view.isClickable = false
    view.isFocusable = false
    view.isFocusableInTouchMode = false
    view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    view.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      allowContentAccess = false
      allowFileAccess = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      userAgentString = defaultCleanUa
    }

    val cm = if (profile != null && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      WebViewCompat.getProfile(view).cookieManager
    } else {
      CookieManager.getInstance()
    }
    cm.setAcceptCookie(true)
    // Allow same-site subdomain / partitioned cookies (e.g. www.fanbox.cc -> api.fanbox.cc, __cf_bm)
    // inside this source's isolated profile, while keeping anonymous (credentials == "omit") entries strict.
    cm.setAcceptThirdPartyCookies(view, !entryKey.endsWith("\u0000anon"))

    view.addJavascriptInterface(object {
      @JavascriptInterface
      fun finish(token: String, payload: String) {
        handler.post {
          pendingTasks.remove(token)?.invoke(payload)
            ?: pending.remove(token)?.complete(payload)
        }
      }
    }, "__parkFetchBridge")

    view.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
      ): WebResourceResponse? {
        if (request.isForMainFrame) {
          val reqUri = request.url
          entry.documentStatuses.remove(documentKey(reqUri.toString()))
          if (entry.blankDocument &&
            reqUri.scheme.equals("https", true) &&
            reqUri.path == BLANK_DOCUMENT_PATH &&
            reqUri.query == null
          ) {
            val html = "<!doctype html><html><head><meta charset=\"utf-8\"><title></title></head><body></body></html>"
            return WebResourceResponse(
              "text/html",
              "UTF-8",
              200,
              "OK",
              mapOf("Cache-Control" to "no-store"),
              html.toByteArray(Charsets.UTF_8).inputStream(),
            )
          }
        }
        return null
      }

      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
        entry.generation++
        entry.navigationUrl = url
        entry.documentStatus = entry.documentStatuses[documentKey(url)] ?: 200
        if (!entry.loading && entry.ready) {
          entry.refreshing = true
          entry.ready = false
          if (entry.documentRequest == null || entry.documentConsumed) {
            entry.documentConsumed = true
          }
        }
      }

      override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        response: WebResourceResponse,
      ) {
        if (request.isForMainFrame) {
          val key = documentKey(request.url.toString())
          entry.documentStatuses[key] = response.statusCode
          if (entry.navigationUrl?.let(::documentKey) == key || entry.loading) {
            entry.documentStatus = response.statusCode
          }
        }
      }

      override fun onPageFinished(view: WebView, url: String) {
        if (url != view.url || entries[entry.key] !== entry) return
        entry.documentStatuses[documentKey(url)]?.let { entry.documentStatus = it }
        if (entry.refreshing && !entry.loading) {
          if (view.url != url) return
          val current = Uri.parse(url)
          entry.refreshing = false
          entry.ready = current.scheme == "https" &&
            current.port in listOf(-1, 443) &&
            current.userInfo == null &&
            allowedHost(current.host.orEmpty(), entry.documentDomains)
          if (!entry.ready) {
            view.stopLoading()
            entry.requests.toList().forEach { it.complete("""{"error":"BLOCKED"}""") }
          }
          return
        }
        if (!entry.loading) return
        val domains = entry.waiting.firstOrNull()?.domains ?: entry.documentDomains
        val blankOk = entry.blankDocument && (url == "about:blank" || url == entry.origin)
        if (blankOk || allowedHost(Uri.parse(url).host.orEmpty(), domains)) {
          entry.loading = false
          entry.ready = true
          drainWaiting(entry)
        } else {
          entry.loading = false
          entry.ready = false
          view.stopLoading()
          drainWaiting(entry, failCode = "BLOCKED")
        }
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError,
      ) {
        if (!request.isForMainFrame || (!entry.loading && !entry.refreshing)) return
        if (entries[entry.key] !== entry || request.url.toString() != entry.navigationUrl) return
        val refreshFailed = entry.refreshing
        entry.refreshing = false
        entry.loading = false
        entry.ready = false
        view.stopLoading()
        val code = when (error.errorCode) {
          ERROR_HOST_LOOKUP -> "DNS"
          ERROR_CONNECT, ERROR_IO -> "CONNECTION"
          ERROR_TIMEOUT -> "RECEIVE_TIMEOUT"
          ERROR_FAILED_SSL_HANDSHAKE -> "BLOCKED"
          else -> "NETWORK"
        }
        drainWaiting(entry, failCode = code)
        if (refreshFailed) {
          entry.requests.toList().forEach { it.complete("""{"error":"$code"}""") }
        }
      }

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url.toString()
        if (!request.isForMainFrame && (url == "about:blank" || url == "about:srcdoc")) return false
        if (!request.isForMainFrame && isCloudflareChallengeResource(url)) return false
        val host = request.url.host.orEmpty()
        val domains = entry.waiting.firstOrNull()?.domains ?: entry.documentDomains
        return request.url.scheme != "https" ||
          request.url.port.let { it != -1 && it != 443 } ||
          request.url.userInfo != null ||
          !allowedHost(host, domains)
      }

      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        if (entries[entryKey] === entry) entries.remove(entryKey)
        destroyEntry(entry)
        return true
      }
    }

    entry = Entry(
      entryKey,
      source,
      mediaSession,
      view,
      profile,
      needsProfileWipe = lease?.needsWipe == true,
      userAgent = defaultCleanUa,
    )
    mount(view)
    return entry
  }

  private fun allowedHost(host: String, domains: JSONArray?): Boolean {
    if (host.isBlank() || domains == null) return false
    return (0 until domains.length()).any {
      val domain = domains.optString(it).trim('.').lowercase()
      domain.isNotEmpty() && (host.equals(domain, true) || host.endsWith(".$domain", true))
    }
  }

  private fun hasApiRequestHeaders(input: JSONObject): Boolean {
    val headers = input.optJSONObject("headers") ?: return false
    val keys = headers.keys()
    while (keys.hasNext()) {
      val rawKey = keys.next()
      val key = rawKey.lowercase()
      val value = headers.optString(rawKey).lowercase()
      if (key.startsWith("x-") || key == "authorization" || key == "content-type" ||
        (key == "accept" && value.contains("json"))
      ) {
        return true
      }
    }
    return false
  }

  private fun canReadDocument(input: JSONObject): Boolean {
    if (input.optString("redirect") == "error") return false
    val originHost = runCatching { Uri.parse(input.optString("origin")).host }.getOrNull()
    val targetHost = runCatching { Uri.parse(input.optString("url")).host }.getOrNull()
    if (!originHost.isNullOrBlank() && !targetHost.isNullOrBlank() && !originHost.equals(targetHost, true)) {
      return false
    }
    if (!input.optBoolean("allowDocument", true) ||
      input.optBoolean("hasSiteHeaders") ||
      input.optString("method", "GET") != "GET" ||
      !input.isNull("body") ||
      input.optString("responseType") == "base64" ||
      input.optString("credentials", "include") == "omit"
    ) {
      return false
    }
    val headers = input.optJSONObject("headers") ?: return true
    val keys = headers.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      val value = headers.optString(key)
      if (!key.equals("accept", true) || !value.contains("text/html", true)) return false
    }
    return true
  }

  private val firewallCheck = """
    function firewallBlocked(status, html) {
      return status === 403 && /cf-error-details/i.test(html) &&
        /you have been blocked|why have i been blocked|error(?:\s+code)?[\s:]*10(?:0[69]|20)\b/i.test(html.replace(/<[^>]+>/g, ' '));
    }
    function verificationTitle(title, html) {
      if (/cf-error-details/i.test(html) &&
          /you have been blocked|why have i been blocked|error(?:\s+code)?[\s:]*10(?:0[69]|20)\b/i.test(html.replace(/<[^>]+>/g, ' '))) {
        return false;
      }
      return /^(?:Just a moment(?:\.{3}|…)?\s*$|Attention Required!?\s*\|\s*Cloudflare\b)/i.test(title.trim()) ||
        (/cloudflare/i.test(html) && /^(?:请稍候|請稍候|请稍等|請稍等|しばらくお待ちください|잠시만 기다리세요|Un momento|Einen Moment|Один момент|لحظة واحدة)[\s.…!！]*$/i.test(title.trim()));
    }
    function activeGate(doc, selector, readySelector) {
      const gates = [...doc.querySelectorAll(selector)];
      if (gates.length === 0) return false;
      if (!readySelector || !doc.querySelector(readySelector)) return true;
      const view = doc.defaultView;
      return gates.some(gate => {
        if (gate.closest('[hidden]') || gate.style.display === 'none') return false;
        if (view && typeof view.getComputedStyle === 'function') {
          const style = view.getComputedStyle(gate);
          if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) return false;
        }
        if (view && typeof gate.getClientRects === 'function') {
          const rects = gate.getClientRects();
          if (rects && rects.length === 0) return false;
        }
        return true;
      });
    }
    function embeddedTurnstile(doc, html, readySelector) {
      if (!doc) return false;
      const selector = 'iframe[src^="https://challenges.cloudflare.com/"], .cf-turnstile, input[name="cf-turnstile-response"]';
      const hasMarker = /challenges\.cloudflare\.com\/turnstile|\bcf-turnstile\b|name\s*=\s*["']cf-turnstile-response["']/i.test(html) ||
        !!doc.querySelector(selector);
      if (!hasMarker) return false;
      if (readySelector) {
        try { if (doc.querySelector(readySelector)) return false; } catch (_) {}
      }
      const widgets = [...doc.querySelectorAll(selector)];
      const view = doc.defaultView;
      const anyVisible = widgets.length === 0 || widgets.some(el => {
        if (el.tagName === 'INPUT' && el.type === 'hidden') return true;
        if (el.closest('[hidden]') || el.style?.display === 'none') return false;
        if (view && typeof view.getComputedStyle === 'function') {
          const style = view.getComputedStyle(el);
          if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) return false;
        }
        return true;
      });
      if (!anyVisible) return false;
      const bodyText = (doc.body && (doc.body.innerText || doc.body.textContent) || '').replace(/\s+/g, ' ').trim();
      const richMedia = doc.querySelectorAll('article, video, audio').length;
      const links = doc.querySelectorAll('a[href]').length;
      return bodyText.length < 1500 && richMedia === 0 && links < 25;
    }
  """.trimIndent()

  private fun completeBlocked(input: JSONObject, result: CompletableFuture<String>) {
    result.complete(
      JSONObject()
        .put("status", 403)
        .put("url", input.getString("url"))
        .put("headers", JSONObject())
        .put("bodyBase64", "")
        .put("firewallBlocked", true)
        .toString(),
    )
  }

  private fun requireConfirmation(input: JSONObject, result: CompletableFuture<String>, status: Int) {
    result.complete(
      JSONObject()
        .put("status", status)
        .put("url", input.getString("url"))
        .put("headers", JSONObject())
        .put("bodyBase64", "")
        .put("confirmationRequired", true)
        .toString(),
    )
  }

  private fun runDeclarativeConfirmation(
    entry: Entry,
    targetUrl: String,
    conf: JSONObject,
    timeoutMs: Long,
    isCancelled: () -> Boolean,
    onDone: (Boolean) -> Unit,
  ) {
    val script = confirmationScriptProvider()?.takeIf { it.isNotBlank() }
    if (script == null) {
      onDone(false)
      return
    }
    val deadline = visibleTime() + timeoutMs
    var submittedGeneration: Long? = null
    var submissions = 0
    val maxSubmissions = 4
    var stableUrl: String? = null
    var stableSince = 0L
    val rule = JSONObject.quote(conf.toString())
    val address = JSONObject.quote(targetUrl)

    var finished = false
    val timeout = object : Runnable {
      override fun run() {
        if (!finished) {
          if (isCancelled() || visibleTime() >= deadline) {
            finished = true
            onDone(false)
          } else {
            val remaining = (deadline - visibleTime()).coerceAtLeast(100L)
            handler.postDelayed(this, remaining)
          }
        }
      }
    }

    fun finish(success: Boolean) {
      if (finished) return
      finished = true
      handler.removeCallbacks(timeout)
      onDone(success)
    }

    fun expired() = finished || isCancelled() || visibleTime() >= deadline

    fun documentGeneration(): Long? =
      entry.generation.takeIf { entry.ready && !entry.refreshing && entry.documentStatus in 200..299 }

    fun step() {
      if (expired()) return finish(false)
      val generation = documentGeneration()
      val url = entry.view.url
      if (generation == null || url == null) {
        stableUrl = null
        handler.postDelayed(::step, 250L)
        return
      }
      val alreadySubmitted = submittedGeneration == generation || submissions >= maxSubmissions
      entry.view.evaluateJavascript("$script(JSON.parse($rule), $address, $alreadySubmitted)") { raw ->
        if (expired()) return@evaluateJavascript finish(false)
        val state = raw?.trim('"')
        val changed = generation != documentGeneration() || entry.view.url != url
        if (state == "SUBMITTED") {
          submittedGeneration = generation
          submissions++
        } else if (state == null || state == "null" || changed) {
          submittedGeneration = generation
        }
        if (!changed &&
          state?.startsWith("READY:") == true &&
          Uri.parse(url).scheme.equals("https", true) &&
          confirmationStateReady(entry, url, conf)
        ) {
          val marker = "$generation:$url:$state"
          if (stableUrl != marker) {
            stableUrl = marker
            stableSince = visibleTime()
          }
          if (visibleTime() - stableSince >= 500L) {
            finish(!expired())
            return@evaluateJavascript
          }
        } else {
          stableUrl = null
        }
        handler.postDelayed(::step, if (state == "SUBMITTED") 350L else 250L)
      }
    }

    handler.postDelayed(timeout, timeoutMs)
    step()
  }

  private fun waitForMediaDocument(
    entry: Entry,
    input: JSONObject,
    domains: JSONArray,
    result: CompletableFuture<String>,
    requestDeadline: Long,
  ) {
    val deadline = minOf(visibleTime() + 15_000L, requestDeadline - 2_000L)
    var stableSince = 0L
    var stableGeneration = -1L

    fun poll() {
      if (closed || result.isDone) return
      if (visibleTime() >= deadline) {
        entry.ready = false
        result.complete("""{"error":"TIMEOUT"}""")
        return
      }
      val generation = entry.generation
      entry.view.evaluateJavascript(
        """(() => {
          $firewallCheck
          const html = document.documentElement?.outerHTML || '';
          if (firewallBlocked(${entry.documentStatus}, html)) return 403;
          if (document.readyState !== 'complete' || !html.length) return false;
          if (verificationTitle(document.title, html) || document.querySelector('#challenge-form,#cf-challenge-running') ||
              /(?:window\.)?_cf_chl_opt\s*=/i.test(html) || embeddedTurnstile(document, html, '')) return 'confirm';
          return true;
        })()""",
      ) { raw ->
        if (closed || result.isDone) return@evaluateJavascript
        if (raw == "403" && generation == entry.generation) {
          entry.ready = false
          completeBlocked(input, result)
          return@evaluateJavascript
        }
        if (generation == entry.generation && entry.ready && raw == "\"confirm\"") {
          entry.ready = false
          requireConfirmation(input, result, entry.documentStatus)
          return@evaluateJavascript
        }
        val missingBootstrap = entry.documentStatus == 404 &&
          entry.view.url == entry.documentRequest &&
          entry.documentRequest == input.getString("origin").trimEnd('/') + "/robots.txt"
        if (generation == entry.generation && entry.ready && entry.documentStatus >= 400 && !missingBootstrap) {
          entry.ready = false
          result.complete(
            JSONObject()
              .put("status", entry.documentStatus)
              .put("url", input.getString("url"))
              .put("headers", JSONObject())
              .put("bodyBase64", "")
              .toString(),
          )
          return@evaluateJavascript
        }
        if (raw == "true" && generation == entry.generation && entry.ready) {
          if (stableGeneration != generation) {
            stableGeneration = generation
            stableSince = 0L
          }
          if (stableSince == 0L) stableSince = SystemClock.elapsedRealtime()
          if (SystemClock.elapsedRealtime() - stableSince >= 300L) {
            entry.mediaReadyGeneration = generation
            fetch(entry, input, domains, result, allowConfirmation = false, allowChallenge = false, requestDeadline = requestDeadline)
            return@evaluateJavascript
          }
        } else {
          stableSince = 0L
        }
        handler.postDelayed(::poll, 200L)
      }
    }
    poll()
  }

  private fun readDocumentOrFetch(
    entry: Entry,
    input: JSONObject,
    domains: JSONArray,
    result: CompletableFuture<String>,
    until: Long,
    requestDeadline: Long,
    stableGeneration: Long = -1L,
  ) {
    if (closed || result.isDone || entries[entry.key] !== entry) return

    fun pending(stable: Long = -1L) {
      if (visibleTime() >= until) {
        result.complete("""{"error":"RECEIVE_TIMEOUT"}""")
        return
      }
      handler.postDelayed(
        { readDocumentOrFetch(entry, input, domains, result, until, requestDeadline, stable) },
        if (stable < 0) 200L else 350L,
      )
    }

    if (entry.refreshing || backgroundSince != 0L) {
      pending()
      return
    }

    fun fallback() = fetch(
      entry,
      input,
      domains,
      result,
      allowConfirmation = input.optBoolean("allowConfirmation", true),
      allowChallenge = input.optBoolean("allowChallenge", true),
      requestDeadline = requestDeadline,
    )

    if (!canReadDocument(input) || entry.documentConsumed || entry.documentRequest != input.optString("url") || !entry.ready) {
      fallback()
      return
    }

    val generation = entry.generation
    val currentUrl = entry.view.url ?: run {
      fallback()
      return
    }
    val status = entry.documentStatuses[documentKey(currentUrl)] ?: entry.documentStatus
    val conf = input.optJSONObject("confirmation")
    val gate = conf?.optString("selector").orEmpty()
    val readySelector = conf?.optString("readySelector").orEmpty()

    val script = """(() => {
      if (document.readyState !== 'complete') return 'LOADING';
      if (document.contentType !== 'text/html') return null;
      $firewallCheck
      const html = document.documentElement?.outerHTML || '';
      if (firewallBlocked($status, html)) return 403;
      if (/(?:window\.)?_cf_chl_opt\s*=|\bid\s*=\s*["'](?:challenge-form|cf-challenge-running)["']/i.test(html) ||
          verificationTitle(document.title, html)) return 'CONFIRM';
      const gate = ${JSONObject.quote(gate)};
      try {
        const ready = ${JSONObject.quote(readySelector)};
        const hasReady = !!(ready && document.querySelector(ready));
        if (!hasReady && embeddedTurnstile(document, html, '')) return 'TURNSTILE';
        if (gate && activeGate(document, gate, ready)) return 'GATE';
        if ($status >= 200 && $status < 300 && ready && !hasReady) return 'LOADING';
      } catch { return 'CONFIG'; }
      const bytes = new TextEncoder().encode(html);
      if (bytes.length > 16777216) return 'LIMIT';
      let raw = '';
      for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return JSON.stringify({
        status: $status,
        url: location.href,
        headers: {'content-type': 'text/html; charset=utf-8'},
        _hiddenGate: !!(gate && document.querySelector(gate)),
        bodyBase64: btoa(raw)
      });
    })()""".trimIndent()

    entry.view.evaluateJavascript(script) { raw ->
      if (result.isDone) return@evaluateJavascript
      if (raw == "403" && entry.generation == generation && entry.view.url == currentUrl) {
        entry.ready = false
        entry.documentConsumed = true
        completeBlocked(input, result)
        return@evaluateJavascript
      }
      val payload = runCatching { JSONTokener(raw).nextValue() as? String }.getOrNull()
      if (generation != entry.generation || entry.view.url != currentUrl || entry.refreshing) {
        pending()
        return@evaluateJavascript
      }
      // Never click, solve, or wait out Cloudflare / CAPTCHA challenges; report immediately
      // so the app prompts the user to complete manual verification in a visible WebView.
      if (payload == "CONFIRM" || payload == "TURNSTILE") {
        entry.ready = false
        entry.documentConsumed = true
        requireConfirmation(input, result, status)
        return@evaluateJavascript
      }
      if (payload == "GATE") {
        val allowConfirmation = input.optBoolean("allowConfirmation", true)
        val autoConf = conf?.takeIf { it.optJSONObject("auto") != null }
        val remaining = requestDeadline - visibleTime() - 2_000L
        if (allowConfirmation && autoConf != null && remaining >= 4_000L) {
          val isMultiStage = autoConf.optJSONObject("auto")?.optJSONObject("questionnaire") != null
          val budget = remaining.coerceAtMost(if (isMultiStage) 24_000L else 18_000L)
          runDeclarativeConfirmation(
            entry,
            currentUrl,
            autoConf,
            timeoutMs = budget,
            isCancelled = { closed || result.isDone || entries[entry.key] !== entry },
          ) { confirmed ->
            if (!closed && !result.isDone) {
              if (confirmed) {
                entry.documentConsumed = true
                fetch(
                  entry,
                  input,
                  domains,
                  result,
                  allowConfirmation = false,
                  allowChallenge = input.optBoolean("allowChallenge", true),
                  requestDeadline = requestDeadline,
                )
              } else {
                entry.ready = false
                entry.documentConsumed = true
                requireConfirmation(input, result, status)
              }
            }
          }
        } else {
          entry.ready = false
          entry.documentConsumed = true
          requireConfirmation(input, result, status)
        }
        return@evaluateJavascript
      }
      if (payload == "LOADING") {
        pending()
        return@evaluateJavascript
      }
      if (entry.generation == generation && entry.view.url == currentUrl && (payload == "CONFIG" || payload == "LIMIT")) {
        result.complete(JSONObject().put("error", payload).toString())
        return@evaluateJavascript
      }
      val value = payload?.let { runCatching { JSONObject(it) }.getOrNull() }
      if (entry.generation != generation || entry.view.url != currentUrl || value?.optString("url") != currentUrl) {
        fallback()
        return@evaluateJavascript
      }
      if (value.remove("_hiddenGate") == true && conf != null && !confirmationStateReady(entry, currentUrl, conf)) {
        entry.ready = false
        entry.documentConsumed = true
        requireConfirmation(input, result, status)
        return@evaluateJavascript
      }
      if (status == 403 || status == 503) {
        entry.documentConsumed = true
        fetch(
          entry,
          input,
          domains,
          result,
          allowConfirmation = input.optBoolean("allowConfirmation", true),
          allowChallenge = input.optBoolean("allowChallenge", true),
          initialRecovery = true,
          requestDeadline = requestDeadline,
        )
        return@evaluateJavascript
      }
      if (status in 200..299 && stableGeneration != generation) {
        pending(generation)
        return@evaluateJavascript
      }
      entry.documentConsumed = true
      runCatching {
        value.put("cookies", JSONArray(extractSessionCookies(entry, currentUrl)))
        value.put("userAgent", entry.view.settings.userAgentString)
      }
      result.complete(value.toString())
    }
  }

  private fun fetch(
    entry: Entry,
    input: JSONObject,
    domains: JSONArray,
    result: CompletableFuture<String>,
    allowConfirmation: Boolean,
    allowChallenge: Boolean = true,
    initialRecovery: Boolean = false,
    requestDeadline: Long = visibleTime() + 35_000L,
  ) {
    val token = UUID.randomUUID().toString()
    val credentials = input.optString("credentials", "include").let {
      if (it in setOf("omit", "same-origin", "include")) it else "include"
    }
    val redirect = if (input.optString("redirect") == "error") "manual" else "follow"
    val maxBytes = input.optInt("maxBytes", 16 * 1024 * 1024).coerceIn(1, 32 * 1024 * 1024)
    val timeoutMs = input.optLong("timeoutMs", 30_000L).coerceIn(1_000L, 45_000L)
    val confirmation = if (input.optString("method", "GET") == "GET") {
      input.optJSONObject("confirmation")?.takeIf { it.optJSONObject("auto") != null }
    } else {
      null
    }

    pending[token] = result
    val requestGeneration = entry.generation
    val responseDomains = input.optJSONArray("domains") ?: domains

    pendingTasks[token] = handleResponse@{ payload ->
      if (!closed && !result.isDone) {
        if (entry.generation != requestGeneration || entries[entry.key] !== entry) {
          result.complete("""{"error":"CONNECTION"}""")
          return@handleResponse
        }
        val obj = runCatching { JSONObject(payload) }.getOrNull()
        if (obj != null && obj.optBoolean("_needsChallenge")) {
          // Never attempt to bypass or wait out challenges; surface confirmation immediately.
          entry.ready = false
          entry.documentConsumed = true
          requireConfirmation(input, result, obj.optInt("status", 403))
        } else if (obj != null && obj.optBoolean("_needsConfirmation") && confirmation != null && !allowConfirmation) {
          result.complete(
            JSONObject()
              .put("status", obj.optInt("status", 200))
              .put("url", obj.optString("url"))
              .put("headers", JSONObject().put("content-type", "text/html"))
              .put("bodyBase64", "")
              .put("confirmationRequired", true)
              .toString(),
          )
        } else if (obj != null && obj.optBoolean("_needsConfirmation") && confirmation != null) {
          val gateUrl = obj.optString("url")
          val gateUri = runCatching { Uri.parse(gateUrl) }.getOrNull()
          val remaining = requestDeadline - visibleTime() - 2_000L
          if (remaining < 4_000L || gateUri == null || !gateUri.scheme.equals("https", true) ||
            !allowedHost(gateUri.host.orEmpty(), domains)
          ) {
            entry.ready = false
            entry.documentConsumed = true
            requireConfirmation(input, result, obj.optInt("status", 200))
            return@handleResponse
          }
          val confirmTask = PageTask(
            domains,
            result,
            {
              val left = requestDeadline - visibleTime() - 2_000L
              if (left < 4_000L) {
                entry.ready = false
                entry.documentConsumed = true
                requireConfirmation(input, result, obj.optInt("status", 200))
                return@PageTask
              }
              val isMultiStage = confirmation.optJSONObject("auto")?.optJSONObject("questionnaire") != null
              val budget = left.coerceAtMost(if (isMultiStage) 24_000L else 18_000L)
              runDeclarativeConfirmation(
                entry,
                gateUrl,
                confirmation,
                timeoutMs = budget,
                isCancelled = { closed || result.isDone || entries[entry.key] !== entry },
              ) { confirmed ->
                if (!closed && !result.isDone) {
                  if (confirmed) {
                    fetch(
                      entry,
                      input,
                      domains,
                      result,
                      allowConfirmation = false,
                      allowChallenge = allowChallenge,
                      requestDeadline = requestDeadline,
                    )
                  } else {
                    entry.ready = false
                    entry.documentConsumed = true
                    requireConfirmation(input, result, obj.optInt("status", 200))
                  }
                }
              }
            },
            { _ ->
              if (!closed && !result.isDone) {
                fetch(
                  entry,
                  input,
                  domains,
                  result,
                  allowConfirmation = false,
                  allowChallenge = allowChallenge,
                  requestDeadline = requestDeadline,
                )
              }
            },
          )
          val currentUrl = entry.view.url.orEmpty()
          if (entry.ready && currentUrl == gateUrl) {
            confirmTask.run()
          } else {
            navigateForTask(entry, gateUrl, confirmTask)
          }
        } else if (obj != null && obj.has("status")) {
          val finalUrl = obj.optString("url")
          val finalUri = runCatching { Uri.parse(finalUrl) }.getOrNull()
          if (finalUri == null || !finalUri.scheme.equals("https", true) ||
            finalUri.port !in listOf(-1, 443) ||
            finalUri.userInfo != null ||
            !allowedHost(finalUri.host.orEmpty(), responseDomains)
          ) {
            result.complete("""{"error":"BLOCKED"}""")
            return@handleResponse
          }
          if ((!allowChallenge && input.optBoolean("allowChallenge", true)) ||
            (!allowConfirmation && input.optBoolean("allowConfirmation", true)) ||
            (initialRecovery && obj.optInt("status") in 200..299)
          ) {
            obj.put("recoveryAttempted", true)
          }
          if (obj.remove("_hiddenGate") == true &&
            confirmation != null &&
            !confirmationStateReady(entry, finalUrl, confirmation)
          ) {
            requireConfirmation(input, result, obj.optInt("status"))
            return@handleResponse
          }
          if (credentials != "omit" && finalUrl.startsWith("https://")) {
            runCatching {
              obj.put("cookies", JSONArray(extractSessionCookies(entry, finalUrl)))
              obj.put("userAgent", entry.view.settings.userAgentString)
            }
          }
          result.complete(obj.toString())
        } else {
          result.complete(payload)
        }
      }
    }

    result.whenComplete { value, _ ->
      pending.remove(token)
      pendingTasks.remove(token)
      if (value in setOf("""{"error":"TIMEOUT"}""", """{"error":"CANCELLED"}""")) {
        handler.post {
          if (entries[entry.key] === entry) {
            runCatching {
              entry.view.evaluateJavascript(
                "globalThis.__parkBrowserRequests?.get(${JSONObject.quote(token)})?.abort()",
                null,
              )
            }
          }
        }
      }
    }

    val gateSelector = confirmation?.optString("selector").orEmpty()
    val sanitizedHeaders = JSONObject()
    input.optJSONObject("headers")?.let { rawHeaders ->
      val keys = rawHeaders.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val lower = key.lowercase()
        if (lower in setOf("origin", "referer", "host", "cookie", "proxy-authorization", "user-agent")) {
          continue
        }
        sanitizedHeaders.put(key, rawHeaders.optString(key))
      }
    }
    val payloadJson = JSONObject()
      .put("readySelector", confirmation?.optString("readySelector"))
      .put("url", input.optString("url"))
      .put("method", input.optString("method", "GET"))
      .put("headers", sanitizedHeaders)
      .put("body", if (input.isNull("body")) JSONObject.NULL else input.opt("body"))
      .toString()

    val script = """
      (() => {
        const bridge = window.__parkFetchBridge;
        const token = ${JSONObject.quote(token)};
        try {
          const p = JSON.parse(${JSONObject.quote(payloadJson)});
          const gateSelector = ${JSONObject.quote(gateSelector)};
          $firewallCheck
          const ac = new AbortController();
          const requests = globalThis.__parkBrowserRequests ||= new Map();
          requests.set(token, ac);
          const timer = setTimeout(() => ac.abort(), $timeoutMs);
          const init = {
            method: p.method,
            headers: p.headers || {},
            credentials: ${JSONObject.quote(credentials)},
            redirect: ${JSONObject.quote(redirect)},
            referrerPolicy: 'strict-origin-when-cross-origin',
            signal: ac.signal
          };
          if (p.body !== null && p.body !== undefined) init.body = p.body;
          fetch(p.url, init).then(async r => {
            if (init.redirect === 'manual' &&
                (r.type === 'opaqueredirect' || [301, 302, 303, 307, 308].includes(r.status))) {
              bridge.finish(token, JSON.stringify({error: 'BLOCKED'}));
              return;
            }
            const reader = r.body?.getReader();
            const chunks = [];
            let length = 0;
            if (reader) {
              for (;;) {
                const part = await reader.read();
                if (part.done) break;
                length += part.value.length;
                if (length > $maxBytes) { await reader.cancel(); throw new Error('LIMIT'); }
                chunks.push(part.value);
              }
            }
            const bytes = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
            const ctype = (r.headers.get('content-type') || '').toLowerCase();
            const charset = /(?:^|;)\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(ctype)?.[1];
            let decoder;
            try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
            const html = r.status === 403 || ctype.includes('text/html')
              ? decoder.decode(bytes.subarray(0, 65536))
              : '';
            if (firewallBlocked(r.status, html)) {
              bridge.finish(token, JSON.stringify({status: 403, url: r.url, headers: {}, bodyBase64: '', firewallBlocked: true}));
              return;
            }
            const isHtml = ctype.includes('text/html');
            const title = isHtml && /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
            let parsedDoc = null;
            const maybeTurnstile = isHtml && /challenges\.cloudflare\.com\/turnstile|\bcf-turnstile\b|name\s*=\s*["']cf-turnstile-response["']/i.test(html);
            if (isHtml && bytes.length <= 2097152 && (gateSelector || maybeTurnstile)) {
              parsedDoc = new DOMParser().parseFromString(decoder.decode(bytes), 'text/html');
            }
            const turnstile = !!(maybeTurnstile && embeddedTurnstile(parsedDoc, html, p.readySelector));
            const marked = r.headers.get('cf-mitigated') === 'challenge' ||
              (isHtml && /_cf_chl_opt\s*=|\bid\s*=\s*["'](?:challenge-form|cf-challenge-running)["']/i.test(html)) ||
              turnstile;
            if ((title && verificationTitle(title, html)) || marked) {
              bridge.finish(token, JSON.stringify({status: r.status, url: r.url, headers: {}, bodyBase64: '', confirmationRequired: true}));
              return;
            }
            let hiddenGate = false;
            if (gateSelector && parsedDoc) {
              try {
                if (activeGate(parsedDoc, gateSelector, p.readySelector)) {
                  bridge.finish(token, JSON.stringify({_needsConfirmation: true, url: r.url, status: r.status}));
                  return;
                }
                hiddenGate = !!parsedDoc.querySelector(gateSelector);
              } catch {
                bridge.finish(token, JSON.stringify({error: 'CONFIG'}));
                return;
              }
            }
            let raw = '';
            for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
            bridge.finish(token, JSON.stringify({
              status: r.status,
              url: r.url,
              headers: Object.fromEntries(r.headers.entries()),
              _hiddenGate: hiddenGate,
              bodyBase64: btoa(raw)
            }));
          }).catch(e => bridge.finish(token, JSON.stringify({
            error: e?.name === 'AbortError' ? 'RECEIVE_TIMEOUT' : e?.message === 'LIMIT' ? 'LIMIT' : 'NETWORK'
          }))).finally(() => {
            requests.delete(token);
            clearTimeout(timer);
          });
          return 'PENDING';
        } catch (_) {
          bridge.finish(token, JSON.stringify({error: 'NETWORK'}));
          return 'ERROR';
        }
      })()
    """.trimIndent()

    try {
      entry.view.evaluateJavascript(script) { raw ->
        if (raw == null || raw == "null") {
          pendingTasks.remove(token)
          pending.remove(token)?.complete("""{"error":"NETWORK"}""")
        }
      }
    } catch (_: Exception) {
      pendingTasks.remove(token)
      pending.remove(token)?.complete("""{"error":"NETWORK"}""")
    }
  }

  fun close() {
    closed = true
    handler.post {
      handler.removeCallbacks(reapRunnable)
      pendingTasks.clear()
      pending.values.forEach { it.complete("""{"error":"CANCELLED"}""") }
      pending.clear()
      admission.forEach { it.result.complete("""{"error":"CANCELLED"}""") }
      admission.clear()
      entries.values.toList().forEach { destroyEntry(it, clearOwner = true) }
      entries.clear()
    }
  }
}

/**
 * Background loopback worker that discovers the current process's Rust HTTP bridge handshake file
 * (verified by `pid == Process.myPid()`), long-polls browser jobs, dispatches them concurrently
 * to [AndroidSourceBrowser], and posts responses back.
 */
internal class AndroidBrowserWorker(private val context: Context) {
  private val running = AtomicBoolean(false)
  private val executor = Executors.newCachedThreadPool { r ->
    Thread(r, "park-android-browser-job").apply { isDaemon = true }
  }
  @Volatile private var confirmationScriptCache: String? = null
  @Volatile private var pollThread: Thread? = null

  val browser: AndroidSourceBrowser = AndroidSourceBrowser(context.applicationContext) {
    confirmationScriptCache
  }

  fun start() {
    if (!running.compareAndSet(false, true)) return
    val t = Thread({ runLoop() }, "park-android-browser-poll").apply {
      isDaemon = true
    }
    pollThread = t
    t.start()
  }

  fun stop() {
    running.set(false)
    pollThread?.interrupt()
    pollThread = null
    browser.close()
    executor.shutdownNow()
  }

  private fun discoverHandshake(): Pair<Int, String>? {
    val myPid = Process.myPid()
    val candidates = linkedSetOf(
      File(context.cacheDir, "cache/$BRIDGE_HANDSHAKE_FILENAME"),
      File(context.cacheDir, BRIDGE_HANDSHAKE_FILENAME),
      File(context.filesDir, "support/$BRIDGE_HANDSHAKE_FILENAME"),
      File(context.filesDir, BRIDGE_HANDSHAKE_FILENAME),
    )
    // Also inspect 1-level nested subdirectories and app dataDir in case Tauri resolves an app-id subfolder.
    val roots = buildList {
      add(context.cacheDir)
      add(context.filesDir)
      context.filesDir.parentFile?.let { add(it) }
    }
    for (root in roots) {
      candidates.add(File(root, BRIDGE_HANDSHAKE_FILENAME))
      candidates.add(File(root, "cache/$BRIDGE_HANDSHAKE_FILENAME"))
      candidates.add(File(root, "support/$BRIDGE_HANDSHAKE_FILENAME"))
      root.listFiles()?.forEach { child ->
        if (child.isDirectory) {
          candidates.add(File(child, BRIDGE_HANDSHAKE_FILENAME))
          candidates.add(File(child, "cache/$BRIDGE_HANDSHAKE_FILENAME"))
          candidates.add(File(child, "support/$BRIDGE_HANDSHAKE_FILENAME"))
        }
      }
    }
    for (file in candidates) {
      if (!file.isFile) continue
      val obj = runCatching { JSONObject(file.readText(Charsets.UTF_8)) }.getOrNull() ?: continue
      val pid = obj.optInt("pid", -1)
      val port = obj.optInt("port", 0)
      val token = obj.optString("token").trim()
      if (pid == myPid && port in 1..65535 && token.length >= 32) {
        return port to token
      }
    }
    return null
  }

  private fun fetchConfirmationScript(port: Int, token: String) {
    if (!confirmationScriptCache.isNullOrBlank()) return
    var conn: HttpURLConnection? = null
    try {
      conn = (URL("http://127.0.0.1:$port/api/internal/android-browser/confirmation-script")
        .openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 3_000
        readTimeout = 5_000
        setRequestProperty(BRIDGE_TOKEN_HEADER, token)
      }
      if (conn.responseCode == 200) {
        val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        if (text.isNotBlank()) confirmationScriptCache = text
      }
    } catch (_: Throwable) {
      // Non-fatal: will retry if needed.
    } finally {
      runCatching { conn?.disconnect() }
    }
  }

  private fun postReply(port: Int, token: String, jobId: String, responseBody: String) {
    var conn: HttpURLConnection? = null
    try {
      conn = (URL("http://127.0.0.1:$port/api/internal/android-browser/reply/$jobId")
        .openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 5_000
        readTimeout = 15_000
        doOutput = true
        setRequestProperty(BRIDGE_TOKEN_HEADER, token)
        setRequestProperty("Content-Type", "application/json; charset=utf-8")
      }
      OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(responseBody) }
      conn.responseCode
    } catch (_: Throwable) {
      // Request may have already timed out on the Rust side.
    } finally {
      runCatching { conn?.disconnect() }
    }
  }

  private fun runLoop() {
    var creds: Pair<Int, String>? = null
    while (running.get()) {
      if (creds == null) {
        creds = discoverHandshake()
        if (creds == null) {
          try {
            Thread.sleep(100L)
          } catch (_: InterruptedException) {
            break
          }
          continue
        }
        fetchConfirmationScript(creds.first, creds.second)
      }

      val (port, token) = creds
      var conn: HttpURLConnection? = null
      try {
        conn = (URL("http://127.0.0.1:$port/api/internal/android-browser/poll")
          .openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 3_000
          readTimeout = 28_000
          setRequestProperty(BRIDGE_TOKEN_HEADER, token)
        }
        val code = conn.responseCode
        when (code) {
          200 -> {
            val raw = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val job = runCatching { JSONObject(raw) }.getOrNull()
            if (job != null) {
              val jobId = job.optString("jobId")
              val source = job.optString("source")
              val payload = job.optString("payload")
              if (jobId.isNotEmpty() && source.isNotEmpty()) {
                executor.execute {
                  val resp = runCatching { browser.request(source, payload) }
                    .getOrElse { """{"error":"NETWORK"}""" }
                  postReply(port, token, jobId, resp)
                }
              }
            }
          }
          204 -> {
            // Long-poll idle window elapsed; loop immediately.
          }
          403, 404 -> {
            creds = null
            Thread.sleep(250L)
          }
          else -> {
            Thread.sleep(200L)
          }
        }
      } catch (_: InterruptedException) {
        break
      } catch (_: Throwable) {
        creds = discoverHandshake() ?: creds
        try {
          Thread.sleep(200L)
        } catch (_: InterruptedException) {
          break
        }
      } finally {
        runCatching { conn?.disconnect() }
      }
    }
  }
}
