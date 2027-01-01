package io.pulppark.app

import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.provider.DocumentsContract
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Android Storage Access Framework (SAF) directory scanner & streaming importer.
 *
 * Android System WebView does not support `<input type="file" webkitdirectory>` and restricts
 * direct filesystem access under Scoped Storage. This helper opens Android's native
 * `ACTION_OPEN_DOCUMENT_TREE` picker, scans metadata without copying image payloads, and streams
 * selected works one-by-one into a temporary staging directory for the local Rust
 * `/api/v1/data-transfer/import-directory` endpoint before immediately removing temp files.
 */
class AndroidSafImporter(
  private val context: Context,
  private val runOnUi: (() -> Unit) -> Unit,
  private val getWebView: () -> WebView?,
) {
  private data class SafEntry(
    val docId: String,
    val name: String,
    val isDir: Boolean,
    val size: Long,
  )

  private data class SafWorkRecord(
    val key: String,
    val workDocId: String,
    val workDirName: String,
    val stagingRelParts: List<String>,
    val detectedFormat: String,
    val title: String,
    val sourceName: String,
    val suggestedLabel: String?,
    val gid: String?,
    val chapterCount: Int,
    val pageCount: Int,
    val bytes: Long,
    val hasCover: Boolean,
  )

  private data class SafSession(
    val sessionId: String,
    val treeUri: Uri,
    val rootName: String,
    val format: String,
    val dbFiles: List<SafEntry>,
    val detectedDbLabels: Int,
    val works: Map<String, SafWorkRecord>,
  )

  @Volatile
  private var pendingFormat: String = "auto"

  @Volatile
  private var currentSession: SafSession? = null

  private val importBusy = AtomicBoolean(false)
  private val cancelRequested = AtomicBoolean(false)

  init {
    cleanupStaleStagingRoot()
  }

  fun preparePick(format: String) {
    pendingFormat = when (format.lowercase()) {
      "ehviewer", "tachiyomi" -> format.lowercase()
      else -> "auto"
    }
  }

  fun cancelImport(): Boolean {
    cancelRequested.set(true)
    return true
  }

  fun onTreePicked(treeUri: Uri?) {
    if (treeUri == null) {
      dispatchEvent("hp:android-dir-scan", JSONObject().put("cancelled", true))
      return
    }
    runCatching {
      context.contentResolver.takePersistableUriPermission(
        treeUri,
        Intent.FLAG_GRANT_READ_URI_PERMISSION
      )
    }
    val chosenFormat = pendingFormat
    Thread({
      try {
        val session = scanTree(treeUri, chosenFormat)
        currentSession = session
        val itemsJson = JSONArray()
        for (work in session.works.values) {
          itemsJson.put(
            JSONObject()
              .put("path", work.key)
              .put("detectedFormat", work.detectedFormat)
              .put("title", work.title)
              .put("sourceName", work.sourceName)
              .put("suggestedLabel", work.suggestedLabel ?: JSONObject.NULL)
              .put("gid", work.gid ?: JSONObject.NULL)
              .put("authors", JSONArray())
              .put("tags", JSONArray())
              .put("chapterCount", work.chapterCount)
              .put("pageCount", work.pageCount)
              .put("bytes", work.bytes)
              .put("hasCover", work.hasCover)
              .put("alreadyImported", false)
          )
        }
        val payload = JSONObject()
          .put("sessionId", session.sessionId)
          .put("rootPath", session.rootName)
          .put("rootName", session.rootName)
          .put("detectedDbLabels", session.detectedDbLabels)
          .put("items", itemsJson)
        dispatchEvent("hp:android-dir-scan", payload)
      } catch (t: Throwable) {
        dispatchEvent(
          "hp:android-dir-scan",
          JSONObject().put("error", t.message ?: "无法读取所选文件夹")
        )
      }
    }, "pulppark-saf-scan").start()
  }

  fun startImport(payloadJson: String): Boolean {
    if (!importBusy.compareAndSet(false, true)) {
      return false
    }
    cancelRequested.set(false)
    val parsed = runCatching { JSONObject(payloadJson) }.getOrNull()
    if (parsed == null) {
      importBusy.set(false)
      return false
    }
    val sessionId = parsed.optString("sessionId").trim()
    val apiBaseUrl = parsed.optString("apiBaseUrl").trim().trimEnd('/')
    val session = currentSession
    if (session == null || session.sessionId != sessionId || !isLoopbackHttpUrl(apiBaseUrl)) {
      importBusy.set(false)
      dispatchEvent(
        "hp:android-dir-import-done",
        JSONObject().put("error", "文件夹授权已失效，请重新选择文件夹。")
      )
      return false
    }

    val selectedArr = parsed.optJSONArray("selectedPaths")
    val selectedKeys = mutableListOf<String>()
    if (selectedArr != null) {
      for (i in 0 until selectedArr.length()) {
        val k = selectedArr.optString(i).trim()
        if (k.isNotEmpty() && session.works.containsKey(k)) {
          selectedKeys.add(k)
        }
      }
    }
    if (selectedKeys.isEmpty()) {
      importBusy.set(false)
      dispatchEvent(
        "hp:android-dir-import-done",
        JSONObject().put("error", "请先勾选要导入的作品。")
      )
      return false
    }

    val requestedFormat = parsed.optString("format", "auto").trim().ifEmpty { "auto" }
    val labelMode = parsed.optString("labelMode", "auto").trim().ifEmpty { "auto" }
    val downloadLabel = parsed.optString("downloadLabel").trim()
    val labelOverridesObj = parsed.optJSONObject("labelOverrides")
    val labelOverrides = HashMap<String, String>()
    if (labelOverridesObj != null) {
      val keys = labelOverridesObj.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        val v = labelOverridesObj.optString(k).trim()
        if (k.isNotBlank() && v.isNotEmpty()) labelOverrides[k] = v
      }
    }
    val favorite = parsed.optBoolean("favorite", false)
    val categoryIds = parsed.optJSONArray("categoryIds") ?: JSONArray()

    Thread({
      val jobDir = File(File(context.cacheDir, "saf-import"), "job-${UUID.randomUUID()}")
      var imported = 0
      var skipped = 0
      var failed = 0
      val createdLabels = LinkedHashSet<String>()
      val itemsOut = JSONArray()
      val errorsOut = JSONArray()

      try {
        jobDir.mkdirs()
        // Copy EhViewer SQLite DB files once per job (capped at 64 MiB each) so Rust can read DB labels.
        val stagedDbFiles = mutableListOf<File>()
        if (session.dbFiles.isNotEmpty()) {
          val dbCacheDir = File(jobDir, "_db").apply { mkdirs() }
          for (dbEntry in session.dbFiles) {
            if (dbEntry.size <= 64L * 1024L * 1024L) {
              val dest = File(dbCacheDir, sanitizeSegment(dbEntry.name, "ehviewer.db"))
              if (copySafFile(session.treeUri, dbEntry.docId, dest)) {
                stagedDbFiles.add(dest)
              }
            }
          }
        }

        val total = selectedKeys.size
        for ((index, key) in selectedKeys.withIndex()) {
          if (cancelRequested.get()) {
            errorsOut.put("导入已取消")
            break
          }
          val work = session.works[key] ?: continue
          val stageContainer = File(jobDir, "item_$index")
          val stageRoot = File(stageContainer, "download")
          try {
            dispatchEvent(
              "hp:android-dir-import-progress",
              JSONObject()
                .put("current", index + 1)
                .put("total", total)
                .put("title", work.title)
                .put("stage", "copying")
            )

            stageRoot.mkdirs()
            if (work.detectedFormat == "ehviewer" && stagedDbFiles.isNotEmpty()) {
              for (dbFile in stagedDbFiles) {
                runCatching { dbFile.copyTo(File(stageRoot, dbFile.name), overwrite = true) }
              }
            }

            var targetDir = stageRoot
            for (seg in work.stagingRelParts) {
              targetDir = File(targetDir, sanitizeSegment(seg, "work"))
            }
            targetDir.mkdirs()

            copyWorkSubtree(session.treeUri, work.workDocId, targetDir, 0)
            if (cancelRequested.get()) {
              errorsOut.put("导入已取消")
              break
            }

            dispatchEvent(
              "hp:android-dir-import-progress",
              JSONObject()
                .put("current", index + 1)
                .put("total", total)
                .put("title", work.title)
                .put("stage", "importing")
            )

            val effectiveFormat = if (requestedFormat == "auto") work.detectedFormat else requestedFormat
            val overrideLabel = labelOverrides[work.key]
              ?: work.gid?.let { labelOverrides[it] }
              ?: ""
            val resolvedLabel = when (labelMode) {
              "none" -> ""
              "fixed" -> downloadLabel
              else -> overrideLabel.ifBlank { work.suggestedLabel?.trim().orEmpty() }.ifBlank { downloadLabel }
            }
            val reqBody = JSONObject()
              .put("path", stageRoot.absolutePath)
              .put("format", effectiveFormat)
              .put("titleOverride", work.title)
              .put("labelMode", labelMode)
              .put("favorite", favorite)
              .put("categoryIds", categoryIds)
            if (resolvedLabel.isNotEmpty()) {
              reqBody.put("downloadLabel", resolvedLabel)
            }

            val (statusCode, respText) = postLoopbackJson(
              "$apiBaseUrl/api/v1/data-transfer/import-directory",
              reqBody.toString()
            )
            if (statusCode in 200..299) {
              val rootObj = runCatching { JSONObject(respText) }.getOrNull()
              val resObj = rootObj?.optJSONObject("result")
              if (resObj != null) {
                imported += resObj.optInt("imported", 0)
                skipped += resObj.optInt("skipped", 0)
                failed += resObj.optInt("failed", 0)
                val labels = resObj.optJSONArray("createdLabels")
                if (labels != null) {
                  for (i in 0 until labels.length()) {
                    val lbl = labels.optString(i).trim()
                    if (lbl.isNotEmpty()) createdLabels.add(lbl)
                  }
                }
                val resItems = resObj.optJSONArray("items")
                if (resItems != null) {
                  for (i in 0 until resItems.length()) {
                    itemsOut.put(resItems.get(i))
                  }
                }
                val resErrs = resObj.optJSONArray("errors")
                if (resErrs != null) {
                  for (i in 0 until resErrs.length()) {
                    val e = resErrs.optString(i).trim()
                    if (e.isNotEmpty()) errorsOut.put(e)
                  }
                }
              } else {
                failed++
                errorsOut.put("${work.title}: 返回数据格式异常")
              }
            } else {
              failed++
              val errMsg = runCatching {
                JSONObject(respText).optString("message").ifBlank { "HTTP $statusCode" }
              }.getOrDefault("HTTP $statusCode")
              errorsOut.put("${work.title}: $errMsg")
            }
          } catch (t: Throwable) {
            failed++
            errorsOut.put("${work.title}: ${t.message ?: "导入失败"}")
          } finally {
            runCatching { stageContainer.deleteRecursively() }
          }
        }

        val createdLabelsArr = JSONArray()
        for (lbl in createdLabels) createdLabelsArr.put(lbl)

        val resultJson = JSONObject()
          .put("imported", imported)
          .put("skipped", skipped)
          .put("failed", failed)
          .put("createdLabels", createdLabelsArr)
          .put("items", itemsOut)
          .put("errors", errorsOut)

        dispatchEvent(
          "hp:android-dir-import-done",
          JSONObject()
            .put("result", resultJson)
            .put("cancelled", cancelRequested.get())
        )
      } catch (t: Throwable) {
        dispatchEvent(
          "hp:android-dir-import-done",
          JSONObject().put("error", t.message ?: "导入过程发生异常")
        )
      } finally {
        runCatching { jobDir.deleteRecursively() }
        importBusy.set(false)
      }
    }, "pulppark-saf-import").start()

    return true
  }

  private fun cleanupStaleStagingRoot() {
    runCatching {
      val root = File(context.cacheDir, "saf-import")
      if (root.exists()) root.deleteRecursively()
    }
  }

  private fun scanTree(treeUri: Uri, format: String): SafSession {
    val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
    val rootName = queryDisplayName(treeUri, rootDocId).ifBlank {
      rootDocId.substringAfterLast(':').substringAfterLast('/').ifBlank { "Selected Folder" }
    }
    val rootChildren = listChildren(treeUri, rootDocId)
    val dbFiles = mutableListOf<SafEntry>()
    dbFiles.addAll(rootChildren.filter { !it.isDir && isSqliteFilename(it.name) })
    for (subName in listOf("databases", "backup")) {
      rootChildren
        .firstOrNull { it.isDir && it.name.equals(subName, ignoreCase = true) }
        ?.let { dbDir ->
          dbFiles.addAll(listChildren(treeUri, dbDir.docId).filter { !it.isDir && isSqliteFilename(it.name) })
        }
    }
    val dbLabels = readEhViewerDbLabels(treeUri, dbFiles)
    val works = LinkedHashMap<String, SafWorkRecord>()

    val allowEh = format == "auto" || format == "ehviewer"
    val allowTachi = format == "auto" || format == "tachiyomi"
    val rootLabel = meaningfulDirLabel(rootName)

    // Case 0: root itself is a single EhViewer gallery
    if (allowEh) {
      inspectEhViewerDir(treeUri, rootDocId, rootName, listOf(rootName), null, rootChildren, dbLabels)?.let { w ->
        works[w.key] = w
        return SafSession(UUID.randomUUID().toString(), treeUri, rootName, format, dbFiles, dbLabels.size, works)
      }
    }

    // Case 0.5: root itself is a single Tachiyomi/local manga directory
    val rootHasDirectImages = rootChildren.any { !it.isDir && isContentImageFilename(it.name) }
    val rootHasDirectArchives = rootChildren.any { !it.isDir && isArchiveFilename(it.name) }
    val rootHasDetails = rootChildren.any { !it.isDir && it.name.equals("details.json", ignoreCase = true) }
    if (allowTachi && (rootHasDetails || rootHasDirectImages || rootHasDirectArchives)) {
      inspectTachiyomiDir(treeUri, rootDocId, rootName, listOf(rootName), null, rootChildren)?.let { w ->
        works[w.key] = w
        return SafSession(UUID.randomUUID().toString(), treeUri, rootName, format, dbFiles, dbLabels.size, works)
      }
    }

    val level1Dirs = rootChildren.filter { it.isDir && !isIgnoredDirName(it.name) }
    for (d1 in level1Dirs) {
      val d1Children = listChildren(treeUri, d1.docId)

      // 1A: <root>/<gid>-<title>
      if (allowEh) {
        val eh = inspectEhViewerDir(treeUri, d1.docId, d1.name, listOf(d1.name), rootLabel, d1Children, dbLabels)
        if (eh != null) {
          works[eh.key] = eh
          continue
        }
      }

      val level2Dirs = d1Children.filter { it.isDir && !isIgnoredDirName(it.name) }
      val d1Label = meaningfulDirLabel(d1.name) ?: rootLabel

      // 1B: <root>/<Label>/<gid>-<title>
      if (allowEh && level2Dirs.isNotEmpty()) {
        val ehChildren = mutableListOf<SafWorkRecord>()
        for (d2 in level2Dirs) {
          val d2Children = listChildren(treeUri, d2.docId)
          inspectEhViewerDir(treeUri, d2.docId, d2.name, listOf(d1.name, d2.name), d1Label, d2Children, dbLabels)?.let {
            ehChildren.add(it)
          }
        }
        if (ehChildren.isNotEmpty()) {
          for (w in ehChildren) works[w.key] = w
          continue
        }
      }

      if (!allowTachi) continue

      // 1C: <root>/<Source>/<Manga>/<Chapter>/imgs|cbz
      val d2ChildrenMap = LinkedHashMap<SafEntry, List<SafEntry>>()
      var d1IsSourceFolder = false
      for (d2 in level2Dirs) {
        val d2Children = listChildren(treeUri, d2.docId)
        d2ChildrenMap[d2] = d2Children
        if (!d1IsSourceFolder) {
          val hasDetails = d2Children.any { !it.isDir && it.name.equals("details.json", ignoreCase = true) }
          val hasArchive = d2Children.any { !it.isDir && isArchiveFilename(it.name) }
          val hasChapterSubdir = d2Children.any { sub ->
            sub.isDir && !isIgnoredDirName(sub.name) &&
              listChildren(treeUri, sub.docId).any { !it.isDir && isContentImageFilename(it.name) }
          }
          if (hasDetails || hasArchive || hasChapterSubdir) {
            d1IsSourceFolder = true
          }
        }
      }

      if (d1IsSourceFolder) {
        for ((d2, d2Children) in d2ChildrenMap) {
          inspectTachiyomiDir(treeUri, d2.docId, d2.name, listOf(d1.name, d2.name), d1Label, d2Children)?.let {
            works[it.key] = it
          }
        }
      } else {
        // 1D: <root>/<Manga>/<Chapter>/imgs or <root>/<Manga>/imgs
        inspectTachiyomiDir(treeUri, d1.docId, d1.name, listOf(d1.name), rootLabel, d1Children)?.let {
          works[it.key] = it
        }
      }
    }

    return SafSession(UUID.randomUUID().toString(), treeUri, rootName, format, dbFiles, dbLabels.size, works)
  }

  private fun readEhViewerDbLabels(treeUri: Uri, dbFiles: List<SafEntry>): Map<String, String> {
    if (dbFiles.isEmpty()) return emptyMap()
    val tmpDir = File(context.cacheDir, "saf-import/db-scan-${UUID.randomUUID()}")
    val map = LinkedHashMap<String, String>()
    try {
      tmpDir.mkdirs()
      val queries = listOf(
        "SELECT CAST(GID AS TEXT), LABEL FROM DOWNLOADS WHERE LABEL IS NOT NULL AND TRIM(LABEL) != ''",
        "SELECT CAST(gid AS TEXT), label FROM downloads WHERE label IS NOT NULL AND TRIM(label) != ''",
        "SELECT CAST(GID AS TEXT), LABEL FROM DOWNLOAD_INFO WHERE LABEL IS NOT NULL AND TRIM(LABEL) != ''",
      )
      for (entry in dbFiles) {
        if (entry.size > 64L * 1024L * 1024L) continue
        val tempDb = File(tmpDir, sanitizeSegment(entry.name, "ehviewer.db"))
        if (!copySafFile(treeUri, entry.docId, tempDb)) continue
        runCatching {
          SQLiteDatabase.openDatabase(tempDb.absolutePath, null, SQLiteDatabase.OPEN_READONLY).use { db ->
            for (sql in queries) {
              runCatching {
                db.rawQuery(sql, null).use { cursor ->
                  while (cursor.moveToNext()) {
                    val gid = cursor.getString(0)?.trim().orEmpty()
                    val label = cursor.getString(1)?.trim().orEmpty().take(64)
                    if (gid.isNotEmpty() && label.isNotEmpty()) {
                      map[gid] = label
                    }
                  }
                }
              }
              if (map.isNotEmpty()) return map
            }
            // Dynamic fallback for non-standard EhViewer fork schemas
            val tables = mutableListOf<String>()
            runCatching {
              db.rawQuery(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                null
              ).use { c ->
                while (c.moveToNext()) {
                  c.getString(0)?.takeIf { it.isNotBlank() }?.let { tables.add(it) }
                }
              }
            }
            for (tbl in tables) {
              val safeTbl = tbl.replace("\"", "\"\"")
              val cols = mutableListOf<String>()
              runCatching {
                db.rawQuery("PRAGMA table_info(\"$safeTbl\")", null).use { c ->
                  while (c.moveToNext()) {
                    c.getString(1)?.takeIf { it.isNotBlank() }?.let { cols.add(it) }
                  }
                }
              }
              val gidCol = cols.firstOrNull { it.equals("gid", true) || it.equals("gallery_id", true) }
              val lblCol = cols.firstOrNull { it.equals("label", true) || it.equals("download_label", true) }
              if (gidCol != null && lblCol != null) {
                val sG = gidCol.replace("\"", "\"\"")
                val sL = lblCol.replace("\"", "\"\"")
                runCatching {
                  db.rawQuery(
                    "SELECT CAST(\"$sG\" AS TEXT), CAST(\"$sL\" AS TEXT) FROM \"$safeTbl\" WHERE \"$sL\" IS NOT NULL AND TRIM(CAST(\"$sL\" AS TEXT)) != ''",
                    null
                  ).use { c ->
                    while (c.moveToNext()) {
                      val gid = c.getString(0)?.trim().orEmpty()
                      val label = c.getString(1)?.trim().orEmpty().take(64)
                      if (gid.isNotEmpty() && gid.all { it.isDigit() } && label.isNotEmpty()) {
                        map[gid] = label
                      }
                    }
                  }
                }
                if (map.isNotEmpty()) return map
              }
            }
          }
        }
      }
    } finally {
      runCatching { tmpDir.deleteRecursively() }
    }
    return map
  }

  private fun inspectEhViewerDir(
    treeUri: Uri,
    dirDocId: String,
    folderName: String,
    stagingRelParts: List<String>,
    parentLabel: String?,
    children: List<SafEntry>,
    dbLabels: Map<String, String>,
  ): SafWorkRecord? {
    val ehEntry = children.firstOrNull { !it.isDir && it.name.equals(".ehviewer", ignoreCase = true) }
    val ehMatch = Regex("^(\\d{1,12})-(.+)$").matchEntire(folderName)
    if (ehEntry == null && ehMatch == null) return null

    val images = children.filter { !it.isDir && isContentImageFilename(it.name) }
    if (images.isEmpty()) return null

    var title = ehMatch?.groupValues?.getOrNull(2)?.trim().orEmpty().ifBlank { folderName }
    var gid: String? = ehMatch?.groupValues?.getOrNull(1)

    if (ehEntry != null && ehEntry.size <= 512L * 1024L) {
      readSmallCleanUtf8(treeUri, ehEntry.docId)?.let { raw ->
        val trimmed = raw.trim()
        if (trimmed.startsWith("{")) {
          runCatching {
            val obj = JSONObject(trimmed)
            val g = obj.optString("gid").trim().takeIf { it.isNotEmpty() && it.all { c -> c.isDigit() } }
            if (g != null) gid = g
            val tJp = obj.optString("titleJpn").ifBlank { obj.optString("title_jpn") }.trim()
            val tEn = obj.optString("title").trim()
            if (isUsableEhTitle(tJp)) title = tJp
            else if (isUsableEhTitle(tEn)) title = tEn
          }
        } else {
          val lines = raw.lines().map { it.trim() }
          if (lines.size >= 4 && lines[0].equals("VERSION2", ignoreCase = true)) {
            val g = lines.getOrNull(2).orEmpty()
            if (g.isNotEmpty() && g.all { it.isDigit() }) gid = g
            val line5 = lines.getOrNull(5).orEmpty()
            val line6 = lines.getOrNull(6).orEmpty()
            val line8 = lines.getOrNull(8).orEmpty()
            val isSpiderInfo = isSignedInteger(line5) ||
              isSignedInteger(line6) ||
              isEhPTokenLine(line5) ||
              isEhPTokenLine(line6) ||
              isEhPTokenLine(line8)
            if (!isSpiderInfo) {
              if (isUsableEhTitle(line6)) title = line6
              else if (isUsableEhTitle(line5)) title = line5
            }
          }
        }
      }
    }

    val totalBytes = images.sumOf { it.size.coerceAtLeast(0L) }
    val hasCover = children.any { !it.isDir && isCoverFilename(it.name) }
    val key = stagingRelParts.joinToString("/")
    val suggested = gid?.let { dbLabels[it] }
      ?: parentLabel?.trim()?.takeIf { it.isNotEmpty() }
    return SafWorkRecord(
      key = key,
      workDocId = dirDocId,
      workDirName = folderName,
      stagingRelParts = stagingRelParts,
      detectedFormat = "ehviewer",
      title = title,
      sourceName = "EhViewer",
      suggestedLabel = suggested,
      gid = gid,
      chapterCount = 1,
      pageCount = images.size,
      bytes = totalBytes,
      hasCover = hasCover,
    )
  }

  private fun inspectTachiyomiDir(
    treeUri: Uri,
    dirDocId: String,
    folderName: String,
    stagingRelParts: List<String>,
    sourceLabel: String?,
    children: List<SafEntry>,
  ): SafWorkRecord? {
    var chapterCount = 0
    var pageCount = 0
    var totalBytes = 0L
    var xmlEntry: SafEntry? = null

    for (child in children) {
      if (isIgnoredDirName(child.name)) continue
      if (child.isDir) {
        val chFiles = listChildren(treeUri, child.docId)
        val imgs = chFiles.filter { !it.isDir && isContentImageFilename(it.name) }
        if (imgs.isNotEmpty()) {
          chapterCount++
          pageCount += imgs.size
          totalBytes += imgs.sumOf { it.size.coerceAtLeast(0L) }
          if (xmlEntry == null) {
            xmlEntry = chFiles.firstOrNull { !it.isDir && it.name.equals("ComicInfo.xml", ignoreCase = true) }
          }
        }
      } else if (isArchiveFilename(child.name)) {
        chapterCount++
        totalBytes += child.size.coerceAtLeast(0L)
      }
    }

    if (chapterCount == 0) {
      val directImgs = children.filter { !it.isDir && isContentImageFilename(it.name) }
      if (directImgs.isEmpty()) return null
      chapterCount = 1
      pageCount = directImgs.size
      totalBytes = directImgs.sumOf { it.size.coerceAtLeast(0L) }
    }

    var title = folderName
    val detailsEntry = children.firstOrNull { !it.isDir && it.name.equals("details.json", ignoreCase = true) }
    if (detailsEntry != null && detailsEntry.size <= 512L * 1024L) {
      readSmallUtf8(treeUri, detailsEntry.docId)?.let { raw ->
        runCatching {
          val obj = JSONObject(raw)
          val t = obj.optString("title").trim()
          if (t.isNotEmpty()) title = t
        }
      }
    } else {
      val rootXml = xmlEntry ?: children.firstOrNull { !it.isDir && it.name.equals("ComicInfo.xml", ignoreCase = true) }
      if (rootXml != null && rootXml.size <= 512L * 1024L) {
        readSmallUtf8(treeUri, rootXml.docId)?.let { raw ->
          val m = Regex("<Title>([^<]+)</Title>", RegexOption.IGNORE_CASE).find(raw)
          val t = m?.groupValues?.getOrNull(1)?.trim().orEmpty()
          if (t.isNotEmpty()) title = t
        }
      }
    }

    val hasCover = children.any { !it.isDir && isCoverFilename(it.name) }
    val key = stagingRelParts.joinToString("/")
    val suggested = sourceLabel?.trim()?.takeIf { it.isNotEmpty() }
    return SafWorkRecord(
      key = key,
      workDocId = dirDocId,
      workDirName = folderName,
      stagingRelParts = stagingRelParts,
      detectedFormat = "tachiyomi",
      title = title,
      sourceName = sourceLabel?.trim()?.takeIf { it.isNotEmpty() } ?: "Tachiyomi / Mihon",
      suggestedLabel = suggested,
      gid = null,
      chapterCount = chapterCount,
      pageCount = pageCount,
      bytes = totalBytes,
      hasCover = hasCover,
    )
  }

  private fun copyWorkSubtree(treeUri: Uri, dirDocId: String, destDir: File, depth: Int) {
    if (depth > 3 || cancelRequested.get()) return
    val children = listChildren(treeUri, dirDocId)
    for (entry in children) {
      if (cancelRequested.get()) return
      if (entry.isDir) {
        if (isIgnoredDirName(entry.name)) continue
        val childDir = File(destDir, sanitizeSegment(entry.name, "ch"))
        childDir.mkdirs()
        copyWorkSubtree(treeUri, entry.docId, childDir, depth + 1)
      } else if (shouldCopyWorkFile(entry.name)) {
        val safeName = if (entry.name.equals(".ehviewer", ignoreCase = true)) {
          ".ehviewer"
        } else {
          sanitizeSegment(entry.name, "file.bin")
        }
        copySafFile(treeUri, entry.docId, File(destDir, safeName))
      }
    }
  }

  private fun shouldCopyWorkFile(name: String): Boolean {
    val lower = name.lowercase()
    return lower == ".ehviewer" ||
      lower == "details.json" ||
      lower == "comicinfo.xml" ||
      isCoverFilename(name) ||
      isContentImageFilename(name) ||
      isArchiveFilename(name)
  }

  private fun copySafFile(treeUri: Uri, docId: String, dest: File): Boolean {
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
    return runCatching {
      context.contentResolver.openInputStream(docUri)?.use { input ->
        FileOutputStream(dest).use { output ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            if (cancelRequested.get()) return@runCatching false
            val n = input.read(buf)
            if (n <= 0) break
            output.write(buf, 0, n)
          }
          output.flush()
        }
      } ?: return false
      true
    }.getOrDefault(false)
  }

  private fun readSmallUtf8(treeUri: Uri, docId: String): String? {
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
    return runCatching {
      context.contentResolver.openInputStream(docUri)?.use { input ->
        val bytes = input.readBytes()
        if (bytes.size > 512 * 1024) return@runCatching null
        String(bytes, Charsets.UTF_8)
      }
    }.getOrNull()
  }

  private fun readSmallCleanUtf8(treeUri: Uri, docId: String): String? {
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
    return runCatching {
      context.contentResolver.openInputStream(docUri)?.use { input ->
        val bytes = input.readBytes()
        if (bytes.isEmpty() || bytes.size > 512 * 1024) return@runCatching null
        for (b in bytes) {
          val u = b.toInt() and 0xFF
          if (u == 0 || (u < 0x20 && u != 0x09 && u != 0x0A && u != 0x0D) || u == 0x7F) {
            return@runCatching null
          }
        }
        val text = String(bytes, Charsets.UTF_8)
        if (text.contains('\uFFFD')) return@runCatching null
        text
      }
    }.getOrNull()
  }

  private fun queryDisplayName(treeUri: Uri, docId: String): String {
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
    return runCatching {
      context.contentResolver.query(
        docUri,
        arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
        null,
        null,
        null
      )?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0).orEmpty() else ""
      }.orEmpty()
    }.getOrDefault("")
  }

  private fun listChildren(treeUri: Uri, parentDocId: String): List<SafEntry> {
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
      DocumentsContract.Document.COLUMN_SIZE,
    )
    val out = mutableListOf<SafEntry>()
    runCatching {
      context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
        val idxId = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
        val idxName = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        val idxMime = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
        val idxSize = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
        while (cursor.moveToNext()) {
          val id = if (idxId >= 0) cursor.getString(idxId).orEmpty() else ""
          val name = if (idxName >= 0) cursor.getString(idxName).orEmpty() else ""
          if (id.isEmpty() || name.isEmpty()) continue
          val mime = if (idxMime >= 0) cursor.getString(idxMime).orEmpty() else ""
          val size = if (idxSize >= 0 && !cursor.isNull(idxSize)) cursor.getLong(idxSize) else 0L
          val isDir = mime == DocumentsContract.Document.MIME_TYPE_DIR
          out.add(SafEntry(id, name, isDir, size))
        }
      }
    }
    out.sortWith { a, b -> naturalCompare(a.name, b.name) }
    return out
  }

  private fun postLoopbackJson(url: String, jsonBody: String): Pair<Int, String> {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(url).openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 15_000
        readTimeout = 300_000
        doOutput = true
        instanceFollowRedirects = false
        setRequestProperty("Content-Type", "application/json; charset=utf-8")
      }
      OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(jsonBody) }
      val code = conn.responseCode
      val stream = runCatching {
        if (code in 200..299) conn.inputStream else conn.errorStream
      }.getOrNull()
      val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
      Pair(code, text)
    } finally {
      runCatching { conn?.disconnect() }
    }
  }

  private fun dispatchEvent(name: String, detail: JSONObject) {
    val safeJson = detail.toString()
      .replace("\u2028", "\\u2028")
      .replace("\u2029", "\\u2029")
    val js = "window.dispatchEvent(new CustomEvent('$name', { detail: $safeJson }));"
    runOnUi {
      getWebView()?.evaluateJavascript(js, null)
    }
  }

  companion object {
    private fun isLoopbackHttpUrl(raw: String): Boolean {
      if (raw.isBlank()) return false
      return try {
        val parsed = URL(raw)
        parsed.protocol == "http" && (parsed.host == "127.0.0.1" || parsed.host == "localhost")
      } catch (_: Throwable) {
        false
      }
    }

    private fun isIgnoredDirName(name: String): Boolean {
      return name.startsWith(".") || name.endsWith("_tmp")
    }

    private fun isCoverFilename(name: String): Boolean {
      val lower = name.lowercase()
      return lower == "cover.jpg" || lower == "cover.jpeg" || lower == "cover.png" || lower == "cover.webp"
    }

    private fun isContentImageFilename(name: String): Boolean {
      if (isCoverFilename(name)) return false
      val ext = name.substringAfterLast('.', "").lowercase()
      return ext in setOf("jpg", "jpeg", "png", "webp", "gif", "avif", "bmp")
    }

    private fun isArchiveFilename(name: String): Boolean {
      val ext = name.substringAfterLast('.', "").lowercase()
      return ext == "cbz" || ext == "zip"
    }

    private fun isSqliteFilename(name: String): Boolean {
      val lower = name.lowercase()
      return lower.endsWith(".db") || lower.endsWith(".sqlite") || lower.endsWith(".sqlite3")
    }

    private fun meaningfulDirLabel(raw: String?): String? {
      val cleaned = raw?.trim()?.take(64).orEmpty()
      if (cleaned.isEmpty()) return null
      val lower = cleaned.lowercase()
      if (lower.all { it.isDigit() }) return null
      val genericNames = setOf(
        "download", "downloads", "local", "files", "file",
        "document", "documents", "storage", "emulated", "primary",
        "dcim", "pictures", "picture", "images", "image",
        "comics", "comic", "manga", "books", "book",
        "media", "sdcard", "external", "selected folder",
      )
      return if (lower in genericNames) null else cleaned
    }

    private fun isSignedInteger(raw: String): Boolean {
      val s = raw.trim()
      if (s.isEmpty()) return false
      val digits = if (s.startsWith("-")) s.substring(1) else s
      return digits.isNotEmpty() && digits.length <= 12 && digits.all { it.isDigit() }
    }

    private fun isEhPTokenLine(raw: String): Boolean {
      val parts = raw.trim().split(Regex("\\s+"))
      if (parts.size != 2) return false
      val idx = parts[0]
      val tok = parts[1]
      return idx.isNotEmpty() && idx.all { it.isDigit() } &&
        tok.length >= 6 && tok.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
    }

    private fun isUsableEhTitle(raw: String): Boolean {
      val s = raw.trim()
      return s.isNotEmpty() &&
        !s.contains('\uFFFD') &&
        !isSignedInteger(s) &&
        !isEhPTokenLine(s) &&
        !s.startsWith("http://") &&
        !s.startsWith("https://")
    }

    private fun sanitizeSegment(raw: String, fallback: String): String {
      val cleaned = raw
        .trim()
        .replace(Regex("[/\\\\:*?\"<>|\\p{Cntrl}]"), "_")
        .trim('.')
      if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") return fallback
      // Keep directory/file segment strictly under 200 UTF-8 bytes (Android ext4/f2fs limit is 255 bytes).
      val sb = StringBuilder()
      var bytes = 0
      var i = 0
      while (i < cleaned.length) {
        val cp = cleaned.codePointAt(i)
        val charLen = Character.charCount(cp)
        val utf8Len = when {
          cp <= 0x7F -> 1
          cp <= 0x7FF -> 2
          cp <= 0xFFFF -> 3
          else -> 4
        }
        if (bytes + utf8Len > 200) break
        sb.appendCodePoint(cp)
        bytes += utf8Len
        i += charLen
      }
      val out = sb.toString().trim().trim('.')
      return if (out.isEmpty() || out == "." || out == "..") fallback else out
    }

    private fun naturalCompare(a: String, b: String): Int {
      var i = 0
      var j = 0
      while (i < a.length && j < b.length) {
        val ca = a[i]
        val cb = b[j]
        if (ca.isDigit() && cb.isDigit()) {
          var ea = i
          while (ea < a.length && a[ea].isDigit()) ea++
          var eb = j
          while (eb < b.length && b[eb].isDigit()) eb++
          val na = a.substring(i, ea).trimStart('0')
          val nb = b.substring(j, eb).trimStart('0')
          if (na.length != nb.length) return na.length - nb.length
          val cmp = na.compareTo(nb)
          if (cmp != 0) return cmp
          i = ea
          j = eb
        } else {
          val cmp = ca.lowercaseChar().compareTo(cb.lowercaseChar())
          if (cmp != 0) return cmp
          i++
          j++
        }
      }
      return a.length - b.length
    }
  }
}
