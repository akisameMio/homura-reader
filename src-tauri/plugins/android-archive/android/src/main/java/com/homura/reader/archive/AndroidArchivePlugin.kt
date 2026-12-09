package com.homura.reader.archive

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import android.util.Base64
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipEntry
import java.util.zip.ZipException
import java.util.zip.ZipFile
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

private const val SOURCE_ROOT = "homura-native-sources"
private const val CACHE_ROOT = "homura-native-pages"
private const val MAX_ENTRIES = 20_000
private const val MAX_PAGE_BYTES = 256L * 1024 * 1024
private const val MAX_CACHE_FILES = 32
private const val MAX_CACHE_BYTES = 192L * 1024 * 1024
private const val MAX_PAGE_WIDTH = 2048
private const val MAX_PAGE_HEIGHT = 16_384
private const val MAX_PAGE_PIXELS = 8_000_000L
private const val PAGE_JPEG_QUALITY = 88
private const val PAGE_WEBP_QUALITY = 82
private const val PREFETCH_AHEAD = 3
private const val DOCUMENT_PREFETCH_AHEAD = 2
private const val MAX_TEXT_PATHS = 5_000
private const val MAX_TEXT_ENTRY_BYTES = 8L * 1024 * 1024
private const val MAX_TEXT_TOTAL_BYTES = 32L * 1024 * 1024
private const val MAX_IMPORT_FILE_BYTES = 4L * 1024 * 1024 * 1024
private const val MAX_IMPORT_ARCHIVE_BYTES = 16L * 1024 * 1024 * 1024
private const val MAX_IMPORT_NAME_CHARS = 180
private const val MAX_IMPORT_NAME_BYTES = 200
private const val MAX_IMPORT_TREE_ENTRIES = 20_000
private const val MAX_IMPORT_TREE_DEPTH = 64
private const val IMPORT_PART_PREFIX = ".homura-import-"
private const val REFERENCE_PREFS = "homura_saf_references"
private const val REFERENCE_PREFIX = "grant_"
private const val MAX_REFERENCE_CHUNK_BYTES = 1024 * 1024
private const val MAX_REFERENCE_SESSIONS = 4
private const val REFERENCE_SESSION_IDLE_MS = 15_000L
private const val REFERENCE_METADATA_TTL_MS = 15_000L
private const val MAX_PDF_RENDER_EDGE = 2400
private const val MAX_PDF_RENDER_PIXELS = 4 * 1024 * 1024
private const val PDF_JPEG_QUALITY = 88
private const val PDF_CACHE_PREFIX = "pdf-"
private const val PDF_STAMP_FILE = ".pdf-stamp"
// 旧版条漫缓存已经按长边缩小，换前缀以便重新从原图生成。
private const val ARCHIVE_CACHE_PREFIX = "zip-v2-"

private val IMAGE_NAME = Regex(""".*\.(jpg|jpeg|jfif|png|webp|gif|avif|bmp)$""", RegexOption.IGNORE_CASE)

@InvokeArg
class OpenOptions {
  lateinit var archiveId: String
  lateinit var path: String
  var scanDimensions: Boolean = true
  var includeEntries: Boolean = true
}

@InvokeArg
class OpenPdfOptions {
  lateinit var archiveId: String
  var path: String? = null
  var referenceToken: String? = null
  var initialPage: Int = -1
}

@InvokeArg
class PageOptions {
  lateinit var archiveId: String
  var index: Int = -1
  var prefetchIndices: IntArray? = null
}

@InvokeArg
class CloseOptions {
  lateinit var archiveId: String
}

@InvokeArg
class CacheOptions {
  lateinit var bookId: String
}

@InvokeArg
class TextBatchOptions {
  lateinit var archiveId: String
  lateinit var pathsJson: String
}

@InvokeArg
class InspectImportOptions {
  lateinit var uris: Array<String>
}

@InvokeArg
class StageImportUriOptions {
  lateinit var bookId: String
  lateinit var uri: String
  var name: String? = null
}

@InvokeArg
class ImportPickerOptions {
  var multiple: Boolean? = null
  var persistReadAccess: Boolean = false
}

@InvokeArg
class ImportFolderPickerOptions {
  var persistReadAccess: Boolean = false
}

@InvokeArg
class ReferenceOptions {
  lateinit var referenceToken: String
}

@InvokeArg
class InspectReferenceMobiOptions {
  lateinit var referenceToken: String
  var fallbackTitle: String = "MOBI"
  var coverMaxEdge: Int = 480
}

@InvokeArg
class HashReferenceOptions {
  lateinit var referenceToken: String
  var uri: String? = null
}

@InvokeArg
class ReadReferenceOptions {
  lateinit var referenceToken: String
  var offset: Long = 0
  var length: Int = 256 * 1024
}

@InvokeArg
class ReleaseReferenceOptions {
  lateinit var referenceTokens: Array<String>
}

private class ArchiveSession(
  val id: String,
  val bookId: String,
  val zipFile: ZipFile,
  val entries: List<ZipEntry>,
  val entryIndexByName: Map<String, Int>,
  val entryIndexByLowerName: Map<String, Int>,
  val cache: PageFileCache,
  // 只有 CBZ 的图片条目顺序等于阅读顺序；EPUB 文档的条目索引和页序无关
  val sequentialPages: Boolean
) {
  val lock = Any()
  val pageLocks = ConcurrentHashMap<Int, Any>()
  val prefetchGeneration = AtomicInteger()
}

private class PdfSession(
  val id: String,
  val bookId: String,
  val descriptor: ParcelFileDescriptor,
  val renderer: PdfRenderer,
  val pageCount: Int,
  val cache: PageFileCache
) {
  val lock = Any()
  val pageLocks = ConcurrentHashMap<Int, Any>()
  val prefetchGeneration = AtomicInteger()
  @Volatile var closed = false
}

private fun readPageBounds(file: File): BitmapFactory.Options =
  BitmapFactory.Options().apply {
    inJustDecodeBounds = true
    try {
      BitmapFactory.decodeFile(file.path, this)
    } catch (_: Exception) {
      // 无法读取尺寸时保留原始文件。
    }
  }

private data class CachedPage(val file: File, val bytes: Long, val width: Int = 0, val height: Int = 0)

// 由所属会话的 lock 保护。磁盘目录只在首次访问时用于恢复已有缓存。
private class PageFileCache(val dir: File) {
  private val pages = LinkedHashMap<String, CachedPage>(MAX_CACHE_FILES + 1, 0.75f, true)
  private var initialized = false
  private var totalBytes = 0L

  fun find(vararg names: String): CachedPage? {
    load()
    for (name in names) {
      val page = pages[name] ?: continue
      if (page.bytes > 0 && page.file.isFile) {
        if (page.width != 0 || page.height != 0) return page
        val bounds = readPageBounds(page.file)
        return page.copy(width = bounds.outWidth, height = bounds.outHeight).also { pages[name] = it }
      }
      totalBytes -= page.bytes
      pages.remove(name)
    }
    return null
  }

  fun remember(page: CachedPage) {
    load()
    totalBytes += page.bytes - (pages.put(page.file.name, page)?.bytes ?: 0L)
    trim()
  }

  fun clearPdfPages() {
    load()
    val iterator = pages.values.iterator()
    while (iterator.hasNext()) {
      val page = iterator.next()
      if (page.file.name.startsWith(PDF_CACHE_PREFIX)) {
        if (!delete(page.file)) throw IOException("无法清除旧 PDF 页面缓存")
        iterator.remove()
        totalBytes -= page.bytes
      }
    }
  }

  private fun load() {
    if (initialized) return
    val files = dir.listFiles { file ->
      file.isFile && !file.name.startsWith(".") && !file.name.endsWith(".part") && !file.name.endsWith(".src")
    }.orEmpty()
    for ((file, _) in files.map { it to it.lastModified() }.sortedBy { it.second }) {
      if (!file.name.startsWith(ARCHIVE_CACHE_PREFIX) && !file.name.startsWith(PDF_CACHE_PREFIX)) {
        if (delete(file)) continue
      }
      val bytes = file.length()
      if (bytes == 0L && delete(file)) continue
      pages[file.name] = CachedPage(file, bytes)
      totalBytes += bytes
    }
    initialized = true
    trim()
  }

  private fun trim() {
    val iterator = pages.values.iterator()
    while ((pages.size > MAX_CACHE_FILES || totalBytes > MAX_CACHE_BYTES) && iterator.hasNext()) {
      val oldest = iterator.next()
      if (!iterator.hasNext()) break
      if (delete(oldest.file)) {
        totalBytes -= oldest.bytes
        iterator.remove()
      }
    }
  }

  private fun delete(file: File): Boolean = file.delete() || !file.exists()
}

private class TextEntryTooLargeException : Exception()

private class NativeImportException(
  val code: String,
  message: String
) : Exception(message)

private data class ImportUriMetadata(
  val name: String,
  val size: Long,
  val mime: String,
  val modifiedMs: Long
)

private data class ReferenceGrant(
  val token: String,
  val uri: String,
  val grantUri: String,
  val name: String,
  val size: Long,
  val mime: String,
  val modifiedMs: Long
)

private data class ResolvedReference(
  val grant: ReferenceGrant,
  val current: ImportUriMetadata,
  val seekable: Boolean,
  val stale: Boolean,
  val resolvedSize: Long
)

private class ReferenceReadSession(
  val token: String,
  val resolved: ResolvedReference,
  val descriptor: ParcelFileDescriptor,
  val input: FileInputStream,
  val channel: FileChannel,
  @Volatile var lastUsedMs: Long
) {
  val ioLock = Any()
  @Volatile var closed = false

  fun closeQuietly() {
    closed = true
    try {
      channel.close()
    } catch (_: Throwable) {}
    try {
      input.close()
    } catch (_: Throwable) {}
    try {
      descriptor.close()
    } catch (_: Throwable) {}
  }
}

@TauriPlugin
class AndroidArchivePlugin(private val activity: Activity) : Plugin(activity) {
  private var lastImportFolderUri: Uri? = null
  private val referenceLock = Any()
  private val referenceSessionLock = Any()
  private val referenceSessions = LinkedHashMap<String, ReferenceReadSession>(MAX_REFERENCE_SESSIONS + 1, 0.75f, true)
  private val recentResolvedReferences = LinkedHashMap<String, Pair<ResolvedReference, Long>>(16, 0.75f, true)
  private var referenceReaperTask: ScheduledFuture<*>? = null
  private val sessions = HashMap<String, ArchiveSession>()
  private val pdfSessions = HashMap<String, PdfSession>()
  private val executor: ExecutorService = Executors.newFixedThreadPool(3) { runnable ->
    Thread(runnable, "homura-archive").apply { isDaemon = true }
  }
  private val prefetchExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "homura-archive-prefetch").apply { isDaemon = true }
  }
  private val referenceReaper: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { runnable ->
    Thread(runnable, "homura-reference-reaper").apply { isDaemon = true }
  }

  init {
    // 导入进程被杀时 .part 来不及清理，下一次启动先回收残留临时文件。
    executor.execute(::cleanupImportPartFiles)
  }

  @Command
  fun open(invoke: Invoke) {
    val options = invoke.parseArgs(OpenOptions::class.java)
    runAsync(invoke) {
      val archiveFile = resolveArchiveFile(options.path)
      val (zipFile, entries) = openZipFile(archiveFile, ::readImageEntries)
      try {
        if (entries.isEmpty()) throw IllegalStateException("压缩包内未找到图片")

        val dimensions = if (options.scanDimensions) {
          readPageDimensions(zipFile, entries)
        } else {
          emptyList()
        }
        val session = createSession(options.archiveId, zipFile, entries, sequentialPages = true)
        replaceSession(session)

        JSObject().apply {
          put("archiveId", options.archiveId)
          put("entries", JSArray().apply {
            entries.forEachIndexed { index, entry ->
              put(entryJson(entry, index, dimensions.getOrNull(index)))
            }
          })
        }
      } catch (error: Throwable) {
        runCatching { zipFile.close() }
        throw error
      }
    }
  }

  @Command
  fun openDocument(invoke: Invoke) {
    val options = invoke.parseArgs(OpenOptions::class.java)
    runAsync(invoke) {
      val archiveFile = resolveArchiveFile(options.path)
      val (zipFile, entries) = openZipFile(archiveFile, ::readAllEntries)
      try {
        if (entries.isEmpty()) throw IllegalStateException("压缩包内没有可读取的条目")

        val dimensions = if (options.includeEntries && options.scanDimensions) {
          readPageDimensions(zipFile, entries)
        } else {
          emptyList()
        }
        val session = createSession(options.archiveId, zipFile, entries, sequentialPages = false)
        replaceSession(session)

        JSObject().apply {
          put("archiveId", options.archiveId)
          if (options.includeEntries) {
            put("entries", JSArray().apply {
              entries.forEachIndexed { index, entry ->
                put(entryJson(entry, index, dimensions.getOrNull(index)))
              }
            })
          }
        }
      } catch (error: Throwable) {
        runCatching { zipFile.close() }
        throw error
      }
    }
  }

  @Command
  fun openPdf(invoke: Invoke) {
    val options = invoke.parseArgs(OpenPdfOptions::class.java)
    runAsync(invoke) {
      try {
        if (options.archiveId.isBlank()) {
          throw NativeImportException("NATIVE_INVALID_DATA", "缺少 PDF 会话标识")
        }
        val descriptor: ParcelFileDescriptor
        val cacheStamp: String
        if (!options.referenceToken.isNullOrBlank()) {
          val resolved = resolveReferenceBlocking(options.referenceToken!!)
          if (resolved.stale) throw referenceStaleError()
          if (!resolved.seekable) {
            throw NativeImportException("NATIVE_UNSUPPORTED", "文件提供方不支持有界随机读取")
          }
          val uri = contentUriOrThrow(resolved.grant.uri)
          descriptor = try {
            activity.contentResolver.openFileDescriptor(uri, "r")
              ?: throw NativeImportException("NATIVE_COMMAND_FAILED", "无法打开文件引用")
          } catch (error: SecurityException) {
            throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件读取授权已被撤销")
          }
          cacheStamp = "ref:${resolved.resolvedSize}:${resolved.current.modifiedMs}"
        } else if (!options.path.isNullOrBlank()) {
          val pdfFile = resolveArchiveFile(options.path!!)
          descriptor = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY)
          cacheStamp = "file:${pdfFile.length()}:${pdfFile.lastModified()}"
        } else {
          throw NativeImportException("NATIVE_INVALID_DATA", "缺少 PDF 文件路径或引用")
        }

        val renderer = try {
          PdfRenderer(descriptor)
        } catch (error: SecurityException) {
          try { descriptor.close() } catch (_: Throwable) {}
          throw NativeImportException("NATIVE_UNSUPPORTED", "暂不支持原生打开加密 PDF")
        } catch (error: IOException) {
          try { descriptor.close() } catch (_: Throwable) {}
          throw NativeImportException(
            "NATIVE_UNSUPPORTED",
            error.message?.takeIf { it.isNotBlank() } ?: "无法使用原生渲染器打开 PDF"
          )
        } catch (error: Throwable) {
          try { descriptor.close() } catch (_: Throwable) {}
          throw NativeImportException(
            "NATIVE_COMMAND_FAILED",
            error.message?.takeIf { it.isNotBlank() } ?: "无法使用原生渲染器打开 PDF"
          )
        }

        val pageCount = try {
          renderer.pageCount
        } catch (error: Throwable) {
          try { renderer.close() } catch (_: Throwable) {}
          try { descriptor.close() } catch (_: Throwable) {}
          throw error
        }
        if (pageCount <= 0) {
          try { renderer.close() } catch (_: Throwable) {}
          try { descriptor.close() } catch (_: Throwable) {}
          throw NativeImportException("NATIVE_INVALID_DATA", "PDF 中没有可显示的页面")
        }
        if (pageCount > MAX_ENTRIES) {
          try { renderer.close() } catch (_: Throwable) {}
          try { descriptor.close() } catch (_: Throwable) {}
          throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "PDF 页数过多")
        }

        val cache = PageFileCache(cacheDirFor(options.archiveId))
        val session = PdfSession(options.archiveId, options.archiveId, descriptor, renderer, pageCount, cache)
        try {
          synchronized(session.lock) {
            replacePdfSession(session)
            requireActivePdfSession(session)
            syncPdfCacheStamp(cache, cacheStamp)
          }
          val result = JSObject().apply {
            put("archiveId", options.archiveId)
            put("pageCount", pageCount)
          }
          if (options.initialPage in 0 until pageCount) {
            val initial = ensurePdfPageFile(session, options.initialPage)
            initial.put("index", options.initialPage)
            result.put("initialPage", initial)
            schedulePdfPrefetch(session, options.initialPage, session.prefetchGeneration.incrementAndGet())
          }
          result
        } catch (error: Throwable) {
          synchronized(sessions) {
            if (pdfSessions[session.id] === session) pdfSessions.remove(session.id)
          }
          closePdfSessionHandle(session)
          throw error
        }
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  @Command
  fun extract(invoke: Invoke) {
    val options = invoke.parseArgs(PageOptions::class.java)
    runAsync(invoke) {
      val (archiveSession, pdfSession) = synchronized(sessions) {
        sessions[options.archiveId] to pdfSessions[options.archiveId]
      }
      if (archiveSession != null) {
        val upcoming = prefetchEntries(archiveSession, options)
        val generation = if (archiveSession.sequentialPages || options.prefetchIndices != null) {
          archiveSession.prefetchGeneration.incrementAndGet()
        } else null
        val page = checkNotNull(ensurePageFile(archiveSession, options.index))
        if (generation != null && upcoming.isNotEmpty()) schedulePrefetch(archiveSession, upcoming, generation)
        return@runAsync pageJson(page)
      }
      if (pdfSession != null) {
        // 前台翻页立即推进预取世代，避免后台预取继续抢占 PdfRenderer 会话锁
        val generation = pdfSession.prefetchGeneration.incrementAndGet()
        val page = ensurePdfPageFile(pdfSession, options.index)
        schedulePdfPrefetch(pdfSession, options.index, generation)
        return@runAsync page
      }
      throw IllegalStateException("压缩包会话已关闭")
    }
  }

  @Command
  fun readTextBatch(invoke: Invoke) {
    val options = invoke.parseArgs(TextBatchOptions::class.java)
    runAsync(invoke) {
      val session = synchronized(sessions) { sessions[options.archiveId] }
        ?: throw IllegalStateException("压缩包会话已关闭")
      val paths = JSONArray(options.pathsJson)
      if (paths.length() > MAX_TEXT_PATHS) {
        throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "批量读取文本条目过多")
      }

      val texts = JSArray()
      var totalBytes = 0L
      synchronized(session.lock) {
        for (index in 0 until paths.length()) {
          if (totalBytes >= MAX_TEXT_TOTAL_BYTES) break
          val path = paths.optString(index, "")
          if (path.isEmpty()) continue
          val entryIndex = resolveSessionEntryIndex(session, path) ?: continue
          val entry = session.entries[entryIndex]
          if (entry.isDirectory) continue
          if (entry.size > MAX_TEXT_ENTRY_BYTES) {
            throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "压缩包单个文本条目超过 8 MiB")
          }

          val remaining = MAX_TEXT_TOTAL_BYTES - totalBytes
          val bytes = try {
            readEntryBytes(session, entry, minOf(MAX_TEXT_ENTRY_BYTES, remaining))
          } catch (_: TextEntryTooLargeException) {
            if (remaining >= MAX_TEXT_ENTRY_BYTES) {
              throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "压缩包单个文本条目超过 8 MiB")
            }
            continue
          }
          totalBytes += bytes.size
          texts.put(JSObject().apply {
            put("path", path)
            put("text", bytes.toString(Charsets.UTF_8).removePrefix("\uFEFF"))
            put("size", bytes.size)
          })
        }
      }

      JSObject().apply {
        put("texts", texts)
        put("totalBytes", totalBytes)
      }
    }
  }

  @Command
  fun close(invoke: Invoke) {
    val options = invoke.parseArgs(CloseOptions::class.java)
    runAsync(invoke) {
      closeSession(options.archiveId)
      null
    }
  }

  @Command
  fun clearBook(invoke: Invoke) {
    val options = invoke.parseArgs(CacheOptions::class.java)
    runAsync(invoke) {
      closeBookSessions(options.bookId)
      cacheDirFor(options.bookId).deleteRecursively()
      null
    }
  }

  @Command
  fun clearAll(invoke: Invoke) {
    runAsync(invoke) {
      closeAllSessions()
      File(activity.cacheDir, CACHE_ROOT).deleteRecursively()
      null
    }
  }

  @Command
  fun inspectImportUris(invoke: Invoke) {
    val options = invoke.parseArgs(InspectImportOptions::class.java)
    runAsync(invoke) {
      JSObject().apply {
        put("files", JSArray().apply {
          options.uris.forEach { rawUri ->
            if (rawUri.isBlank()) return@forEach
            val metadata = inspectImportUri(rawUri)
            put(JSObject().apply {
              put("uri", rawUri)
              put("name", metadata.name)
              put("size", metadata.size)
              put("mime", metadata.mime)
              put("modifiedMs", metadata.modifiedMs)
            })
          }
        })
      }
    }
  }

  @Command
  fun resolveReference(invoke: Invoke) {
    val options = invoke.parseArgs(ReferenceOptions::class.java)
    runAsync(invoke) {
      try {
        val resolved = resolveReferenceCached(options.referenceToken, forceFresh = true)
        var evicted: ReferenceReadSession? = null
        synchronized(referenceSessionLock) {
          val existing = referenceSessions[options.referenceToken]
          if (
            existing != null &&
            (resolved.stale || !resolved.seekable ||
              existing.resolved.resolvedSize != resolved.resolvedSize ||
              existing.resolved.current.modifiedMs != resolved.current.modifiedMs)
          ) {
            evicted = referenceSessions.remove(options.referenceToken)
          }
        }
        evicted?.closeQuietly()
        referenceResultJson(resolved)
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  @Command
  fun inspectReferenceMobi(invoke: Invoke) {
    val options = invoke.parseArgs(InspectReferenceMobiOptions::class.java)
    runAsync(invoke) {
      try {
        inspectReferenceMobiBlocking(options)
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  @Command
  fun readReference(invoke: Invoke) {
    val options = invoke.parseArgs(ReadReferenceOptions::class.java)
    runAsync(invoke) {
      try {
        readReferenceBlocking(options)
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  @Command
  fun hashReference(invoke: Invoke) {
    val options = invoke.parseArgs(HashReferenceOptions::class.java)
    runAsync(invoke) {
      try {
        hashReferenceBlocking(options.referenceToken, options.uri)
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  @Command
  fun openReferenceArchive(invoke: Invoke) {
    val options = invoke.parseArgs(ReferenceOptions::class.java)
    runAsync(invoke) {
      try {
        val resolved = resolveReferenceBlocking(options.referenceToken)
        if (!isArchiveName(resolved.grant.name)) {
          throw NativeImportException("NATIVE_UNSUPPORTED", "引用不是 EPUB、CBZ 或 ZIP 压缩包")
        }
        if (resolved.stale) throw referenceStaleError()
        referenceResultJson(resolved).apply {
          // java.util.zip.ZipFile 只能打开本地 File。这里明确暴露有界引用读取，
          // 不通过后台复制文件冒充 SAF 压缩包随机访问。
          put("nativeRandomAccess", false)
          put("readMode", "bounded-chunks")
          put("maxChunkBytes", MAX_REFERENCE_CHUNK_BYTES)
          put("reason", "Android SAF URI cannot be opened directly by java.util.zip.ZipFile")
        }
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  @Command
  fun releaseReference(invoke: Invoke) {
    val options = invoke.parseArgs(ReleaseReferenceOptions::class.java)
    runAsync(invoke) {
      releaseReferencesBlocking(options.referenceTokens)
    }
  }

  @Command
  fun pickImportUris(invoke: Invoke) {
    try {
      val options = invoke.parseArgs(ImportPickerOptions::class.java)
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        // DocumentsUI 会严格按 EXTRA_MIME_TYPES 过滤，而 Downloads provider
        // 常把 .mobi 报成 application/octet-stream 甚至不报 MIME。
        // 因此放开所有类型，由 JS 侧按扩展名筛选。
        type = "*/*"
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, options.multiple ?: true)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      }
      startActivityForResult(invoke, intent, "importPickerResult")
    } catch (error: Throwable) {
      invoke.reject("NATIVE_UNAVAILABLE: 无法打开系统文件选择器")
    }
  }

  @ActivityCallback
  fun importPickerResult(invoke: Invoke, result: ActivityResult) {
    when (result.resultCode) {
      Activity.RESULT_OK -> {
        val data = result.data
        val uris = mutableListOf<String>()
        data?.clipData?.let { clip ->
          for (index in 0 until clip.itemCount) {
            clip.getItemAt(index)?.uri?.toString()?.let(uris::add)
          }
        } ?: data?.data?.let { uris.add(it.toString()) }
        val options = invoke.parseArgs(ImportPickerOptions::class.java)
        runAsync(invoke) {
          val references = JSArray()
          if (options.persistReadAccess) {
            val editor = referencePreferences().edit()
            var anyPersisted = false
            uris.forEach { rawUri ->
              try {
                references.put(persistPickedReference(rawUri, editor))
                anyPersisted = true
              } catch (error: Throwable) {
                references.put(referenceUnavailableJson(rawUri, error))
              }
            }
            if (anyPersisted) {
              synchronized(referenceLock) {
                if (!editor.commit()) {
                  throw NativeImportException("NATIVE_COMMAND_FAILED", "无法保存文件引用授权")
                }
              }
            }
          }
          JSObject().apply {
            // files 保持旧版字符串结构；reference 模式额外读取 references。
            put("files", JSArray.from(uris.toTypedArray()))
            put("references", references)
          }
        }
      }
      Activity.RESULT_CANCELED -> invoke.reject("NATIVE_CANCELLED: 用户取消选择")
      else -> invoke.reject("NATIVE_COMMAND_FAILED: 系统文件选择器返回异常")
    }
  }

  @Command
  fun pickImportFolder(invoke: Invoke) {
    try {
      invoke.parseArgs(ImportFolderPickerOptions::class.java)
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          // 文件选择器可能记住内置存储或 Download 根目录，两处都不能授予目录权限。
          val initialUri = lastImportFolderUri ?: DocumentsContract.buildDocumentUri(
            "com.android.externalstorage.documents",
            "primary:${Environment.DIRECTORY_DOCUMENTS}"
          )
          putExtra(DocumentsContract.EXTRA_INITIAL_URI, initialUri)
        }
      }
      startActivityForResult(invoke, intent, "importFolderResult")
    } catch (error: Exception) {
      invoke.reject("NATIVE_UNAVAILABLE: 无法打开系统文件夹选择器")
    }
  }

  @ActivityCallback
  fun importFolderResult(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode == Activity.RESULT_CANCELED) {
      invoke.reject("NATIVE_CANCELLED: 用户取消选择")
      return
    }
    val treeUri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || treeUri == null ||
      treeUri.scheme != "content" || !DocumentsContract.isTreeUri(treeUri)) {
      invoke.reject("NATIVE_INVALID_DATA: 系统文件夹选择器没有返回有效目录")
      return
    }
    lastImportFolderUri = DocumentsContract.buildDocumentUriUsingTree(
      treeUri, DocumentsContract.getTreeDocumentId(treeUri)
    )
    runAsync(invoke) {
      try {
        val options = invoke.parseArgs(ImportFolderPickerOptions::class.java)
        val referenceGrantUri = treeUri.takeIf { options.persistReadAccess }
        scanImportTree(treeUri, referenceGrantUri)
      } catch (error: Exception) {
        throw nativeImportError(error)
      }
    }
  }

  private fun scanImportTree(treeUri: Uri, referenceGrantUri: Uri?): JSObject {
    val rootId = DocumentsContract.getTreeDocumentId(treeUri)
    val rootUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootId)
    val rootName = inspectImportUri(rootUri.toString()).name
    val files = JSArray()
    val referenceEditor = referenceGrantUri?.let { referencePreferences().edit() }
    val visitedDirectories = mutableSetOf(rootId)
    val projection = arrayOf(
      Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
      Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED
    )
    var scannedEntries = 0

    fun scanDirectory(parentId: String, parentPath: String, depth: Int) {
      if (depth > MAX_IMPORT_TREE_DEPTH) {
        throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "文件夹层级过深")
      }
      val children = mutableListOf<Pair<String, String>>()
      val childUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId)
      val cursor = activity.contentResolver.query(childUri, projection, null, null, null)
        ?: throw NativeImportException("NATIVE_COMMAND_FAILED", "无法读取所选目录")
      cursor.use {
        val idColumn = it.getColumnIndexOrThrow(Document.COLUMN_DOCUMENT_ID)
        val nameColumn = it.getColumnIndexOrThrow(Document.COLUMN_DISPLAY_NAME)
        val mimeColumn = it.getColumnIndexOrThrow(Document.COLUMN_MIME_TYPE)
        val sizeColumn = it.getColumnIndex(Document.COLUMN_SIZE)
        val modifiedColumn = it.getColumnIndex(Document.COLUMN_LAST_MODIFIED)
        while (it.moveToNext()) {
          if (++scannedEntries > MAX_IMPORT_TREE_ENTRIES) {
            throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "文件夹条目过多")
          }
          val id = it.getString(idColumn) ?: continue
          val name = it.getString(nameColumn) ?: continue
          if (name.isBlank() || name.startsWith(".") || name == "__MACOSX" ||
            '/' in name || '\\' in name) continue
          val relativePath = "$parentPath/$name"
          if (it.getString(mimeColumn) == Document.MIME_TYPE_DIR) {
            if (visitedDirectories.add(id)) children.add(id to relativePath)
          } else if (isSupportedImportName(name)) {
            val fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, id)
            val hasSize = sizeColumn >= 0 && !it.isNull(sizeColumn)
            val entrySize = if (hasSize) it.getLong(sizeColumn).coerceAtLeast(0L) else 0L
            val hasModified = modifiedColumn >= 0 && !it.isNull(modifiedColumn)
            val entryModified = if (hasModified) it.getLong(modifiedColumn).coerceAtLeast(0L) else 0L
            val entryMime = (if (mimeColumn >= 0 && !it.isNull(mimeColumn)) it.getString(mimeColumn) else null)
              ?.takeIf { raw -> raw.isNotBlank() } ?: mimeFor(name)
            files.put(JSObject().apply {
              put("uri", fileUri.toString())
              put("name", name)
              put("relativePath", relativePath)
              if (hasSize) put("size", entrySize)
              if (hasModified) put("modifiedMs", entryModified)
              if (referenceGrantUri != null) {
                try {
                  val metadata = if (hasSize && entrySize > 0L) {
                    ImportUriMetadata(
                      name = name,
                      size = entrySize,
                      mime = entryMime,
                      modifiedMs = entryModified
                    )
                  } else {
                    inspectImportUri(fileUri.toString())
                  }
                  val grant = createReferenceGrant(fileUri, referenceGrantUri, metadata, referenceEditor)
                  put("referenceToken", grant.token)
                  put("referenceAvailable", true)
                } catch (error: Throwable) {
                  put("referenceAvailable", false)
                  put("referenceError", referenceErrorMessage(error))
                }
              }
            })
          }
        }
      }
      // 先关闭父目录游标，避免深层目录同时占用多个 provider 游标。
      for ((id, path) in children) scanDirectory(id, path, depth + 1)
    }

    scanDirectory(rootId, rootName.replace('/', '_').replace('\\', '_'), 0)
    if (referenceGrantUri != null && referenceEditor != null && files.length() > 0) {
      synchronized(referenceLock) {
        takePersistableReadGrant(referenceGrantUri)
        if (!referenceEditor.commit()) {
          throw NativeImportException("NATIVE_COMMAND_FAILED", "无法保存文件夹引用授权")
        }
      }
    }
    return JSObject().apply {
      put("files", files)
      if (referenceGrantUri != null) put("folderKey", referenceGrantUri.toString())
    }
  }

  @Command
  fun stageImportUri(invoke: Invoke) {
    val options = invoke.parseArgs(StageImportUriOptions::class.java)
    runAsync(invoke) {
      try {
        stageImportUriBlocking(options)
      } catch (error: Throwable) {
        throw nativeImportError(error)
      }
    }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    closeAllReferenceSessions()
    closeAllSessions()
    executor.shutdownNow()
    prefetchExecutor.shutdownNow()
    referenceReaper.shutdownNow()
    super.onDestroy(activity)
  }

  private fun runAsync(invoke: Invoke, task: () -> JSObject?) {
    try {
      executor.execute {
        try {
          val result = task()
          activity.runOnUiThread {
            try {
              if (result == null) invoke.resolve() else invoke.resolve(result)
            } catch (error: Throwable) {
              rejectAsyncError(invoke, error)
            }
          }
        } catch (error: Throwable) {
          activity.runOnUiThread { rejectAsyncError(invoke, error) }
        }
      }
    } catch (_: RejectedExecutionException) {
      invoke.reject("NATIVE_UNAVAILABLE: 存档插件已停止")
    }
  }

  private fun rejectAsyncError(invoke: Invoke, error: Throwable) {
    val message = when (error) {
      is NativeImportException, is SecurityException -> nativeImportError(error).message
      is OutOfMemoryError -> "NATIVE_LIMIT_EXCEEDED: 原生存档处理超出可用内存"
      else -> error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName
    }
    invoke.reject(message)
  }

  private fun inspectImportUri(rawUri: String): ImportUriMetadata {
    val uri = try {
      Uri.parse(rawUri)
    } catch (_: Throwable) {
      Uri.EMPTY
    }
    var name = ""
    var size = 0L
    var modifiedMs = 0L

    try {
      activity.contentResolver.query(
        uri,
        arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
        null,
        null,
        null
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex) ?: ""
          val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
          if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
        }
      }
    } catch (_: Throwable) {
      // 部分 provider 不实现 OpenableColumns，保底仍可用 URI 末段与扩展名。
    }

    try {
      activity.contentResolver.query(
        uri,
        arrayOf(DocumentsContract.Document.COLUMN_LAST_MODIFIED),
        null,
        null,
        null
      )?.use { cursor ->
        val modifiedIndex = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
        if (cursor.moveToFirst() && modifiedIndex >= 0 && !cursor.isNull(modifiedIndex)) {
          modifiedMs = cursor.getLong(modifiedIndex)
        }
      }
    } catch (_: Throwable) {
      // 修改时间只用于展示与排序，读不到不影响导入。
    }

    val fallbackName = try {
      Uri.decode(uri.lastPathSegment ?: "")
    } catch (_: Throwable) {
      ""
    }.substringAfterLast('/').ifBlank { "source" }
    val finalName = name.takeIf { it.isNotBlank() } ?: fallbackName
    val mime = try {
      activity.contentResolver.getType(uri)
    } catch (_: Throwable) {
      null
    } ?: mimeFor(finalName)

    return ImportUriMetadata(
      name = finalName,
      size = size.coerceAtLeast(0L),
      mime = mime,
      modifiedMs = modifiedMs.coerceAtLeast(0L)
    )
  }

  private fun persistPickedReference(
    rawUri: String,
    editor: SharedPreferences.Editor? = null
  ): JSObject {
    val uri = contentUriOrThrow(rawUri)
    val metadata = inspectImportUri(rawUri)
    return synchronized(referenceLock) {
      takePersistableReadGrant(uri)
      referenceGrantJson(createReferenceGrant(uri, uri, metadata, editor))
    }
  }

  private fun takePersistableReadGrant(grantUri: Uri) {
    try {
      activity.contentResolver.takePersistableUriPermission(
        grantUri,
        Intent.FLAG_GRANT_READ_URI_PERMISSION
      )
    } catch (error: SecurityException) {
      throw NativeImportException(
        "NATIVE_REFERENCE_UNAVAILABLE",
        "文件提供方未授予可持久化的读取权限"
      )
    }
    if (!hasPersistedReadGrant(grantUri)) {
      throw NativeImportException(
        "NATIVE_REFERENCE_UNAVAILABLE",
        "系统未保存所选文件的持久读取授权"
      )
    }
  }

  private fun hasPersistedReadGrant(grantUri: Uri): Boolean {
    return try {
      activity.contentResolver.persistedUriPermissions.any { permission ->
        permission.isReadPermission && permission.uri == grantUri
      }
    } catch (_: Throwable) {
      false
    }
  }

  private fun createReferenceGrant(
    uri: Uri,
    grantUri: Uri,
    metadata: ImportUriMetadata,
    editor: SharedPreferences.Editor? = null
  ): ReferenceGrant {
    val token = "saf_${UUID.randomUUID()}"
    val grant = ReferenceGrant(
      token = token,
      uri = uri.toString(),
      grantUri = grantUri.toString(),
      name = metadata.name,
      size = metadata.size,
      mime = metadata.mime,
      modifiedMs = metadata.modifiedMs
    )
    val destination = editor ?: referencePreferences().edit()
    destination.putString(
      REFERENCE_PREFIX + token,
      JSONObject().apply {
        put("uri", grant.uri)
        put("grantUri", grant.grantUri)
        put("name", grant.name)
        put("size", grant.size)
        put("mime", grant.mime)
        put("modifiedMs", grant.modifiedMs)
        put("createdMs", System.currentTimeMillis())
      }.toString()
    )
    if (editor == null && !destination.commit()) {
      throw NativeImportException("NATIVE_COMMAND_FAILED", "无法保存文件引用授权")
    }
    return grant
  }

  private fun referencePreferences() =
    activity.getSharedPreferences(REFERENCE_PREFS, Context.MODE_PRIVATE)

  private fun getReferenceGrant(referenceToken: String): ReferenceGrant {
    if (referenceToken.isBlank()) {
      throw NativeImportException("NATIVE_INVALID_DATA", "缺少文件引用令牌")
    }
    val raw = referencePreferences().getString(REFERENCE_PREFIX + referenceToken, null)
      ?: throw NativeImportException("NATIVE_REFERENCE_NOT_FOUND", "文件引用令牌不存在")
    val json = try {
      JSONObject(raw)
    } catch (_: Throwable) {
      throw NativeImportException("NATIVE_INVALID_DATA", "文件引用授权记录已损坏")
    }
    val uri = json.optString("uri", "")
    val grantUri = json.optString("grantUri", "")
    val name = json.optString("name", "")
    if (uri.isBlank() || grantUri.isBlank() || name.isBlank()) {
      throw NativeImportException("NATIVE_INVALID_DATA", "文件引用授权记录不完整")
    }
    return ReferenceGrant(
      token = referenceToken,
      uri = uri,
      grantUri = grantUri,
      name = name,
      size = json.optLong("size", 0L).coerceAtLeast(0L),
      mime = json.optString("mime", mimeFor(name)),
      modifiedMs = json.optLong("modifiedMs", 0L).coerceAtLeast(0L)
    )
  }

  private fun resolveReferenceBlocking(referenceToken: String): ResolvedReference {
    val grant = getReferenceGrant(referenceToken)
    val uri = contentUriOrThrow(grant.uri)
    val grantUri = contentUriOrThrow(grant.grantUri)
    if (!hasPersistedReadGrant(grantUri)) {
      throw NativeImportException(
        "NATIVE_REFERENCE_PERMISSION_LOST",
        "文件持久读取授权已失效，请重新选择原文件"
      )
    }

    val current = inspectImportUri(grant.uri)
    var seekable = false
    var descriptorSize = -1L
    try {
      activity.contentResolver.openFileDescriptor(uri, "r")?.let { descriptor ->
        descriptorSize = descriptor.statSize
        ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { input ->
          seekable = try {
            input.channel.position(0L)
            true
          } catch (_: Throwable) {
            false
          }
        }
      } ?: throw NativeImportException("NATIVE_COMMAND_FAILED", "无法打开文件引用")
    } catch (error: SecurityException) {
      throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件读取授权已被撤销")
    } catch (error: NativeImportException) {
      throw error
    } catch (error: Throwable) {
      throw NativeImportException(
        "NATIVE_COMMAND_FAILED",
        error.message?.takeIf { it.isNotBlank() } ?: "无法打开文件引用"
      )
    }

    val sizeChanged = grant.size > 0L && current.size > 0L && grant.size != current.size
    val modifiedChanged = grant.modifiedMs > 0L && current.modifiedMs > 0L &&
      grant.modifiedMs != current.modifiedMs
    val resolvedSize = when {
      current.size > 0L -> current.size
      descriptorSize >= 0L -> descriptorSize
      else -> grant.size
    }
    return ResolvedReference(
      grant = grant,
      current = current,
      seekable = seekable,
      stale = sizeChanged || modifiedChanged,
      resolvedSize = resolvedSize
    )
  }

  private fun scheduleReferenceReaperLocked() {
    if (referenceSessions.isEmpty()) return
    val current = referenceReaperTask
    if (current != null && !current.isDone) return
    try {
      referenceReaperTask = referenceReaper.schedule(
        { evictExpiredReferenceSessions() },
        REFERENCE_SESSION_IDLE_MS,
        TimeUnit.MILLISECONDS
      )
    } catch (_: RejectedExecutionException) {}
  }

  private fun evictExpiredReferenceSessions() {
    val now = System.currentTimeMillis()
    val expired = mutableListOf<ReferenceReadSession>()
    synchronized(referenceSessionLock) {
      referenceReaperTask = null
      val iterator = referenceSessions.entries.iterator()
      while (iterator.hasNext()) {
        val entry = iterator.next()
        if (entry.value.closed || now - entry.value.lastUsedMs >= REFERENCE_SESSION_IDLE_MS) {
          expired.add(entry.value)
          iterator.remove()
        }
      }
      val metaIterator = recentResolvedReferences.entries.iterator()
      while (metaIterator.hasNext()) {
        if (now - metaIterator.next().value.second >= REFERENCE_METADATA_TTL_MS) {
          metaIterator.remove()
        }
      }
      if (referenceSessions.isNotEmpty()) {
        scheduleReferenceReaperLocked()
      }
    }
    expired.forEach { it.closeQuietly() }
  }

  private fun invalidateReferenceSession(token: String) {
    val removed: ReferenceReadSession?
    synchronized(referenceSessionLock) {
      removed = referenceSessions.remove(token)
      recentResolvedReferences.remove(token)
    }
    removed?.closeQuietly()
  }

  private fun closeAllReferenceSessions() {
    val removed: List<ReferenceReadSession>
    synchronized(referenceSessionLock) {
      referenceReaperTask?.cancel(false)
      referenceReaperTask = null
      removed = referenceSessions.values.toList()
      referenceSessions.clear()
      recentResolvedReferences.clear()
    }
    removed.forEach { it.closeQuietly() }
  }

  private fun openReferenceSession(token: String, forceFresh: Boolean): Pair<ReferenceReadSession, Boolean> {
    val now = System.currentTimeMillis()
    var expiredSession: ReferenceReadSession? = null
    if (!forceFresh) {
      synchronized(referenceSessionLock) {
        val cached = referenceSessions[token]
        if (cached != null) {
          if (!cached.closed && now - cached.lastUsedMs < REFERENCE_SESSION_IDLE_MS) {
            cached.lastUsedMs = now
            return cached to true
          }
          expiredSession = referenceSessions.remove(token)
        }
      }
      expiredSession?.closeQuietly()
    }

    val resolved = resolveReferenceCached(token, forceFresh = forceFresh)
    if (resolved.stale) throw referenceStaleError()
    if (!resolved.seekable) {
      throw NativeImportException("NATIVE_UNSUPPORTED", "文件提供方不支持有界随机读取")
    }

    val uri = contentUriOrThrow(resolved.grant.uri)
    val descriptor = try {
      activity.contentResolver.openFileDescriptor(uri, "r")
        ?: throw NativeImportException("NATIVE_COMMAND_FAILED", "无法打开文件引用")
    } catch (error: SecurityException) {
      synchronized(referenceSessionLock) { recentResolvedReferences.remove(token) }
      throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件读取授权已被撤销")
    } catch (error: Throwable) {
      synchronized(referenceSessionLock) { recentResolvedReferences.remove(token) }
      throw error
    }

    val input = try {
      FileInputStream(descriptor.fileDescriptor)
    } catch (error: Throwable) {
      synchronized(referenceSessionLock) { recentResolvedReferences.remove(token) }
      try {
        descriptor.close()
      } catch (_: Throwable) {}
      throw error
    }
    val channel = input.channel
    val created = ReferenceReadSession(
      token = token,
      resolved = resolved,
      descriptor = descriptor,
      input = input,
      channel = channel,
      lastUsedMs = System.currentTimeMillis()
    )

    var reusedSession: ReferenceReadSession? = null
    var replacedSession: ReferenceReadSession? = null
    var evictedSession: ReferenceReadSession? = null
    synchronized(referenceSessionLock) {
      val current = referenceSessions[token]
      val usedAt = System.currentTimeMillis()
      if (!forceFresh && current != null && !current.closed && usedAt - current.lastUsedMs < REFERENCE_SESSION_IDLE_MS) {
        current.lastUsedMs = usedAt
        reusedSession = current
      } else {
        replacedSession = referenceSessions.put(token, created)
        if (referenceSessions.size > MAX_REFERENCE_SESSIONS) {
          val iterator = referenceSessions.entries.iterator()
          evictedSession = iterator.next().value
          iterator.remove()
        }
        scheduleReferenceReaperLocked()
      }
    }
    reusedSession?.let {
      created.closeQuietly()
      return it to true
    }
    replacedSession?.closeQuietly()
    evictedSession?.closeQuietly()
    return created to false
  }

  private fun readFromReferenceSession(
    session: ReferenceReadSession,
    offset: Long,
    length: Int
  ): ByteArray {
    val output = ByteArray(length)
    var total = 0
    synchronized(session.ioLock) {
      if (session.closed) throw IOException("文件引用会话已关闭")
      session.channel.position(offset)
      val buffer = ByteBuffer.wrap(output)
      var zeroReads = 0
      while (total < length) {
        val read = session.channel.read(buffer)
        if (read < 0) break
        if (read == 0) {
          if (++zeroReads > 8) break
          continue
        }
        zeroReads = 0
        total += read
      }
    }
    session.lastUsedMs = System.currentTimeMillis()
    return if (total == output.size) output else output.copyOf(total)
  }

  private fun readReferenceBlocking(options: ReadReferenceOptions): JSObject {
    if (options.offset < 0L) {
      throw NativeImportException("NATIVE_INVALID_DATA", "引用读取偏移不能为负数")
    }
    if (options.length <= 0 || options.length > MAX_REFERENCE_CHUNK_BYTES) {
      throw NativeImportException(
        "NATIVE_LIMIT_EXCEEDED",
        "单次引用读取必须在 1 字节到 ${MAX_REFERENCE_CHUNK_BYTES} 字节之间"
      )
    }

    var (session, reused) = openReferenceSession(options.referenceToken, forceFresh = false)
    val bytes = try {
      if (session.resolved.resolvedSize < options.length || options.offset > session.resolved.resolvedSize - options.length) {
        throw NativeImportException("NATIVE_INVALID_DATA", "引用读取范围越界")
      }
      readFromReferenceSession(session, options.offset, options.length)
    } catch (error: NativeImportException) {
      if (error.code == "NATIVE_REFERENCE_PERMISSION_LOST" || error.code == "NATIVE_REFERENCE_STALE") {
        invalidateReferenceSession(options.referenceToken)
      }
      throw error
    } catch (error: SecurityException) {
      invalidateReferenceSession(options.referenceToken)
      throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件读取授权已被撤销")
    } catch (error: IOException) {
      invalidateReferenceSession(options.referenceToken)
      if (!reused) {
        throw NativeImportException(
          "NATIVE_UNSUPPORTED",
          error.message?.takeIf { it.isNotBlank() } ?: "文件提供方不支持有界读取"
        )
      }
      val freshPair = openReferenceSession(options.referenceToken, forceFresh = true)
      session = freshPair.first
      if (session.resolved.resolvedSize < options.length || options.offset > session.resolved.resolvedSize - options.length) {
        throw NativeImportException("NATIVE_INVALID_DATA", "引用读取范围越界")
      }
      try {
        readFromReferenceSession(session, options.offset, options.length)
      } catch (retryError: NativeImportException) {
        invalidateReferenceSession(options.referenceToken)
        throw retryError
      } catch (retryError: SecurityException) {
        invalidateReferenceSession(options.referenceToken)
        throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件读取授权已被撤销")
      } catch (retryError: Throwable) {
        invalidateReferenceSession(options.referenceToken)
        throw NativeImportException(
          "NATIVE_UNSUPPORTED",
          retryError.message?.takeIf { it.isNotBlank() } ?: "文件提供方不支持有界读取"
        )
      }
    } catch (error: Throwable) {
      invalidateReferenceSession(options.referenceToken)
      throw NativeImportException(
        "NATIVE_UNSUPPORTED",
        error.message?.takeIf { it.isNotBlank() } ?: "文件提供方不支持有界读取"
      )
    }

    val end = options.offset + bytes.size
    return JSObject().apply {
      put("referenceToken", session.resolved.grant.token)
      put("offset", options.offset)
      put("length", bytes.size)
      put("size", session.resolved.resolvedSize)
      put("eof", session.resolved.resolvedSize > 0L && end >= session.resolved.resolvedSize)
      put("encoding", "base64")
      put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }
  }

  private fun hashReferenceBlocking(referenceToken: String, expectedUri: String?): JSObject {
    val grant = getReferenceGrant(referenceToken)
    if (!expectedUri.isNullOrBlank() && expectedUri != grant.uri) {
      throw NativeImportException("NATIVE_REFERENCE_MISMATCH", "引用令牌与 URI 不匹配")
    }
    val uri = contentUriOrThrow(grant.uri)
    val grantUri = contentUriOrThrow(grant.grantUri)
    if (!hasPersistedReadGrant(grantUri)) {
      throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件持久读取授权已失效")
    }
    val current = inspectImportUri(grant.uri)
    if (current.size > MAX_IMPORT_ARCHIVE_BYTES) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "文件超过 16 GiB，无法计算引用哈希")
    }

    val digest = java.security.MessageDigest.getInstance("SHA-256")
    var total = 0L
    try {
      activity.contentResolver.openInputStream(uri)?.use { input ->
        val buffer = ByteArray(256 * 1024)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          total += read
          if (total > MAX_IMPORT_ARCHIVE_BYTES) {
            throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "文件超过 16 GiB，无法计算引用哈希")
          }
          digest.update(buffer, 0, read)
        }
      } ?: throw NativeImportException("NATIVE_COMMAND_FAILED", "无法打开文件引用")
    } catch (error: NativeImportException) {
      throw error
    } catch (error: SecurityException) {
      throw NativeImportException("NATIVE_REFERENCE_PERMISSION_LOST", "文件读取授权已被撤销")
    } catch (error: Throwable) {
      throw NativeImportException(
        "NATIVE_COMMAND_FAILED",
        error.message?.takeIf { it.isNotBlank() } ?: "无法计算文件引用哈希"
      )
    }

    val sha256 = digest.digest().joinToString("") { byte ->
      (byte.toInt() and 0xff).toString(16).padStart(2, '0')
    }
    val stale = grant.size > 0L && current.size > 0L && grant.size != current.size ||
      grant.modifiedMs > 0L && current.modifiedMs > 0L && grant.modifiedMs != current.modifiedMs
    return JSObject().apply {
      put("referenceToken", grant.token)
      put("uri", grant.uri)
      put("algorithm", "SHA-256")
      put("sha256", sha256)
      put("bytes", total)
      put("size", if (current.size > 0L) current.size else total)
      put("modifiedMs", current.modifiedMs)
      put("stale", stale)
    }
  }

  private fun referenceResultJson(resolved: ResolvedReference): JSObject {
    return JSObject().apply {
      put("referenceToken", resolved.grant.token)
      put("uri", resolved.grant.uri)
      put("name", resolved.current.name)
      put("size", resolved.resolvedSize)
      put("mime", resolved.current.mime)
      put("modifiedMs", resolved.current.modifiedMs)
      put("available", !resolved.stale)
      put("stale", resolved.stale)
      put("seekable", resolved.seekable)
      put("maxChunkBytes", MAX_REFERENCE_CHUNK_BYTES)
    }
  }

  private fun referenceGrantJson(grant: ReferenceGrant): JSObject {
    return JSObject().apply {
      put("uri", grant.uri)
      put("name", grant.name)
      put("size", grant.size)
      put("mime", grant.mime)
      put("modifiedMs", grant.modifiedMs)
      put("referenceToken", grant.token)
      put("referenceAvailable", true)
    }
  }

  private fun referenceUnavailableJson(rawUri: String, error: Throwable): JSObject {
    val metadata = inspectImportUri(rawUri)
    return JSObject().apply {
      put("uri", rawUri)
      put("name", metadata.name)
      put("size", metadata.size)
      put("mime", metadata.mime)
      put("modifiedMs", metadata.modifiedMs)
      put("referenceAvailable", false)
      put("referenceError", referenceErrorMessage(error))
    }
  }

  private fun referenceErrorMessage(error: Throwable): String {
    val nativeError = nativeImportError(error)
    return nativeError.message ?: "无法保存文件引用"
  }

  private fun releaseReferencesBlocking(referenceTokens: Array<String>): JSObject = synchronized(referenceLock) {
    if (referenceTokens.size > MAX_IMPORT_TREE_ENTRIES || referenceTokens.any { !it.startsWith("saf_") }) {
      throw NativeImportException("NATIVE_INVALID_DATA", "文件引用令牌无效或过多")
    }
    referenceTokens.forEach { invalidateReferenceSession(it) }
    val preferences = referencePreferences()
    val keys = referenceTokens.mapTo(mutableSetOf()) { REFERENCE_PREFIX + it }
    val remaining = mutableSetOf<String>()
    val released = mutableSetOf<String>()
    for ((key, value) in preferences.all) {
      if (!key.startsWith(REFERENCE_PREFIX) || value !is String) continue
      val uri = try {
        JSONObject(value).optString("grantUri", "")
      } catch (_: Throwable) {
        ""
      }
      if (uri.isNotBlank()) (if (key in keys) released else remaining).add(uri)
    }
    val editor = preferences.edit()
    keys.forEach { editor.remove(it) }
    if (!editor.commit()) {
      throw NativeImportException("NATIVE_COMMAND_FAILED", "无法释放文件引用令牌")
    }
    for (uri in released - remaining) {
      try {
        activity.contentResolver.releasePersistableUriPermission(
          contentUriOrThrow(uri),
          Intent.FLAG_GRANT_READ_URI_PERMISSION
        )
      } catch (_: SecurityException) {}
    }
    JSObject().apply { put("released", true) }
  }

  private fun contentUriOrThrow(rawUri: String): Uri {
    val uri = try {
      Uri.parse(rawUri)
    } catch (_: Throwable) {
      Uri.EMPTY
    }
    if (!"content".equals(uri.scheme, ignoreCase = true)) {
      throw NativeImportException("NATIVE_INVALID_DATA", "文件引用必须是 content:// URI")
    }
    return uri
  }

  private fun isArchiveName(name: String): Boolean =
    name.endsWith(".epub", ignoreCase = true) ||
      name.endsWith(".cbz", ignoreCase = true) ||
      name.endsWith(".zip", ignoreCase = true)

  private fun referenceStaleError() = NativeImportException(
    "NATIVE_REFERENCE_STALE",
    "原文件大小或修改时间已变化，请先校验并重新关联"
  )

  private fun stageImportUriBlocking(options: StageImportUriOptions): JSObject {
    val uri = try {
      Uri.parse(options.uri)
    } catch (_: Throwable) {
      throw NativeImportException("NATIVE_INVALID_DATA", "导入 URI 无效")
    }
    if (!"content".equals(uri.scheme, ignoreCase = true)) {
      throw NativeImportException("NATIVE_UNSUPPORTED", "Android 原生导入只接受 content:// URI")
    }

    val metadata = inspectImportUri(options.uri)
    if (metadata.name.contains('.') && !isSupportedImportName(metadata.name)) {
      throw NativeImportException("NATIVE_INVALID_DATA", "不支持的导入文件格式")
    }
    val requestedName = options.name?.takeIf { it.isNotBlank() } ?: metadata.name
    if (!isSupportedImportName(requestedName)) {
      throw NativeImportException("NATIVE_INVALID_DATA", "不支持的导入文件格式")
    }
    val safeName = safeImportFileName(requestedName)
    if (!isSupportedImportName(safeName)) {
      throw NativeImportException("NATIVE_INVALID_DATA", "不支持的导入文件格式")
    }
    val archive = safeName.endsWith(".epub", ignoreCase = true) ||
      safeName.endsWith(".cbz", ignoreCase = true) ||
      safeName.endsWith(".zip", ignoreCase = true)
    val maxBytes = if (archive) MAX_IMPORT_ARCHIVE_BYTES else MAX_IMPORT_FILE_BYTES
    val limitMessage = if (archive) "单个压缩包超过 16 GiB" else "单个导入文件超过 4 GiB"
    if (metadata.size > maxBytes) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", limitMessage)
    }

    val sourceRoot = File(activity.dataDir, SOURCE_ROOT)
    sourceRoot.mkdirs()
    val canonicalRoot = sourceRoot.canonicalFile
    val targetDir = File(canonicalRoot, safeBookSegment(options.bookId)).resolve("source")
    targetDir.mkdirs()
    val canonicalTargetDir = targetDir.canonicalFile
    if (
      canonicalTargetDir != canonicalRoot &&
      !canonicalTargetDir.path.startsWith(canonicalRoot.path + File.separator)
    ) {
      throw NativeImportException("NATIVE_SECURITY_LIMIT", "导入目标不在 HOMURA 存档目录内")
    }

    val target = File(canonicalTargetDir, safeName)
    val temporary = File(
      canonicalTargetDir,
      "$IMPORT_PART_PREFIX${UUID.randomUUID()}.part"
    )
    var copied = 0L

    try {
      val input = try {
        activity.contentResolver.openInputStream(uri)
      } catch (error: SecurityException) {
        throw NativeImportException("NATIVE_SECURITY_LIMIT", "没有读取所选文件的权限")
      } ?: throw NativeImportException("NATIVE_COMMAND_FAILED", "无法打开所选文件")

      input.use { stream ->
        FileOutputStream(temporary).use { output ->
          val buffer = ByteArray(256 * 1024)
          while (true) {
            val read = stream.read(buffer)
            if (read < 0) break
            copied += read
            if (copied > maxBytes) {
              throw NativeImportException("NATIVE_LIMIT_EXCEEDED", limitMessage)
            }
            output.write(buffer, 0, read)
          }
          output.flush()
        }
      }

      if (metadata.size > 0 && copied != metadata.size) {
        throw NativeImportException("NATIVE_COMMAND_FAILED", "复制后的文件大小不一致")
      }
      if (target.exists() && !target.delete()) {
        throw NativeImportException("NATIVE_COMMAND_FAILED", "无法替换旧导入文件")
      }
      if (!temporary.renameTo(target)) {
        throw NativeImportException("NATIVE_COMMAND_FAILED", "提交导入文件失败")
      }
      if (target.length() != copied) {
        target.delete()
        throw NativeImportException("NATIVE_COMMAND_FAILED", "原生存档回读大小不一致")
      }
    } catch (error: NativeImportException) {
      throw error
    } catch (error: SecurityException) {
      throw NativeImportException("NATIVE_SECURITY_LIMIT", error.message ?: "读取文件被拒绝")
    } catch (error: Throwable) {
      throw NativeImportException(
        "NATIVE_COMMAND_FAILED",
        error.message?.takeIf { it.isNotBlank() } ?: "复制导入文件失败"
      )
    } finally {
      temporary.delete()
    }

    return JSObject().apply {
      put(
        "nativePath",
        "$SOURCE_ROOT/${safeBookSegment(options.bookId)}/source/$safeName"
      )
      put("name", safeName)
      put("size", copied)
      put("modifiedMs", if (metadata.modifiedMs > 0) metadata.modifiedMs else target.lastModified())
    }
  }

  private fun nativeImportError(error: Throwable): Throwable {
    if (error is NativeImportException) {
      return IllegalStateException("${error.code}: ${error.message}")
    }
    if (error is IllegalStateException && error.message?.startsWith("NATIVE_") == true) {
      return error
    }
    if (error is SecurityException) {
      return IllegalStateException("NATIVE_SECURITY_LIMIT: ${error.message ?: "读取文件被拒绝"}")
    }
    return IllegalStateException(
      "NATIVE_COMMAND_FAILED: ${error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName}"
    )
  }

  private fun safeBookSegment(value: String): String {
    val segment = value
      .map { character ->
        if (character.isLetterOrDigit() && character.code < 128 || character in "._-") {
          character
        } else {
          '_'
        }
      }
      .take(160)
      .joinToString("")
    return if (segment.isBlank() || segment == "." || segment == "..") "book" else segment
  }

  private fun fnv1a32(bytes: ByteArray): Int {
    var hash = 0x811c9dc5.toInt()
    for (byte in bytes) {
      hash = hash xor (byte.toInt() and 0xff)
      hash *= 0x01000193
    }
    return hash
  }

  private fun splitFileExtension(name: String): Pair<String, String> {
    if (name.length > 11 && name.endsWith(".kepub.epub", ignoreCase = true)) {
      val split = name.length - 11
      return name.substring(0, split) to name.substring(split)
    }
    val dot = name.lastIndexOf('.')
    if (dot > 0) {
      val after = name.substring(dot + 1)
      if (after.length in 1..16 && after.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' }) {
        return name.substring(0, dot) to name.substring(dot)
      }
    }
    return name to ""
  }

  private fun safeImportFileName(value: String): String {
    val base = value.replace('\\', '/').substringAfterLast('/')
    var sanitized = buildString {
      for (character in base) {
        append(
          if (character.isISOControl() || character in "/\\:*?\"<>|") '_' else character
        )
      }
    }
    if (sanitized.startsWith(".")) sanitized = "_" + sanitized.drop(1)
    if (sanitized.isBlank() || sanitized == "." || sanitized == "..") return "source"

    val totalBytes = sanitized.toByteArray(Charsets.UTF_8)
    val totalChars = sanitized.codePointCount(0, sanitized.length)
    if (totalChars <= MAX_IMPORT_NAME_CHARS && totalBytes.size <= MAX_IMPORT_NAME_BYTES) {
      return sanitized
    }

    val (stem, ext) = splitFileExtension(sanitized)
    val hash = fnv1a32(totalBytes).toLong() and 0xffffffffL
    val suffix = "_" + hash.toString(16).padStart(8, '0')
    val extChars = ext.codePointCount(0, ext.length)
    val extBytes = ext.toByteArray(Charsets.UTF_8).size
    val stemMaxChars = max(0, MAX_IMPORT_NAME_CHARS - extChars - suffix.length)
    val stemMaxBytes = max(0, MAX_IMPORT_NAME_BYTES - extBytes - suffix.length)

    var prefixChars = 0
    var prefixBytes = 0
    var cut = 0
    while (cut < stem.length) {
      val cp = Character.codePointAt(stem, cut)
      val cpChars = Character.charCount(cp)
      val cpBytes = when {
        cp <= 0x7f -> 1
        cp <= 0x7ff -> 2
        cp <= 0xffff -> 3
        else -> 4
      }
      if (prefixChars + 1 > stemMaxChars || prefixBytes + cpBytes > stemMaxBytes) {
        break
      }
      prefixChars += 1
      prefixBytes += cpBytes
      cut += cpChars
    }
    var prefix = stem.substring(0, cut)
    if (prefix.isBlank() || prefix == "." || prefix == "..") prefix = "source"
    return "$prefix$suffix$ext"
  }

  private fun isSupportedImportName(name: String): Boolean {
    return name.substringAfterLast('.', "").lowercase() in setOf(
      "epub", "pdf", "mobi", "prc", "azw", "azw3", "kf8", "chm", "cbz", "zip", "txt", "md",
      "jpg", "jpeg", "jfif", "png", "webp", "gif", "avif", "bmp"
    )
  }

  private fun cleanupImportPartFiles() {
    try {
      val root = File(activity.dataDir, SOURCE_ROOT)
      if (!root.isDirectory) return
      root.walkTopDown()
        .filter {
          it.isFile &&
            it.name.startsWith(IMPORT_PART_PREFIX) &&
            it.name.endsWith(".part")
        }
        .forEach { it.delete() }
    } catch (_: Throwable) {
      // 清理失败不能影响插件初始化，下一次导入仍会覆盖同名 .part。
    }
  }

  private fun resolveArchiveFile(path: String): File {
    if (path.isBlank()) throw IllegalArgumentException("缺少压缩包路径")
    val dataRoot = activity.dataDir.canonicalFile
    val sourceRoot = File(dataRoot, SOURCE_ROOT).canonicalFile
    val candidate = if (File(path).isAbsolute) File(path) else File(dataRoot, path)
    val file = candidate.canonicalFile
    if (file != sourceRoot && !file.path.startsWith(sourceRoot.path + File.separator)) {
      throw SecurityException("压缩包路径不在 HOMURA 存档目录内")
    }
    if (!file.isFile) throw IllegalArgumentException("压缩包不存在")
    if (file.length() > MAX_IMPORT_ARCHIVE_BYTES) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "单个压缩包超过 16 GiB")
    }
    return file
  }

  private fun openZipFile(
    archiveFile: File,
    readEntries: (ZipFile) -> List<ZipEntry>
  ): Pair<ZipFile, List<ZipEntry>> {
    // 建索引的遍历已覆盖文件名解码及校验，无需先为字符集再遍历一遍条目。
    val charsets = sequence {
      yield(Charsets.UTF_8)
      for (name in listOf("Shift_JIS", "GB18030", "GBK")) {
        if (Charset.isSupported(name)) yield(Charset.forName(name))
      }
      yield(Charsets.ISO_8859_1)
    }
    var lastError: Throwable? = null
    for (charset in charsets) {
      try {
        val zipFile = ZipFile(archiveFile, charset)
        try {
          return zipFile to readEntries(zipFile)
        } catch (error: Throwable) {
          runCatching { zipFile.close() }
          throw error
        }
      } catch (error: IllegalArgumentException) {
        val message = error.message.orEmpty()
        if (error.cause !is CharacterCodingException && !message.startsWith("MALFORMED") && !message.startsWith("UNMAPPABLE")) throw error
        lastError = error
      } catch (error: ZipException) {
        if (error.message?.startsWith("Invalid zip entry path:") == true) {
          throw NativeImportException("NATIVE_SECURITY_LIMIT", "压缩包条目路径越界")
        }
        // 新版 Android 在 ZipFile 构造时就会校验中央目录中的文件名。
        if (error.message != "invalid CEN header (bad entry name)" && error.cause !is CharacterCodingException) throw error
        lastError = error
      }
    }
    throw lastError ?: IllegalStateException("无法解析压缩包文件名编码")
  }

  private fun normalizeArchiveLookupPath(path: String): String {
    return path.replace('\\', '/').trimStart('/').removePrefix("./").lowercase()
  }

  private fun resolveSessionEntryIndex(session: ArchiveSession, path: String): Int? {
    return session.entryIndexByName[path]
      ?: session.entryIndexByLowerName[normalizeArchiveLookupPath(path)]
  }

  private fun createSession(
    archiveId: String,
    zipFile: ZipFile,
    entries: List<ZipEntry>,
    sequentialPages: Boolean
  ): ArchiveSession {
    val indexByName = HashMap<String, Int>(entries.size)
    val indexByLowerName = LinkedHashMap<String, Int>(entries.size)
    entries.forEachIndexed { index, entry ->
      indexByName[entry.name] = index
      indexByLowerName.putIfAbsent(normalizeArchiveLookupPath(entry.name), index)
    }
    return ArchiveSession(
      archiveId,
      archiveId,
      zipFile,
      entries,
      indexByName,
      indexByLowerName,
      PageFileCache(cacheDirFor(archiveId)),
      sequentialPages
    )
  }

  private fun readAllEntries(zipFile: ZipFile): List<ZipEntry> {
    val entries = mutableListOf<ZipEntry>()
    val enumeration = zipFile.entries()
    while (enumeration.hasMoreElements()) {
      val entry = enumeration.nextElement()
      if (!entry.isDirectory && !entry.name.contains("__MACOSX")) {
        entries.add(entry)
        if (entries.size > MAX_ENTRIES) {
          throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "压缩包条目数量过多")
        }
      }
    }
    entries.sortWith { left, right -> naturalCompare(left.name, right.name) }
    return entries
  }

  private fun readImageEntries(zipFile: ZipFile): List<ZipEntry> {
    val entries = mutableListOf<ZipEntry>()
    val enumeration = zipFile.entries()
    while (enumeration.hasMoreElements()) {
      val entry = enumeration.nextElement()
      if (isImageEntry(entry)) {
        entries.add(entry)
        if (entries.size > MAX_ENTRIES) {
          throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "压缩包图片数量过多")
        }
      }
    }
    entries.sortWith { left, right -> naturalCompare(left.name, right.name) }
    return entries
  }

  private fun isImageEntry(entry: ZipEntry): Boolean {
    if (entry.isDirectory || !IMAGE_NAME.matches(entry.name)) return false
    // macOS 打包残留不是页面：__MACOSX 目录、AppleDouble 文件与 .DS_Store 全部跳过
    return entry.name.split('/', '\\').none { segment ->
      segment == "__MACOSX" || segment == ".DS_Store" || segment.startsWith("._")
    }
  }

  private fun entryJson(
    entry: ZipEntry,
    index: Int,
    dimensions: Pair<Int, Int>? = null
  ): JSObject {
    return JSObject().apply {
      put("index", index)
      put("name", entry.name)
      put("path", entry.name)
      put("size", entry.size)
      put("mime", mimeFor(entry.name))
      if (dimensions != null && dimensions.first > 0 && dimensions.second > 0) {
        put("width", dimensions.first)
        put("height", dimensions.second)
      }
    }
  }

  // 有界流包装：避免伪造 entry.size 为 0/-1 的恶意压缩包在读取图片头时无限解压。
  private class BoundedInputStream(
    private val delegate: java.io.InputStream,
    private val limitBytes: Long
  ) : java.io.InputStream() {
    private var readBytes = 0L

    override fun read(): Int {
      if (readBytes >= limitBytes) return -1
      val value = delegate.read()
      if (value >= 0) readBytes++
      return value
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
      if (readBytes >= limitBytes) return -1
      val allowed = minOf(len.toLong(), limitBytes - readBytes).toInt()
      if (allowed <= 0) return -1
      val n = delegate.read(b, off, allowed)
      if (n > 0) readBytes += n
      return n
    }

    override fun close() {
      delegate.close()
    }
  }

  // 只读图片头拿固有尺寸。条漫在图片懒加载前就能按真实比例占位，
  // 整卷高度不会随每一页解码完成而向上或向下生长。
  private fun readPageDimensions(zipFile: ZipFile, entries: List<ZipEntry>): List<Pair<Int, Int>> {
    return entries.map { entry ->
      if (!isImageEntry(entry) || entry.size > MAX_PAGE_BYTES) {
        Pair(0, 0)
      } else {
        try {
          val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
          BoundedInputStream(zipFile.getInputStream(entry), MAX_PAGE_BYTES).use { input ->
            BitmapFactory.decodeStream(input, null, options)
          }
          if (options.outWidth > 0 && options.outHeight > 0) {
            Pair(options.outWidth, options.outHeight)
          } else {
            Pair(0, 0)
          }
        } catch (_: Throwable) {
          Pair(0, 0)
        }
      }
    }
  }

  private fun readEntryBytes(
    session: ArchiveSession,
    entry: ZipEntry,
    maxBytes: Long
  ): ByteArray {
    if (entry.size > maxBytes) throw TextEntryTooLargeException()
    val initialSize = if (entry.size > 0) minOf(entry.size, 64L * 1024).toInt() else 8192
    val output = ByteArrayOutputStream(initialSize)
    session.zipFile.getInputStream(entry).use { input ->
      val buffer = ByteArray(32 * 1024)
      var total = 0L
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        total += read
        if (total > maxBytes) throw TextEntryTooLargeException()
        output.write(buffer, 0, read)
      }
    }
    return output.toByteArray()
  }

  private fun replaceSession(session: ArchiveSession) {
    var previousArchive: ArchiveSession? = null
    var previousPdf: PdfSession? = null
    synchronized(sessions) {
      previousArchive = sessions.remove(session.id)
      previousPdf = pdfSessions.remove(session.id)
    }
    closeSessionHandle(previousArchive)
    closePdfSessionHandle(previousPdf)
    synchronized(sessions) {
      sessions[session.id] = session
    }
  }

  private fun replacePdfSession(session: PdfSession) {
    val (previousArchive, previousPdf) = synchronized(sessions) {
      sessions.remove(session.id) to pdfSessions.put(session.id, session)
    }
    closeSessionHandle(previousArchive)
    closePdfSessionHandle(previousPdf)
  }

  private fun closeSession(archiveId: String) {
    var archiveSession: ArchiveSession? = null
    var pdfSession: PdfSession? = null
    synchronized(sessions) {
      archiveSession = sessions.remove(archiveId)
      pdfSession = pdfSessions.remove(archiveId)
    }
    closeSessionHandle(archiveSession)
    closePdfSessionHandle(pdfSession)
  }

  private fun closeSessionHandle(session: ArchiveSession?) {
    if (session == null) return
    synchronized(session.lock) {
      session.zipFile.close()
    }
  }

  private fun closePdfSessionHandle(session: PdfSession?) {
    if (session == null) return
    synchronized(session.lock) {
      if (session.closed) return
      session.closed = true
      try {
        session.renderer.close()
      } catch (_: Throwable) {}
      try {
        session.descriptor.close()
      } catch (_: Throwable) {}
    }
  }

  private fun closeBookSessions(bookId: String) {
    var removedArchive: List<ArchiveSession> = emptyList()
    var removedPdf: List<PdfSession> = emptyList()
    synchronized(sessions) {
      val ids = sessions.values.filter { it.bookId == bookId }.map { it.id }
      removedArchive = ids.mapNotNull { sessions.remove(it) }
      val pdfIds = pdfSessions.values.filter { it.bookId == bookId }.map { it.id }
      removedPdf = pdfIds.mapNotNull { pdfSessions.remove(it) }
    }
    removedArchive.forEach(::closeSessionHandle)
    removedPdf.forEach(::closePdfSessionHandle)
  }

  private fun closeAllSessions() {
    var removedArchive: List<ArchiveSession> = emptyList()
    var removedPdf: List<PdfSession> = emptyList()
    synchronized(sessions) {
      removedArchive = sessions.values.toList()
      sessions.clear()
      removedPdf = pdfSessions.values.toList()
      pdfSessions.clear()
    }
    removedArchive.forEach(::closeSessionHandle)
    removedPdf.forEach(::closePdfSessionHandle)
  }

  private fun cacheDirFor(bookId: String): File {
    val root = File(activity.cacheDir, CACHE_ROOT)
    val safeBookId = safeBookSegment(bookId)
    val target = File(root, safeBookId)
    val canonicalRoot = root.canonicalFile
    val canonicalTarget = target.canonicalFile
    if (!canonicalTarget.path.startsWith(canonicalRoot.path + File.separator)) {
      return File(canonicalRoot, "book")
    }
    return canonicalTarget
  }

  private fun safeExtension(entryName: String): String {
    val extension = entryName.substringAfterLast('.', "img").lowercase()
    return when (extension) {
      "jpg", "jpeg", "jfif", "png", "webp", "gif", "avif", "bmp" -> extension
      else -> "img"
    }
  }

  private fun ensurePageFile(session: ArchiveSession, index: Int, generation: Int? = null): CachedPage? {
    val entry = session.entries.getOrNull(index)
      ?: throw IllegalStateException("页面索引越界")
    val pageLock = session.pageLocks.computeIfAbsent(index) { Any() }
    synchronized(pageLock) {
      if (generation != null && session.prefetchGeneration.get() != generation) return null
      val cache = session.cache
      val base = "$ARCHIVE_CACHE_PREFIX${"%05d".format(index)}"
      val extension = safeExtension(entry.name)
      val rawName = "$base-raw.$extension"
      val source = synchronized(session.lock) {
        requireActiveSession(session)
        cache.find("$base.jpg", "$base.webp", rawName)?.let { return it }
        cache.dir.mkdirs()
        File.createTempFile("$base-", ".src", cache.dir)
      }
      var encoded: File? = null
      try {
        extractEntry(session, entry, source)
        val bounds = readPageBounds(source)
        val width = bounds.outWidth
        val height = bounds.outHeight
        val downsample = width > 0 && height > 0 && !fitsPageBitmap(width.toLong(), height.toLong())
        val transcoded = if (extension != "gif" && width > 0 && height > 0
          && (downsample || !isWebViewFastImage(extension))
        ) {
          val target = File.createTempFile("$base-", ".part", cache.dir)
          encoded = target
          transcodePageIfNeeded(source, target, width, height)
        } else null
        if (downsample && transcoded == null) {
          throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "无法在位图大小限制内处理页面")
        }

        synchronized(session.lock) {
          requireActiveSession(session)
          val target = File(cache.dir, if (transcoded == null) rawName else "$base.${transcoded.extension}")
          val completed = if (transcoded == null) source else checkNotNull(encoded)
          if (!completed.renameTo(target)) {
            throw IllegalStateException("无法替换页面缓存")
          }
          val page = CachedPage(target, target.length(), transcoded?.width ?: width, transcoded?.height ?: height)
          cache.remember(page)
          return page
        }
      } finally {
        source.delete()
        encoded?.delete()
      }
    }
  }

  private fun requireActiveSession(session: ArchiveSession) {
    check(synchronized(sessions) { sessions[session.id] === session }) { "压缩包会话已关闭" }
  }

  private fun requireActivePdfSession(session: PdfSession) {
    check(!session.closed && synchronized(sessions) { pdfSessions[session.id] === session }) { "PDF 会话已关闭" }
  }

  private fun syncPdfCacheStamp(cache: PageFileCache, stamp: String) {
    cache.dir.mkdirs()
    val stampFile = File(cache.dir, PDF_STAMP_FILE)
    val current = try {
      if (stampFile.isFile) stampFile.readText(Charsets.UTF_8) else null
    } catch (_: Throwable) {
      null
    }
    if (current == stamp) return
    cache.clearPdfPages()
    try {
      stampFile.writeText(stamp, Charsets.UTF_8)
    } catch (_: Throwable) {}
  }

  private fun pdfRenderDimensions(pageWidth: Int, pageHeight: Int): Pair<Int, Int> {
    val metrics = activity.resources.displayMetrics
    val targetWidth = min(metrics.widthPixels, metrics.heightPixels).coerceIn(1080, 1440)
    val safeW = max(1, pageWidth).toFloat()
    val safeH = max(1, pageHeight).toFloat()
    val baseScale = min(targetWidth / safeW, 3.0f)
    val edgeLimit = min(MAX_PDF_RENDER_EDGE / safeW, MAX_PDF_RENDER_EDGE / safeH)
    val pixelLimit = sqrt(MAX_PDF_RENDER_PIXELS.toFloat() / (safeW * safeH))
    val scale = minOf(baseScale, edgeLimit, pixelLimit)
    return (safeW * scale).toInt().coerceIn(1, MAX_PDF_RENDER_EDGE) to
      (safeH * scale).toInt().coerceIn(1, MAX_PDF_RENDER_EDGE)
  }

  private fun ensurePdfPageFile(session: PdfSession, index: Int): JSObject {
    if (index !in 0 until session.pageCount) {
      throw IllegalStateException("页面索引越界")
    }
    val pageLock = session.pageLocks.computeIfAbsent(index) { Any() }
    synchronized(pageLock) {
      val cache = session.cache
      val dir = cache.dir
      val base = "$PDF_CACHE_PREFIX${"%05d".format(index)}"
      val target = File(dir, "$base.jpg")
      synchronized(session.lock) {
        requireActivePdfSession(session)
        cache.find(target.name)?.let { return pageJson(it) }
      }

      var bitmap: Bitmap? = null
      var bmpW = 0
      var bmpH = 0
      var temporary: File? = null
      try {
        synchronized(session.lock) {
          requireActivePdfSession(session)
          dir.mkdirs()
          val page = session.renderer.openPage(index)
          try {
            val (w, h) = pdfRenderDimensions(page.width, page.height)
            bmpW = w
            bmpH = h
            val rendered = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            bitmap = rendered
            rendered.eraseColor(Color.WHITE)
            page.render(rendered, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          } finally {
            page.close()
          }
        }
        val rendered = bitmap ?: throw IllegalStateException("PDF 页面位图生成失败")
        val encoded = File.createTempFile("$base-", ".part", dir)
        temporary = encoded
        val written = FileOutputStream(encoded).use { stream ->
          rendered.compress(Bitmap.CompressFormat.JPEG, PDF_JPEG_QUALITY, stream)
        }
        if (!written || encoded.length() <= 0L) {
          throw IllegalStateException("PDF 页面编码失败")
        }
        synchronized(session.lock) {
          requireActivePdfSession(session)
          if (target.exists() && !target.delete()) {
            throw IllegalStateException("无法替换页面缓存")
          }
          if (!encoded.renameTo(target)) {
            encoded.copyTo(target, overwrite = true)
            encoded.delete()
          }
          val page = CachedPage(target, target.length(), bmpW, bmpH)
          cache.remember(page)
          return pageJson(page)
        }
      } finally {
        bitmap?.recycle()
        temporary?.delete()
      }
    }
  }

  private fun schedulePdfPrefetch(session: PdfSession, currentIndex: Int, generation: Int) {
    prefetchExecutor.execute {
      for (offset in sequentialPrefetchOffsets()) {
        val index = currentIndex + offset
        if (index !in 0 until session.pageCount) continue
        if (session.prefetchGeneration.get() != generation) return@execute
        if (session.closed || synchronized(sessions) { pdfSessions[session.id] } !== session) return@execute
        try {
          ensurePdfPageFile(session, index)
        } catch (_: OutOfMemoryError) {
          return@execute
        } catch (_: Exception) {
          // 预取失败不影响当前阅读，真正翻到该页时会再试。
        }
      }
    }
  }

  private data class TranscodedPage(val extension: String, val width: Int, val height: Int)

  private fun pageJson(page: CachedPage): JSObject {
    return JSObject().apply {
      put("path", page.file.absolutePath)
      put("mime", mimeFor(page.file.name))
      put("size", page.bytes)
      if (page.width > 0) put("width", page.width)
      if (page.height > 0) put("height", page.height)
    }
  }

  private fun isWebViewFastImage(extension: String): Boolean {
    return extension == "jpg" || extension == "jpeg" || extension == "jfif" || extension == "webp" || extension == "png"
  }

  private fun fitsPageBitmap(width: Long, height: Long): Boolean =
    width <= MAX_PAGE_WIDTH && height <= MAX_PAGE_HEIGHT && width * height <= MAX_PAGE_PIXELS

  private fun transcodePageIfNeeded(source: File, target: File, sourceWidth: Int, sourceHeight: Int): TranscodedPage? {
    var sampleSize = 1
    while (!fitsPageBitmap(
        (sourceWidth.toLong() + sampleSize - 1) / sampleSize,
        (sourceHeight.toLong() + sampleSize - 1) / sampleSize
      )) {
      sampleSize *= 2
    }

    val options = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = BitmapFactory.decodeFile(source.path, options) ?: return null
    try {
      if (!fitsPageBitmap(bitmap.width.toLong(), bitmap.height.toLong())) return null
      val useWebp = bitmap.hasAlpha()
      val format = if (!useWebp) {
        Bitmap.CompressFormat.JPEG
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Bitmap.CompressFormat.WEBP_LOSSY
      } else {
        @Suppress("DEPRECATION")
        Bitmap.CompressFormat.WEBP
      }
      val quality = if (useWebp) PAGE_WEBP_QUALITY else PAGE_JPEG_QUALITY
      val written = FileOutputStream(target).use { stream ->
        bitmap.compress(format, quality, stream)
      }
      return if (written && target.length() > 0L) {
        TranscodedPage(if (useWebp) "webp" else "jpg", bitmap.width, bitmap.height)
      } else null
    } finally {
      bitmap.recycle()
    }
  }

  private fun sequentialPrefetchOffsets(): List<Int> = buildList {
    add(1)
    add(-1)
    for (offset in 2..PREFETCH_AHEAD) add(offset)
  }

  private fun prefetchEntries(session: ArchiveSession, options: PageOptions): List<Int> {
    if (session.sequentialPages) {
      return sequentialPrefetchOffsets().mapNotNull { offset ->
        (options.index + offset).takeIf { it in session.entries.indices }
      }
    }
    val indices = options.prefetchIndices ?: return emptyList()
    return indices.asSequence()
      .take(DOCUMENT_PREFETCH_AHEAD)
      .filter { it != options.index && it in session.entries.indices && isImageEntry(session.entries[it]) }
      .distinct()
      .toList()
  }

  // EPUB 的预取目标来自前端实际页序；ZIP 条目索引仅用于读取。
  private fun schedulePrefetch(session: ArchiveSession, indices: List<Int>, generation: Int) {
    prefetchExecutor.execute {
      for (index in indices) {
        if (session.prefetchGeneration.get() != generation) return@execute
        if (synchronized(sessions) { sessions[session.id] } !== session) return@execute
        try {
          ensurePageFile(session, index, generation)
        } catch (_: OutOfMemoryError) {
          return@execute
        } catch (_: Exception) {
          // 预取失败不影响当前阅读，真正翻到该页时会再试。
        }
      }
    }
  }

  private fun extractEntry(session: ArchiveSession, entry: ZipEntry, temporary: File) {
    if (entry.size > MAX_PAGE_BYTES) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "单页图片过大")
    }
    val input = synchronized(session.lock) {
      requireActiveSession(session)
      session.zipFile.getInputStream(entry)
    }
    // 各页独立读取 ZIP 流，后台预取不会长期占用会话锁。
    input.use {
      FileOutputStream(temporary).use { output ->
        val buffer = ByteArray(256 * 1024)
        var total = 0L
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          total += read
          if (total > MAX_PAGE_BYTES) {
            throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "单页图片解压后过大")
          }
          output.write(buffer, 0, read)
        }
      }
    }
  }

  private fun resolveReferenceCached(token: String, forceFresh: Boolean): ResolvedReference {
    val now = System.currentTimeMillis()
    if (!forceFresh) {
      synchronized(referenceSessionLock) {
        val entry = recentResolvedReferences[token]
        if (entry != null && now - entry.second < REFERENCE_METADATA_TTL_MS) {
          return entry.first
        }
      }
    }
    val resolved = resolveReferenceBlocking(token)
    synchronized(referenceSessionLock) {
      if (!resolved.stale && resolved.seekable) {
        recentResolvedReferences[token] = resolved to System.currentTimeMillis()
        if (recentResolvedReferences.size > MAX_REFERENCE_SESSIONS * 2) {
          val oldest = recentResolvedReferences.entries.iterator()
          oldest.next()
          oldest.remove()
        }
      } else {
        recentResolvedReferences.remove(token)
      }
    }
    return resolved
  }

  private fun mimeFor(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
    "jpg", "jpeg", "jfif" -> "image/jpeg"
    "png" -> "image/png"
    "webp" -> "image/webp"
    "gif" -> "image/gif"
    "avif" -> "image/avif"
    "bmp" -> "image/bmp"
    "xhtml", "html", "htm" -> "application/xhtml+xml"
    "xml", "opf", "ncx" -> "application/xml"
    "css" -> "text/css"
    "chm" -> "application/vnd.ms-htmlhelp"
    "azw3", "kf8" -> "application/vnd.amazon.mobi8-ebook"
    else -> "application/octet-stream"
  }

  private fun naturalCompare(left: String, right: String): Int {
    var leftIndex = 0
    var rightIndex = 0
    while (leftIndex < left.length && rightIndex < right.length) {
      val leftChar = left[leftIndex]
      val rightChar = right[rightIndex]
      if (leftChar.isDigit() && rightChar.isDigit()) {
        val leftStart = leftIndex
        val rightStart = rightIndex
        while (leftIndex < left.length && left[leftIndex].isDigit()) leftIndex++
        while (rightIndex < right.length && right[rightIndex].isDigit()) rightIndex++
        val leftNumber = left.substring(leftStart, leftIndex).trimStart('0').ifEmpty { "0" }
        val rightNumber = right.substring(rightStart, rightIndex).trimStart('0').ifEmpty { "0" }
        val lengthCompare = leftNumber.length.compareTo(rightNumber.length)
        if (lengthCompare != 0) return lengthCompare
        val numberCompare = leftNumber.compareTo(rightNumber)
        if (numberCompare != 0) return numberCompare
      } else {
        val leftLower = leftChar.lowercaseChar()
        val rightLower = rightChar.lowercaseChar()
        if (leftLower != rightLower) return leftLower.compareTo(rightLower)
        leftIndex++
        rightIndex++
      }
    }
    return (left.length - leftIndex).compareTo(right.length - rightIndex)
  }

  private data class MobiParsedHeader(
    val compression: Int,
    val textLength: Long,
    val textRecordCount: Int,
    val recordSize: Int,
    val charset: Charset,
    val encodingName: String,
    val firstImage: Int,
    val mobiVersion: Long,
    val extraDataFlags: Int,
    val fdstIndex: Long,
    val coverOffset: Long?,
    val kf8Boundary: Long?,
    val cdeType: String,
    val writingMode: String,
    val pageProgression: String,
    val exthTitle: String,
    val headerTitle: String
  )

  private fun readU16BE(bytes: ByteArray, offset: Int): Int =
    ((bytes[offset].toInt() and 0xff) shl 8) or (bytes[offset + 1].toInt() and 0xff)

  private fun readU32BE(bytes: ByteArray, offset: Int): Long =
    ((bytes[offset].toLong() and 0xffL) shl 24) or
      ((bytes[offset + 1].toLong() and 0xffL) shl 16) or
      ((bytes[offset + 2].toLong() and 0xffL) shl 8) or
      (bytes[offset + 3].toLong() and 0xffL)

  private fun decodeMobiString(bytes: ByteArray, start: Int, end: Int, charset: Charset): String {
    if (start < 0 || end <= start || end > bytes.size) return ""
    return String(bytes, start, end - start, charset).trimEnd('\u0000').trim()
  }

  private fun mobiImageMime(bytes: ByteArray, len: Int = bytes.size): String? {
    if (len >= 3 && (bytes[0].toInt() and 0xff) == 0xff && (bytes[1].toInt() and 0xff) == 0xd8 && (bytes[2].toInt() and 0xff) == 0xff) {
      return "image/jpeg"
    }
    if (len >= 4 && (bytes[0].toInt() and 0xff) == 0x89 && bytes[1] == 0x50.toByte() && bytes[2] == 0x4e.toByte() && bytes[3] == 0x47.toByte()) {
      return "image/png"
    }
    if (len >= 3 && bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte()) {
      return "image/gif"
    }
    if (len >= 2 && bytes[0] == 'B'.code.toByte() && bytes[1] == 'M'.code.toByte()) {
      return "image/bmp"
    }
    if (len >= 12 &&
      bytes[0] == 'R'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte() && bytes[3] == 'F'.code.toByte() &&
      bytes[8] == 'W'.code.toByte() && bytes[9] == 'E'.code.toByte() && bytes[10] == 'B'.code.toByte() && bytes[11] == 'P'.code.toByte()
    ) {
      return "image/webp"
    }
    return null
  }

  private fun readReferenceSessionExact(session: ReferenceReadSession, offset: Long, length: Int): ByteArray {
    if (length <= 0) return ByteArray(0)
    val totalSize = session.resolved.resolvedSize
    if (offset < 0L || length > totalSize || offset > totalSize - length) {
      throw NativeImportException("MOBI_BAD_FILE", "MOBI 数据读取越界")
    }
    val chunk = readFromReferenceSession(session, offset, length)
    if (chunk.size != length) {
      throw NativeImportException("MOBI_BAD_FILE", "MOBI 数据读取不完整")
    }
    return chunk
  }

  private fun parseMobiHeaderRecord(bytes: ByteArray): MobiParsedHeader {
    if (bytes.size < 0x70) {
      throw NativeImportException("MOBI_BAD_FILE", "MOBI 文件头不完整")
    }
    val compression = readU16BE(bytes, 0)
    val textLength = readU32BE(bytes, 4)
    if (textLength > 128L * 1024L * 1024L) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "MOBI 解压正文超出安全上限")
    }
    val textRecordCount = readU16BE(bytes, 8)
    if (textRecordCount <= 0) {
      throw NativeImportException("MOBI_BAD_FILE", "MOBI 正文记录数为零")
    }
    val rawRecordSize = readU16BE(bytes, 10)
    val recordSize = if (rawRecordSize > 0) rawRecordSize else 4096
    val encryption = readU16BE(bytes, 12)
    if (String(bytes, 16, 4, Charsets.US_ASCII) != "MOBI") {
      throw NativeImportException("MOBI_BAD_FILE", "不是有效的 MOBI / AZW3 格式")
    }
    if (encryption != 0) {
      throw NativeImportException("MOBI_DRM", "该电子书带有 DRM 加密，暂不支持打开")
    }
    if (compression != 1 && compression != 2) {
      throw NativeImportException("MOBI_COMPRESSION", "该文件使用 Huffman 压缩，暂不支持")
    }

    val mobiLength = readU32BE(bytes, 20)
    val textEncodingRaw = readU32BE(bytes, 28)
    val isUtf8 = textEncodingRaw == 65001L
    val charset = if (isUtf8) Charsets.UTF_8 else Charset.forName("windows-1252")
    val encodingName = if (isUtf8) "utf-8" else "windows-1252"
    val mobiVersion = readU32BE(bytes, 36)
    val firstImage = readU32BE(bytes, 0x6c).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    val fullNameOffset = readU32BE(bytes, 0x54)
    val fullNameLength = readU32BE(bytes, 0x58).coerceAtMost(65_536L)
    val headerEnd = 16L + mobiLength
    val extraDataFlags = if (headerEnd >= 0xf4L && bytes.size >= 0xf4) readU16BE(bytes, 0xf2) else 0
    val fdstIndex = if (mobiVersion >= 8L && headerEnd >= 0xc4L && bytes.size >= 0xc4) readU32BE(bytes, 0xc0) else 0xffffffffL

    var coverOffset: Long? = null
    var kf8Boundary: Long? = null
    var cdeType = ""
    var writingMode = ""
    var pageProgression = ""
    var exthTitle = ""

    if (headerEnd in 0L..(bytes.size - 12).toLong()) {
      val base = headerEnd.toInt()
      if (String(bytes, base, 4, Charsets.US_ASCII) == "EXTH") {
        val exthLen = readU32BE(bytes, base + 4)
        val exthCount = readU32BE(bytes, base + 8).coerceAtMost(10_000L).toInt()
        val limit = (base.toLong() + exthLen).coerceAtMost(bytes.size.toLong()).toInt()
        var pos = base + 12
        for (i in 0 until exthCount) {
          if (pos + 8 > limit) break
          val id = readU32BE(bytes, pos).toInt()
          val len = readU32BE(bytes, pos + 4)
          if (len < 8L || pos.toLong() + len > limit.toLong()) break
          val recordEnd = pos + len.toInt()
          when (id) {
            121 -> if (len >= 12L) {
              val b = readU32BE(bytes, pos + 8)
              if (b in 1L until 0xffffffffL) kf8Boundary = b
            }
            201 -> if (len >= 12L) coverOffset = readU32BE(bytes, pos + 8)
            123 -> cdeType = decodeMobiString(bytes, pos + 8, recordEnd, Charsets.UTF_8).lowercase()
            525 -> writingMode = decodeMobiString(bytes, pos + 8, recordEnd, Charsets.UTF_8).lowercase()
            527 -> pageProgression = decodeMobiString(bytes, pos + 8, recordEnd, Charsets.UTF_8).lowercase()
            503 -> exthTitle = decodeMobiString(bytes, pos + 8, recordEnd, Charsets.UTF_8)
          }
          pos = recordEnd
        }
      }
    }

    val headerTitle = if (fullNameLength > 0L && fullNameOffset > 0L && fullNameOffset + fullNameLength <= bytes.size.toLong()) {
      decodeMobiString(bytes, fullNameOffset.toInt(), (fullNameOffset + fullNameLength).toInt(), charset)
    } else {
      ""
    }

    return MobiParsedHeader(
      compression = compression,
      textLength = textLength,
      textRecordCount = textRecordCount,
      recordSize = recordSize,
      charset = charset,
      encodingName = encodingName,
      firstImage = firstImage,
      mobiVersion = mobiVersion,
      extraDataFlags = extraDataFlags,
      fdstIndex = fdstIndex,
      coverOffset = coverOffset,
      kf8Boundary = kf8Boundary,
      cdeType = cdeType,
      writingMode = writingMode,
      pageProgression = pageProgression,
      exthTitle = exthTitle,
      headerTitle = headerTitle
    )
  }

  private fun stripMobiExtraDataEnd(rec: ByteArray, extraDataFlags: Int): Int {
    if (extraDataFlags == 0 || rec.isEmpty()) return rec.size
    var end = rec.size
    var flags = extraDataFlags ushr 1
    while (flags > 0 && end > 0) {
      if ((flags and 1) != 0) {
        var size = 0
        var shift = 0
        var pos = end
        while (pos > 0 && shift < 28) {
          pos--
          val b = rec[pos].toInt() and 0xff
          size = size or ((b and 0x7f) shl shift)
          shift += 7
          if ((b and 0x80) != 0) break
        }
        if (size <= 0 || size > end) break
        end -= size
      }
      flags = flags ushr 1
    }
    if ((extraDataFlags and 1) != 0 && end > 0) {
      val overlap = (rec[end - 1].toInt() and 0x03) + 1
      if (overlap <= end) end -= overlap
    }
    return end
  }

  private fun decompressPalmDocChunk(src: ByteArray, srcLen: Int, limit: Int): ByteArray {
    val out = ByteArray(limit)
    var i = 0
    var o = 0
    while (i < srcLen && o < limit) {
      val c = src[i++].toInt() and 0xff
      if (c in 1..8) {
        for (k in 0 until c) {
          if (i >= srcLen || o >= limit) break
          out[o++] = src[i++]
        }
      } else if (c <= 0x7f) {
        out[o++] = c.toByte()
      } else if (c <= 0xbf) {
        if (i >= srcLen) break
        val c2 = src[i++].toInt() and 0xff
        val packed = (c shl 8) or c2
        val distance = (packed ushr 3) and 0x07ff
        val length = (packed and 0x07) + 3
        if (distance == 0 || distance > o) continue
        for (k in 0 until length) {
          if (o >= limit) break
          out[o] = out[o - distance]
          o++
        }
      } else {
        if (o < limit) out[o++] = 0x20.toByte()
        if (o < limit) out[o++] = (c xor 0x80).toByte()
      }
    }
    return if (o == out.size) out else out.copyOf(o)
  }

  private fun utf8TrailingIncompleteCount(bytes: ByteArray, len: Int): Int {
    if (len <= 0) return 0
    var back = 0
    while (back < 3 && back < len && (bytes[len - 1 - back].toInt() and 0xc0) == 0x80) {
      back++
    }
    val leadIdx = len - 1 - back
    if (leadIdx < 0) return 0
    val lead = bytes[leadIdx].toInt() and 0xff
    val expectedLen = when {
      lead < 0x80 -> 1
      (lead and 0xe0) == 0xc0 -> 2
      (lead and 0xf0) == 0xe0 -> 3
      (lead and 0xf8) == 0xf0 -> 4
      else -> 1
    }
    val have = back + 1
    return if (have < expectedLen) have else 0
  }

  private fun createMobiCoverThumbnailBytes(bytes: ByteArray, rawMime: String, maxEdge: Int): Triple<ByteArray, String, Boolean> {
    val edge = maxEdge.coerceIn(64, 2048)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val srcWidth = bounds.outWidth
    val srcHeight = bounds.outHeight
    if (srcWidth <= 0 || srcHeight <= 0) {
      return Triple(bytes, rawMime, false)
    }
    if (srcWidth > 20_000 || srcHeight > 20_000 || srcWidth.toLong() * srcHeight.toLong() > 40_000_000L) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "封面解码像素过多")
    }
    if (max(srcWidth, srcHeight) <= edge) {
      return Triple(bytes, rawMime, true)
    }
    var sampleSize = 1
    while (max(srcWidth, srcHeight) / (sampleSize * 2) >= edge) sampleSize *= 2
    val decodeOpts = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = try {
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
    } catch (_: Throwable) {
      null
    } ?: return Triple(bytes, rawMime, false)

    var outputBitmap = decoded
    try {
      val scale = min(1f, edge.toFloat() / max(decoded.width, decoded.height))
      if (scale < 1f) {
        outputBitmap = Bitmap.createScaledBitmap(
          decoded,
          max(1, (decoded.width * scale).roundToInt()),
          max(1, (decoded.height * scale).roundToInt()),
          true
        )
      }
      val hasAlpha = outputBitmap.hasAlpha()
      val format = if (!hasAlpha) {
        Bitmap.CompressFormat.JPEG
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Bitmap.CompressFormat.WEBP_LOSSY
      } else {
        @Suppress("DEPRECATION")
        Bitmap.CompressFormat.WEBP
      }
      val quality = if (hasAlpha) PAGE_WEBP_QUALITY else 84
      val outStream = ByteArrayOutputStream()
      if (!outputBitmap.compress(format, quality, outStream)) {
        return Triple(bytes, rawMime, false)
      }
      val compressed = outStream.toByteArray()
      if (compressed.isEmpty()) return Triple(bytes, rawMime, false)
      val outMime = if (hasAlpha) "image/webp" else "image/jpeg"
      return Triple(compressed, outMime, true)
    } finally {
      if (outputBitmap !== decoded) decoded.recycle()
      outputBitmap.recycle()
    }
  }

  private fun inspectReferenceMobiBlocking(options: InspectReferenceMobiOptions): JSObject {
    val (session, _) = openReferenceSession(options.referenceToken, forceFresh = false)
    val fileLen = session.resolved.resolvedSize
    if (fileLen > MAX_IMPORT_FILE_BYTES) {
      throw NativeImportException("NATIVE_LIMIT_EXCEEDED", "MOBI 文件超过 4 GiB 上限")
    }
    if (fileLen < 90L) {
      throw NativeImportException("MOBI_BAD_FILE", "文件过小，不是有效的 MOBI / AZW3")
    }

    val pdbHeader = readReferenceSessionExact(session, 0L, 78)
    val count = readU16BE(pdbHeader, 76)
    if (count <= 0 || count > 100_000) {
      throw NativeImportException("MOBI_BAD_FILE", "文件记录表无效")
    }
    val tableLen = count * 8
    val tableEnd = 78L + tableLen.toLong()
    if (tableEnd > fileLen) {
      throw NativeImportException("MOBI_BAD_FILE", "文件记录表越界")
    }
    val table = readReferenceSessionExact(session, 78L, tableLen)
    val starts = LongArray(count + 1)
    for (index in 0 until count) {
      val start = readU32BE(table, index * 8)
      if (start < tableEnd || start >= fileLen) {
        throw NativeImportException("MOBI_BAD_FILE", "文件记录偏移越界")
      }
      if (index > 0 && start < starts[index - 1]) {
        throw NativeImportException("MOBI_BAD_FILE", "文件记录顺序损坏")
      }
      starts[index] = start
    }
    starts[count] = fileLen

    val maxRec0Bytes = 4 * 1024 * 1024L
    fun readRecordCapped(idx: Int, cap: Long): ByteArray {
      if (idx < 0 || idx >= count) return ByteArray(0)
      val from = starts[idx]
      val to = starts[idx + 1]
      if (to <= from) return ByteArray(0)
      val want = min(to - from, cap).toInt()
      return readReferenceSessionExact(session, from, want)
    }

    val rec0 = readRecordCapped(0, maxRec0Bytes)
    val baseHeader = parseMobiHeaderRecord(rec0)
    var headerRecordIndex = 0
    var activeHeader = baseHeader
    val firstImage = baseHeader.firstImage

    val boundary = baseHeader.kf8Boundary
    if (baseHeader.mobiVersion < 8L && boundary != null && boundary + 1L < count.toLong()) {
      val bIdx = boundary.toInt()
      val bRec = readRecordCapped(bIdx, 32L)
      if (bRec.size >= 8 && String(bRec, 0, 8, Charsets.US_ASCII) == "BOUNDARY") {
        val kf8Rec = readRecordCapped(bIdx + 1, maxRec0Bytes)
        if (kf8Rec.size >= 20 && String(kf8Rec, 16, 4, Charsets.US_ASCII) == "MOBI") {
          val parsedKf8 = parseMobiHeaderRecord(kf8Rec)
          if (parsedKf8.mobiVersion >= 8L) {
            headerRecordIndex = bIdx + 1
            activeHeader = parsedKf8
          }
        }
      }
    }

    val firstTextIndex = headerRecordIndex + 1
    if (firstTextIndex >= count || starts[firstTextIndex + 1] <= starts[firstTextIndex]) {
      throw NativeImportException("MOBI_BAD_FILE", "MOBI 正文为空")
    }

    val isKf8 = activeHeader.mobiVersion >= 8L
    val cdeType = activeHeader.cdeType.ifEmpty { baseHeader.cdeType }
    val writingMode = activeHeader.writingMode.ifEmpty { baseHeader.writingMode }
    val pageProgression = activeHeader.pageProgression.ifEmpty { baseHeader.pageProgression }
    val isRtl = writingMode == "rtl" || writingMode.endsWith("-rl") ||
      pageProgression == "rtl" || pageProgression.endsWith("-rl")
    val fallbackTitle = options.fallbackTitle.trim().ifEmpty { "MOBI" }
    val title = activeHeader.exthTitle.trim().ifEmpty {
      baseHeader.exthTitle.trim().ifEmpty {
        activeHeader.headerTitle.ifEmpty {
          baseHeader.headerTitle.ifEmpty { fallbackTitle }
        }
      }
    }

    fun sniffImageAt(idx: Int): Triple<Long, Long, String>? {
      if (idx < 0 || idx >= count) return null
      val from = starts[idx]
      val to = starts[idx + 1]
      if (to <= from || to - from < 4L) return null
      val probeLen = min(to - from, 12L).toInt()
      val magic = readReferenceSessionExact(session, from, probeLen)
      val mime = mobiImageMime(magic, probeLen) ?: return null
      return Triple(from, to, mime)
    }

    val coverOffset = activeHeader.coverOffset ?: baseHeader.coverOffset
    val coverRecord = coverOffset?.let { offset ->
      val idxLong = firstImage.toLong() + offset
      if (idxLong in 0L until count.toLong()) sniffImageAt(idxLong.toInt()) else null
    } ?: sniffImageAt(firstImage)

    var coverBase64: String? = null
    var coverMime: String? = null
    var coverIsThumb = false
    if (coverRecord != null && coverRecord.second > coverRecord.first) {
      val covLen = coverRecord.second - coverRecord.first
      if (covLen <= 20L * 1024L * 1024L) {
        val rawCover = readReferenceSessionExact(session, coverRecord.first, covLen.toInt())
        val (thumbBytes, finalMime, isThumb) = createMobiCoverThumbnailBytes(rawCover, coverRecord.third, options.coverMaxEdge)
        coverBase64 = Base64.encodeToString(thumbBytes, Base64.NO_WRAP)
        coverMime = finalMime
        coverIsThumb = isThumb
      }
    }

    var bookType = "novel"
    var pageCount = 1
    var imageCount = 0
    if (cdeType == "comic") {
      bookType = "manga"
      val lastImage = min(count, firstImage + 20_000)
      if (firstImage in 0 until lastImage) {
        for (idx in firstImage until lastImage) {
          if (sniffImageAt(idx) != null) imageCount++
        }
      }
      pageCount = max(1, imageCount)
    } else if (firstImage >= 0 && count - firstImage >= 6) {
      var scanLimit = activeHeader.textLength
      if (isKf8 && activeHeader.fdstIndex != 0xffffffffL) {
        val fdstIdx = headerRecordIndex + activeHeader.fdstIndex.toInt()
        val fdstRec = readRecordCapped(fdstIdx, 64L)
        if (fdstRec.size >= 20 && String(fdstRec, 0, 4, Charsets.US_ASCII) == "FDST") {
          if (readU32BE(fdstRec, 8) >= 1L) {
            val flow0End = readU32BE(fdstRec, 16)
            if (flow0End > 0L) scanLimit = min(scanLimit, flow0End)
          }
        }
      }

      var inTag = false
      val tagBuf = StringBuilder()
      var skipUntil: String? = null
      var visibleChars = 0
      var imgRefs = 0
      var pendingUtf8 = ByteArray(0)
      var produced = 0L
      val maxTextRec = min(activeHeader.textRecordCount, count - firstTextIndex)

      fun handleTag(rawTag: String) {
        val tag = rawTag.trim().lowercase()
        val closing = skipUntil
        if (closing != null) {
          if (tag.startsWith("/")) {
            val name = tag.substring(1).trimStart().split(Regex("""\s+"""), 2).firstOrNull().orEmpty()
            if (name == closing) skipUntil = null
          }
          return
        }
        val clean = tag.removeSuffix("/").trim()
        val name = clean.split(Regex("""\s+"""), 2).firstOrNull().orEmpty()
        when (name) {
          "head", "style", "script", "guide" -> skipUntil = name
          "img", "image" -> {
            if (tag.contains("recindex") || tag.contains("mediarecindex") || tag.contains("kindle:embed:")) {
              imgRefs++
            }
          }
        }
      }

      for (offset in 0 until maxTextRec) {
        if (produced >= scanLimit || visibleChars >= 2000) break
        val rawRec = readRecordCapped(firstTextIndex + offset, maxRec0Bytes)
        if (rawRec.isEmpty()) break
        val strippedEnd = stripMobiExtraDataEnd(rawRec, activeHeader.extraDataFlags)
        val want = min(activeHeader.recordSize.toLong(), scanLimit - produced).toInt()
        if (want <= 0) break
        val decompressed = if (activeHeader.compression == 1) {
          val take = min(strippedEnd, want)
          rawRec.copyOf(take)
        } else {
          decompressPalmDocChunk(rawRec, strippedEnd, want)
        }
        produced += decompressed.size.toLong()

        val text: String
        if (activeHeader.charset == Charsets.UTF_8) {
          val combined = if (pendingUtf8.isNotEmpty()) pendingUtf8 + decompressed else decompressed
          val carry = utf8TrailingIncompleteCount(combined, combined.size)
          pendingUtf8 = if (carry > 0) combined.copyOfRange(combined.size - carry, combined.size) else ByteArray(0)
          text = String(combined, 0, combined.size - carry, Charsets.UTF_8)
        } else {
          text = String(decompressed, activeHeader.charset)
        }

        for (i in 0 until text.length) {
          val ch = text[i]
          if (inTag) {
            if (ch == '>') {
              inTag = false
              handleTag(tagBuf.toString())
              tagBuf.setLength(0)
              if (visibleChars >= 2000) break
            } else if (tagBuf.length < 512) {
              tagBuf.append(ch)
            }
            continue
          }
          if (ch == '<') {
            inTag = true
            tagBuf.setLength(0)
            continue
          }
          if (skipUntil == null && !ch.isWhitespace()) {
            visibleChars++
            if (visibleChars >= 2000) break
          }
        }
      }

      if (visibleChars < 2000 && imgRefs >= 6) {
        bookType = "manga"
        pageCount = max(1, imgRefs)
        imageCount = imgRefs
      }
    }

    return JSObject().apply {
      put("title", title)
      put("isKf8", isKf8)
      put("bookType", bookType)
      put("pageCount", pageCount)
      put("cdeType", cdeType)
      put("writingMode", writingMode)
      put("pageProgression", pageProgression)
      put("readingDirection", if (isRtl) "rtl" else "ltr")
      put("compression", activeHeader.compression)
      put("encoding", activeHeader.encodingName)
      put("imageCount", imageCount)
      if (coverBase64 != null) put("coverBase64", coverBase64)
      if (coverMime != null) put("coverMime", coverMime)
      put("coverIsThumb", coverIsThumb)
    }
  }
}
