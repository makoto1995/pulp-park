package io.pulppark.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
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

class MainActivity : TauriActivity() {
  private var primaryWebView: WebView? = null
  private var lastBackPressMs: Long = 0L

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
  }

  inner class AndroidBridge {
    @JavascriptInterface
    fun isAndroid(): Boolean = true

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
  }
}
