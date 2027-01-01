import { Suspense, lazy, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { AdaptiveSheet, SegmentedTabs, StatusMessage, applySeedTheme, confirmAction, hexToSeedColor, seedColorToHex, showToast } from '@hentai-park/design-system';
import { api } from './api.js';
import { AppUpdatePanel } from './app-update-controls.js';
import { BlockPreferences } from './block-preferences.js';
import { CollectionPreferences } from './collection-preferences.js';
import { FilePicker } from './file-picker.js';
import { SourceOrderPreferences } from './home-preferences.js';
import { languageNames, t } from './i18n.js';
import { LanguageTools } from './language-tools.js';
import { MaintenanceStatus } from './maintenance-status.js';
import { resolveThemePreference, setThemeMode } from './native.js';
import { PageHeader, StateView, errorMessage, useAsync } from './page-ui.js';
import { exportDiagnosticsReport } from './pages/logs-and-licenses.js';
import { PreferenceFields, comicKeys, novelKeys } from './preference-fields.js';
import { RuntimeSettings } from './runtime-settings.js';
import { StorageControls } from './storage-controls.js';
import { AccountLoginSpotlight } from './subscription-condition.js';

const EmbeddedSourcesPage = lazy(() => import('./pages/source-page.js').then((m) => ({ default: m.SourcesPage })));

import { settingsSectionTitles } from './app/app-context.js';
export { settingsSectionTitles };

const SEED_PRESETS = ['#141413', '#b5563b', '#2f7d4b', '#2f5d8a', '#6b4c7a', '#9a6523'];

function SettingsSectionIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    accounts: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M4 20a8 8 0 0 1 16 0',
    appearance: 'M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.4 0-1.1.9-2 2-2h2.2A3.8 3.8 0 0 0 21 11.5C21 6.8 17 3 12 3Z',
    reading: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z M4 5.5V20 M8 7h8 M8 11h6',
    shortVideo: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z M10 9l5 3-5 3Z',
    shelf: 'M4 4v16 M9 4v16 M14 4v16 M18 4l3 16',
    search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z M14.5 14.5L20 20',
    network: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 12h18 M12 3a13 13 0 0 1 0 18 M12 3a13 13 0 0 0 0 18',
    privacy: 'M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6l7-3Z',
    subscriptions: 'M6 8a6 6 0 1 1 12 0c0 5 2 6.5 2 6.5H4s2-1.5 2-6.5 M10 19a2 2 0 0 0 4 0',
    filter: 'M4 5h16l-6 7.5V19l-4-2v-4.5L4 5Z',
    sites: 'M3 4h18v16H3Z M3 9h18 M8 9v11',
    storage: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3V6Z M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
    backup: 'M12 3v11 m-4-4 4 4 4-4 M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
    about: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 11v5 M12 8h.01',
  };
  return (
    <span className="settings-nav-icon" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d={paths[name] ?? paths.about} />
      </svg>
    </span>
  );
}

export function SettingsPage({ navigate }: { navigate: (url: string, replace?: boolean) => void }) {
  const [protectExport, setProtectExport] = useState(true);
  const [backupPassword, setBackupPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [restorePassword, setRestorePassword] = useState('');
  const [pendingBackup, setPendingBackup] = useState<Record<string, unknown>>();
  const [pendingParkbakFile, setPendingParkbakFile] = useState<File>();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.backupPreview>>>();
  const state = useAsync(() => Promise.all([api.session.get(), api.settings(), api.diagnostics()]), []);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [version, setVersion] = useState(0);
  const [saveMessage, setSaveMessage] = useState('');
  const [backupMessage, setBackupMessage] = useState('');
  const [pinDraft, setPinDraft] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [hasPin, setHasPin] = useState(false);
  const [readingTab, setReadingTab] = useState<'comic' | 'novel' | 'media'>('comic');
  const [blockedAuthorsSheetOpen, setBlockedAuthorsSheetOpen] = useState(false);
  const [backupScopeSheetOpen, setBackupScopeSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [external, setExternal] = useState(false);
  const [include, setInclude] = useState([
    'sourceRegistry',
    'sourceSettings',
    'works',
    'chapters',
    'categories',
    'history',
    'library',
    'subscriptions',
    'subscriptionSeen',
    'subscriptionEvents',
    'eventReadStates',
    'novelNotes',
    'subscriptionEventTargets',
    'settings',
  ]);
  const currentVersion = useRef(version);
  currentVersion.current = version;

  useEffect(() => {
    if (state.data) {
      setHasPin(state.data[0].hasPin === true);
      setSettings(state.data[1].settings);
      setVersion(state.data[1].version);
    }
  }, [state.data]);

  useEffect(() => {
    const check = () => {
      void api
        .settings()
        .then((value) => {
          if (value.version !== currentVersion.current) setExternal(true);
        })
        .catch((error) => setSaveMessage(errorMessage(error)));
    };
    window.addEventListener('hp:server-update', check);
    window.addEventListener('hp:invalidate', check);
    return () => {
      window.removeEventListener('hp:server-update', check);
      window.removeEventListener('hp:invalidate', check);
    };
  }, []);

  const reload = async () => {
    if (!(await confirmAction(t('重新读取服务端设置将丢弃当前未保存修改，继续？')))) return;
    try {
      const value = await api.settings();
      setSettings(value.settings);
      setVersion(value.version);
      currentVersion.current = value.version;
      setExternal(false);
      setSaveMessage(t('已加载最新设置'));
    } catch (error) {
      setSaveMessage(errorMessage(error));
    }
  };

  const save = async () => {
    const invalid = document.querySelector<HTMLInputElement>('.settings-section-content input:invalid');
    if (invalid) {
      let ancestor: HTMLElement | null = invalid.parentElement;
      while (ancestor) {
        if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
        ancestor = ancestor.parentElement;
      }
      invalid.reportValidity();
      invalid.focus();
      return;
    }
    setBusy(true);
    setSaveMessage(t('正在保存…'));
    try {
      const cleanPatch = Object.fromEntries(
        Object.entries(settings).filter(([k]) => k !== 'settings' && k !== 'version' && k !== 'requestKey'),
      );
      const value = await api.updateSettings(cleanPatch, version);
      setSettings(value.settings);
      setVersion(value.version);
      currentVersion.current = value.version;
      setExternal(false);
      setSaveMessage(t('设置已保存'));
      if (settings.ageConfirmed !== true) window.dispatchEvent(new Event('hp:recheck-session'));
    } catch (error) {
      setSaveMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const sensitive = include.some(k => ['accounts', 'cookies'].includes(k));
  const encrypt = sensitive || protectExport;

  const exportBackup = async (format: 'parkbak' | 'json') => {
    if (encrypt && (!backupPassword || backupPassword !== repeatPassword)) {
      setBackupMessage(t('请输入相同的非空备份密码。'));
      return;
    }
    if (!encrypt && !(await confirmAction({
      title: t('导出未加密备份？'),
      description: t('文件可能包含聊天记录和浏览历史，请妥善保管。'),
      confirmLabel: t('确认导出'),
      danger: true,
    }))) return;
    setBusy(true);
    try {
      const blob = await api.backupExportFile(include, format, encrypt ? backupPassword : undefined);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'pulp-park-' + new Date().toISOString().slice(0,10) + '.' + format + (encrypt && format === 'json' ? '.hpenc' : '');
      setBackupPassword('');
      setRepeatPassword('');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupMessage(t('备份已导出'));
    } catch (error) {
      setBackupMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const importBackup = async (file: File) => {
    setPendingBackup(undefined);
    setPendingParkbakFile(undefined);
    setPreview(undefined);
    setBusy(true);
    setBackupMessage('');
    try {
      if (file.size > 128 * 1024 * 1024 - 4096) throw new Error(t('备份超过128MiB限制，请按分区分别导入。'));
      const encrypted = (await file.slice(0,8).text()) === 'HPENC001';
      const isGzipOrParkbak = encrypted || /\.parkbak$|\.gz$/i.test(file.name) || file.type === 'application/gzip';
      if (isGzipOrParkbak) {
        const value = await api.backupPreviewParkbak(file, encrypted ? restorePassword : undefined);
        setPendingParkbakFile(file);
        setPreview(value);
      } else {
        let backup: Record<string, unknown>;
        try {
          backup = JSON.parse(await file.text()) as Record<string, unknown>;
        } catch {
          throw new Error(t('无法读取备份文件，请选择有效的 .parkbak 或 JSON 备份。'));
        }
        const value = await api.backupPreview(backup);
        setPendingBackup(backup);
        setPreview(value);
      }
      setBackupMessage(t('预览完成，尚未写入当前实例。'));
    } catch (error) {
      setBackupMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmImport = async () => {
    if (!pendingBackup && !pendingParkbakFile) return;
    setBusy(true);
    try {
      const value = pendingParkbakFile
        ? await api.backupImportParkbak(pendingParkbakFile, restorePassword)
        : await api.backupImport(pendingBackup!);
      if (value.imported !== true) throw new Error(t('服务端未确认导入完成'));
      setBackupMessage(t('备份已合并，请加载最新设置和相关页面。'));
      setRestorePassword('');
      setPendingBackup(undefined);
      setPendingParkbakFile(undefined);
      setPreview(undefined);
      setExternal(true);
      showToast(t('备份导入成功'), 'success');
    } catch (error) {
      setBackupMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const saveAppLockPin = async () => {
    if (pinDraft.trim().length < 4) {
      setSaveMessage(t('应用锁 PIN 至少需要 4 个字符。'));
      return;
    }
    setBusy(true);
    try {
      const res = await api.session.setAppLockPin(pinDraft.trim(), hasPin ? currentPin : undefined);
      setHasPin(res.configured);
      setCurrentPin('');
      setPinDraft('');
      setSaveMessage('');
      showToast(t('应用锁 PIN 已更新'), 'success');
    } catch (err) {
      setSaveMessage(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const requested = new URLSearchParams(window.location.search).get('section') ?? '';
  const backupOptions = [
    ['works', t('作品')],
    ['chapters', t('章节')],
    ['history', t('历史')],
    ['library', t('收藏')],
    ['subscriptions', t('订阅')],
    ['settings', t('应用设置')],
    ['sourceRegistry', t('站点注册')],
    ['sourceSettings', t('站点设置')],
    ['categories', t('分类')],
    ['subscriptionSeen', t('订阅基线')],
    ['subscriptionEvents', t('订阅更新历史')],
    ['eventReadStates', t('事件已读状态')],
    ['novelNotes', t('小说书签与标注')],
    ['subscriptionEventTargets', t('更新关联目标')],
    ['accounts', t('站点账号（敏感）')],
    ['cookies', t('站点Cookie（敏感）')],
    ['downloads', t('下载元数据')],
  ];
  const backupLabels = Object.fromEntries(backupOptions);
  const backupGroups = [
    { title: '作品', keys: ['works', 'chapters', 'history', 'library', 'categories', 'novelNotes', 'downloads'] },
    { title: '订阅', keys: ['subscriptions', 'subscriptionSeen', 'subscriptionEvents', 'eventReadStates', 'subscriptionEventTargets'] },
    { title: '站点设置', keys: ['settings', 'sourceRegistry', 'sourceSettings'] },
    { title: '隐私与安全', keys: ['accounts', 'cookies'] },
  ];
  const sections = [
    'accounts',
    'sites',
    'appearance',
    'reading',
    'shortVideo',
    'shelf',
    'search',
    'network',
    'privacy',
    'subscriptions',
    'filter',
    'storage',
    'backup',
    'about',
  ] as const;
  type Section = (typeof sections)[number];
  const section = sections.includes(requested as Section) ? (requested as Section) : undefined;
  const active: Section = section ?? 'accounts';
  const titles = settingsSectionTitles;

  const link = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const desktopSplit = typeof window !== 'undefined' && window.matchMedia('(min-width: 840px)').matches;
      navigate(event.currentTarget.getAttribute('href')!, desktopSplit || section !== undefined);
    }
  };

  const immediateSetting = async (key: string, value: unknown) => {
    if (busy || external) return;
    const previousTheme = resolveThemePreference(settings.theme);
    if (key === 'theme') setThemeMode(resolveThemePreference(value));
    if (key === 'seedColor') applySeedTheme(value as number | string | undefined, resolveThemePreference(settings.theme));
    setBusy(true);
    setSaveMessage('');
    try {
      const result = await api.updateSettings({ [key]: value }, currentVersion.current);
      currentVersion.current = result.version;
      setVersion(result.version);
      setSettings((prior) => ({ ...prior, [key]: value }));
      if (key === 'theme') setThemeMode(resolveThemePreference(result.settings.theme));
      setExternal(false);
    } catch (error) {
      if (key === 'theme') setThemeMode(previousTheme);
      setSaveMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  // Show only live, dynamic values in the index; avoid hardcoded site lists or redundant sublabels.
  const summary: Partial<Record<Section, string>> = {
    appearance: t(settings.theme === 'system' ? '跟随系统' : settings.theme === 'light' ? '浅色' : '深色'),
    privacy: [settings.coverBlur ? t('模糊封面') : '', settings.appLockEnabled ? t('应用锁') : ''].filter(Boolean).join(' / '),
    subscriptions: settings.subscriptionsEnabled === false ? t('已关闭') : '',
  };

  const groups: Array<{ title: string; items: Array<{ key: string; title: string; href: string }> }> = [
    {
      title: '账号与站点',
      items: [
        { key: 'accounts', title: titles.accounts, href: '/settings?section=accounts' },
        { key: 'sites', title: titles.sites, href: '/settings?section=sites' },
        { key: 'network', title: titles.network, href: '/settings?section=network' },
      ],
    },
    {
      title: '使用',
      items: ['appearance', 'reading', 'shortVideo', 'shelf', 'search'].map((key) => ({
        key,
        title: titles[key as Section],
        href: '/settings?section=' + key,
      })),
    },
    {
      title: '隐私与订阅',
      items: ['privacy', 'subscriptions', 'filter'].map((key) => ({
        key,
        title: titles[key as Section],
        href: '/settings?section=' + key,
      })),
    },
    {
      title: '数据',
      items: ['storage', 'backup', 'about'].map((key) => ({
        key,
        title: titles[key as Section],
        href: '/settings?section=' + key,
      })),
    },
  ];

  const field = (key: string, label: string, checked: boolean) => (
    <label className="settings-toggle">
      <span>{t(label)}</span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={busy || external}
        onChange={(event) => void immediateSetting(key, event.target.checked)}
      />
    </label>
  );

  const saveButton = (
    <button className="primary-link" disabled={busy || external} onClick={() => void save()}>
      {t('保存设置')}
    </button>
  );

  let content: ReactNode;
  switch (active) {
    case 'accounts':
      content = (
        <section className="settings-panel">
          <AccountLoginSpotlight navigate={navigate} hideTitle />
        </section>
      );
      break;

    case 'sites':
      content = (
        <section className="settings-panel settings-panel-sites">
          <Suspense fallback={<p role="status">{t('正在加载')}</p>}>
            <EmbeddedSourcesPage navigate={navigate} embedded />
          </Suspense>
        </section>
      );
      break;

    case 'appearance':
      content = (
        <section className="settings-panel">
          <fieldset className="theme-options">
            <legend>{t('默认启动页')}</legend>
            <div className="action-row">
              {(
                [
                  ['discover', '发现（推荐缩略图）'],
                  ['subscriptions', '订阅（关注更新）'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="chip"
                  aria-pressed={(settings.defaultHomeTab ?? 'discover') === value}
                  disabled={busy || external}
                  onClick={() => void immediateSetting('defaultHomeTab', value)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="theme-options">
            <legend>{t('主题')}</legend>
            <div className="action-row">
              {(
                [
                  ['light', '浅色'],
                  ['dark', '深色'],
                  ['system', '跟随系统'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  className="chip"
                  aria-pressed={(settings.theme ?? 'dark') === value}
                  disabled={busy || external}
                  onClick={() => void immediateSetting('theme', value)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          </fieldset>

          <label>
            {t('主题强调色')}
            <div className="seed-swatch-row">
              {SEED_PRESETS.map((hex) => {
                const rawHex = seedColorToHex(settings.seedColor as number | string | undefined);
                const currentHex = !rawHex || rawHex === '#165dff' || rawHex === '#c96442' ? '#141413' : rawHex;
                const selected = currentHex === hex.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    className={`seed-swatch ${selected ? 'active' : ''}`}
                    aria-label={hex === '#141413' ? t('默认墨色') : hex}
                    aria-pressed={selected}
                    disabled={busy || external}
                    onClick={() => void immediateSetting('seedColor', hexToSeedColor(hex))}
                    style={{ background: hex }}
                  />
                );
              })}
              <input
                type="color"
                className="seed-swatch-picker"
                aria-label={t('自定义强调色')}
                value={(() => {
                  const rawHex = seedColorToHex(settings.seedColor as number | string | undefined);
                  return !rawHex || rawHex === '#165dff' || rawHex === '#c96442' ? '#141413' : rawHex;
                })()}
                disabled={busy || external}
                onChange={(e) => void immediateSetting('seedColor', hexToSeedColor(e.target.value))}
              />
            </div>
          </label>

          <label>
            {t('界面语言')}
            <select
              value={String(settings.language ?? '')}
              disabled={busy || external}
              onChange={(event) => void immediateSetting('language', event.target.value)}
            >
              <option value="">{t('跟随系统')}</option>
              {Object.entries(languageNames).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <PreferenceFields
            keys={['gridColumns', 'albumColumns', 'albumCollapsed']}
            settings={settings}
            disabled={busy || external}
            onChange={(patch) => {
              const [key, value] = Object.entries(patch)[0]!;
              void immediateSetting(key, value);
            }}
          />
          <details className="advanced-options">
            <summary>{t('首页内容与顺序')}</summary>
            <div className="settings-disclosure-body">
              <CollectionPreferences kind="home" hideLegend settings={settings} disabled={busy || external} onChange={(patch) => {
                const [key, value] = Object.entries(patch)[0]!;
                void immediateSetting(key, value);
              }} />
              <SourceOrderPreferences settings={settings} onChange={(patch) => {
                const [key, value] = Object.entries(patch)[0]!;
                void immediateSetting(key, value);
              }} />
            </div>
          </details>
        </section>
      );
      break;

    case 'reading':
      content = (
        <section className="settings-panel reading-settings">
          <SegmentedTabs
            ariaLabel={t('阅读')}
            value={readingTab}
            onChange={(value) => setReadingTab(value as 'comic' | 'novel' | 'media')}
            items={[
              { value: 'comic', label: t('漫画阅读') },
              { value: 'novel', label: t('小说阅读') },
              { value: 'media', label: t('音视频播放') },
            ]}
          />
          {readingTab === 'comic' ? (
            <div className="preference-group-fields">
              <PreferenceFields keys={comicKeys} settings={settings} onChange={(patch) => setSettings({ ...settings, ...patch })} />
              <div className="action-row">
                <button
                  type="button"
                  className="chip"
                  onClick={() => setSettings(current => ({
                    ...current,
                    readerDim: 0,
                    readerWarm: 0,
                    readerGrayscale: false,
                    readerInvert: false,
                  }))}
                >
                  {t('重置滤镜')}
                </button>
              </div>
            </div>
          ) : readingTab === 'novel' ? (
            <div className="preference-group-fields">
              <PreferenceFields keys={novelKeys} settings={settings} onChange={(patch) => setSettings({ ...settings, ...patch })} />
              <label>
                {t('朗读速度')}
                <input
                  type="number"
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={Number(settings.novelSpeechRate ?? 1)}
                  onChange={(event) => setSettings({ ...settings, novelSpeechRate: Number(event.target.value) })}
                />
              </label>
            </div>
          ) : (
            <div className="preference-group-fields">
              <PreferenceFields
                keys={['playbackRate', 'voiceBackgroundPlayback', 'danmakuArea']}
                settings={settings}
                onChange={(patch) => setSettings({ ...settings, ...patch })}
              />
            </div>
          )}
          {saveButton}
        </section>
      );
      break;

    case 'shortVideo':
      content = (
        <section className="settings-panel">
          <PreferenceFields
            keys={['shortVideoPreloadCount', 'shortVideoRetainedCount']}
            settings={settings}
            onChange={(patch) => setSettings({ ...settings, ...patch })}
          />
          {saveButton}
        </section>
      );
      break;

    case 'shelf':
      content = (
        <section className="settings-panel settings-grouped-panel">
          <div className="settings-subblock">
            <RuntimeSettings settings={settings} onChange={setSettings} section="downloads" />
            <PreferenceFields
              keys={['pdfPagesPerFile', 'autoDownloadNew', 'deleteAfterRead']}
              settings={settings}
              onChange={(patch) => setSettings({ ...settings, ...patch })}
            />
          </div>
          <div className="settings-subblock">
            <h2>{t('书架')}</h2>
            <PreferenceFields
              keys={[
                'askCategoryOnFavorite',
                'librarySort',
                'librarySortAsc',
                'libraryDisplay',
                'historyDisplay',
                'downloadDisplay',
                'libraryFilterKind',
                'libraryFilterDownloaded',
                'libraryFilterUnread',
                'badgeUnread',
                'badgeDownloaded',
                'badgeSource',
              ]}
              settings={settings}
              onChange={(patch) => setSettings({ ...settings, ...patch })}
            />
          </div>
          <div className="settings-subblock">
            <h2>{t('更新内容')}</h2>
            <PreferenceFields
              keys={[
                'libraryUpdateHours',
                'updateOnlyMultiChapter',
                'updateSkipUnread',
                'updateSkipNotStarted',
              ]}
              settings={settings}
              onChange={(patch) => setSettings({ ...settings, ...patch })}
            />
          </div>
          {saveButton}
        </section>
      );
      break;

    case 'search':
      content = (
        <>
          <section className="settings-panel">
            {field('onlineSearchSuggestions', '在线搜索联想', settings.onlineSearchSuggestions === true)}
            {field('contentTranslationEnabled', '启用内容和多语言搜索翻译', settings.contentTranslationEnabled === true)}
            <PreferenceFields
              keys={['autoTranslateContent', 'autoTranslateSearch', 'tagDownloadReminders']}
              settings={settings}
              onChange={(patch) =>
                setSettings({ ...settings, ...patch,
                  ...(patch.autoTranslateContent === true || patch.autoTranslateSearch === true ? { contentTranslationEnabled: true } : {}),
                  ...(patch.tagDownloadReminders === true ? { tagDownloadIgnoredSources: [] } : {}) })
              }
            />
            <CollectionPreferences kind="languages" settings={settings} onChange={(patch) => setSettings({ ...settings, ...patch })} />
            <CollectionPreferences kind="sources" settings={settings} onChange={(patch) => setSettings({ ...settings, ...patch })} />
            {saveButton}
          </section>
          <LanguageTools />
        </>
      );
      break;

    case 'network':
      content = (
        <section className="settings-panel">
          <PreferenceFields
            keys={['dataSavingMode', 'imageConcurrency', 'cacheLimitMb', 'autoSourceUpdates']}
            settings={settings}
            onChange={(patch) => setSettings({ ...settings, ...patch })}
          />
          <div className="action-row">
            {saveButton}
          </div>
        </section>
      );
      break;

    case 'privacy':
      content = (
        <section className="settings-panel settings-grouped-panel">
          <div className="settings-subblock">
            {field('coverBlur', '模糊封面', settings.coverBlur === true)}
            {field('appLockEnabled', '启用应用锁', settings.appLockEnabled === true)}
            {settings.appLockEnabled === true ? (
              <PreferenceFields
                keys={['appLockAfter']}
                settings={settings}
                disabled={busy || external}
                onChange={(patch) => {
                  const [key, value] = Object.entries(patch)[0]!;
                  void immediateSetting(key, value);
                }}
              />
            ) : null}
            {field('ageConfirmed', '已确认18+', settings.ageConfirmed === true)}
          </div>

          <div className="settings-subblock">
            <div className="privacy-pin-grid">
              {hasPin ? (
                <label className="settings-stacked-field">
                  {t('输入应用锁 PIN')}
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={currentPin}
                    onChange={(event) => setCurrentPin(event.target.value)}
                  />
                </label>
              ) : null}
              <label className="settings-stacked-field">
                {hasPin ? t('更新应用锁 PIN') : t('设置应用锁 PIN（推荐）')}
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={4}
                  maxLength={64}
                  value={pinDraft}
                  onChange={(e) => setPinDraft(e.target.value)}
                  placeholder={hasPin ? t('已配置独立 PIN；输入新 PIN 可替换') : t('至少 4 位字符')}
                />
              </label>
            </div>
            <div className="action-row">
              <button
                type="button"
                className="primary-link"
                disabled={busy || pinDraft.trim().length < 4 || (hasPin && !currentPin)}
                onClick={() => void saveAppLockPin()}
              >
                {t('保存 PIN')}
              </button>
              {settings.appLockEnabled === true && (hasPin || state.data?.[0].hasInstanceCredential) ? (
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() =>
                    void api.session.lock().then((session) => {
                      if (session.locked) window.dispatchEvent(new Event('hp:app-locked'));
                    }).catch((error) => setSaveMessage(errorMessage(error)))
                  }
                >
                  {t('立即锁定')}
                </button>
              ) : null}
              <button
                type="button"
                className="secondary-link"
                disabled={busy}
                onClick={() => void api.session.logout().catch((error) => setSaveMessage(errorMessage(error)))}
              >
                {t('退出会话')}
              </button>
            </div>
          </div>
        </section>
      );
      break;

    case 'subscriptions':
      content = (
        <section className="settings-panel">
          {field('subscriptionsEnabled', '启用后台订阅检查', settings.subscriptionsEnabled !== false)}
          <RuntimeSettings settings={settings} onChange={setSettings} section="subscriptions" />
          {field('notificationsEnabled', '订阅更新通知', settings.notificationsEnabled === true)}
          <div className="action-row">
            {saveButton}
          </div>
        </section>
      );
      break;

    case 'filter':
      content = (
        <section className="settings-panel">
          {field('hidePreviews', '隐藏仅预览内容', settings.hidePreviews === true)}
          <BlockPreferences settings={settings} onChange={(patch) => setSettings({ ...settings, ...patch })} />
          <div className="settings-action-list">
            <button type="button" className="settings-nav-row" onClick={() => setBlockedAuthorsSheetOpen(true)}>
              <span>{t('屏蔽作者（每行一个）')}</span>
              <span className="settings-nav-row-meta tabular-num">
                <span>{Array.isArray(settings.blockedAuthors) ? (settings.blockedAuthors as unknown[]).length : 0}</span>
                <span aria-hidden="true">›</span>
              </span>
            </button>
          </div>
          <AdaptiveSheet
            open={blockedAuthorsSheetOpen}
            title={t('屏蔽作者（每行一个）')}
            closeLabel={t('关闭')}
            onClose={() => setBlockedAuthorsSheetOpen(false)}
          >
            <div className="block-preset-editor">
              <RuntimeSettings settings={settings} onChange={setSettings} section="filter" />
            </div>
          </AdaptiveSheet>
          {saveButton}
        </section>
      );
      break;

    case 'storage':
      content = (
        <section className="settings-panel">
          <StorageControls />
          <MaintenanceStatus />
          <PreferenceFields
            keys={['cacheLimitMb', 'dataSavingMode']}
            settings={settings}
            onChange={(patch) => setSettings({ ...settings, ...patch })}
          />
          {saveButton}
        </section>
      );
      break;

    case 'backup': {
      const totalBackupKeys = backupGroups.reduce((acc, g) => acc + g.keys.length, 0);
      const selectedBackupKeys = backupGroups.reduce(
        (acc, g) => acc + g.keys.filter((key) => include.includes(key)).length,
        0,
      );
      content = (
        <section className="settings-panel settings-grouped-panel" id="backup" tabIndex={-1}>
          <div className="settings-subblock">
            <MaintenanceStatus />
            <div className="settings-inline-select-fields">
              <PreferenceFields
                keys={['autoBackupHours', 'autoBackupKeep']}
                settings={settings}
                onChange={(patch) => setSettings({ ...settings, ...patch })}
              />
            </div>
            <div className="action-row">
              <button type="button" className="secondary-link" disabled={busy || external} onClick={() => void save()}>
                {t('保存设置')}
              </button>
            </div>
          </div>

          <div className="settings-subblock">
            <div className="settings-action-list">
              <button type="button" className="settings-nav-row" onClick={() => setBackupScopeSheetOpen(true)}>
                <span>{t('备份内容')}</span>
                <span className="settings-nav-row-meta tabular-num">
                  <span>{selectedBackupKeys} / {totalBackupKeys}</span>
                  <span aria-hidden="true">›</span>
                </span>
              </button>
            </div>
            <AdaptiveSheet
              open={backupScopeSheetOpen}
              title={t('备份内容')}
              closeLabel={t('关闭')}
              onClose={() => setBackupScopeSheetOpen(false)}
            >
              <div className="backup-scope-sheet">
                {backupGroups.map((group) => (
                  <fieldset className="backup-scope-group" key={group.title}>
                    <legend>
                      <span>{t(group.title)}</span>
                      <span className="muted tabular-num">
                        {group.keys.filter((key) => include.includes(key)).length} / {group.keys.length}
                      </span>
                    </legend>
                    <div className="backup-scope-checks">
                      {group.keys.map((key) => (
                        <label key={key} className="settings-inline-check">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={include.includes(key)}
                            onChange={(event) =>
                              setInclude((values) =>
                                event.target.checked ? [...new Set([...values, key])] : values.filter((value) => value !== key),
                              )
                            }
                          />
                          <span>{backupLabels[key]}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            </AdaptiveSheet>
            <label className="settings-inline-check"><input type="checkbox" checked={encrypt} disabled={sensitive || busy}
              onChange={event => setProtectExport(event.target.checked)} />{t('加密备份')}</label>
            {encrypt && <div className="backup-field-grid">
              <label className="settings-stacked-field">{t('备份密码')}<input type="password" autoComplete="new-password" disabled={busy}
                value={backupPassword} onChange={event => setBackupPassword(event.target.value)} /></label>
              <label className="settings-stacked-field">{t('再次输入备份密码')}<input type="password" autoComplete="new-password" disabled={busy}
                value={repeatPassword} onChange={event => setRepeatPassword(event.target.value)} /></label>
            </div>}
            <div className="action-row">
              <button type="button" className={preview ? 'chip' : 'primary-link'} disabled={busy} onClick={() => void exportBackup('parkbak')}>
                {t('导出 .parkbak 备份')}
              </button>
              <button type="button" className="secondary-link" disabled={busy} onClick={() => void exportBackup('json')}>
                {t('导出 JSON 备份')}
              </button>
            </div>
          </div>

          <div className="settings-subblock">
            <div className="backup-import-row">
              <label className="settings-stacked-field">{t('导入密码（自动备份和旧备份留空）')}
                <input type="password" autoComplete="off" value={restorePassword} disabled={busy || !!preview}
                  onChange={event => setRestorePassword(event.target.value)} />
              </label>
              <FilePicker
                label={t('导入备份')}
                accept=".hpenc,.parkbak,.json,application/json,application/gzip"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void importBackup(file);
                  event.target.value = '';
                }}
              />
            </div>
            {preview ? (
              <section aria-label={t('备份合并预览')}>
                <h3>{t('合并预览')}</h3>
                <div className="table-scroll" tabIndex={0} role="region" aria-label={t('备份合并预览')}>
                  <table className="backup-preview-table">
                    <thead>
                      <tr>
                        <th>{t('分区')}</th>
                        <th className="is-num">{t('输入')}</th>
                        <th className="is-num">{t('新增')}</th>
                        <th className="is-num">{t('替换')}</th>
                        <th className="is-num">{t('保留')}</th>
                        <th className="is-num">{t('冲突')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(preview.partitions).map(([name, row]) => (
                        <tr key={name}>
                          <th scope="row">{backupLabels[name] ?? name}</th>
                          <td className="is-num">{row.incoming}</td>
                          <td className="is-num">{row.added}</td>
                          <td className="is-num">{row.replaced}</td>
                          <td className="is-num">{row.retained}</td>
                          <td className="is-num">{row.conflicts}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="action-row">
                  <button type="button" className="primary-link" disabled={busy} onClick={() => void confirmImport()}>
                    {t('确认合并备份')}
                  </button>
                  <button
                    type="button"
                    className="chip"
                    disabled={busy}
                    onClick={() => {
                      setRestorePassword('');
                      setPendingBackup(undefined);
                      setPendingParkbakFile(undefined);
                      setPreview(undefined);
                      setBackupMessage(t('已取消导入，当前数据未改变。'));
                    }}
                  >
                    {t('取消导入')}
                  </button>
                </div>
              </section>
            ) : null}
            {backupMessage ? <p role="status">{backupMessage}</p> : null}
          </div>
        </section>
      );
      break;
    }

    case 'about':
      content = (
        <section className="settings-panel">
          <h2>PulpPark</h2>
          <p className="muted" style={{ fontSize: 13, marginTop: -4 }}>
            Inspired by{' '}
            <a href="https://github.com/twobirdsfly/Hentai-Park" target="_blank" rel="noreferrer">
              twobirdsfly/Hentai-Park
            </a>
          </p>
          <AppUpdatePanel
            currentVersion={
              typeof (state.data?.[2] as Record<string, unknown> | undefined)?.version === 'string'
                ? String((state.data?.[2] as Record<string, unknown>).version)
                : undefined
            }
          />
          <div className="action-row" style={{ marginBottom: 16 }}>
            <a className="chip" href="/logs" onClick={link}>
              {t('运行与诊断日志')}
            </a>
            <button
              type="button"
              className="chip"
              onClick={() => void exportDiagnosticsReport({ format: 'txt', redactLevel: 'standard' })}
            >
              {t('导出脱敏报告')}
            </button>
            <a className="chip" href="/licenses" onClick={link}>
              {t('开源许可与声明')}
            </a>
          </div>
          <details>
            <summary>{t('关于与诊断')}</summary>
            <pre className="diagnostics" tabIndex={0} role="region" aria-label={t('详细信息')}>
              {JSON.stringify(state.data?.[2], null, 2)}
            </pre>
          </details>
        </section>
      );
      break;
  }

  return (
    <div className={'settings-layout ' + (section ? 'settings-detail' : 'settings-root')}>
      <StateView loading={state.loading} error={state.error} empty={false}>
        {state.data ? (
          <>
            {external || saveMessage ? (
              <div className="settings-feedback-region">
                {external ? (
                  <StatusMessage tone="warning" title={t('设置已在其他页面更新')}>
                    {t('当前草稿已保留，请重新读取后再保存。')}
                    <button className="chip" disabled={busy} onClick={() => void reload()}>
                      {t('加载最新设置')}
                    </button>
                  </StatusMessage>
                ) : null}
                {saveMessage ? (
                  <p className="settings-feedback" role="status">
                    {saveMessage}
                  </p>
                ) : null}
              </div>
            ) : null}
            <aside className="settings-index" aria-label={t('设置分组')}>
              {section ? <h2>{t('设置')}</h2> : <PageHeader title={t('设置')} />}
              <label className="settings-toggle settings-incognito">
                <span>
                  <strong>{t('无痕模式')}</strong>
                  <small>{t('暂停记录历史、阅读进度与在线联想')}</small>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={settings.incognito === true}
                  disabled={busy || external}
                  onChange={(event) => void immediateSetting('incognito', event.target.checked)}
                />
              </label>
              {groups.map((group) => (
                <section className="settings-index-group" key={group.title}>
                  <h2>{t(group.title)}</h2>
                  <div className="settings-index-card">
                    {group.items.map((item) => (
                      <a
                        className={'settings-index-link ' + (item.key === active ? 'active' : '')}
                        aria-current={section && item.key === active ? 'page' : undefined}
                        key={item.key}
                        href={item.href}
                        onClick={link}
                      >
                        <SettingsSectionIcon name={item.key} />
                        <span className="settings-index-copy">
                          <strong>{t(item.title)}</strong>
                          {summary[item.key as Section] ? <small>{summary[item.key as Section]}</small> : null}
                        </span>
                        <svg className="settings-index-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                          <path d="m9 5 7 7-7 7" />
                        </svg>
                      </a>
                    ))}
                  </div>
                </section>
              ))}
            </aside>
            <div className="settings-section-content">
              <a className="settings-back" href="/settings" onClick={link}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m15 18-6-6 6-6" />
                </svg>
                <span>{t('设置')}</span>
              </a>
              {section ? <PageHeader title={t(titles[active])} /> : <h2>{t(titles[active])}</h2>}
              {content}
            </div>
          </>
        ) : null}
      </StateView>
    </div>
  );
}
