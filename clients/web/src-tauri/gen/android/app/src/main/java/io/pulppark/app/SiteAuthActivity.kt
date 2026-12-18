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
    const val EXTRA_COMPLETED = "hp_site_auth_completed"
    const val EXTRA_ACCOUNT_NAME = "hp_site_auth_account_name"
  }

  private lateinit var webView: WebView
  private lateinit var titleView: TextView
  private lateinit var doneButton: Button
  private lateinit var progressBar: ProgressBar
  private lateinit var statusBanner: TextView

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
    statusBanner.visibility = View.GONE
    doneButton.isEnabled = false
    doneButton.text = "验证中…"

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
        probeUrls += "https://accounts.$clean/"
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
        if (preferCookieValue(seen[key], value)) {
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
      errCode == "NETWORK" || code == 502 || code == 504 -> "验证账号时连接原站失败，请在设置中检查网络/代理配置"
      errCode == "TIMEOUT" -> "验证账号超时，请检查网络或代理后重试"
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
          val conn = (URL(completeUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 20000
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
            val toastText = when {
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

  override fun onDestroy() {
    if (::webView.isInitialized) {
      webView.destroy()
    }
    super.onDestroy()
  }
}
