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
// 1. TXT / EPUB Novel Import Panel (Two-Stage Progressive Flow)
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
  const hasSelection = files.length > 0;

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
      setFiles([]);
      setPreview(undefined);
      void api.downloadLabels().then(setLabelsSummary).catch(() => undefined);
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
    <div className="dl-import-panel">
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

      {!hasSelection ? (
        <div className="dl-import-hero">
          <div className="dl-import-hero-icon" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z" />
              <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
              <path d="M9 8h6M9 11.5h4" />
            </svg>
          </div>
          <p className="dl-import-hero-title">{t('导入外部小说（TXT / EPUB）')}</p>
          <p className="dl-import-hero-sub">{t('支持 UTF-8 / GBK / UTF-16 编码，TXT 自动识别章节')}</p>
          <button
            type="button"
            className="primary-link dl-import-hero-cta"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            {t('选择 TXT / EPUB 文件')}
          </button>
        </div>
      ) : (
        <>
          <div className="dl-import-source-bar">
            <div className="dl-import-source-copy">
              <strong>
                {files.length === 1
                  ? files[0]!.name
                  : t('已选择 {count} 个文件', { count: files.length })}
              </strong>
              {files.length === 1 ? (
                <span className="muted tabular-num">{formatSize(files[0]!.size)}</span>
              ) : null}
            </div>
            <button
              type="button"
              className="dl-text-btn"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('重新选择')}
            </button>
          </div>

          {primaryFile ? (
            <label className="dl-inline-field">
              <span>{t('书名')}</span>
              <input
                type="text"
                className="ext-text-input"
                value={titleOverride}
                disabled={busy}
                maxLength={200}
                onChange={(e) => setTitleOverride(e.target.value)}
              />
            </label>
          ) : null}

          {previewLoading ? (
            <p role="status" className="dl-import-status muted">{t('正在解析章节结构…')}</p>
          ) : null}

          {preview ? (
            <div className="dl-import-preview">
              <div className="dl-import-list-head">
                <span className="tabular-num">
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
                        <span className="muted tabular-num">{ch.chars}</span>
                      </li>
                    );
                  })}
                </ol>
              ) : null}
            </div>
          ) : null}

          {files.length > 1 || isSingleTxt ? (
            <div className="dl-import-options">
              <label className="dl-toggle-row">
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
                  <div className="dl-inline-compose" style={{ marginTop: 8 }}>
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

          <div className="dl-import-options">
            <label className="dl-inline-field">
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

            <label className="dl-toggle-row">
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
          </div>

          <div className="dl-import-submit-bar">
            <button
              type="button"
              className="primary-link dl-import-submit-btn"
              disabled={!files.length || busy || previewLoading}
              onClick={() => void handleImport()}
            >
              {busy ? t('正在导入…') : t('导入到书架')}
            </button>
          </div>
        </>
      )}

      {error ? (
        <StatusMessage tone="danger" title={t('导入失败')}>
          {error}
        </StatusMessage>
      ) : null}

      {results.length > 0 ? (
        <div className="ext-result-box" role="status">
          <p className="dl-result-summary">
            {t('已成功导入 {count} 本小说。', { count: results.length })}
          </p>
          <ul className="ext-result-list">
            {results.map((item) => {
              const readHref =
                '/read/' + [item.source, item.workId, item.firstChapterId].map(encodeURIComponent).join('/');
              return (
                <li key={item.workId}>
                  <span className="dl-result-item-copy">
                    <strong>{item.title}</strong>
                    <small className="muted tabular-num">{t('共 {count} 章', { count: item.chapterCount })}</small>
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

export function ExternalDirectoryImportPanel({
  onDone,
  ehMissingTagsCount = 0,
}: {
  onDone?: () => void;
  ehMissingTagsCount?: number;
}) {
  const { items: categories } = useContext(CategoryCatalog);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dbInputRef = useRef<HTMLInputElement>(null);
  const android = isAndroidTauri();
  const useAndroidSaf = android && hasAndroidDirectoryPicker();
  const [dirPath, setDirPath] = useState('');
  const [format, setFormat] = useState<'auto' | 'ehviewer' | 'tachiyomi'>('auto');
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ScanDirectoryResult>();
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [safSessionId, setSafSessionId] = useState('');
  const [safRootName, setSafRootName] = useState('');
  const [uploadedDbLabels, setUploadedDbLabels] = useState<Record<string, string>>({});
  const [uploadedDbName, setUploadedDbName] = useState('');
  const [dbLoading, setDbLoading] = useState(false);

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
        void api.downloadLabels().then(setLabelsSummary).catch(() => undefined);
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

  const resetSource = () => {
    setScanResult(undefined);
    setSelectedPaths([]);
    setFolderWorks([]);
    setSafSessionId('');
    setSafRootName('');
    setImportResult(undefined);
    setError('');
  };

  const handleDbFileSelected = async (file: File | undefined) => {
    if (!file || dbLoading || importing) return;
    if (file.size > 64 * 1024 * 1024) {
      setError(t('数据库文件不能超过 64 MiB。'));
      return;
    }
    setDbLoading(true);
    setError('');
    try {
      const resp = await api.parseEhViewerDb(file);
      setUploadedDbLabels(resp.labels ?? {});
      setUploadedDbName(file.name);
      if ((resp.count ?? 0) === 0) {
        setError(t('该数据库文件中未读取到 EhViewer 下载分类记录。'));
      } else {
        showToast(t('已从 EhViewer 数据库读取 {count} 条分类', { count: resp.count }), 'success');
      }
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setDbLoading(false);
    }
  };

  const runAndroidPickFolder = () => {
    if (scanning || importing) return;
    resetSource();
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

  const buildLabelOverrides = (): Record<string, string> | undefined => {
    if (labelMode !== 'auto') return undefined;
    const out: Record<string, string> = {};
    if (scanResult) {
      for (const item of scanResult.items) {
        const lbl = item.gid ? uploadedDbLabels[item.gid] : undefined;
        if (lbl) {
          out[item.path] = lbl;
          if (item.gid) out[item.gid] = lbl;
        }
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const runDirectoryImport = async () => {
    if (!scanResult || !selectedPaths.length || importing) return;
    setImporting(true);
    setError('');
    setImportResult(undefined);
    const labelOverrides = buildLabelOverrides();
    if (safSessionId) {
      const started = importAndroidPickedDirectory({
        sessionId: safSessionId,
        selectedPaths,
        format,
        labelMode,
        downloadLabel: labelMode === 'fixed' ? fixedLabel.trim() || undefined : undefined,
        labelOverrides,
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
        labelOverrides,
        favorite,
        categoryIds: favorite ? selectedCategories : [],
      });
      setImportResult(resp.result);
      void api.downloadLabels().then(setLabelsSummary).catch(() => undefined);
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
        const dbLbl = w.gid ? uploadedDbLabels[w.gid] : undefined;
        const lbl =
          labelMode === 'none'
            ? undefined
            : labelMode === 'fixed'
              ? fixedLabel.trim() || undefined
              : dbLbl || w.suggestedLabel || undefined;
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
      void api.downloadLabels().then(setLabelsSummary).catch(() => undefined);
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

  const hasScanned = Boolean(scanResult || folderWorks.length > 0);
  const canImport = Boolean((scanResult && selectedPaths.length > 0) || folderWorks.length > 0);
  const activeSourceLabel = safRootName || scanResult?.rootPath || t('已选本地文件夹');
  const hasEhWorks = Boolean(
    scanResult?.items.some((i) => i.detectedFormat === 'ehviewer') ||
      folderWorks.some((w) => w.format === 'ehviewer'),
  );
  const resolvedScanLabel = (gid?: string | null, suggested?: string | null) =>
    (gid ? uploadedDbLabels[gid] : undefined) ?? suggested ?? undefined;
  const matchedUploadedCount = scanResult
    ? scanResult.items.filter((i) => Boolean(i.gid && uploadedDbLabels[i.gid])).length
    : folderWorks.filter((w) => Boolean(w.gid && uploadedDbLabels[w.gid])).length;
  const anyAutoLabelDetected = scanResult
    ? scanResult.items.some((i) => Boolean(resolvedScanLabel(i.gid, i.suggestedLabel)))
    : folderWorks.some((w) => Boolean(resolvedScanLabel(w.gid, w.suggestedLabel)));

  return (
    <div className="dl-import-panel">
      <input
        ref={dbInputRef}
        type="file"
        accept={android ? '*/*' : '.db,.sqlite,.sqlite3,application/x-sqlite3'}
        hidden
        disabled={dbLoading || importing}
        onChange={(event) => {
          const f = event.target.files?.[0];
          void handleDbFileSelected(f);
          event.target.value = '';
        }}
      />
      {!android ? (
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
      ) : null}

      {!hasScanned ? (
        <>
          {useAndroidSaf ? (
            <div className="dl-import-hero">
              <div className="dl-import-hero-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 7a2 2 0 0 1 2-2h4.6l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
              </div>
              <p className="dl-import-hero-title">{t('Tachiyomi / EhViewer')}</p>
              <p className="dl-import-hero-sub">
                {t('支持 EhViewer (.ehviewer 与数据库分类) 及 Tachiyomi / Mihon 多章目录与 CBZ')}
              </p>
              <button
                type="button"
                className="primary-link dl-import-hero-cta"
                disabled={scanning || importing}
                onClick={runAndroidPickFolder}
              >
                {scanning ? t('正在扫描…') : t('选择本地文件夹')}
              </button>
              <div className="dl-hero-format-row" role="radiogroup" aria-label={t('目录格式')}>
                <span>{t('目录格式')}</span>
                {(
                  [
                    ['auto', t('自动识别')],
                    ['ehviewer', 'EhViewer'],
                    ['tachiyomi', 'Tachiyomi'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={format === val}
                    className={`dl-hero-format-opt${format === val ? ' active' : ''}`}
                    disabled={scanning || importing}
                    onClick={() => setFormat(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <details className="ext-inline-details dl-hero-fallback">
                <summary>{t('手动输入目录路径')}</summary>
                <div className="dl-inline-compose" style={{ marginTop: 8 }}>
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
            </div>
          ) : !android ? (
            <div className="dl-import-hero">
              <div className="dl-import-hero-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 7a2 2 0 0 1 2-2h4.6l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
              </div>
              <p className="dl-import-hero-title">{t('扫描本地目录')}</p>
              <p className="dl-import-hero-sub">
                {t('支持 EhViewer (.ehviewer 与数据库分类) 及 Tachiyomi / Mihon 多章目录与 CBZ')}
              </p>
              <div className="dl-inline-compose dl-hero-path-row">
                <input
                  type="text"
                  className="ext-text-input"
                  aria-label={t('本地目录路径')}
                  value={dirPath}
                  disabled={scanning || importing}
                  placeholder="D:\Downloads\EhViewer"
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
                  className="primary-link"
                  disabled={!dirPath.trim() || scanning || importing}
                  onClick={() => void runScan()}
                >
                  {scanning ? t('正在扫描…') : t('扫描目录')}
                </button>
              </div>
              <button
                type="button"
                className="dl-text-btn dl-hero-secondary"
                disabled={importing || scanning}
                onClick={() => folderInputRef.current?.click()}
              >
                {t('或直接选择文件夹导入')}
              </button>
              <div className="dl-hero-format-row" role="radiogroup" aria-label={t('目录格式')}>
                <span>{t('目录格式')}</span>
                {(
                  [
                    ['auto', t('自动识别')],
                    ['ehviewer', 'EhViewer'],
                    ['tachiyomi', 'Tachiyomi'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={format === val}
                    className={`dl-hero-format-opt${format === val ? ' active' : ''}`}
                    disabled={scanning || importing}
                    onClick={() => setFormat(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="dl-import-hero">
              <p className="muted" style={{ margin: 0 }}>
                {t('当前 Android 外壳不支持原生文件夹选择器，请更新应用安装包后使用文件夹导入。')}
              </p>
              <div className="dl-inline-compose dl-hero-path-row">
                <input
                  type="text"
                  className="ext-text-input"
                  aria-label={t('本地目录路径')}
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
                  className="primary-link"
                  disabled={!dirPath.trim() || scanning || importing}
                  onClick={() => void runScan()}
                >
                  {scanning ? t('正在扫描…') : t('扫描目录')}
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="dl-import-source-bar">
            <div className="dl-import-source-copy">
              <strong title={activeSourceLabel}>{activeSourceLabel}</strong>
              {scanResult && scanResult.detectedDbLabels > 0 ? (
                <span className="muted tabular-num">
                  {t('已从 EhViewer 数据库读取 {count} 条分类', { count: scanResult.detectedDbLabels })}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="dl-text-btn"
              disabled={scanning || importing}
              onClick={() => (useAndroidSaf ? runAndroidPickFolder() : resetSource())}
            >
              {t('重新选择')}
            </button>
          </div>

          {hasEhWorks ? (
            <div className="dl-db-attach-row">
              <div className="dl-db-attach-copy">
                {uploadedDbName ? (
                  <span className="tabular-num">
                    {t('已从 {name} 匹配 {count} 部作品分类', { name: uploadedDbName, count: matchedUploadedCount })}
                  </span>
                ) : (
                  <span className="muted">
                    {t('平铺目录不含自定义分类，可加载 EhViewer 导出的 .db 备份还原')}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="chip"
                disabled={dbLoading || importing}
                onClick={() => dbInputRef.current?.click()}
              >
                {dbLoading ? t('正在读取…') : uploadedDbName ? t('更换 .db 备份') : t('加载 .db 备份')}
              </button>
            </div>
          ) : null}

          {scanResult ? (
            <div className="dl-import-preview">
              <div className="dl-import-list-head">
                <strong className="tabular-num">
                  {t('共识别 {count} 部作品', { count: scanResult.items.length })}
                </strong>
                {scanResult.items.length > 0 ? (
                  <div className="dl-list-head-actions">
                    <button
                      type="button"
                      className="dl-text-btn"
                      disabled={importing}
                      onClick={() => setSelectedPaths(scanResult.items.map((i) => i.path))}
                    >
                      {t('全选')}
                    </button>
                    <button
                      type="button"
                      className="dl-text-btn"
                      disabled={importing}
                      onClick={() => setSelectedPaths(scanResult.items.filter((i) => !i.alreadyImported).map((i) => i.path))}
                    >
                      {t('仅选未导入')}
                    </button>
                    <button
                      type="button"
                      className="dl-text-btn"
                      disabled={importing}
                      onClick={() => setSelectedPaths([])}
                    >
                      {t('取消选择')}
                    </button>
                  </div>
                ) : null}
              </div>

              {scanResult.items.length > 0 ? (
                <ul className="ext-scan-list">
                  {scanResult.items.map((item) => {
                    const effectivePreviewLabel = resolvedScanLabel(item.gid, item.suggestedLabel);
                    return (
                      <li key={item.path} className={item.alreadyImported ? 'is-imported' : undefined}>
                        <label className="ext-scan-item">
                          <input
                            type="checkbox"
                            checked={selectedPaths.includes(item.path)}
                            disabled={importing}
                            onChange={() => togglePath(item.path)}
                          />
                          <span className="ext-scan-main">
                            <strong>{item.title}</strong>
                            <small className="muted tabular-num">
                              {item.detectedFormat === 'ehviewer' ? 'EhViewer' : 'Tachiyomi'} · {item.chapterCount}{' '}
                              {t('章节')}
                              {item.pageCount > 0 ? ` · ${item.pageCount} ${t('页')}` : ''}
                              {item.bytes > 0 ? ` · ${formatSize(item.bytes)}` : ''}
                              {effectivePreviewLabel ? (
                                <span className="download-label-tag">{effectivePreviewLabel}</span>
                              ) : null}
                              {item.alreadyImported ? ` · ${t('已导入')}` : ''}
                            </small>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted dl-import-empty-note">
                  {t('该目录下未发现符合 EhViewer 或 Tachiyomi 结构的作品。')}
                </p>
              )}
            </div>
          ) : null}

          {folderWorks.length > 0 ? (
            <div className="dl-import-preview">
              <div className="dl-import-list-head">
                <strong className="tabular-num">
                  {t('已从文件夹识别 {count} 部作品', { count: folderWorks.length })}
                </strong>
              </div>
              <ul className="ext-scan-list">
                {folderWorks.map((w) => {
                  const effectivePreviewLabel = resolvedScanLabel(w.gid, w.suggestedLabel);
                  return (
                    <li key={w.key} className="ext-scan-item">
                      <span className="ext-scan-main">
                        <strong>{w.title}</strong>
                        <small className="muted tabular-num">
                          {w.format === 'ehviewer' ? 'EhViewer' : 'Tachiyomi'} · {w.imageCount} {t('页')}
                          {effectivePreviewLabel ? <span className="download-label-tag">{effectivePreviewLabel}</span> : null}
                        </small>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {canImport ? (
            <>
              <div className="dl-import-options">
                <div className="dl-option-block">
                  <span className="dl-option-label">{t('下载分类规则')}</span>
                  <div className="dl-seg-bar" role="radiogroup" aria-label={t('下载分类规则')}>
                    {(
                      [
                        ['auto', t('自动分类')],
                        ['fixed', t('指定分类')],
                        ['none', t('不分类')],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={labelMode === mode}
                        className={`dl-seg-btn${labelMode === mode ? ' active' : ''}`}
                        disabled={importing}
                        onClick={() => setLabelMode(mode)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {labelMode === 'auto' && !anyAutoLabelDetected ? (
                    <span className="dl-option-hint muted">
                      {t('当前未检测到分类信息，未匹配的作品将导入为未分类')}
                    </span>
                  ) : null}
                </div>

                {labelMode === 'fixed' ? (
                  <label className="dl-inline-field">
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

                <label className="dl-toggle-row">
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

              {importProgress ? <p role="status" className="dl-import-status muted tabular-num">{importProgress}</p> : null}

              <div className="dl-import-submit-bar">
                {scanResult && selectedPaths.length > 0 ? (
                  <button
                    type="button"
                    className="primary-link dl-import-submit-btn"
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
                    className="primary-link dl-import-submit-btn"
                    disabled={importing}
                    onClick={() => void runFolderUploadImport()}
                  >
                    {importing
                      ? t('正在导入…')
                      : t('开始导入所选 ({count})', { count: folderWorks.length })}
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
        </>
      )}

      {error ? (
        <StatusMessage tone="danger" title={t('导入失败')}>
          {error}
        </StatusMessage>
      ) : null}

      {importResult ? (
        <div className="ext-result-box" role="status">
          <p className="dl-result-summary tabular-num">
            {t('新增导入 {imported} 项，跳过已存在 {skipped} 项，失败 {failed} 项。', {
              imported: importResult.imported,
              skipped: importResult.skipped,
              failed: importResult.failed,
            })}
          </p>
          {importResult.createdLabels.length > 0 ? (
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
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
      {ehMissingTagsCount > 0 ? (
        <EhViewerEnrichSection missingCount={ehMissingTagsCount} onEnriched={onDone} />
      ) : null}
    </div>
  );
}

export function EhViewerEnrichSection({
  missingCount,
  onEnriched,
}: {
  missingCount: number;
  onEnriched?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [dbBusy, setDbBusy] = useState(false);
  const [applyCategoryAsLabel, setApplyCategoryAsLabel] = useState(false);
  const [summaryText, setSummaryText] = useState('');
  const [detailErrors, setDetailErrors] = useState<string[]>([]);
  const [hardFailed, setHardFailed] = useState(false);
  const [error, setError] = useState('');
  const dbSyncInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);

  useEffect(() => {
    return () => {
      stoppedRef.current = true;
      abortRef.current?.abort();
    };
  }, []);

  const stopEnrich = () => {
    stoppedRef.current = true;
    abortRef.current?.abort();
  };

  const handleDbSyncSelected = async (file: File | undefined) => {
    if (!file || busy || dbBusy) return;
    if (file.size > 64 * 1024 * 1024) {
      setError(t('数据库文件不能超过 64 MiB。'));
      return;
    }
    setDbBusy(true);
    setError('');
    setDetailErrors([]);
    setHardFailed(false);
    try {
      const resp = await api.syncEhViewerDb(file, applyCategoryAsLabel);
      const r = resp.result;
      setSummaryText(
        t('已从数据库匹配 {matched} 部（修正 Token {tokens}，补全标签 {tags}，同步分类 {labels}）', {
          matched: r.matchedWorks,
          tokens: r.tokensUpdated,
          tags: r.tagsUpdated,
          labels: r.labelsUpdated,
        }),
      );
      if (r.tokensUpdated > 0 || r.tagsUpdated > 0 || r.labelsUpdated > 0) {
        invalidate();
        showToast(t('已从 EhViewer 数据库同步配置'), 'success');
        onEnriched?.();
      }
    } catch (reason) {
      setError(msg(reason));
    } finally {
      setDbBusy(false);
    }
  };

  const runEnrich = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setDetailErrors([]);
    setHardFailed(false);
    setSummaryText(t('正在补全…'));
    stoppedRef.current = false;

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const failedIds = new Set<string>();
    const collectedErrors: string[] = [];
    const pushErr = (line: string) => {
      const clean = line.trim();
      if (!clean || collectedErrors.length >= 6 || collectedErrors.includes(clean)) return;
      collectedErrors.push(clean);
    };

    let totalEnriched = 0;
    let totalFailed = 0;
    let totalProcessed = 0;
    let skippedNoToken = 0;
    let plannedTotal = missingCount;
    let batchesDone = 0;
    let stoppedByUser = false;
    let abortedOrRateLimited = false;

    try {
      while (!stoppedRef.current && !ctrl.signal.aborted) {
        if (batchesDone > 0) {
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, 1800);
            const onAbort = () => {
              window.clearTimeout(timer);
              resolve();
            };
            ctrl.signal.addEventListener('abort', onAbort, { once: true });
          });
          if (stoppedRef.current || ctrl.signal.aborted) {
            stoppedByUser = true;
            break;
          }
        }

        const resp = await api.enrichEhViewerMetadata(
          {
            force: false,
            applyCategoryAsLabel,
            limit: 50,
            excludeWorkIds: [...failedIds],
          },
          ctrl.signal,
        );
        const r = resp.result;
        batchesDone += 1;
        totalEnriched += r.enriched;
        totalFailed += r.failed;
        skippedNoToken = r.skippedNoToken;
        const stepProcessed = r.processed ?? (r.enriched + r.failed);
        totalProcessed += stepProcessed;
        const remaining = r.remaining ?? 0;
        if (batchesDone === 1) {
          plannedTotal = Math.max(stepProcessed + remaining, missingCount);
        } else {
          plannedTotal = Math.max(plannedTotal, totalProcessed + remaining);
        }

        for (const wid of r.failedWorkIds ?? []) failedIds.add(wid);
        for (const errLine of r.errors ?? []) pushErr(errLine);

        if (r.enriched > 0 && batchesDone % 2 === 0) {
          invalidate();
        }

        if (r.rateLimited || r.aborted) {
          abortedOrRateLimited = true;
          break;
        }
        if (remaining <= 0 || stepProcessed === 0) {
          break;
        }

        setSummaryText(
          t('正在补全 {done} / {total}（成功 {enriched}，失败 {failed}）…', {
            done: totalProcessed,
            total: plannedTotal,
            enriched: totalEnriched,
            failed: totalFailed,
          }),
        );
      }

      if (collectedErrors.length > 0) {
        setDetailErrors(collectedErrors);
        setHardFailed(abortedOrRateLimited || totalEnriched === 0);
      }

      if (stoppedByUser || stoppedRef.current) {
        setSummaryText(
          t('已停止补全（已保存 {enriched} 部，失败 {failed} 部）', {
            enriched: totalEnriched,
            failed: totalFailed,
          }),
        );
      } else {
        setSummaryText(
          t('已补全 {enriched} 部作品的标签与作者（缺 Token 跳过 {skipped}，失败 {failed}）', {
            enriched: totalEnriched,
            skipped: skippedNoToken,
            failed: totalFailed,
          }),
        );
      }

      if (totalEnriched > 0) {
        invalidate();
        showToast(t('标签与元数据已补全'), 'success');
        onEnriched?.();
      }
    } catch (reason) {
      if (stoppedRef.current || ctrl.signal.aborted) {
        setSummaryText(
          t('已停止补全（已保存 {enriched} 部，失败 {failed} 部）', {
            enriched: totalEnriched,
            failed: totalFailed,
          }),
        );
        if (totalEnriched > 0) {
          invalidate();
          onEnriched?.();
        }
      } else {
        setError(msg(reason));
        if (totalEnriched > 0) {
          invalidate();
          onEnriched?.();
        }
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  return (
    <div className="dl-enrich-section">
      <div className="dl-enrich-head">
        <div className="dl-enrich-copy">
          <strong>{t('补全 EhViewer 标签')}</strong>
          <span className="muted tabular-num">
            {t('当前有 {count} 部本地 EhViewer 作品缺少标签，联网拉取后可在下载页按 Tag 搜索', {
              count: missingCount,
            })}
          </span>
        </div>
        <div className="dl-enrich-actions">
          <input
            ref={dbSyncInputRef}
            type="file"
            accept="*/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              void handleDbSyncSelected(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="chip"
            disabled={busy || dbBusy}
            onClick={() => dbSyncInputRef.current?.click()}
          >
            {dbBusy ? t('正在同步 .db…') : t('从 .db 同步')}
          </button>
          {busy ? (
            <button type="button" className="chip" onClick={stopEnrich}>
              {t('停止补全')}
            </button>
          ) : (
            <button type="button" className="chip" disabled={dbBusy} onClick={() => void runEnrich()}>
              {t('补全标签')}
            </button>
          )}
        </div>
      </div>
      <label className="dl-toggle-row dl-enrich-opt">
        <input
          type="checkbox"
          checked={applyCategoryAsLabel}
          disabled={busy}
          onChange={(e) => setApplyCategoryAsLabel(e.target.checked)}
        />
        <span>{t('同时将未分类作品按原站类别（如 Doujinshi / Manga）归类')}</span>
      </label>
      {summaryText ? (
        <p role="status" className="dl-import-status muted tabular-num">
          {summaryText}
        </p>
      ) : null}
      {!busy && detailErrors.length > 0 ? (
        hardFailed ? (
          <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
            {detailErrors.join('；')}
          </StatusMessage>
        ) : (
          <ul className="ext-result-list">
            {detailErrors.map((errLine, idx) => (
              <li key={idx}>{errLine}</li>
            ))}
          </ul>
        )
      ) : null}
      {error ? (
        <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
          {error}
        </StatusMessage>
      ) : null}
    </div>
  );
}

// ============================================================================
// 3. Download Labels Manager & Quick Mover (Deslop Single-Row Editorial Design)
// ============================================================================

export function DownloadLabelManager({
  summary,
  onChanged,
}: {
  summary?: DownloadLabelsSummary;
  onChanged: () => void;
}) {
  const [newName, setNewName] = useState('');
  const [reordering, setReordering] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const labels = summary?.labels ?? [];

  useEffect(() => {
    if (labels.length <= 1 && reordering) setReordering(false);
  }, [labels.length, reordering]);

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

  const handleToggleDefault = (name: string, isCurrentDefault: boolean) => {
    if (busy) return;
    void runAction(() => api.setDefaultDownloadLabel(isCurrentDefault ? '' : name));
  };

  const handleDelete = (name: string) => {
    setConfirmDeleteName(null);
    void runAction(() => api.deleteDownloadLabel(name));
  };

  return (
    <div className="dl-mgr-panel">
      <form
        className="dl-inline-compose"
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

      {error ? (
        <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
          {error}
        </StatusMessage>
      ) : null}

      {labels.length === 0 ? (
        <p className="dl-mgr-empty muted">
          {t('还没有下载分类，新建后可像 EhViewer 一样按标签整理下载内容。')}
        </p>
      ) : (
        <div className="dl-mgr-section">
          <div className="dl-mgr-head">
            <span className="dl-mgr-head-count tabular-num">
              {t('下载分类')} · {labels.length}
            </span>
            {labels.length > 1 ? (
              <button
                type="button"
                className="dl-text-btn"
                disabled={busy}
                onClick={() => {
                  setEditingName(null);
                  setConfirmDeleteName(null);
                  setReordering((v) => !v);
                }}
              >
                {reordering ? t('完成') : t('调整顺序')}
              </button>
            ) : null}
          </div>

          <ul className="dl-mgr-list">
            {labels.map((item, idx) => {
              const isEditing = editingName === item.name;
              const isDeleting = confirmDeleteName === item.name;
              return (
                <li key={item.name} className="dl-mgr-row">
                  {isEditing ? (
                    <form
                      className="dl-mgr-inline-edit"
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
                      <button type="submit" className="primary-link dl-mgr-mini-btn" disabled={busy || !renameDraft.trim()}>
                        {t('保存')}
                      </button>
                      <button
                        type="button"
                        className="dl-text-btn"
                        disabled={busy}
                        onClick={() => setEditingName(null)}
                      >
                        {t('取消')}
                      </button>
                    </form>
                  ) : isDeleting ? (
                    <div className="dl-mgr-confirm-row">
                      <span className="dl-mgr-confirm-copy">
                        {t('删除')}「<strong>{item.name}</strong>」？
                      </span>
                      <div className="dl-mgr-confirm-actions">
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
                          className="dl-text-btn"
                          disabled={busy}
                          onClick={() => setConfirmDeleteName(null)}
                        >
                          {t('取消')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="dl-mgr-row-info">
                        <span className="dl-mgr-row-name" title={item.name}>{item.name}</span>
                        <span className="dl-mgr-row-count tabular-num">{item.count}</span>
                        {item.isDefault ? <span className="dl-mgr-default-tag">{t('默认')}</span> : null}
                      </div>

                      <div className="dl-mgr-row-actions">
                        {reordering ? (
                          <>
                            <button
                              type="button"
                              className="dl-icon-btn"
                              aria-label={t('上移')}
                              title={t('上移')}
                              disabled={busy || idx === 0}
                              onClick={() => handleMoveOrder(idx, -1)}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m18 15-6-6-6 6" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="dl-icon-btn"
                              aria-label={t('下移')}
                              title={t('下移')}
                              disabled={busy || idx === labels.length - 1}
                              onClick={() => handleMoveOrder(idx, 1)}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m6 9 6 6 6-6" />
                              </svg>
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className={`dl-icon-btn${item.isDefault ? ' is-starred' : ''}`}
                              aria-label={item.isDefault ? t('取消默认') : t('设为默认')}
                              aria-pressed={item.isDefault}
                              title={item.isDefault ? t('取消默认') : t('设为默认')}
                              disabled={busy}
                              onClick={() => handleToggleDefault(item.name, item.isDefault)}
                            >
                              <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill={item.isDefault ? 'currentColor' : 'none'}
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M12 2.8l2.8 5.7 6.3.9-4.6 4.4 1.1 6.3L12 17.1 6.4 20.1l1.1-6.3-4.6-4.4 6.3-.9z" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="dl-icon-btn"
                              aria-label={t('重命名')}
                              title={t('重命名')}
                              disabled={busy}
                              onClick={() => {
                                setConfirmDeleteName(null);
                                setEditingName(item.name);
                                setRenameDraft(item.name);
                              }}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M12 20h9" />
                                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="dl-icon-btn is-danger"
                              aria-label={t('删除')}
                              title={t('删除')}
                              disabled={busy}
                              onClick={() => {
                                setEditingName(null);
                                setConfirmDeleteName(item.name);
                              }}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M4 7h16M9.5 4h5M9 11v6M15 11v6M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12" />
                              </svg>
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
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
    <div className="dl-mgr-panel">
      <p className="dl-move-target muted">
        {works.length === 1
          ? works[0]!.title || works[0]!.workId
          : t('将所选 {count} 部作品移动至以下下载分类：', { count: works.length })}
      </p>

      <div className="dl-pick-list" role="listbox" aria-label={t('下载分类')}>
        <button
          type="button"
          role="option"
          aria-selected={!currentLabel}
          className={`dl-pick-row${!currentLabel ? ' active' : ''}`}
          disabled={busy}
          onClick={() => void move(null)}
        >
          <span className="dl-pick-row-name">{t('未分类')}</span>
          <span className="dl-pick-row-meta tabular-num">
            {summary?.uncategorizedCount ?? 0}
            {!currentLabel ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m5 12.5 4.2 4.2L19 7" />
              </svg>
            ) : null}
          </span>
        </button>

        {labels.map((lbl) => {
          const active = currentLabel === lbl.name;
          return (
            <button
              key={lbl.name}
              type="button"
              role="option"
              aria-selected={active}
              className={`dl-pick-row${active ? ' active' : ''}`}
              disabled={busy}
              onClick={() => void move(lbl.name)}
            >
              <span className="dl-pick-row-name">
                {lbl.name}
                {lbl.isDefault ? <span className="dl-mgr-default-tag">{t('默认')}</span> : null}
              </span>
              <span className="dl-pick-row-meta tabular-num">
                {lbl.count}
                {active ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12.5 4.2 4.2L19 7" />
                  </svg>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      <form
        className="dl-inline-compose"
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
