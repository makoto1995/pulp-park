package io.pulppark.app

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Message
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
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
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

/**
 * Isolated in-app browser window for external links shared inside creator posts
 * (e.g. FANBOX off-site gallery pages that require the originating site's HTTPS Referer).
 *
 * Security & privacy invariants:
 * - Preserves full Android TLS certificate verification (never overrides `onReceivedSslError`).
 * - Blocks loopback / private / non-HTTP(S) URLs and normalizes Referer to a public HTTPS origin.
 * - Uses an ephemeral isolated WebView profile when MULTI_PROFILE is available so site login
 *   cookies (e.g. FANBOXSESSID) are never shared with third-party domains.
 */
class ExternalLinkActivity : AppCompatActivity() {
  companion object {
    const val EXTRA_URL = "hp_external_link_url"
    const val EXTRA_REFERER = "hp_external_link_referer"

    internal fun isPublicHttpUrl(raw: String): Boolean {
      val uri = runCatching { Uri.parse(raw.trim()) }.getOrNull() ?: return false
      val scheme = uri.scheme?.lowercase().orEmpty()
      if (scheme != "https" && scheme != "http") return false
      val host = uri.host?.lowercase().orEmpty()
      if (host.isEmpty() || host == "localhost" || host == "::1" || host.endsWith(".local")) {
        return false
      }
      if (host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.")) {
        return false
      }
      if (Regex("^172\\.(1[6-9]|2\\d|3[0-1])\\.").containsMatchIn(host)) {
        return false
      }
      return true
    }

    internal fun normalizeHttpsOriginReferer(raw: String?): String {
      val trimmed = raw?.trim().orEmpty()
      if (trimmed.isEmpty()) return ""
      val uri = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return ""
      if (!uri.scheme.equals("https", ignoreCase = true)) return ""
      if (!isPublicHttpUrl(trimmed)) return ""
      val host = uri.host?.lowercase().orEmpty()
      if (host.isEmpty()) return ""
      val port = uri.port
      return if (port == -1 || port == 443) "https://$host/" else "https://$host:$port/"
    }
  }

  private lateinit var webView: WebView
  private lateinit var backBtn: Button
  private lateinit var titleView: TextView
  private lateinit var progressBar: ProgressBar
  private var isolatedProfile: String? = null
  private var currentUrl: String = ""

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val startUrl = intent.getStringExtra(EXTRA_URL)?.trim().orEmpty()
    val refererOrigin = normalizeHttpsOriginReferer(intent.getStringExtra(EXTRA_REFERER))
    if (!isPublicHttpUrl(startUrl)) {
      finish()
      return
    }
    currentUrl = startUrl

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
      setPadding(dp(6), dp(8), dp(10), dp(8))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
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

    backBtn = Button(this).apply {
      text = "←"
      setTextColor(Color.parseColor("#9CA3AF"))
      setBackgroundColor(Color.TRANSPARENT)
      minimumWidth = dp(40)
      minWidth = dp(40)
      isEnabled = false
      setOnClickListener {
        if (::webView.isInitialized && webView.canGoBack()) {
          webView.goBack()
        }
      }
    }

    titleView = TextView(this).apply {
      text = runCatching { Uri.parse(startUrl).host }.getOrNull() ?: startUrl
      setTextColor(Color.WHITE)
      textSize = 15f
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      setPadding(dp(6), 0, dp(8), 0)
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }

    val openBrowserBtn = Button(this).apply {
      text = "外部打开"
      setTextColor(Color.WHITE)
      textSize = 12f
      background = android.graphics.drawable.GradientDrawable().apply {
        setColor(Color.parseColor("#2B313F"))
        cornerRadius = dp(8).toFloat()
      }
      setPadding(dp(12), dp(6), dp(12), dp(6))
      setOnClickListener { openInSystemBrowser(currentUrl) }
    }

    toolbar.addView(closeBtn)
    toolbar.addView(backBtn)
    toolbar.addView(titleView)
    toolbar.addView(openBrowserBtn)
    root.addView(toolbar)

    progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
      max = 100
      progress = 0
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3))
    }
    root.addView(progressBar)

    val webContainer = FrameLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
      setBackgroundColor(Color.parseColor("#111318"))
    }
    webView = WebView(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
    }
    isolatedProfile = BrowserProfiles.open(webView)
    configureWebView(webView)
    webContainer.addView(webView)
    root.addView(webContainer)
    setContentView(root)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
          webView.goBack()
        } else {
          finish()
        }
      }
    })

    if (refererOrigin.isNotEmpty()) {
      webView.loadUrl(startUrl, mapOf("Referer" to refererOrigin))
    } else {
      webView.loadUrl(startUrl)
    }
  }

  private fun cookieManagerForView(): CookieManager {
    return if (isolatedProfile != null && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      runCatching { WebViewCompat.getProfile(webView).cookieManager }.getOrElse { CookieManager.getInstance() }
    } else {
      CookieManager.getInstance()
    }
  }

  private fun updateToolbar() {
    val canBack = ::webView.isInitialized && webView.canGoBack()
    backBtn.isEnabled = canBack
    backBtn.setTextColor(if (canBack) Color.WHITE else Color.parseColor("#5A6170"))
    val title = webView.title?.trim()?.takeIf { it.isNotEmpty() && it != "about:blank" }
    val host = runCatching { Uri.parse(currentUrl).host }.getOrNull().orEmpty()
    titleView.text = title ?: host.ifEmpty { currentUrl }
  }

  private fun openInSystemBrowser(url: String) {
    if (!isPublicHttpUrl(url)) return
    runCatching {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
    }.onFailure {
      Toast.makeText(this, "无法打开外部浏览器", Toast.LENGTH_SHORT).show()
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun configureWebView(target: WebView) {
    val cm = cookieManagerForView()
    cm.setAcceptCookie(true)
    cm.setAcceptThirdPartyCookies(target, false)

    target.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      loadWithOverviewMode = true
      useWideViewPort = true
      setSupportZoom(true)
      builtInZoomControls = true
      displayZoomControls = false
      setSupportMultipleWindows(true)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      userAgentString = sanitizeAndroidBrowserUserAgent(userAgentString)
    }

    target.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val raw = request?.url?.toString().orEmpty()
        if (isPublicHttpUrl(raw)) {
          currentUrl = raw
          return false
        }
        return true
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        if (!url.isNullOrBlank() && isPublicHttpUrl(url)) {
          currentUrl = url
        }
        updateToolbar()
      }

      override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          Toast.makeText(this@ExternalLinkActivity, "页面渲染异常，请重新打开链接", Toast.LENGTH_SHORT).show()
          finish()
          return true
        }
        return super.onRenderProcessGone(view, detail)
      }
    }

    target.webChromeClient = object : WebChromeClient() {
      override fun onProgressChanged(view: WebView?, newProgress: Int) {
        progressBar.progress = newProgress
        progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
      }

      override fun onReceivedTitle(view: WebView?, title: String?) {
        updateToolbar()
      }

      override fun onCreateWindow(
        view: WebView?,
        isDialog: Boolean,
        isUserGesture: Boolean,
        resultMsg: Message?,
      ): Boolean {
        val hitUrl = view?.hitTestResult?.extra
        if (!hitUrl.isNullOrBlank() && isPublicHttpUrl(hitUrl)) {
          val ref = normalizeHttpsOriginReferer(currentUrl)
          if (ref.isNotEmpty()) {
            view.loadUrl(hitUrl, mapOf("Referer" to ref))
          } else {
            view.loadUrl(hitUrl)
          }
        }
        return false
      }
    }

    target.setDownloadListener { downloadUrl, userAgent, contentDisposition, mimeType, _ ->
      if (!isPublicHttpUrl(downloadUrl)) return@setDownloadListener
      val enqueued = runCatching {
        val dm = getSystemService(DOWNLOAD_SERVICE) as? DownloadManager ?: return@runCatching false
        val filename = URLUtil.guessFileName(downloadUrl, contentDisposition, mimeType)
        val req = DownloadManager.Request(Uri.parse(downloadUrl)).apply {
          setTitle(filename)
          setDescription(runCatching { Uri.parse(downloadUrl).host }.getOrNull() ?: "下载文件")
          setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
          setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
          if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
          val ref = currentUrl.takeIf { isPublicHttpUrl(it) }
          if (!ref.isNullOrBlank()) addRequestHeader("Referer", ref)
          val cookie = runCatching { cookieManagerForView().getCookie(downloadUrl) }.getOrNull()
          if (!cookie.isNullOrBlank()) addRequestHeader("Cookie", cookie)
          if (!mimeType.isNullOrBlank()) setMimeType(mimeType)
        }
        dm.enqueue(req)
        true
      }.getOrDefault(false)
      if (enqueued) {
        Toast.makeText(this, "已加入系统下载", Toast.LENGTH_SHORT).show()
      } else {
        openInSystemBrowser(downloadUrl)
      }
    }
  }

  override fun onResume() {
    super.onResume()
    AndroidBrowserHost.attach(this)
    if (::webView.isInitialized) webView.onResume()
  }

  override fun onPause() {
    AndroidBrowserHost.detach(this)
    if (::webView.isInitialized) webView.onPause()
    super.onPause()
  }

  override fun onDestroy() {
    val profile = isolatedProfile
    isolatedProfile = null
    if (::webView.isInitialized) {
      runCatching {
        webView.stopLoading()
        webView.destroy()
      }
    }
    BrowserProfiles.release(profile, applicationContext)
    super.onDestroy()
  }
}
