import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { StatusMessage, showToast } from '@hentai-park/design-system';
import {
  api,
  type DirectoryImportResult,
  type DownloadLabelsSummary,
  type NovelImportResult,
  type NovelPreview,
  type ScanDirectoryResult,
} from './api.js';
import { CategoryCatalog, navigateClick } from './app/app-context.js';
import { t } from './i18n.js';
import {
  cancelAndroidPickedDirectoryImport,
  hasAndroidDirectoryPicker,
  importAndroidPickedDirectory,
  isAndroidTauri,
  pickAndroidImportDirectory,
} from './tauri-bridge.js';

const msg = (reason: unknown) => (reason instanceof Error ? reason.message : t('操作未完成，请重试。'));
const invalidate = () => window.dispatchEvent(new Event('hp:invalidate'));

function formatSize(bytes: number): string {
  const value = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (value >= 1073741824) return (value / 1073741824).toFixed(1) + ' GiB';
  if (value >= 1048576) return (value / 1048576).toFixed(1) + ' MiB';
  if (value >= 1024) return (value / 1024).toFixed(1) + ' KiB';
  return `${value} B`;
}

// ============================================================================
// 1. TXT / EPUB Novel Import Panel (with TXT Auto-Chapter Split Preview)
// ============================================================================

export function NovelImportPanel({
  defaultFavorite = true,
  navigate,
  onImported,
}: {
  defaultFavorite?: boolean;
  navigate?: (to: string) => void;
  onImported?: (result: NovelImportResult) => void;
}) {
  const { items: categories } = useContext(CategoryCatalog);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [autoSplit, setAutoSplit] = useState(true);
  const [chapterRegex, setChapterRegex] = useState('');
  const [titleOverride, setTitleOverride] = useState('');
  const [favorite, setFavorite] = useState(defaultFavorite);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [downloadLabel, setDownloadLabel] = useState('');
  const [labelsSummary, setLabelsSummary] = useState<DownloadLabelsSummary>();

  const [preview, setPreview] = useState<NovelPreview>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<NovelImportResult[]>([]);

  useEffect(() => {
    const ctrl = new AbortController();
    void api
      .downloadLabels(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) {
          setLabelsSummary(data);
          if (data.defaultLabel) setDownloadLabel(data.defaultLabel);
        }
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, []);

  const primaryFile = files.length === 1 ? files[0] : undefined;
  const isSingleTxt = Boolean(primaryFile && !/\.epub$/i.test(primaryFile.name));

  const runPreview = async (target: File, split: boolean, regex: string) => {
    setPreviewLoading(true);
    setError('');
    try {
      const resp = await api.previewNovel(target, { autoSplit: split, chapterRegex: regex });
      setPreview(resp.preview);
      setTitleOverride(resp.preview.title);
    } catch (reason) {
      setPreview(undefined);
      setError(msg(reason));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleFilesSelected = (picked: FileList | null) => {
    const raw = Array.from(picked ?? []);
    const list = raw.filter((f) => /\.(txt|epub)$/i.test(f.name));
    setFiles(list);
    setResults([]);
    setPreview(undefined);
    setError(raw.length > 0 && list.length === 0 ? t('请选择 .txt 或 .epub 文件。') : '');
    if (list.length === 1) {
      setTitleOverride(list[0]!.name.replace(/\.(txt|epub)$/i, ''));
      void runPreview(list[0]!, autoSplit, chapterRegex);
    } else {
      setTitleOverride('');
    }
  };

  const toggleCategory = (id: string) => {
    setSelectedCategories((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleImport = async () => {
    if (!files.length || busy) return;
    setBusy(true);
    setError('');
    setResults([]);
    const importedList: NovelImportResult[] = [];
    try {
      for (const file of files) {
        if (file.size > 256 * 1024 * 1024) {
          throw new Error(t('单个文件不能超过 256 MiB。'));
        }
        const resp = await api.importNovel(file, {
          title: files.length === 1 ? titleOverride : undefined,
          autoSplit,
          chapterRegex,
          favorite,
          categoryIds: favorite ? selectedCategories : [],
          downloadLabel: downloadLabel.trim() || undefined,
        });
        importedList.push(resp.result);
      }
      setResults(importedList);
      invalidate();
      showToast(t('导入完成'), 'success');
      if (importedList[0]) onImported?.(importedList[0]);
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ext-import-panel">
      <div className="ext-import-row">
        <input
          ref={fileInputRef}
          type="file"
          accept={isAndroidTauri() ? '*/*' : '.txt,.epub,text/plain,application/epub+zip'}
          multiple
          hidden
          disabled={busy}
          onChange={(event) => {
            handleFilesSelected(event.target.files);
            event.target.value = '';
          }}
        />
        <button
          type="button"
          className={files.length > 0 ? 'chip' : 'primary-link'}
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          {t('选择 TXT / EPUB 文件')}
        </button>
        {files.length > 0 ? (
          <span className="muted">
            {files.length === 1
              ? `${files[0]!.name} (${formatSize(files[0]!.size)})`
              : t('已选择 {count} 个文件', { count: files.length })}
          </span>
        ) : (
          <span className="muted">{t('支持 UTF-8 / GBK / UTF-16 编码，TXT 自动识别章节')}</span>
        )}
      </div>

      {primaryFile ? (
        <div className="ext-import-fields">
          <label className="ext-field-line">
            <span>{t('书名')}</span>
            <input
              type="text"
              value={titleOverride}
              disabled={busy}
              maxLength={200}
              onChange={(e) => setTitleOverride(e.target.value)}
            />
          </label>
        </div>
      ) : null}

      {(files.length > 1 || isSingleTxt || !files.length) ? (
        <div className="ext-import-section">
          <label className="ext-checkbox-line">
            <input
              type="checkbox"
              checked={autoSplit}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoSplit(next);
                if (primaryFile && isSingleTxt) void runPreview(primaryFile, next, chapterRegex);
              }}
            />
            <span>{t('TXT 自动分章节')}</span>
          </label>
          {autoSplit ? (
            <details className="ext-inline-details">
              <summary>{t('自定义分章正则（可选）')}</summary>
              <div className="ext-import-row" style={{ marginTop: 8 }}>
                <input
                  type="text"
                  className="ext-text-input"
                  value={chapterRegex}
                  disabled={busy}
                  placeholder="^第[零一二三四五六七八九十百千万0-9]+[章节回卷]"
                  onChange={(e) => setChapterRegex(e.target.value)}
                />
                {primaryFile && isSingleTxt ? (
                  <button
                    type="button"
                    className="chip"
                    disabled={busy || previewLoading}
                    onClick={() => void runPreview(primaryFile, autoSplit, chapterRegex)}
                  >
                    {t('重新识别')}
                  </button>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      {previewLoading ? <p role="status" className="muted">{t('正在解析章节结构…')}</p> : null}

      {preview ? (
        <div className="ext-preview-box">
          <div className="ext-preview-summary">
            <strong>{preview.title}</strong>
            <span className="muted">
              {preview.encoding} · {t('共 {count} 章', { count: preview.chapterCount })} ·{' '}
              {preview.totalChars.toLocaleString()} {t('字')}
              {preview.hasCover ? ` · ${t('含封面')}` : ''}
            </span>
          </div>
          {preview.sampleChapters.length > 0 ? (
            <ol className="ext-chapter-preview-list">
              {preview.sampleChapters.map((ch, idx) => {
                const prev = preview.sampleChapters[idx - 1];
                const hasGap = prev && ch.index - prev.index > 1;
                return (
                  <li key={ch.index}>
                    {hasGap ? <span className="ext-chapter-gap">…</span> : null}
                    <span className="ext-chapter-idx">{ch.index + 1}.</span>
                    <span className="ext-chapter-name">{ch.title}</span>
                    <span className="muted">{ch.chars}</span>
                  </li>
                );
              })}
            </ol>
          ) : null}
        </div>
      ) : null}

      <div className="ext-import-section">
        <label className="ext-checkbox-line">
          <input
            type="checkbox"
            checked={favorite}
            disabled={busy}
            onChange={(e) => setFavorite(e.target.checked)}
          />
          <span>{t('导入后加入收藏书架')}</span>
        </label>

        {favorite && categories.length > 0 ? (
          <div className="ext-pill-row">
            <span className="muted">{t('收藏分类')}</span>
            {categories.map((cat) => {
              const active = selectedCategories.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => toggleCategory(cat.id)}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        ) : null}

        <label className="ext-field-line">
          <span>{t('下载分类')}</span>
          <select
            value={downloadLabel}
            disabled={busy}
            onChange={(e) => setDownloadLabel(e.target.value)}
          >
            <option value="">{t('未分类')}</option>
            {(labelsSummary?.labels ?? []).map((lbl) => (
              <option key={lbl.name} value={lbl.name}>
                {lbl.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? (
        <StatusMessage tone="danger" title={t('导入失败')}>
          {error}
        </StatusMessage>
      ) : null}

      {results.length > 0 ? (
        <div className="ext-result-box" role="status">
          <p>
            {t('已成功导入 {count} 本小说。', { count: results.length })}
          </p>
          <ul className="ext-result-list">
            {results.map((item) => {
              const readHref =
                '/read/' + [item.source, item.workId, item.firstChapterId].map(encodeURIComponent).join('/');
              return (
                <li key={item.workId}>
                  <span>
                    <strong>{item.title}</strong> · {t('共 {count} 章', { count: item.chapterCount })}
                  </span>
                  <a
                    className="chip"
                    href={readHref}
                    onClick={(e) => {
                      if (navigate) navigateClick(e, navigate, readHref);
                    }}
                  >
                    {t('立即阅读')}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="action-row">
        <button
          type="button"
          className={files.length > 0 ? 'primary-link' : 'chip'}
          disabled={!files.length || busy || previewLoading}
          onClick={() => void handleImport()}
        >
          {busy ? t('正在导入…') : t('导入到书架')}
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// 2. Tachiyomi / Mihon & EhViewer External Directory Importer
// ============================================================================

type BrowserFolderWork = {
  key: string;
  title: string;
  format: 'ehviewer' | 'tachiyomi';
  sourceName: string;
  suggestedLabel?: string;
  gid?: string;
  files: Array<{ name: string; file: File }>;
  imageCount: number;
};

function groupBrowserPickedFiles(picked: FileList): BrowserFolderWork[] {
  const all = Array.from(picked);
  if (!all.length) return [];

  // Map directory path -> files inside it
  const byDir = new Map<string, File[]>();
  for (const file of all) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);
    const dir = parts.slice(0, -1).join('/');
    const list = byDir.get(dir);
    if (list) list.push(file);
    else byDir.set(dir, [file]);
  }

  const isImg = (n: string) => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(n) && !/^cover\.(jpe?g|png|webp)$/i.test(n);
  const works = new Map<string, BrowserFolderWork>();

  for (const [dir, dirFiles] of byDir) {
    const hasEh = dirFiles.some((f) => f.name.toLowerCase() === '.ehviewer');
    const imgs = dirFiles.filter((f) => isImg(f.name));
    if (!imgs.length && !hasEh) continue;

    const parts = dir.split('/').filter(Boolean);
    const leaf = parts[parts.length - 1] ?? 'Imported';
    const parent = parts.length >= 2 ? parts[parts.length - 2] : undefined;
    const ehMatch = /^(\d+)-(.+)$/.exec(leaf);

    if (hasEh || ehMatch) {
      const gid = ehMatch?.[1];
      const title = ehMatch?.[2]?.trim() || leaf;
      const suggestedLabel = parts.length >= 3 ? parent : undefined;
      works.set(dir, {
        key: dir,
        title,
        format: 'ehviewer',
        sourceName: 'EhViewer',
        suggestedLabel,
        gid,
        files: dirFiles.map((f) => ({ name: f.name, file: f })),
        imageCount: imgs.length,
      });
    } else if (parts.length >= 3) {
      // Tachiyomi style: <root>/<Source>/<Manga>/<Chapter>/img or <root>/<Manga>/<Chapter>/img
      const mangaDir = parts.slice(0, -1).join('/');
      const mangaTitle = parts[parts.length - 2] ?? leaf;
      const sourceName = parts.length >= 4 ? parts[parts.length - 3]! : 'Tachiyomi / Mihon';
      const existing = works.get(mangaDir);
      const chapterFiles = dirFiles.map((f) => ({ name: `${leaf}::${f.name}`, file: f }));
      if (existing) {
        existing.files.push(...chapterFiles);
        existing.imageCount += imgs.length;
      } else {
        works.set(mangaDir, {
          key: mangaDir,
          title: mangaTitle,
          format: 'tachiyomi',
          sourceName,
          suggestedLabel: parts.length >= 4 ? sourceName : undefined,
          files: chapterFiles,
          imageCount: imgs.length,
        });
      }
    } else {
      works.set(dir, {
        key: dir,
        title: leaf,
        format: 'tachiyomi',
        sourceName: 'Local Folder',
        files: dirFiles.map((f) => ({ name: f.name, file: f })),
        imageCount: imgs.length,
      });
    }
  }

  // Attach cover / details.json placed directly under a grouped manga directory
  for (const [dir, dirFiles] of byDir) {
    const target = works.get(dir);
    if (!target) continue;
    for (const f of dirFiles) {
      const lower = f.name.toLowerCase();
      if (['details.json', 'comicinfo.xml', 'cover.jpg', 'cover.png', 'cover.webp', 'cover.jpeg'].includes(lower)) {
        if (!target.files.some((x) => x.file === f)) {
          target.files.push({ name: f.name, file: f });
        }
      }
    }
  }

  return [...works.values()].filter((w) => w.imageCount > 0);
}

export function ExternalDirectoryImportPanel({ onDone }: { onDone?: () => void }) {
  const { items: categories } = useContext(CategoryCatalog);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const android = isAndroidTauri();
  const useAndroidSaf = android && hasAndroidDirectoryPicker();
  const [dirPath, setDirPath] = useState('');
  const [format, setFormat] = useState<'auto' | 'ehviewer' | 'tachiyomi'>('auto');
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ScanDirectoryResult>();
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [safSessionId, setSafSessionId] = useState('');
  const [safRootName, setSafRootName] = useState('');

  const [labelMode, setLabelMode] = useState<'auto' | 'fixed' | 'none'>('auto');
  const [fixedLabel, setFixedLabel] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [labelsSummary, setLabelsSummary] = useState<DownloadLabelsSummary>();

  const [folderWorks, setFolderWorks] = useState<BrowserFolderWork[]>([]);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [importResult, setImportResult] = useState<DirectoryImportResult>();
  const [error, setError] = useState('');
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    const ctrl = new AbortController();
    void api
      .downloadLabels(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) {
          setLabelsSummary(data);
          if (data.defaultLabel) setFixedLabel(data.defaultLabel);
        }
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    if (!android) return;
    const onScan = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          cancelled?: boolean;
          error?: string;
          sessionId?: string;
          rootPath?: string;
          rootName?: string;
          detectedDbLabels?: number;
          items?: ScanDirectoryResult['items'];
        }>
      ).detail;
      setScanning(false);
      if (!detail || detail.cancelled) return;
      if (detail.error) {
        setError(detail.error);
        return;
      }
      const items = Array.isArray(detail.items) ? detail.items : [];
      setSafSessionId(detail.sessionId ?? '');
      setSafRootName(detail.rootName ?? detail.rootPath ?? '');
      setScanResult({
        rootPath: detail.rootPath ?? detail.rootName ?? '',
        detectedDbLabels: Number(detail.detectedDbLabels ?? 0),
        items,
      });
      setSelectedPaths(items.filter((i) => !i.alreadyImported).map((i) => i.path));
      setFolderWorks([]);
      setImportResult(undefined);
      setError('');
    };
    const onProgress = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          current?: number;
          total?: number;
          title?: string;
        }>
      ).detail;
      if (detail?.current && detail?.total) {
        setImportProgress(`${detail.current} / ${detail.total} · ${detail.title ?? ''}`);
      }
    };
    const onImportDone = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          error?: string;
          cancelled?: boolean;
          result?: DirectoryImportResult;
        }>
      ).detail;
      setImporting(false);
      setImportProgress('');
      if (!detail) return;
      if (detail.error) {
        setError(detail.error);
        return;
      }
      if (detail.result) {
        setImportResult(detail.result);
        invalidate();
        if (!detail.cancelled) {
          showToast(t('目录导入完成'), 'success');
        }
        onDoneRef.current?.();
      }
    };
    window.addEventListener('hp:android-dir-scan', onScan);
    window.addEventListener('hp:android-dir-import-progress', onProgress);
    window.addEventListener('hp:android-dir-import-done', onImportDone);
    return () => {
      window.removeEventListener('hp:android-dir-scan', onScan);
      window.removeEventListener('hp:android-dir-import-progress', onProgress);
      window.removeEventListener('hp:android-dir-import-done', onImportDone);
    };
  }, [android]);

  const runAndroidPickFolder = () => {
    if (scanning || importing) return;
    setError('');
    setImportResult(undefined);
    setScanResult(undefined);
    setSelectedPaths([]);
    setFolderWorks([]);
    setSafSessionId('');
    setSafRootName('');
    setScanning(true);
    if (!pickAndroidImportDirectory(format)) {
      setScanning(false);
      setError(t('无法打开系统文件夹选择器。'));
    }
  };

  const runScan = async () => {
    const trimmed = dirPath.trim();
    if (!trimmed || scanning) return;
    setScanning(true);
    setError('');
    setImportResult(undefined);
    setScanResult(undefined);
    setSafSessionId('');
    setSafRootName('');
    try {
      const resp = await api.scanExternalDirectory(trimmed, format);
      setScanResult(resp.scan);
      setSelectedPaths(resp.scan.items.filter((i) => !i.alreadyImported).map((i) => i.path));
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setScanning(false);
    }
  };

  const runDirectoryImport = async () => {
    if (!scanResult || !selectedPaths.length || importing) return;
    setImporting(true);
    setError('');
    setImportResult(undefined);
    if (safSessionId) {
      const started = importAndroidPickedDirectory({
        sessionId: safSessionId,
        selectedPaths,
        format,
        labelMode,
        downloadLabel: labelMode === 'fixed' ? fixedLabel.trim() || undefined : undefined,
        favorite,
        categoryIds: favorite ? selectedCategories : [],
      });
      if (!started) {
        setImporting(false);
        setError(t('文件夹授权已失效，请重新选择文件夹。'));
      }
      return;
    }
    try {
      const resp = await api.importExternalDirectory({
        path: scanResult.rootPath,
        format,
        selectedPaths,
        labelMode,
        downloadLabel: labelMode === 'fixed' ? fixedLabel.trim() || undefined : undefined,
        favorite,
        categoryIds: favorite ? selectedCategories : [],
      });
      setImportResult(resp.result);
      invalidate();
      showToast(t('目录导入完成'), 'success');
      onDone?.();
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setImporting(false);
    }
  };

  const runFolderUploadImport = async () => {
    if (!folderWorks.length || importing) return;
    setImporting(true);
    setError('');
    setImportResult(undefined);
    let imported = 0;
    let failed = 0;
    const errors: string[] = [];
    const createdLabels = new Set<string>();
    try {
      for (let i = 0; i < folderWorks.length; i++) {
        const w = folderWorks[i]!;
        setImportProgress(`${i + 1} / ${folderWorks.length} · ${w.title}`);
        const lbl =
          labelMode === 'none'
            ? undefined
            : labelMode === 'fixed'
              ? fixedLabel.trim() || undefined
              : w.suggestedLabel || fixedLabel.trim() || undefined;
        try {
          const resp = await api.importComicFolderFiles(
            {
              title: w.title,
              format: w.format,
              sourceName: w.sourceName,
              gid: w.gid,
              downloadLabel: lbl,
              favorite,
              categoryIds: favorite ? selectedCategories : [],
            },
            w.files,
          );
          imported++;
          if (resp.result.downloadLabel) createdLabels.add(resp.result.downloadLabel);
        } catch (reason) {
          failed++;
          errors.push(`${w.title}: ${msg(reason)}`);
        }
      }
      setImportResult({
        imported,
        skipped: 0,
        failed,
        createdLabels: [...createdLabels],
        items: [],
        errors,
      });
      setFolderWorks([]);
      invalidate();
      showToast(t('目录导入完成'), 'success');
      onDone?.();
    } finally {
      setImportProgress('');
      setImporting(false);
    }
  };

  const togglePath = (p: string) => {
    setSelectedPaths((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const toggleCategory = (id: string) => {
    setSelectedCategories((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="ext-import-panel">
      <div className="ext-import-section">
        <div className="ext-import-fields">
          <label className="ext-field-line">
            <span>{t('目录格式')}</span>
            <select
              value={format}
              disabled={scanning || importing}
              onChange={(e) => setFormat(e.target.value as 'auto' | 'ehviewer' | 'tachiyomi')}
            >
              <option value="auto">{t('自动识别（EhViewer / Tachiyomi）')}</option>
              <option value="ehviewer">EhViewer</option>
              <option value="tachiyomi">Tachiyomi / Mihon</option>
            </select>
          </label>
          {useAndroidSaf ? (
            <div className="ext-import-row">
              <button
                type="button"
                className={scanResult && selectedPaths.length > 0 ? 'chip' : 'primary-link'}
                disabled={scanning || importing}
                onClick={runAndroidPickFolder}
              >
                {scanning ? t('正在扫描…') : t('选择本地文件夹')}
              </button>
              <span className="muted">
                {safRootName
                  ? safRootName
                  : t('支持 EhViewer (.ehviewer 与数据库分类) 及 Tachiyomi / Mihon 多章目录与 CBZ')}
              </span>
            </div>
          ) : (
            <label className="ext-field-line">
              <span>{t('本地目录路径')}</span>
              <div className="ext-import-row" style={{ flex: 1 }}>
                <input
                  type="text"
                  className="ext-text-input"
                  value={dirPath}
                  disabled={scanning || importing}
                  placeholder="D:\Downloads\EhViewer  /  /storage/emulated/0/Mihon/downloads"
                  onChange={(e) => setDirPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void runScan();
                    }
                  }}
                />
                <button
                  type="button"
                  className={(scanResult && selectedPaths.length > 0) || folderWorks.length > 0 ? 'chip' : 'primary-link'}
                  disabled={!dirPath.trim() || scanning || importing}
                  onClick={() => void runScan()}
                >
                  {scanning ? t('正在扫描…') : t('扫描目录')}
                </button>
              </div>
            </label>
          )}
        </div>

        {useAndroidSaf ? (
          <details className="ext-inline-details">
            <summary>{t('手动输入目录路径')}</summary>
            <div className="ext-import-row" style={{ marginTop: 8 }}>
              <input
                type="text"
                className="ext-text-input"
                value={dirPath}
                disabled={scanning || importing}
                placeholder="/storage/emulated/0/Mihon/downloads"
                onChange={(e) => setDirPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runScan();
                  }
                }}
              />
              <button
                type="button"
                className="chip"
                disabled={!dirPath.trim() || scanning || importing}
                onClick={() => void runScan()}
              >
                {scanning ? t('正在扫描…') : t('扫描目录')}
              </button>
            </div>
          </details>
        ) : !android ? (
          <div className="ext-import-row">
            <input
              ref={folderInputRef}
              type="file"
              multiple
              // @ts-expect-error webkitdirectory is standard in Chromium/WebView2/Safari
              webkitdirectory=""
              hidden
              disabled={importing}
              onChange={(event) => {
                if (event.target.files?.length) {
                  const grouped = groupBrowserPickedFiles(event.target.files);
                  setFolderWorks(grouped);
                  setScanResult(undefined);
                  setImportResult(undefined);
                  setError(grouped.length ? '' : t('所选文件夹中未发现可导入的图片章节。'));
                }
                event.target.value = '';
              }}
            />
            <button
              type="button"
              className="chip"
              disabled={importing || scanning}
              onClick={() => folderInputRef.current?.click()}
            >
              {t('或直接选择文件夹导入')}
            </button>
            <span className="muted">
              {t('支持 EhViewer (.ehviewer 与数据库分类) 及 Tachiyomi / Mihon 多章目录与 CBZ')}
            </span>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {t('当前 Android 外壳不支持原生文件夹选择器，请更新应用安装包后使用文件夹导入。')}
          </p>
        )}
      </div>

      {scanResult ? (
        <div className="ext-preview-box">
          <div className="ext-preview-summary">
            <strong>{t('共识别 {count} 部作品', { count: scanResult.items.length })}</strong>
            {scanResult.detectedDbLabels > 0 ? (
              <span className="muted">
                {t('已从 EhViewer 数据库读取 {count} 条分类', { count: scanResult.detectedDbLabels })}
              </span>
            ) : null}
          </div>
          {scanResult.items.length > 0 ? (
            <>
              <div className="action-row" style={{ margin: '6px 0 8px' }}>
                <button
                  type="button"
                  className="chip"
                  onClick={() => setSelectedPaths(scanResult.items.map((i) => i.path))}
                >
                  {t('全选')}
                </button>
                <button
                  type="button"
                  className="chip"
                  onClick={() => setSelectedPaths(scanResult.items.filter((i) => !i.alreadyImported).map((i) => i.path))}
                >
                  {t('仅选未导入')}
                </button>
                <button type="button" className="chip" onClick={() => setSelectedPaths([])}>
                  {t('取消选择')}
                </button>
              </div>
              <ul className="ext-scan-list">
                {scanResult.items.map((item) => (
                  <li key={item.path}>
                    <label className="ext-scan-item">
                      <input
                        type="checkbox"
                        checked={selectedPaths.includes(item.path)}
                        disabled={importing}
                        onChange={() => togglePath(item.path)}
                      />
                      <span className="ext-scan-main">
                        <strong>{item.title}</strong>
                        <small className="muted">
                          {item.detectedFormat === 'ehviewer' ? 'EhViewer' : 'Tachiyomi'} ·{' '}
                          {item.chapterCount} {t('章节')}
                          {item.pageCount > 0 ? ` · ${item.pageCount} ${t('页')}` : ''}
                          {item.bytes > 0 ? ` · ${formatSize(item.bytes)}` : ''}
                          {item.suggestedLabel ? ` · ${t('下载分类')}：${item.suggestedLabel}` : ''}
                          {item.alreadyImported ? ` · ${t('已导入')}` : ''}
                        </small>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="muted">{t('该目录下未发现符合 EhViewer 或 Tachiyomi 结构的作品。')}</p>
          )}
        </div>
      ) : null}

      {folderWorks.length > 0 ? (
        <div className="ext-preview-box">
          <div className="ext-preview-summary">
            <strong>{t('已从文件夹识别 {count} 部作品', { count: folderWorks.length })}</strong>
          </div>
          <ul className="ext-scan-list">
            {folderWorks.map((w) => (
              <li key={w.key} className="ext-scan-item">
                <span className="ext-scan-main">
                  <strong>{w.title}</strong>
                  <small className="muted">
                    {w.format === 'ehviewer' ? 'EhViewer' : 'Tachiyomi'} · {w.imageCount} {t('页')}
                    {w.suggestedLabel ? ` · ${t('下载分类')}：${w.suggestedLabel}` : ''}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="ext-import-section">
        <label className="ext-field-line">
          <span>{t('下载分类规则')}</span>
          <select
            value={labelMode}
            disabled={importing}
            onChange={(e) => setLabelMode(e.target.value as 'auto' | 'fixed' | 'none')}
          >
            <option value="auto">{t('自动沿用 EhViewer 分类 / 源目录名')}</option>
            <option value="fixed">{t('统一归入指定下载分类')}</option>
            <option value="none">{t('不设置下载分类')}</option>
          </select>
        </label>

        {labelMode === 'fixed' ? (
          <label className="ext-field-line">
            <span>{t('指定分类名')}</span>
            <input
              type="text"
              className="ext-text-input"
              list="pulppark-dl-label-suggestions"
              value={fixedLabel}
              disabled={importing}
              placeholder={t('输入或选择下载分类名')}
              onChange={(e) => setFixedLabel(e.target.value)}
            />
            <datalist id="pulppark-dl-label-suggestions">
              {(labelsSummary?.labels ?? []).map((lbl) => (
                <option key={lbl.name} value={lbl.name} />
              ))}
            </datalist>
          </label>
        ) : null}

        <label className="ext-checkbox-line">
          <input
            type="checkbox"
            checked={favorite}
            disabled={importing}
            onChange={(e) => setFavorite(e.target.checked)}
          />
          <span>{t('导入后同时加入收藏书架')}</span>
        </label>

        {favorite && categories.length > 0 ? (
          <div className="ext-pill-row">
            <span className="muted">{t('收藏分类')}</span>
            {categories.map((cat) => {
              const active = selectedCategories.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  disabled={importing}
                  onClick={() => toggleCategory(cat.id)}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {importProgress ? <p role="status" className="muted">{importProgress}</p> : null}

      {error ? (
        <StatusMessage tone="danger" title={t('导入失败')}>
          {error}
        </StatusMessage>
      ) : null}

      {importResult ? (
        <div className="ext-result-box" role="status">
          <p>
            {t('新增导入 {imported} 项，跳过已存在 {skipped} 项，失败 {failed} 项。', {
              imported: importResult.imported,
              skipped: importResult.skipped,
              failed: importResult.failed,
            })}
          </p>
          {importResult.createdLabels.length > 0 ? (
            <p className="muted">
              {t('已同步下载分类')}：{importResult.createdLabels.join(' · ')}
            </p>
          ) : null}
          {importResult.errors.length > 0 ? (
            <ul className="ext-result-list">
              {importResult.errors.slice(0, 6).map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="action-row">
        {scanResult && selectedPaths.length > 0 ? (
          <button
            type="button"
            className="primary-link"
            disabled={importing}
            onClick={() => void runDirectoryImport()}
          >
            {importing
              ? t('正在导入…')
              : t('开始导入所选 ({count})', { count: selectedPaths.length })}
          </button>
        ) : null}
        {importing && safSessionId ? (
          <button
            type="button"
            className="chip"
            onClick={() => {
              cancelAndroidPickedDirectoryImport();
            }}
          >
            {t('取消')}
          </button>
        ) : null}
        {folderWorks.length > 0 ? (
          <button
            type="button"
            className={scanResult && selectedPaths.length > 0 ? 'secondary-link' : 'primary-link'}
            disabled={importing}
            onClick={() => void runFolderUploadImport()}
          >
            {importing
              ? t('正在导入…')
              : t('开始导入所选 ({count})', { count: folderWorks.length })}
          </button>
        ) : null}
      </div>
    </div>
  );
}

// ============================================================================
// 3. EhViewer-style Download Labels Manager & Quick Mover
// ============================================================================

export function DownloadLabelManager({
  summary,
  onChanged,
}: {
  summary?: DownloadLabelsSummary;
  onChanged: () => void;
}) {
  const [newName, setNewName] = useState('');
  const [editingName, setEditingName] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const labels = summary?.labels ?? [];
  const defaultLabel = summary?.defaultLabel ?? '';

  const runAction = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      onChanged();
      invalidate();
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    void runAction(async () => {
      await api.createDownloadLabel(trimmed);
      setNewName('');
    });
  };

  const handleMoveOrder = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= labels.length || busy) return;
    const names = labels.map((l) => l.name);
    const [moved] = names.splice(index, 1);
    names.splice(nextIndex, 0, moved!);
    void runAction(() => api.reorderDownloadLabels(names));
  };

  const handleDelete = (name: string) => {
    setConfirmDeleteName(null);
    void runAction(() => api.deleteDownloadLabel(name));
  };

  return (
    <div className="ext-import-panel">
      <form
        className="ext-import-row"
        onSubmit={(e) => {
          e.preventDefault();
          handleCreate();
        }}
      >
        <input
          type="text"
          className="ext-text-input"
          value={newName}
          maxLength={64}
          disabled={busy}
          placeholder={t('输入新下载分类名称')}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="submit" className="primary-link" disabled={busy || !newName.trim()}>
          {t('添加分类')}
        </button>
      </form>

      <div className="ext-field-line">
        <span>{t('默认下载分类')}</span>
        <select
          value={defaultLabel}
          disabled={busy}
          onChange={(e) => void runAction(() => api.setDefaultDownloadLabel(e.target.value))}
        >
          <option value="">{t('无（默认未分类）')}</option>
          {labels.map((l) => (
            <option key={l.name} value={l.name}>
              {l.name}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
          {error}
        </StatusMessage>
      ) : null}

      {labels.length === 0 ? (
        <p className="muted">{t('还没有下载分类，新建后可像 EhViewer 一样按标签整理下载内容。')}</p>
      ) : (
        <ul className="ext-label-manage-list">
          {labels.map((item, idx) => (
            <li key={item.name} className="ext-label-manage-row">
              {editingName === item.name ? (
                <form
                  className="ext-import-row"
                  style={{ flex: 1 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const next = renameDraft.trim();
                    if (!next || next === item.name) {
                      setEditingName(null);
                      return;
                    }
                    void runAction(async () => {
                      await api.renameDownloadLabel(item.name, next);
                      setEditingName(null);
                    });
                  }}
                >
                  <input
                    type="text"
                    className="ext-text-input"
                    autoFocus
                    maxLength={64}
                    value={renameDraft}
                    disabled={busy}
                    onChange={(e) => setRenameDraft(e.target.value)}
                  />
                  <button type="submit" className="chip" disabled={busy || !renameDraft.trim()}>
                    {t('保存')}
                  </button>
                  <button type="button" className="chip" disabled={busy} onClick={() => setEditingName(null)}>
                    {t('取消')}
                  </button>
                </form>
              ) : (
                <>
                  <span className="ext-label-manage-name">
                    <strong>{item.name}</strong>
                    <small className="muted">
                      {item.count} {t('项')}
                      {item.isDefault ? ` · ${t('默认')}` : ''}
                    </small>
                  </span>
                  <div className="ext-label-manage-actions">
                    <button
                      type="button"
                      className="chip"
                      disabled={busy || idx === 0}
                      onClick={() => handleMoveOrder(idx, -1)}
                    >
                      {t('上移')}
                    </button>
                    <button
                      type="button"
                      className="chip"
                      disabled={busy || idx === labels.length - 1}
                      onClick={() => handleMoveOrder(idx, 1)}
                    >
                      {t('下移')}
                    </button>
                    <button
                      type="button"
                      className="chip"
                      disabled={busy}
                      onClick={() => {
                        setEditingName(item.name);
                        setRenameDraft(item.name);
                      }}
                    >
                      {t('重命名')}
                    </button>
                    {confirmDeleteName === item.name ? (
                      <>
                        <button
                          type="button"
                          className="chip danger-action"
                          disabled={busy}
                          onClick={() => handleDelete(item.name)}
                        >
                          {t('删除')}
                        </button>
                        <button
                          type="button"
                          className="chip"
                          disabled={busy}
                          onClick={() => setConfirmDeleteName(null)}
                        >
                          {t('取消')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="chip danger-action"
                        disabled={busy}
                        onClick={() => setConfirmDeleteName(item.name)}
                      >
                        {t('删除')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MoveDownloadLabelPanel({
  works,
  currentLabel,
  summary,
  onDone,
}: {
  works: Array<{ source: string; workId: string; title?: string }>;
  currentLabel?: string | null;
  summary?: DownloadLabelsSummary;
  onDone: () => void;
}) {
  const [newLabel, setNewLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const labels = useMemo(() => summary?.labels ?? [], [summary]);

  const move = async (target: string | null) => {
    if (busy || !works.length) return;
    setBusy(true);
    setError('');
    try {
      await api.moveDownloadLabels(
        works.map((w) => ({ source: w.source, workId: w.workId })),
        target,
      );
      invalidate();
      showToast(t('下载分类已更新'), 'success');
      onDone();
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ext-import-panel">
      <p className="muted" style={{ margin: 0 }}>
        {works.length === 1
          ? works[0]!.title || works[0]!.workId
          : t('将所选 {count} 部作品移动至以下下载分类：', { count: works.length })}
      </p>

      <div className="ext-pill-row">
        <button
          type="button"
          className={`chip ${!currentLabel ? 'active' : ''}`}
          disabled={busy}
          onClick={() => void move(null)}
        >
          {t('未分类')}
        </button>
        {labels.map((lbl) => (
          <button
            key={lbl.name}
            type="button"
            className={`chip ${currentLabel === lbl.name ? 'active' : ''}`}
            disabled={busy}
            onClick={() => void move(lbl.name)}
          >
            {lbl.name} ({lbl.count})
          </button>
        ))}
      </div>

      <form
        className="ext-import-row"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = newLabel.trim();
          if (trimmed) void move(trimmed);
        }}
      >
        <input
          type="text"
          className="ext-text-input"
          value={newLabel}
          maxLength={64}
          disabled={busy}
          placeholder={t('或输入新分类名并移动')}
          onChange={(e) => setNewLabel(e.target.value)}
        />
        <button type="submit" className="primary-link" disabled={busy || !newLabel.trim()}>
          {t('新建并移动')}
        </button>
      </form>

      {error ? (
        <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
          {error}
        </StatusMessage>
      ) : null}
    </div>
  );
}
