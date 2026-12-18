package io.pulppark.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Message
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class SiteAuthActivity : AppCompatActivity() {
  companion object {
    const val EXTRA_PAYLOAD = "hp_site_auth_payload"
    const val EXTRA_LOGIN_ID = "hp_site_auth_login_id"
  }

  private lateinit var webView: WebView
  private lateinit var titleView: TextView
  private lateinit var doneButton: Button
  private lateinit var progressBar: ProgressBar

  private var loginId: String = ""
  private var syncUrl: String = ""
  private var cookieUrl: String = ""
  private var domains: List<String> = emptyList()
  private var localStorageKeys: List<String> = emptyList()
  private var syncing: Boolean = false

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val raw = intent.getStringExtra(EXTRA_PAYLOAD).orEmpty()
    val payload = runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
    loginId = payload.optString("loginId")
    val startUrl = payload.optString("url")
    cookieUrl = payload.optString("cookieUrl").ifBlank { startUrl }
    syncUrl = payload.optString("syncUrl")
    val pageTitle = payload.optString("title").ifBlank { "PulpPark 登录" }
    val customUa = payload.optString("userAgent").takeIf { it.isNotBlank() && it != "null" }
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

    val closeBtn = Button(this).apply {
      text = "✕"
      setTextColor(Color.WHITE)
      setBackgroundColor(Color.TRANSPARENT)
      minimumWidth = dp(40)
      minWidth = dp(40)
      setOnClickListener { finish() }
    }

    titleView = TextView(this).apply {
      text = pageTitle
      setTextColor(Color.WHITE)
      textSize = 15f
      maxLines = 1
      setPadding(dp(6), 0, dp(8), 0)
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }

    doneButton = Button(this).apply {
      text = "完成登录"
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

    progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
      max = 100
      progress = 0
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3))
    }
    root.addView(progressBar)

    webView = WebView(this).apply {
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
    }
    root.addView(webView)
    setContentView(root)

    val cookieManager = CookieManager.getInstance()
    cookieManager.setAcceptCookie(true)
    cookieManager.setAcceptThirdPartyCookies(webView, true)

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      javaScriptCanOpenWindowsAutomatically = true
      setSupportMultipleWindows(true)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      // Strip "; wv" token so Google OAuth and third-party SSO do not reject Android WebView.
      val baseUa = customUa ?: userAgentString.replace("; wv", "")
      userAgentString = baseUa
    }

    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val scheme = request?.url?.scheme?.lowercase().orEmpty()
        return scheme != "http" && scheme != "https" && scheme != "about"
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        val t = view?.title?.takeIf { it.isNotBlank() }
        if (t != null) titleView.text = t
      }
    }

    webView.webChromeClient = object : WebChromeClient() {
      override fun onProgressChanged(view: WebView?, newProgress: Int) {
        progressBar.progress = newProgress
        progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
      }

      override fun onCreateWindow(
        view: WebView?,
        isDialog: Boolean,
        isUserGesture: Boolean,
        resultMsg: Message?
      ): Boolean {
        // Redirect OAuth popups (e.g. Google/Apple/X sign-in) into the same WebView cleanly.
        val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
        val temp = WebView(this@SiteAuthActivity)
        temp.webViewClient = object : WebViewClient() {
          override fun shouldOverrideUrlLoading(v: WebView?, req: WebResourceRequest?): Boolean {
            val target = req?.url?.toString()
            if (!target.isNullOrBlank()) {
              webView.loadUrl(target)
            }
            temp.destroy()
            return true
          }
        }
        transport.webView = temp
        resultMsg.sendToTarget()
        return true
      }
    }

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (webView.canGoBack()) {
          webView.goBack()
        } else {
          finish()
        }
      }
    })

    webView.loadUrl(startUrl)
  }

  private fun triggerSyncAndFinish() {
    if (syncing) return
    syncing = true
    doneButton.isEnabled = false
    doneButton.text = "同步中…"

    val currentUrl = webView.url ?: cookieUrl
    val ua = webView.settings.userAgentString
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
      webView.evaluateJavascript(script) { rawResult ->
        val storageObj = runCatching {
          val unquoted = JSONObject("{\"v\":$rawResult}").optString("v", "{}")
          JSONObject(unquoted)
        }.getOrElse { JSONObject() }
        postSyncPayload(currentUrl, ua, storageObj)
      }
    }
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
      }
    }
    val seen = linkedMapOf<Pair<String, String>, String>()
    for (u in probeUrls) {
      val host = runCatching { Uri.parse(u).host.orEmpty() }.getOrDefault("")
      val raw = cm.getCookie(u) ?: continue
      for (part in raw.split(';')) {
        val idx = part.indexOf('=')
        if (idx <= 0) continue
        val name = part.substring(0, idx).trim()
        val value = part.substring(idx + 1).trim()
        if (name.isEmpty()) continue
        val key = host to name
        val prev = seen[key]
        if (prev == null || value.length >= prev.length) {
          seen[key] = value
        }
      }
    }
    val arr = JSONArray()
    for ((k, v) in seen) {
      arr.put(JSONObject().put("domain", k.first).put("name", k.second).put("value", v))
    }
    return arr
  }

  private fun postSyncPayload(currentUrl: String, ua: String, storageObj: JSONObject) {
    val cookies = collectCookies(currentUrl)
    val body = JSONObject()
      .put("url", currentUrl)
      .put("userAgent", ua)
      .put("cookies", cookies)
      .put("storage", storageObj)
      .toString()

    Thread {
      val ok = runCatching {
        val conn = (URL(syncUrl).openConnection() as HttpURLConnection).apply {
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

      runOnUiThread {
        if (ok) {
          setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_LOGIN_ID, loginId))
          finish()
        } else {
          syncing = false
          doneButton.isEnabled = true
          doneButton.text = "完成登录"
          Toast.makeText(this, "同步失败，请重试", Toast.LENGTH_SHORT).show()
        }
      }
    }.start()
  }

  override fun onDestroy() {
    if (::webView.isInitialized) {
      webView.destroy()
    }
    super.onDestroy()
  }
}
