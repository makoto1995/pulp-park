package io.pulppark.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.CookieManagerCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class SiteAuthActivity : AppCompatActivity() {
  companion object {
    const val EXTRA_PAYLOAD = "hp_site_auth_payload"
    const val EXTRA_LOGIN_ID = "hp_site_auth_login_id"
    const val EXTRA_COMPLETED = "hp_site_auth_completed"
    const val EXTRA_ACCOUNT_NAME = "hp_site_auth_account_name"
  }

  private lateinit var webContainer: FrameLayout
  private lateinit var webView: WebView
  private lateinit var closeBtn: Button
  private lateinit var titleView: TextView
  private lateinit var doneButton: Button
  private lateinit var progressBar: ProgressBar
  private lateinit var statusBanner: TextView

  private val popupStack = mutableListOf<WebView>()
  private var loginId: String = ""
  private var startUrl: String = ""
  private var syncUrl: String = ""
  private var seedUrl: String = ""
  private var cookieUrl: String = ""
  private var defaultTitle: String = "PulpPark 登录"
  private var customUa: String? = null
  private var isLoginMode: Boolean = true
  private var domains: List<String> = emptyList()
  private var localStorageKeys: List<String> = emptyList()
  private var syncing: Boolean = false

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val raw = intent.getStringExtra(EXTRA_PAYLOAD).orEmpty()
    val payload = runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
    loginId = payload.optString("loginId")
    startUrl = payload.optString("url")
    cookieUrl = payload.optString("cookieUrl").ifBlank { startUrl }
    syncUrl = payload.optString("syncUrl")
    seedUrl = payload.optString("seedUrl").takeIf { it.isNotBlank() && it != "null" }.orEmpty()
    defaultTitle = payload.optString("title").ifBlank { "PulpPark 登录" }
    isLoginMode = payload.optBoolean("isLogin", true)
    customUa = payload.optString("userAgent").takeIf { it.isNotBlank() && it != "null" }
    domains = buildList {
      val arr = payload.optJSONArray("domains")
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val d = arr.optString(i).trim()
          if (d.isNotEmpty()) add(d)
        }
      }
    }
    localStorageKeys = buildList {
      val arr = payload.optJSONArray("localStorageKeys")
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val k = arr.optString(i).trim()
          if (k.isNotEmpty()) add(k)
        }
      }
    }

    if (startUrl.isBlank() || syncUrl.isBlank()) {
      finish()
      return
    }

    val density = resources.displayMetrics.density
    fun dp(v: Int): Int = (v * density).toInt()

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(Color.parseColor("#111318"))
      fitsSystemWindows = true
    }

    val toolbar = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setBackgroundColor(Color.parseColor("#181B22"))
      setPadding(dp(8), dp(8), dp(12), dp(8))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }

    closeBtn = Button(this).apply {
      text = "✕"
      setTextColor(Color.WHITE)
      setBackgroundColor(Color.TRANSPARENT)
      minimumWidth = dp(40)
      minWidth = dp(40)
      setOnClickListener {
        if (popupStack.isNotEmpty()) {
          closePopup(popupStack.last())
        } else {
          finish()
        }
      }
    }

    titleView = TextView(this).apply {
      text = defaultTitle
      setTextColor(Color.WHITE)
      textSize = 15f
      maxLines = 1
      setPadding(dp(6), 0, dp(8), 0)
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }

    doneButton = Button(this).apply {
      text = "完成并同步"
      setTextColor(Color.WHITE)
      background = android.graphics.drawable.GradientDrawable().apply {
        setColor(Color.parseColor("#D9643A"))
        cornerRadius = dp(8).toFloat()
      }
      setPadding(dp(14), dp(6), dp(14), dp(6))
      setOnClickListener { triggerSyncAndFinish() }
    }

    toolbar.addView(closeBtn)
    toolbar.addView(titleView)
    toolbar.addView(doneButton)
    root.addView(toolbar)

    statusBanner = TextView(this).apply {
      visibility = View.GONE
      setBackgroundColor(Color.parseColor("#4A1E24"))
      setTextColor(Color.parseColor("#FFE4E6"))
      textSize = 13f
      setPadding(dp(14), dp(8), dp(14), dp(8))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }
    root.addView(statusBanner)

    progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
      max = 100
      progress = 0
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3))
    }
    root.addView(progressBar)

    webContainer = FrameLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
      setBackgroundColor(Color.parseColor("#111318"))
    }
    webView = WebView(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    }
    configureWebView(webView, isPopup = false)
    webContainer.addView(webView)
    root.addView(webContainer)
    setContentView(root)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val active = activeWebView()
        if (active.canGoBack()) {
          active.goBack()
        } else if (popupStack.isNotEmpty()) {
          closePopup(popupStack.last())
        } else {
          finish()
        }
      }
    })

    if (!isLoginMode && seedUrl.isNotBlank()) {
      seedCookiesAndLoadStartUrl()
    } else {
      webView.loadUrl(startUrl)
    }
  }

  private fun seedCookiesAndLoadStartUrl() {
    val targetSeedUrl = seedUrl
    Thread {
      val items = runCatching {
        val conn = (URL(targetSeedUrl).openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 3000
          readTimeout = 3000
        }
        val code = conn.responseCode
        val rawBody = readResponseBody(conn)
        conn.disconnect()
        if (code !in 200..299 || rawBody.isBlank()) {
          emptyList()
        } else {
          val arr = JSONObject(rawBody).optJSONArray("cookies")
          buildList {
            if (arr != null) {
              for (i in 0 until arr.length()) {
                val row = arr.optJSONObject(i) ?: continue
                val url = row.optString("url").trim()
                val header = row.optString("header").trim()
                if (url.startsWith("https://", ignoreCase = true) &&
                  header.isNotEmpty() &&
                  hostMatchesConfiguredDomains(url)
                ) {
                  add(url to header)
                }
              }
            }
          }
        }
      }.getOrDefault(emptyList())

      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        val cm = CookieManager.getInstance()
        val ops = buildList {
          // Clear stale Cloudflare Bot Management cookies (__cf_bm / _cfuvid) before loading
          // the verification page so Cloudflare mints a fresh real-WebView token instead of
          // reusing an older poisoned or expired one.
          val expireHosts = linkedSetOf<String>()
          runCatching { Uri.parse(startUrl).host?.lowercase() }.getOrNull()?.takeIf { it.isNotBlank() }?.let { expireHosts += it }
          for (d in domains) {
            val clean = d.trim().removePrefix("*.").removePrefix(".").lowercase()
            if (clean.isNotEmpty()) expireHosts += clean
          }
          for (h in expireHosts) {
            for (cfName in listOf("__cf_bm", "_cfuvid")) {
              add("https://$h/" to "$cfName=; Domain=$h; Path=/; Max-Age=0; Secure")
              add("https://$h/" to "$cfName=; Path=/; Max-Age=0; Secure")
            }
          }
          addAll(items)
        }
        if (ops.isEmpty()) {
          webView.loadUrl(startUrl)
          return@runOnUiThread
        }
        var remaining = ops.size
        var loaded = false
        fun doneOne() {
          remaining--
          if (remaining <= 0 && !loaded) {
            loaded = true
            runCatching { cm.flush() }
            if (!isFinishing && !isDestroyed) {
              webView.loadUrl(startUrl)
            }
          }
        }
        for ((url, header) in ops) {
          try {
            cm.setCookie(url, header) { doneOne() }
          } catch (_: RuntimeException) {
            doneOne()
          }
        }
      }
    }.start()
  }

  private fun activeWebView(): WebView = popupStack.lastOrNull() ?: webView

  private fun sanitizeChromeUserAgent(raw: String): String {
    // Strip Android WebView markers ("; wv" and "Version/4.0") so Google / Apple OAuth
    // treats this window as a standard mobile Chrome browser rather than an embedded WebView.
    return raw
      .replace("; wv)", ")")
      .replace("; wv", "")
      .replace(Regex("\\sVersion/\\d+(?:\\.\\d+)*"), "")
      .replace(Regex("\\s{2,}"), " ")
      .trim()
  }

  private fun updateToolbarState() {
    val active = activeWebView()
    closeBtn.text = if (popupStack.isNotEmpty()) "←" else "✕"
    val t = active.title?.takeIf { it.isNotBlank() && it != "about:blank" }
    titleView.text = t ?: defaultTitle
  }

  private fun isTransientOAuthCallbackUrl(url: String?): Boolean {
    if (url.isNullOrBlank() || url == "about:blank") return true
    val lower = url.lowercase()
    return lower.contains("accounts.google.com/gsi/transform") ||
      lower.contains("accounts.google.com/gsi/intermediate") ||
      lower.contains("accounts.google.com/o/oauth2/iframe") ||
      lower.contains("accounts.google.com/o/oauth2/postmessage") ||
      lower.contains("accounts.google.com/storagerelay")
  }

  private fun isPrimaryUrlNavigatedPastLogin(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val cur = url.substringBefore('#')
    val initial = startUrl.substringBefore('#')
    return cur != initial && !cur.contains("/i/flow/login", ignoreCase = true)
  }

  private fun hostMatchesConfiguredDomains(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val host = runCatching { Uri.parse(url).host?.lowercase().orEmpty() }.getOrDefault("")
    if (host.isEmpty()) return false
    return domains.any { raw ->
      val base = raw.trim().removePrefix("*.").removePrefix(".").lowercase()
      base.isNotEmpty() && (host == base || host.endsWith(".$base"))
    }
  }

  private fun closePopup(target: WebView) {
    if (!popupStack.remove(target)) return
    runCatching {
      target.visibility = View.GONE
      target.stopLoading()
      target.webChromeClient = null
      target.webViewClient = WebViewClient()
      webContainer.removeView(target)
      // Defer destroy() until the current WebChromeClient.onCloseWindow frame unwinds.
      target.post { runCatching { target.destroy() } }
    }
    CookieManager.getInstance().flush()
    val active = activeWebView()
    active.requestFocus()
    updateToolbarState()
    progressBar.visibility = View.INVISIBLE
  }

  private fun closeStaleTransientPopups() {
    val stale = popupStack.filter { isTransientOAuthCallbackUrl(it.url) }
    for (popup in stale) {
      closePopup(popup)
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun configureWebView(target: WebView, isPopup: Boolean) {
    val cookieManager = CookieManager.getInstance()
    cookieManager.setAcceptCookie(true)
    cookieManager.setAcceptThirdPartyCookies(target, true)

    target.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      javaScriptCanOpenWindowsAutomatically = true
      setSupportMultipleWindows(true)
      loadWithOverviewMode = true
      useWideViewPort = true
      setSupportZoom(true)
      builtInZoomControls = true
      displayZoomControls = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      val cleanChromeUa = sanitizeChromeUserAgent(userAgentString)
      userAgentString = if (isLoginMode) cleanChromeUa else (customUa ?: cleanChromeUa)
    }

    target.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val uri = request?.url ?: return false
        val scheme = uri.scheme?.lowercase().orEmpty()
        if (scheme == "http" || scheme == "https" || scheme == "about" || scheme == "javascript") {
          return false
        }
        if (scheme == "intent") {
          // Some mobile OAuth / X pages emit intent:// links carrying a browser_fallback_url.
          val fallback = runCatching {
            Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).getStringExtra("browser_fallback_url")
          }.getOrNull()
          if (!fallback.isNullOrBlank() && (fallback.startsWith("https://") || fallback.startsWith("http://"))) {
            view?.loadUrl(fallback)
          }
          return true
        }
        // Block external native app deep-links (e.g. twitter://) so authentication stays in-app.
        return true
      }

      override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        if (!isPopup && isPrimaryUrlNavigatedPastLogin(url) && popupStack.isNotEmpty()) {
          // Primary page received OAuth postMessage and moved past the login page; dismiss
          // any blank OAuth popup that failed to close itself on custom Android WebViews.
          closeStaleTransientPopups()
        }
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        CookieManager.getInstance().flush()
        if (view == activeWebView()) {
          updateToolbarState()
        }
        if (!isPopup && isPrimaryUrlNavigatedPastLogin(url) && popupStack.isNotEmpty()) {
          closeStaleTransientPopups()
        }
        if (isPopup && view != null && isTransientOAuthCallbackUrl(url)) {
          // Fallback: if an OAuth popup finishes on a blank relay page (e.g. Google GIS transform)
          // and window.close() was suppressed by WebView, check shortly afterward and dismiss it
          // when the popup has no visible content and the parent window has already progressed.
          view.postDelayed({
            if (!popupStack.contains(view) || isFinishing || isDestroyed) return@postDelayed
            if (!isTransientOAuthCallbackUrl(view.url)) return@postDelayed
            if (isPrimaryUrlNavigatedPastLogin(webView.url)) {
              closePopup(view)
              return@postDelayed
            }
            view.evaluateJavascript(
              "(function(){try{return (document.body&&document.body.innerText||'').trim().length;}catch(e){return -1;}})()"
            ) { rawLen ->
              val textLen = rawLen?.trim()?.toIntOrNull() ?: -1
              if (textLen == 0 && popupStack.contains(view) && isTransientOAuthCallbackUrl(view.url)) {
                // Only auto-close an empty relay popup once the parent has auth cookies or navigated.
                val parentHasSession = hostMatchesConfiguredDomains(webView.url) &&
                  (CookieManager.getInstance().getCookie(webView.url)?.contains("auth_token=") == true ||
                    isPrimaryUrlNavigatedPastLogin(webView.url))
                if (parentHasSession) {
                  closePopup(view)
                }
              }
            }
          }, 1200L)
        }
      }

      override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && view != null) {
          if (popupStack.contains(view)) {
            closePopup(view)
            return true
          }
          Toast.makeText(this@SiteAuthActivity, "登录页面渲染异常，请重新打开登录", Toast.LENGTH_LONG).show()
          finish()
          return true
        }
        return super.onRenderProcessGone(view, detail)
      }
    }

    target.webChromeClient = object : WebChromeClient() {
      override fun onProgressChanged(view: WebView?, newProgress: Int) {
        if (view == activeWebView()) {
          progressBar.progress = newProgress
          progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
        }
      }

      override fun onReceivedTitle(view: WebView?, title: String?) {
        if (view == activeWebView()) {
          updateToolbarState()
        }
      }

      override fun onCreateWindow(
        view: WebView?,
        isDialog: Boolean,
        isUserGesture: Boolean,
        resultMsg: Message?
      ): Boolean {
        // Keep OAuth popups (Google GIS / Apple / X SSO) in a real child WebView stacked above
        // the parent so Chromium preserves window.opener, POST form submissions, and postMessage.
        val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
        val popup = WebView(this@SiteAuthActivity).apply {
          layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
          )
        }
        configureWebView(popup, isPopup = true)
        popupStack.add(popup)
        webContainer.addView(popup)
        popup.requestFocus()
        updateToolbarState()
        transport.webView = popup
        resultMsg.sendToTarget()
        return true
      }

      override fun onCloseWindow(window: WebView?) {
        if (window != null && popupStack.contains(window)) {
          closePopup(window)
        } else if (isPopup) {
          closePopup(target)
        }
      }
    }
  }

  private fun triggerSyncAndFinish() {
    if (syncing) return
    syncing = true
    statusBanner.visibility = View.GONE
    doneButton.isEnabled = false
    doneButton.text = "验证中…"

    // Prefer a WebView currently on one of the target site's domains for localStorage / URL capture.
    val syncWebView = popupStack.lastOrNull { hostMatchesConfiguredDomains(it.url) } ?: webView
    val currentUrl = syncWebView.url?.takeIf { it.startsWith("http") } ?: cookieUrl
    val ua = syncWebView.settings.userAgentString
    CookieManager.getInstance().flush()

    if (localStorageKeys.isEmpty()) {
      postSyncPayload(currentUrl, ua, JSONObject())
    } else {
      val keysJson = JSONArray(localStorageKeys).toString()
      val script = """
        (function() {
          try {
            var keys = $keysJson;
            var out = {};
            for (var i = 0; i < keys.length; i++) {
              var v = localStorage.getItem(keys[i]);
              if (v !== null) out[keys[i]] = v;
            }
            return JSON.stringify(out);
          } catch (e) {
            return '{}';
          }
        })();
      """.trimIndent()
      syncWebView.evaluateJavascript(script) { rawResult ->
        val storageObj = runCatching {
          val unquoted = JSONObject("{\"v\":$rawResult}").optString("v", "{}")
          JSONObject(unquoted)
        }.getOrElse { JSONObject() }
        postSyncPayload(currentUrl, ua, storageObj)
      }
    }
  }

  private fun preferCookieValue(prev: String?, next: String): Boolean {
    if (prev == null) return true
    val nextAuth = next.contains('_')
    val prevAuth = prev.contains('_')
    if (nextAuth != prevAuth) return nextAuth
    return next.length >= prev.length
  }

  private fun collectCookies(currentUrl: String): JSONArray {
    val cm = CookieManager.getInstance()
    val probeUrls = linkedSetOf<String>()
    if (currentUrl.startsWith("http")) probeUrls += currentUrl
    if (cookieUrl.startsWith("http")) probeUrls += cookieUrl
    for (d in domains) {
      val clean = d.trim().removePrefix("*.").removePrefix(".")
      if (clean.isNotEmpty()) {
        probeUrls += "https://$clean/"
        probeUrls += "https://www.$clean/"
        probeUrls += "https://api.$clean/"
        probeUrls += "https://mobile.$clean/"
        probeUrls += "https://accounts.$clean/"
      }
    }
    val seen = linkedMapOf<Pair<String, String>, Pair<String, String?>>()
    val supportsCookieInfo = WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO)
    for (u in probeUrls) {
      val host = runCatching { Uri.parse(u).host.orEmpty() }.getOrDefault("")
      val infoList = if (supportsCookieInfo) {
        runCatching { CookieManagerCompat.getCookieInfo(cm, u) }.getOrNull()
      } else {
        null
      }
      if (!infoList.isNullOrEmpty()) {
        for (rawHeader in infoList) {
          val fields = rawHeader.split(';')
          val pair = fields.firstOrNull()?.trim().orEmpty()
          val idx = pair.indexOf('=')
          if (idx <= 0) continue
          val name = pair.substring(0, idx).trim()
          val value = pair.substring(idx + 1).trim()
          if (name.isEmpty()) continue
          var domainAttr: String? = null
          for (i in 1 until fields.size) {
            val f = fields[i].trim()
            val eq = f.indexOf('=')
            if (eq > 0 && f.substring(0, eq).trim().equals("domain", ignoreCase = true)) {
              val d = f.substring(eq + 1).trim()
              if (d.isNotEmpty()) domainAttr = d
            }
          }
          val effectiveDomain = domainAttr?.removePrefix(".")?.lowercase()?.takeIf { it.isNotEmpty() } ?: host
          val normalizedHeader = fields.filterIndexed { index, field ->
            val hostOnlyDomain =
              field.substringBefore('=').trim().equals("domain", ignoreCase = true) &&
                field.substringAfter('=', "").trim().equals(host, ignoreCase = true)
            index == 0 || !hostOnlyDomain
          }.joinToString(";")
          val key = effectiveDomain to name
          val prev = seen[key]
          if (prev == null || preferCookieValue(prev.first, value) || (prev.first == value && prev.second == null)) {
            seen[key] = value to normalizedHeader
          }
        }
        continue
      }
      val raw = cm.getCookie(u) ?: continue
      for (part in raw.split(';')) {
        val idx = part.indexOf('=')
        if (idx <= 0) continue
        val name = part.substring(0, idx).trim()
        val value = part.substring(idx + 1).trim()
        if (name.isEmpty()) continue
        val key = host to name
        val prev = seen[key]
        if (prev == null || preferCookieValue(prev.first, value)) {
          seen[key] = value to prev?.second
        }
      }
    }
    val arr = JSONArray()
    for ((k, v) in seen) {
      val obj = JSONObject().put("domain", k.first).put("name", k.second).put("value", v.first)
      if (!v.second.isNullOrBlank()) obj.put("header", v.second)
      arr.put(obj)
    }
    return arr
  }

  private fun readResponseBody(conn: HttpURLConnection): String {
    val stream = runCatching {
      if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
    }.getOrNull() ?: return ""
    return runCatching { stream.bufferedReader(Charsets.UTF_8).use { it.readText() } }.getOrDefault("")
  }

  private fun formatCompleteFailure(code: Int, rawBody: String): String {
    val obj = runCatching { JSONObject(rawBody) }.getOrNull()
    val msg = obj?.optString("message").orEmpty().trim()
    val errCode = obj?.optString("code").orEmpty().trim()
    if (msg.isNotEmpty() && msg != errCode) return msg
    return when {
      code == 401 || errCode == "LOGIN_REQUIRED" -> "未检测到已登录状态，请确认已在页面登录成功后再点「完成并同步」"
      code == 0 || errCode == "TIMEOUT" -> "验证账号超时，请检查网络或代理后重试"
      errCode == "NETWORK" || code == 502 || code == 504 -> "验证账号时连接原站失败，请在设置中检查网络/代理配置"
      errCode.isNotEmpty() -> "同步验证失败（$errCode），请重试"
      else -> "同步验证失败（HTTP $code），请重试"
    }
  }

  private fun postSyncPayload(currentUrl: String, ua: String, storageObj: JSONObject) {
    val cookies = collectCookies(currentUrl)
    val body = JSONObject()
      .put("url", currentUrl)
      .put("userAgent", ua)
      .put("cookies", cookies)
      .put("storage", storageObj)
      .toString()

    val completeUrl = if (syncUrl.endsWith("/android-sync")) {
      syncUrl.removeSuffix("/android-sync") + "/complete"
    } else {
      ""
    }

    Thread {
      // Step 1: upload extracted cookies & localStorage to local loopback Rust server
      val syncOk = runCatching {
        val conn = (URL(syncUrl).openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 8000
          readTimeout = 8000
          doOutput = true
          setRequestProperty("Content-Type", "application/json; charset=utf-8")
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
        val code = conn.responseCode
        conn.disconnect()
        code in 200..299
      }.getOrDefault(false)

      if (!syncOk) {
        runOnUiThread {
          syncing = false
          doneButton.isEnabled = true
          doneButton.text = "完成并同步"
          statusBanner.text = "同步本地会话失败，请重试"
          statusBanner.visibility = View.VISIBLE
          Toast.makeText(this, "同步失败，请重试", Toast.LENGTH_SHORT).show()
        }
        return@Thread
      }

      // Step 2: immediately complete & verify login on backend before closing so errors stay visible here
      if (completeUrl.isNotEmpty()) {
        val (compCode, compBody) = runCatching {
          val conn = (URL(completeUrl).openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 35000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
          }
          OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write("{}") }
          val code = conn.responseCode
          val text = readResponseBody(conn)
          conn.disconnect()
          code to text
        }.getOrElse { 0 to "" }

        runOnUiThread {
          if (compCode in 200..299) {
            val acc = runCatching { JSONObject(compBody).optJSONObject("account") }.getOrNull()
            val accName = acc?.optString("name").orEmpty().trim()
            val loggedIn = acc?.optBoolean("loggedIn") == true
            val verifiedOk = acc?.optBoolean("verified", true) != false
            if (!isLoginMode && !verifiedOk) {
              syncing = false
              doneButton.isEnabled = true
              doneButton.text = "完成并同步"
              val errMsg = "验证凭据保存失败，请确认页面加载完成后重试"
              statusBanner.text = errMsg
              statusBanner.visibility = View.VISIBLE
              Toast.makeText(this, errMsg, Toast.LENGTH_LONG).show()
              return@runOnUiThread
            }
            val toastText = when {
              !isLoginMode -> "站点验证已同步保存"
              loggedIn && accName.isNotEmpty() -> "已登录并同步：$accName"
              loggedIn -> "原站账号已验证并同步登录"
              else -> "登录凭据已自动同步保存"
            }
            Toast.makeText(this, toastText, Toast.LENGTH_SHORT).show()
            val intent = Intent()
              .putExtra(EXTRA_LOGIN_ID, loginId)
              .putExtra(EXTRA_COMPLETED, true)
              .putExtra(EXTRA_ACCOUNT_NAME, accName)
            setResult(Activity.RESULT_OK, intent)
            finish()
          } else {
            syncing = false
            doneButton.isEnabled = true
            doneButton.text = "完成并同步"
            val errMsg = formatCompleteFailure(compCode, compBody)
            statusBanner.text = errMsg
            statusBanner.visibility = View.VISIBLE
            Toast.makeText(this, errMsg, Toast.LENGTH_LONG).show()
          }
        }
      } else {
        runOnUiThread {
          Toast.makeText(this, "登录凭据已同步", Toast.LENGTH_SHORT).show()
          setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_LOGIN_ID, loginId))
          finish()
        }
      }
    }.start()
  }

  override fun onResume() {
    super.onResume()
    AndroidBrowserHost.attach(this)
    if (::webView.isInitialized) webView.onResume()
    for (popup in popupStack) popup.onResume()
  }

  override fun onPause() {
    AndroidBrowserHost.detach(this)
    for (popup in popupStack) popup.onPause()
    if (::webView.isInitialized) webView.onPause()
    super.onPause()
  }

  override fun onDestroy() {
    for (popup in popupStack.toList()) {
      runCatching {
        popup.stopLoading()
        popup.destroy()
      }
    }
    popupStack.clear()
    if (::webView.isInitialized) {
      runCatching {
        webView.stopLoading()
        webView.destroy()
      }
    }
    super.onDestroy()
  }
}
