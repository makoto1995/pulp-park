package io.pulppark.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder

class MainActivity : TauriActivity() {
  private var primaryWebView: WebView? = null
  private var lastBackPressMs: Long = 0L
  private var browserWorker: AndroidBrowserWorker? = null
  private var safImporter: AndroidSafImporter? = null
  @Volatile
  private var volumeKeyPagingEnabled: Boolean = false
  private var lastVolumeKeyDispatchMs: Long = 0L

  private val openDocumentTreeLauncher = registerForActivityResult(
    ActivityResultContracts.OpenDocumentTree()
  ) { treeUri ->
    safImporter?.onTreePicked(treeUri)
  }

  private val siteAuthLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) { result ->
    if (result.resultCode == Activity.RESULT_OK) {
      val loginId = result.data?.getStringExtra(SiteAuthActivity.EXTRA_LOGIN_ID).orEmpty()
      val completed = result.data?.getBooleanExtra(SiteAuthActivity.EXTRA_COMPLETED, false) == true
      val accountName = result.data?.getStringExtra(SiteAuthActivity.EXTRA_ACCOUNT_NAME).orEmpty()
      val detail = JSONObject()
        .put("loginId", loginId)
        .put("completed", completed)
        .put("accountName", accountName)
        .toString()
      val dispatchJs = "window.dispatchEvent(new CustomEvent('hp:android-auth-synced', { detail: $detail }));"
      runOnUiThread {
        primaryWebView?.evaluateJavascript(dispatchJs, null)
        // Dispatch once more after activity resume settles so throttled WebView frames never miss it.
        primaryWebView?.postDelayed({
          primaryWebView?.evaluateJavascript(dispatchJs, null)
        }, 180L)
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    safImporter = AndroidSafImporter(
      context = applicationContext,
      runOnUi = { block -> runOnUiThread(block) },
      getWebView = { primaryWebView },
    )

    browserWorker = AndroidBrowserWorker(applicationContext).also { worker ->
      AndroidBrowserHost.register(worker.browser)
      worker.browser.attach(this)
      worker.start()
    }

    val nightMode = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val barBg = if (nightMode) Color.parseColor("#13151B") else Color.parseColor("#F7F8FA")
    window.decorView.setBackgroundColor(barBg)
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !nightMode
    controller.isAppearanceLightNavigationBars = !nightMode

    val contentRoot = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(contentRoot) { view, windowInsets ->
      val bars = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      windowInsets
    }
    ViewCompat.requestApplyInsets(contentRoot)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = primaryWebView
        if (wv == null) {
          finish()
          return
        }
        // First dismiss any open HTML <dialog open> or modal overlay before navigating back.
        val dismissScript = """
          (function() {
            var dialogs = document.querySelectorAll('dialog[open]');
            if (dialogs.length > 0) {
              var top = dialogs[dialogs.length - 1];
              var closeBtn = top.querySelector('[aria-label="关闭"], [aria-label="Close"], .sub-builder-close');
              if (closeBtn) { closeBtn.click(); return 'closed'; }
              try { top.close(); return 'closed'; } catch (e) {}
            }
            return 'none';
          })();
        """.trimIndent()
        wv.evaluateJavascript(dismissScript) { raw ->
          runOnUiThread {
            if (raw != null && raw.contains("closed")) {
              return@runOnUiThread
            }
            if (wv.canGoBack()) {
              wv.goBack()
            } else {
              val now = SystemClock.elapsedRealtime()
              if (now - lastBackPressMs < 2000L) {
                finish()
              } else {
                lastBackPressMs = now
                Toast.makeText(this@MainActivity, "再按一次退出 PulpPark", Toast.LENGTH_SHORT).show()
              }
            }
          }
        }
      }
    })
  }

  override fun onResume() {
    super.onResume()
    browserWorker?.browser?.attach(this)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (volumeKeyPagingEnabled && primaryWebView != null) {
      val code = event.keyCode
      if (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN) {
        if (event.action == KeyEvent.ACTION_DOWN) {
          val now = SystemClock.elapsedRealtime()
          if (event.repeatCount == 0 || now - lastVolumeKeyDispatchMs >= 160L) {
            lastVolumeKeyDispatchMs = now
            val direction = if (code == KeyEvent.KEYCODE_VOLUME_DOWN) 1 else -1
            val js = "window.dispatchEvent(new CustomEvent('hp:volume-key', { detail: { direction: $direction } }));"
            primaryWebView?.post {
              primaryWebView?.evaluateJavascript(js, null)
            }
          }
        }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }

  override fun onPause() {
    browserWorker?.browser?.detach(this)
    super.onPause()
  }

  override fun onDestroy() {
    browserWorker?.browser?.let { AndroidBrowserHost.unregister(it) }
    browserWorker?.stop()
    browserWorker = null
    super.onDestroy()
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    primaryWebView = webView
    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    }
    webView.addJavascriptInterface(AndroidBridge(), "HentaiParkAndroid")
    webView.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
      if (isLoopbackHttpUrl(url)) {
        val suggested = extractFilenameFromHeader(contentDisposition).orEmpty()
        startLocalDownloadAndShare(url, suggested, mimeType.orEmpty())
      }
    }
  }

  private fun isLoopbackHttpUrl(raw: String?): Boolean {
    if (raw.isNullOrBlank()) return false
    return try {
      val parsed = URL(raw)
      parsed.protocol == "http" && (parsed.host == "127.0.0.1" || parsed.host == "localhost")
    } catch (_: Throwable) {
      false
    }
  }

  private fun extractFilenameFromHeader(header: String?): String? {
    if (header.isNullOrBlank()) return null
    val utf8Match = Regex("filename\\*=UTF-8''([^;]+)", RegexOption.IGNORE_CASE).find(header)
    if (utf8Match != null) {
      val decoded = runCatching { URLDecoder.decode(utf8Match.groupValues[1].trim(), "UTF-8") }.getOrNull()
      if (!decoded.isNullOrBlank()) return decoded
    }
    val plainMatch = Regex("filename=\"?([^\";]+)\"?", RegexOption.IGNORE_CASE).find(header)
    return plainMatch?.groupValues?.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }
  }

  private fun sanitizeExportFilename(raw: String, mime: String): String {
    val cleaned = raw
      .trim()
      .replace(Regex("[/\\\\:*?\"<>|\\p{Cntrl}]"), "_")
      .trim('.')
      .take(96)
    val defaultExt = when {
      mime.contains("png", ignoreCase = true) -> ".png"
      mime.contains("pdf", ignoreCase = true) -> ".pdf"
      mime.contains("comicbook", ignoreCase = true) -> ".cbz"
      mime.contains("zip", ignoreCase = true) -> ".zip"
      mime.contains("mp4", ignoreCase = true) -> ".mp4"
      mime.contains("webm", ignoreCase = true) -> ".webm"
      mime.contains("json", ignoreCase = true) -> ".json"
      mime.contains("text/plain", ignoreCase = true) -> ".txt"
      else -> ".bin"
    }
    if (cleaned.isEmpty()) return "pulppark-export$defaultExt"
    return if (cleaned.contains('.')) cleaned else "$cleaned$defaultExt"
  }

  private fun isSafePackageName(pkg: String): Boolean {
    return pkg.length in 3..128 && Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+$").matches(pkg)
  }

  private fun isAppInstalled(pkg: String): Boolean {
    if (!isSafePackageName(pkg)) return false
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        packageManager.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(pkg, 0)
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  private fun startLocalDownloadAndShare(
    url: String,
    filename: String,
    mimeType: String,
    targetPackage: String = "",
  ): Boolean {
    if (!isLoopbackHttpUrl(url)) return false
    val safeTargetPkg = targetPackage.trim().takeIf { isSafePackageName(it) }
    runOnUiThread {
      Toast.makeText(
        this@MainActivity,
        if (safeTargetPkg != null) "正在准备发送到目标应用…" else "正在准备导出文件…",
        Toast.LENGTH_SHORT
      ).show()
    }
    Thread({
      var conn: HttpURLConnection? = null
      try {
        conn = (URL(url).openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 15_000
          readTimeout = 300_000
          instanceFollowRedirects = false
        }
        val code = conn.responseCode
        if (code !in 200..299) {
          runOnUiThread {
            Toast.makeText(this@MainActivity, "导出失败（状态码 $code）", Toast.LENGTH_LONG).show()
          }
          return@Thread
        }
        val resolvedMime = conn.contentType
          ?.substringBefore(';')
          ?.trim()
          ?.takeIf { it.isNotEmpty() }
          ?: mimeType.ifBlank { "application/octet-stream" }
        val headerName = conn.getHeaderField("X-Export-Filename")
          ?.takeIf { it.isNotBlank() }
          ?.let { runCatching { URLDecoder.decode(it, "UTF-8") }.getOrNull() }
          ?: extractFilenameFromHeader(conn.getHeaderField("Content-Disposition"))
        val safeName = sanitizeExportFilename(headerName ?: filename, resolvedMime)

        val exportDir = File(cacheDir, "exports").apply { mkdirs() }
        exportDir.listFiles()
          ?.sortedByDescending { it.lastModified() }
          ?.drop(5)
          ?.forEach { runCatching { it.delete() } }

        val outFile = File(exportDir, safeName)
        conn.inputStream.use { input ->
          FileOutputStream(outFile).use { output ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n <= 0) break
              output.write(buf, 0, n)
            }
            output.flush()
          }
        }
        if (!outFile.isFile || outFile.length() == 0L) {
          runOnUiThread {
            Toast.makeText(this@MainActivity, "导出文件为空，请重试", Toast.LENGTH_LONG).show()
          }
          return@Thread
        }
        val uri = FileProvider.getUriForFile(
          this@MainActivity,
          "${applicationContext.packageName}.fileprovider",
          outFile
        )
        runOnUiThread {
          val sendIntent = Intent(Intent.ACTION_SEND).apply {
            type = resolvedMime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, safeName)
            clipData = ClipData.newRawUri(safeName, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          if (safeTargetPkg != null) {
            sendIntent.setPackage(safeTargetPkg)
            val canDirectHandle = runCatching {
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.resolveActivity(sendIntent, PackageManager.ResolveInfoFlags.of(0)) != null
              } else {
                @Suppress("DEPRECATION")
                packageManager.resolveActivity(sendIntent, 0) != null
              }
            }.getOrDefault(false)
            if (canDirectHandle) {
              grantUriPermission(safeTargetPkg, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
              startActivity(sendIntent)
              return@runOnUiThread
            }
            sendIntent.setPackage(null)
          }
          startActivity(Intent.createChooser(sendIntent, safeName))
        }
      } catch (_: Throwable) {
        runOnUiThread {
          Toast.makeText(this@MainActivity, "导出文件失败，请稍后重试", Toast.LENGTH_LONG).show()
        }
      } finally {
        runCatching { conn?.disconnect() }
      }
    }, "pulppark-export").start()
    return true
  }

  inner class AndroidBridge {
    @JavascriptInterface
    fun isAndroid(): Boolean = true

    @JavascriptInterface
    fun setVolumeKeyPaging(enabled: Boolean) {
      volumeKeyPagingEnabled = enabled
    }

    @JavascriptInterface
    fun setSystemBarTheme(dark: Boolean) {
      runOnUiThread {
        val barBg = if (dark) Color.parseColor("#13151B") else Color.parseColor("#F7F8FA")
        window.decorView.setBackgroundColor(barBg)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
      }
    }

    @JavascriptInterface
    fun openSiteAuth(payloadJson: String) {
      runOnUiThread {
        val intent = Intent(this@MainActivity, SiteAuthActivity::class.java).apply {
          putExtra(SiteAuthActivity.EXTRA_PAYLOAD, payloadJson)
        }
        siteAuthLauncher.launch(intent)
      }
    }

    @JavascriptInterface
    fun shareTextFile(filename: String, mimeType: String, content: String): Boolean {
      return try {
        val cleaned = filename
          .trim()
          .replace(Regex("[^A-Za-z0-9._-]"), "_")
          .take(80)
          .let { if (it.isEmpty() || it.startsWith(".")) "pulppark-diagnostics.txt" else it }
        val safeMime = when (mimeType.trim().lowercase()) {
          "application/json" -> "application/json"
          else -> "text/plain"
        }
        val exportDir = File(cacheDir, "exports").apply { mkdirs() }
        exportDir.listFiles()
          ?.sortedByDescending { it.lastModified() }
          ?.drop(5)
          ?.forEach { runCatching { it.delete() } }
        val outFile = File(exportDir, cleaned)
        outFile.writeText(content, Charsets.UTF_8)
        val uri = FileProvider.getUriForFile(
          this@MainActivity,
          "${applicationContext.packageName}.fileprovider",
          outFile
        )
        runOnUiThread {
          val sendIntent = Intent(Intent.ACTION_SEND).apply {
            type = safeMime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, cleaned)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          startActivity(Intent.createChooser(sendIntent, cleaned))
        }
        true
      } catch (_: Throwable) {
        false
      }
    }

    @JavascriptInterface
    fun isPackageInstalled(packageName: String): Boolean {
      return isAppInstalled(packageName.trim())
    }

    @JavascriptInterface
    fun downloadAndShare(url: String, filename: String, mimeType: String): Boolean {
      return startLocalDownloadAndShare(url, filename, mimeType)
    }

    @JavascriptInterface
    fun downloadAndSendToPackage(
      url: String,
      filename: String,
      mimeType: String,
      packageName: String,
    ): Boolean {
      return startLocalDownloadAndShare(url, filename, mimeType, packageName)
    }

    @JavascriptInterface
    fun shareTextToPackage(text: String, subject: String, packageName: String): Boolean {
      val trimmed = text.trim()
      if (trimmed.isEmpty()) return false
      val safeTargetPkg = packageName.trim().takeIf { isSafePackageName(it) }
      runOnUiThread {
        try {
          val sendIntent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, trimmed)
            if (subject.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, subject.trim())
          }
          if (safeTargetPkg != null) {
            sendIntent.setPackage(safeTargetPkg)
            val canDirectHandle = runCatching {
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.resolveActivity(sendIntent, PackageManager.ResolveInfoFlags.of(0)) != null
              } else {
                @Suppress("DEPRECATION")
                packageManager.resolveActivity(sendIntent, 0) != null
              }
            }.getOrDefault(false)
            if (canDirectHandle) {
              startActivity(sendIntent)
              return@runOnUiThread
            }
            sendIntent.setPackage(null)
          }
          startActivity(Intent.createChooser(sendIntent, subject.ifBlank { trimmed }))
        } catch (_: Throwable) {
          Toast.makeText(this@MainActivity, "发送失败，请稍后重试", Toast.LENGTH_SHORT).show()
        }
      }
      return true
    }

    @JavascriptInterface
    fun setImmersiveDarkBars(enabled: Boolean) {
      runOnUiThread {
        val nightMode = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val bg = if (enabled) Color.parseColor("#050608") else if (nightMode) Color.parseColor("#13151B") else Color.parseColor("#F7F8FA")
        window.decorView.setBackgroundColor(bg)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        val lightIcons = !enabled && !nightMode
        controller.isAppearanceLightStatusBars = lightIcons
        controller.isAppearanceLightNavigationBars = lightIcons
      }
    }

    @JavascriptInterface
    fun openExternalLink(url: String, referer: String?): Boolean {
      val trimmed = url.trim()
      if (!ExternalLinkActivity.isPublicHttpUrl(trimmed)) return false
      val ref = ExternalLinkActivity.normalizeHttpsOriginReferer(referer)
      runOnUiThread {
        try {
          val intent = Intent(this@MainActivity, ExternalLinkActivity::class.java).apply {
            putExtra(ExternalLinkActivity.EXTRA_URL, trimmed)
            if (ref.isNotEmpty()) {
              putExtra(ExternalLinkActivity.EXTRA_REFERER, ref)
            }
          }
          startActivity(intent)
        } catch (_: Throwable) {
          Toast.makeText(this@MainActivity, "无法打开链接", Toast.LENGTH_SHORT).show()
        }
      }
      return true
    }

    @JavascriptInterface
    fun openExternalUrl(url: String): Boolean {
      val trimmed = url.trim()
      if (!(trimmed.startsWith("https://") || trimmed.startsWith("http://"))) return false
      return try {
        val uri = Uri.parse(trimmed)
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase().orEmpty()
        if ((scheme != "https" && scheme != "http") ||
          host.isBlank() ||
          host == "localhost" ||
          host == "127.0.0.1" ||
          host.endsWith(".localhost") ||
          host.endsWith(".local") ||
          !uri.userInfo.isNullOrEmpty()
        ) {
          return false
        }
        runOnUiThread {
          try {
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
          } catch (_: Throwable) {
            Toast.makeText(this@MainActivity, "无法打开外部链接", Toast.LENGTH_SHORT).show()
          }
        }
        true
      } catch (_: Throwable) {
        false
      }
    }

    @JavascriptInterface
    fun pickImportDirectory(format: String): Boolean {
      val importer = safImporter ?: return false
      importer.preparePick(format)
      runOnUiThread {
        try {
          openDocumentTreeLauncher.launch(null)
        } catch (_: Throwable) {
          Toast.makeText(this@MainActivity, "无法打开系统文件夹选择器", Toast.LENGTH_SHORT).show()
        }
      }
      return true
    }

    @JavascriptInterface
    fun importPickedDirectory(payloadJson: String): Boolean {
      return safImporter?.startImport(payloadJson) == true
    }

    @JavascriptInterface
    fun cancelPickedDirectoryImport(): Boolean {
      return safImporter?.cancelImport() == true
    }
  }
}
