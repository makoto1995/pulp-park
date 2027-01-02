// 启动 Web 应用并订阅实例事件。验证完成由发起页面重读，避免全局刷新取消重试。
import './polyfills.js';

// Anchor native [popover] overflow menus cleanly beneath their triggering button on every viewport / WebView.
if (typeof document !== 'undefined') {
  const positionNativePopover = (menu: HTMLElement) => {
    if (!menu.id) return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(menu.id) : menu.id;
    const trigger = document.querySelector<HTMLElement>(`[popovertarget="${escaped}"]`);
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const margin = 8;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mw = Math.min(Math.max(menu.offsetWidth || 184, 176), vw - margin * 2);
    const mh = menu.offsetHeight || 160;
    let left = rect.right - mw;
    if (left < margin) left = Math.min(rect.left, vw - mw - margin);
    left = Math.max(margin, Math.min(left, vw - mw - margin));
    let top = rect.bottom + gap;
    if (top + mh > vh - margin && rect.top - mh - gap >= margin) {
      top = rect.top - mh - gap;
    }
    top = Math.max(margin, Math.min(top, vh - mh - margin));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.right = 'auto';
    menu.style.bottom = 'auto';
  };
  const onPopoverToggle = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.classList.contains('native-popover-menu')) return;
    const state = (event as Event & { newState?: string }).newState;
    if (state === 'open') {
      positionNativePopover(target);
      requestAnimationFrame(() => positionNativePopover(target));
    }
  };
  document.addEventListener('beforetoggle', onPopoverToggle, true);
  document.addEventListener('toggle', onPopoverToggle, true);
}
import { Component, StrictMode, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmProvider, StatusMessage, ToastHost, applySeedTheme } from '@hentai-park/design-system';
import { chapterIdentityKey, workIdentityKey } from '@hentai-park/domain-model';
import './tokens.css';
import './styles.css';
import './controls.css';
import './desktop.css';
import './refactor-ux.css';
import './arco-tauri.css';
import appIcon from './app-icon.png';
import { TauriWindowControls, isAndroidTauri, isTauriEnvironment, tauriWindowAction } from './tauri-bridge.js';
import { allPages, api, request, subscribeEvents, type Session } from './api.js';
import {
  AppNavigate,
  CategoryCatalog,
  type LibraryCategory,
  KeepAliveView,
  SourceCatalog,
  SourceNames,
  currentRoute,
  navigateClick,
  routes,
  settingsSectionTitles,
  type Route,
} from './app/app-context.js';
import { AppLockGate } from './app-lock.js';
import { AppUpdateBanner } from './app-update-controls.js';
import { buildSearchHref } from './search-scope-prefs.js';
import { clearBrowseSessions, handleBrowseSessionEvent } from './browse-session-cache.js';
import { NavigationIcon, categoryLabels, domainHref, domainOrder } from './browse-ui.js';
import { configureCoverCache } from './cover-image.js';
import { DesktopBack, DesktopScrollTop, MobileTopbarBack } from './desktop-navigation.js';
import { languageNames, pluginText, setLanguage, t, useLanguage } from './i18n.js';
import {
  consumeBackDismissForNavigation,
  downloadKey,
  recordInternalPush,
  resolveThemePreference,
  setThemeMode,
  sharedStateStore,
  usePageLifecycle,
  useScrollRestoration,
  useSharedState,
  useThemeMode,
} from './native.js';
import { PageHeader, errorMessage, useAsync, useServerVersion } from './page-ui.js';
import { DiscoverPage } from './pages/discover-page.js';
import { SubscriptionsPage } from './subscriptions-page.js';
import { CommentLinkDestination } from './content-controls.js';
import { PreferenceSettingsContext as PreferenceContext, PreferencesProvider, usePreferences } from './preferences.js';

/* Route-level React.lazy code splitting for secondary/heavy views */
const OfflinePage = lazy(() => import('./data-controls.js').then((m) => ({ default: m.OfflinePage })));
const DownloadsPage = lazy(() => import('./pages/downloads-page.js').then((m) => ({ default: m.DownloadsPage })));
const LibraryPage = lazy(() => import('./pages/library-page.js').then((m) => ({ default: m.LibraryPage })));
const SettingsPage = lazy(() => import('./settings-page.js').then((m) => ({ default: m.SettingsPage })));
const SearchPage = lazy(() => import('./pages/search-page.js').then((m) => ({ default: m.SearchPage })));
const ReverseSearch = lazy(() => import('./pages/search-page.js').then((m) => ({ default: m.ReverseSearch })));
const SourcePage = lazy(() => import('./pages/source-page.js').then((m) => ({ default: m.SourcePage })));
const SourcesPage = lazy(() => import('./pages/source-page.js').then((m) => ({ default: m.SourcesPage })));
const WorkPage = lazy(() => import('./pages/work-page.js').then((m) => ({ default: m.WorkPage })));
const ReaderPage = lazy(() => import('./pages/reader-page.js').then((m) => ({ default: m.ReaderPage })));
const AlbumPage = lazy(() => import('./pages/album-page.js').then((m) => ({ default: m.AlbumPage })));
const RankingsPage = lazy(() => import('./rankings.js').then((m) => ({ default: m.RankingsPage })));
const ChannelPage = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.ChannelPage })));
const GameDownloadRecovery = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.GameDownloadRecovery })));
const PostPage = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.PostPage })));
const TavernLibraryPage = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.TavernLibraryPage })));
const LogsPage = lazy(() => import('./pages/logs-and-licenses.js').then((m) => ({ default: m.LogsPage })));
const LicensesPage = lazy(() => import('./pages/logs-and-licenses.js').then((m) => ({ default: m.LicensesPage })));

function SessionGate() {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState<boolean>();
  const [initialSettings, setInitialSettings] = useState<Record<string, unknown>>();
  const [check, setCheck] = useState(0);

  useEffect(() => {
    const recheck = () => setCheck((value) => value + 1);
    window.addEventListener('hp:recheck-session', recheck);
    return () => window.removeEventListener('hp:recheck-session', recheck);
  }, []);

  useEffect(() => {
    if (!session?.authenticated) {
      setAgeConfirmed(undefined);
      setInitialSettings(undefined);
      return;
    }
    if (session.locked) return;
    let live = true;
    void api
      .settings()
      .then(async (value) => {
        await setLanguage(String(value.settings.language ?? ''));
        if (live) {
          setInitialSettings(value.settings);
          setAgeConfirmed(value.settings.ageConfirmed === true);
        }
      })
      .catch((reason) => {
        if (live && session.locked !== true) setError(errorMessage(reason));
      });
    return () => {
      live = false;
    };
  }, [session?.authenticated, session?.locked, check]);

  const priorSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session) return;
    if (!session.authenticated || (priorSession.current && priorSession.current !== session.sessionId)) clearBrowseSessions();
    priorSession.current = session.sessionId;
  }, [session?.sessionId, session?.authenticated]);

  const refresh = useCallback(() => {
    setError(undefined);
    void api.session
      .get()
      .then(setSession)
      .catch((reason) => setError(errorMessage(reason)));
  }, []);

  useEffect(() => {
    refresh();
    const expire = () =>
      setSession((value) => (value ? { ...value, authenticated: false } : { sessionId: '', mode: 'server', authenticated: false }));
    window.addEventListener('hp:unauthorized', expire);
    window.addEventListener('hp:retry-read', refresh);
    return () => {
      window.removeEventListener('hp:unauthorized', expire);
      window.removeEventListener('hp:retry-read', refresh);
    };
  }, [refresh]);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const value = await api.session.login(token);
      setToken('');
      setSession(value);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  if (session?.authenticated && session.locked === true) {
    return (
      <AppLockGate initialLocked onUnlock={refresh}>
        <div style={{ minHeight: '100dvh' }} />
      </AppLockGate>
    );
  }
  if (session?.authenticated && ageConfirmed === true && initialSettings &&
      initialSettings.onboardingCompleted !== true && initialSettings.onboarded !== true) {
    return (
      <WebOnboarding
        initial={initialSettings}
        session={session}
        onComplete={() => setInitialSettings((value) => ({ ...value, onboardingCompleted: true }))}
      />
    );
  }
  if (session?.authenticated && ageConfirmed === true) {
    return (
      <PreferencesProvider key={session.sessionId}>
        <AppLockGate initialLocked={session.locked === true}>
          <App mode={session.mode} />
        </AppLockGate>
      </PreferencesProvider>
    );
  }
  if (session?.authenticated) {
    return (
      <main className="session-gate">
        <section className="session-panel">
          <div className="session-brand">
            <img src={appIcon} alt="" />
            <strong>PulpPark</strong>
          </div>
          <h1>{ageConfirmed === false ? t('年龄与隐私确认') : t('正在读取实例设置')}</h1>
          <p>{t('本实例包含仅供成年人浏览的内容。收藏、进度与后台任务由整个单用户实例共享；图片反搜上传仅用于本次查询。')}</p>
          {ageConfirmed === false ? (
            <button
              className="primary-link"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void api
                  .updateSettings({ ageConfirmed: true })
                  .then(() => setAgeConfirmed(true))
                  .catch((reason) => setError(errorMessage(reason)))
                  .finally(() => setBusy(false));
              }}
            >
              {t('我已满18岁并继续')}
            </button>
          ) : null}
          {error ? (
            <StatusMessage tone="danger" title={t('读取或确认失败')}>
              {error}
              <button className="chip" onClick={refresh}>
                {t('重试')}
              </button>
            </StatusMessage>
          ) : null}
        </section>
      </main>
    );
  }
  return (
    <main className="session-gate">
      <section className="session-panel">
        <div className="session-brand">
          <img src={appIcon} alt="" />
          <strong>PulpPark</strong>
        </div>
        <h1>{session ? t('登录实例') : t('正在连接实例')}</h1>
        <p>{t('当前页面地址会保留，认证后继续。')}</p>
        {!session ? <p className="session-help">{t('请确认实例已启动且当前地址可访问。')}</p> : null}
        {session ? (
          <form onSubmit={(e) => void login(e)}>
            <label>
              {t('实例访问凭据')}
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="current-password"
                required={session.mode === 'server'}
              />
            </label>
            <button className="primary-link" disabled={busy} type="submit">
              {busy ? t('正在登录') : t('登录')}
            </button>
          </form>
        ) : null}
        {error ? (
          <StatusMessage tone="danger" title={t('连接或认证失败')}>
            {error}
          </StatusMessage>
        ) : null}
      </section>
    </main>
  );
}

function WebOnboarding({ initial, session, onComplete }: { initial: Record<string, unknown>; session: Session; onComplete: () => void }) {
  const [step, setStep] = useState<'privacy' | 'interests'>('privacy');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; categories: string[] } | null>(null);
  const [blur, setBlur] = useState(initial.coverBlur === true);
  const [lock, setLock] = useState(initial.appLockEnabled === true);
  const [hasPin, setHasPin] = useState(Boolean(session.hasPin));
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const showPin = lock && !hasPin;
  const needsPin = showPin && (!session.hasInstanceCredential || pin.length > 0);
  const [categories, setCategories] = useState<string[]>(() => {
    const saved = initial.homeCategories;
    const selected = Array.isArray(saved) ? domainOrder.filter((key) => saved.includes(key)) : [];
    return selected.length ? selected : [...domainOrder];
  });

  const continuePrivacy = async () => {
    if (needsPin) {
      setBusy(true);
      try {
        await api.session.setAppLockPin(pin.trim());
        setHasPin(true);
        setPin('');
      } catch (reason) {
        setPinError(errorMessage(reason));
        return;
      } finally {
        setBusy(false);
      }
    }
    setPinError('');
    setStep('interests');
  };

  const finish = async (nextCategories: string[]) => {
    setBusy(true);
    setFailure(null);
    try {
      await api.updateSettings({
        coverBlur: blur,
        appLockEnabled: lock,
        homeCategories: nextCategories,
        onboardingCompleted: true,
      });
      onComplete();
    } catch (reason) {
      setFailure({ message: errorMessage(reason), categories: nextCategories });
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="session-gate">
      <section className="session-panel onboarding-panel">
        <div className="onboarding-body" key={step}>
          <div className="session-brand">
            <img src={appIcon} alt="" />
            <strong>PulpPark</strong>
          </div>
          <nav className="onboarding-steps" aria-label={t('设置分组')}>
            <span aria-current={step === 'privacy' ? 'step' : undefined}>{t('隐私与安全')}</span>
            <span aria-current={step === 'interests' ? 'step' : undefined}>{t('首页内容')}</span>
          </nav>
          <h1 ref={heading} tabIndex={-1}>{step === 'privacy' ? t('隐私与安全') : t('首页内容')}</h1>
          {step === 'privacy' ? (
            <>
              <p>{t('先确认封面和应用锁偏好，之后可在“我的”中随时修改。')}</p>
              <label className="settings-toggle">
                <span>{t('模糊封面')}</span>
                <input type="checkbox" role="switch" checked={blur} disabled={busy} onChange={(event) => setBlur(event.target.checked)} />
              </label>
              <label className="settings-toggle">
                <span>{t('启用应用锁')}</span>
                <input type="checkbox" role="switch" checked={lock} disabled={busy} onChange={(event) => {
                  setLock(event.target.checked);
                  setPinError('');
                  setPin('');
                }} />
              </label>
              {showPin && (
                <label>
                  {t('设置应用锁 PIN（推荐）')}
                  <input type="password" autoComplete="new-password" minLength={4} maxLength={64}
                    placeholder={t('至少 4 位字符')} value={pin} disabled={busy}
                    onChange={(event) => setPin(event.target.value)} />
                </label>
              )}
            </>
          ) : (
            <>
              <p>{t('选择后会用于发现页的默认内容分类；也可以跳过。')}</p>
              <div className="onboarding-selection">
                <button type="button" className="chip" disabled={busy} onClick={() => {
                  setFailure(null);
                  setCategories(categories.length === domainOrder.length ? [] : [...domainOrder]);
                }}>
                  {categories.length === domainOrder.length ? t('取消全选') : t('全选')}
                </button>
                <span role="status">{t('已选 {count}', { count: categories.length })}</span>
              </div>
              <div className="multi-pill-group">
                {domainOrder.map((category) => {
                  const checked = categories.includes(category);
                  return (
                    <button
                      key={category}
                      type="button"
                      className={`chip ${checked ? 'active' : ''}`}
                      aria-pressed={checked}
                      disabled={busy}
                      onClick={() => {
                        setFailure(null);
                        setCategories((current) =>
                          current.includes(category) ? current.filter((item) => item !== category) : [...current, category]
                        );
                      }}
                    >
                      {t(categoryLabels[category] ?? category)}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <footer className="onboarding-footer">
          {pinError && <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>{pinError}</StatusMessage>}
          {failure ? (
            <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
              {failure.message}
              <button className="chip" disabled={busy} onClick={() => void finish(failure.categories)}>
                {t('重试')}
              </button>
            </StatusMessage>
          ) : null}
          <div className="action-row">
            {step === 'privacy' ? (
              <button className="primary-link" disabled={busy || (needsPin && pin.trim().length < 4)} onClick={() => void continuePrivacy()}>
                {t('继续')}
              </button>
            ) : (
              <>
                <button className="chip" disabled={busy} onClick={() => { setFailure(null); setStep('privacy'); }}>
                  {t('上一步')}
                </button>
                <button className="chip" disabled={busy} onClick={() => void finish([])}>
                  {t('跳过')}
                </button>
                <button className="primary-link" disabled={busy || categories.length === 0}
                  onClick={() => void finish(categories.length === domainOrder.length ? [] : categories)}>
                  {busy ? t('正在保存') : t('完成')}
                </button>
              </>
            )}
          </div>
        </footer>
      </section>
    </main>
  );
}

function App({ mode: _mode }: { mode: Session['mode'] }) {
  const language = useLanguage();
  const preferences = usePreferences();
  const sourceNameVersion = useServerVersion(['plugin.installed','account.updated','sync.required']);
  const sourceNameState = useAsync(() => allPages(api.sources), [], undefined, { refreshKey: sourceNameVersion });
  const sourceNames = useMemo(
    () => ({
      local: t('本地导入'),
      _local: t('本地导入'),
      ...Object.fromEntries(
        (sourceNameState.data ?? []).map((item) => [
          item.source,
          pluginText(item.manifest ?? {}, String(item.manifest?.name ?? item.source)),
        ]),
      ),
    }),
    [sourceNameState.data, language],
  );
  const [categoryAttempt, setCategoryAttempt] = useState(0);
  const categoryVersion = useServerVersion(['collection.changed', 'backup.restored', 'sync.required']);
  const categories = useAsync(
    (signal) => request<{ items: LibraryCategory[] }>('/api/v1/categories', { signal }),
    [], undefined, { refreshKey: categoryVersion + categoryAttempt },
  );
  const retryCategories = useCallback(() => setCategoryAttempt((value) => value + 1), []);
  const categoryCatalog = useMemo(() => {
    const items = categories.data?.items ?? [];
    return {
      items,
      names: Object.fromEntries(items.map(({ id, name }) => [id, name])),
      loading: categories.loading,
      error: categories.error,
      retry: retryCategories,
    };
  }, [categories.data, categories.loading, categories.error, retryCategories]);

  const [location, setLocation] = useState(currentRoute());
  const shared = useSharedState();
  const subVersion = useServerVersion(['subscription.updated', 'subscription.contentSeen', 'backup.restored']);
  const subSummary = useAsync(() => api.subscriptions({ limit: 1 }), [], undefined, { refreshKey: subVersion });
  const unreadSubscriptions = Number(subSummary.data?.unreadCount ?? 0);
  const pendingDownloads = Object.values(shared.downloads).filter((task) => !['completed', 'cancelled'].includes(task.status)).length;
  const theme = useThemeMode();
  const themePreference = useRef<unknown>(preferences.settings.theme);
  themePreference.current = preferences.settings.theme;
  const [navigationCollapsed, setNavigationCollapsed] = useState(() => {
    try {
      return localStorage.getItem('hp:desktop-navigation-collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const setTheme = (next: 'light' | 'dark') => {
    const previous = theme;
    setThemeMode(next);
    void api
      .updateSettings({ theme: next })
      .then((result) => setThemeMode(resolveThemePreference(result.settings.theme)))
      .catch((error) => {
        setThemeMode(previous);
        window.dispatchEvent(new CustomEvent('hp:sync-error', { detail: errorMessage(error) }));
      });
  };

  const toggleNavigation = () =>
    setNavigationCollapsed((previous) => {
      const next = !previous;
      try {
        localStorage.setItem('hp:desktop-navigation-collapsed', String(next));
      } catch {
        /* ignore */
      }
      return next;
    });

  const [syncError, setSyncError] = useState('');
  const [notice, setNotice] = useState('');
  const browserNotice = useRef('');

  useEffect(() => {
    if (!notice || notice === browserNotice.current || shared.incognito || !shared.notificationsEnabled) return;
    browserNotice.current = notice;
    // Never request permission from a background event.  A user who already
    // granted browser notifications receives only a generic message, so work
    // titles and source names cannot leak to a lock screen.
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try { new Notification('PulpPark', { body: t('订阅有新内容'), tag: 'pulp-park-subscriptions' }); } catch { /* browser denied the optional API */ }
  }, [notice, shared.incognito, shared.notificationsEnabled]);

  useLayoutEffect(() => {
    if (isAndroidTauri()) {
      document.documentElement.dataset.androidShell = 'true';
    }
  }, []);

  useEffect(() => {
    const handler = (event: Event) => setSyncError(String((event as CustomEvent).detail ?? t('同步失败')));
    window.addEventListener('hp:sync-error', handler);
    return () => window.removeEventListener('hp:sync-error', handler);
  }, []);

  // Progressive enhancement fallback for scroll-state topbar auto-hide (Firefox/Safari).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof CSS === 'undefined' || CSS.supports('container-type', 'scroll-state')) return;
    const bar = document.querySelector<HTMLElement>('.topbar');
    if (!bar) return;
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = Math.max(0, Math.min(window.scrollY, document.documentElement.scrollHeight - window.innerHeight));
      if (y === lastY) return;
      bar.classList.toggle('is-hidden', y > lastY && y > bar.offsetHeight);
      lastY = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      bar.classList.remove('is-hidden');
    };
  }, []);

  const currentPath = location.split('?')[0]!.split('#')[0]!;
  const isConsuming = /^\/(?:read|watch|offline)\//.test(currentPath);
  const preferSubscriptionsHome = preferences.settings.defaultHomeTab === 'subscriptions';
  const isKeepAliveRoot =
    currentPath === '/' ||
    currentPath === '/discover' ||
    currentPath === '/browse' ||
    currentPath === '/subscriptions' ||
    currentPath === '/library' ||
    currentPath === '/settings';

  useScrollRestoration(location, shared.incognito, !isConsuming && !isKeepAliveRoot);
  usePageLifecycle(
    useCallback((visible: boolean) => window.dispatchEvent(new CustomEvent('hp:page-visibility', { detail: { visible } })), []),
  );

  useEffect(() => {
    const onPop = () => setLocation(currentRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.themeChanging = 'true';
    root.dataset.theme = theme;
    root.dataset.coverBlur = String(shared.coverBlur);
    applySeedTheme(
      preferences.settings.seedColor as number | string | undefined,
      theme,
      isConsuming ? '#141413' : undefined,
    );
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        delete root.dataset.themeChanging;
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
      delete root.dataset.themeChanging;
    };
  }, [theme, shared.coverBlur, preferences.settings.seedColor, isConsuming]);

  useEffect(() => {
    let live = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let pendingMode: 'none' | 'progress' | 'downloads' | 'full' = 'none';
    const mergeMode = (
      current: 'none' | 'progress' | 'downloads' | 'full',
      next: 'progress' | 'downloads' | 'full',
    ): 'progress' | 'downloads' | 'full' => {
      if (current === 'none' || current === next) return next;
      return 'full';
    };
    const openedAt = Date.now();
    const buildProgressMap = (history: Awaited<ReturnType<typeof api.history>>['items']) => {
      const map: Record<string, { position: number; duration?: number; page?: number; pageCount?: number; updatedAt: number }> = {};
      for (const item of history) {
        const entry = {
          position: item.position ?? 0,
          duration: item.duration ?? undefined,
          page: item.page ?? undefined,
          pageCount: item.pageCount ?? undefined,
          updatedAt: Date.parse(item.updatedAt ?? '') || 0,
        };
        const workKey = workIdentityKey({ source: item.source, id: item.workId });
        if (item.chapterId) {
          map[chapterIdentityKey({ source: item.source, workId: item.workId, chapterId: item.chapterId })] = entry;
        }
        const prevWork = map[workKey];
        if (!prevWork || entry.updatedAt >= prevWork.updatedAt) {
          map[workKey] = entry;
        }
      }
      return map;
    };
    const refresh = async (mode: 'full' | 'progress' | 'downloads' = 'full') => {
      if (running) {
        pendingMode = mergeMode(pendingMode, mode);
        return;
      }
      running = true;
      const id = ++generation;
      try {
        if (mode === 'progress') {
          const history = await allPages(api.history);
          if (!live || id !== generation) return;
          sharedStateStore.setState({ progress: buildProgressMap(history) }, false);
          setSyncError('');
          return;
        }
        if (mode === 'downloads') {
          const downloads = await allPages(api.downloads);
          if (!live || id !== generation) return;
          sharedStateStore.setState(
            {
              downloads: Object.fromEntries(
                downloads.map((item) => {
                  const key = downloadKey(item);
                  return [key, { key, status: item.status, updatedAt: Date.parse(item.updatedAt ?? '') || 0 }];
                }),
              ),
            },
            false,
          );
          setSyncError('');
          return;
        }
        const [library, history, downloads, settings] = await Promise.all([
          allPages(api.library),
          allPages(api.history),
          allPages(api.downloads),
          api.settings(),
        ]);
        if (!live || id !== generation) return;
        void setLanguage(String(settings.settings.language ?? '')).catch((error) => setSyncError(errorMessage(error)));
        configureCoverCache(Number(settings.settings.cacheLimitMb ?? 1024));
        setThemeMode(resolveThemePreference(settings.settings.theme));
        sharedStateStore.setState(
          {
            collections: Object.fromEntries(library.map((item) => [workIdentityKey({ source: item.source, id: item.workId }), item])),
            collectionsReady: true,
            downloads: Object.fromEntries(
              downloads.map((item) => {
                const key = downloadKey(item);
                return [key, { key, status: item.status, updatedAt: Date.parse(item.updatedAt ?? '') || 0 }];
              }),
            ),
            progress: buildProgressMap(history),
            incognito: settings.settings.incognito === true,
            notificationsEnabled: settings.settings.notificationsEnabled === true,
            blockedWords: Array.isArray(settings.settings.blockedWords)
              ? settings.settings.blockedWords.filter((x): x is string => typeof x === 'string')
              : [],
            coverBlur: settings.settings.coverBlur === true,
          },
          false,
        );
        setSyncError('');
      } catch (error) {
        if (live) window.dispatchEvent(new CustomEvent('hp:sync-error', { detail: errorMessage(error) }));
      } finally {
        running = false;
        if (pendingMode !== 'none' && live) {
          const next = pendingMode;
          pendingMode = 'none';
          schedule(
            next === 'full'
              ? undefined
              : { eventType: next === 'progress' ? 'chapter.progressed' : 'download.statusChanged' },
          );
        }
      }
    };

    const colorScheme = matchMedia('(prefers-color-scheme: dark)');
    const themeChanged = () => {
      if (themePreference.current === 'system') setThemeMode(resolveThemePreference('system'));
    };
    colorScheme.addEventListener('change', themeChanged);
    window.addEventListener('languagechange', themeChanged);

    const changedTypes = new Set<string>();
    const schedule = (event?: Event | { eventType: string }) => {
      const evtType = event && 'eventType' in event ? event.eventType : 'sync.required';
      if (evtType === 'download.telemetry') return;
      changedTypes.add(evtType);
      generation++;
      if (timer) clearTimeout(timer);
      const onlyProgress = changedTypes.size === 1 && changedTypes.has('chapter.progressed');
      const onlyDownloads = changedTypes.size === 1 && changedTypes.has('download.statusChanged');
      timer = setTimeout(() => {
        const eventTypes = [...changedTypes];
        const nextMode: 'full' | 'progress' | 'downloads' =
          eventTypes.length === 1 && eventTypes[0] === 'chapter.progressed'
            ? 'progress'
            : eventTypes.length === 1 && eventTypes[0] === 'download.statusChanged'
              ? 'downloads'
              : 'full';
        changedTypes.clear();
        window.dispatchEvent(new CustomEvent('hp:server-update', { detail: { eventTypes } }));
        void refresh(nextMode);
      }, onlyProgress ? 1200 : onlyDownloads ? 220 : 140);
    };

    const invalidateBrowse = () => clearBrowseSessions();
    window.addEventListener('hp:invalidate', invalidateBrowse);

    const committed = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; keys?: unknown; eventTypes?: unknown }>).detail;
      const visualSettings = ['theme', 'seedColor', 'language', 'desktopScale'];
      if (
        detail?.path === '/api/v1/settings' &&
        Array.isArray(detail.keys) &&
        detail.keys.length > 0 &&
        detail.keys.every((key) => typeof key === 'string' && visualSettings.includes(key))
      ) {
        return;
      }
      if (
        Array.isArray(detail?.eventTypes) &&
        detail.eventTypes.length === 1 &&
        detail.eventTypes[0] === 'chapter.progressed'
      ) {
        schedule({ eventType: 'chapter.progressed' });
        return;
      }
      if (
        (typeof detail?.path === 'string' &&
          (detail.path.startsWith('/api/v1/downloads') || detail.path.startsWith('/api/v1/download-labels'))) ||
        (Array.isArray(detail?.eventTypes) &&
          detail.eventTypes.length === 1 &&
          detail.eventTypes[0] === 'download.statusChanged')
      ) {
        schedule({ eventType: 'download.statusChanged' });
        return;
      }
      schedule();
    };

    window.addEventListener('hp:committed', committed);
    window.addEventListener('hp:invalidate', schedule);
    void refresh();
    const stop = subscribeEvents((event) => {
      // 手动验证由原页面重读失败的那一项，保留各页已有的列表、分页和其他站点结果。
      if (event.eventType === 'account.updated' && event.payload?.operation === 'sources.verify-browser') return;
      handleBrowseSessionEvent(event);
      if (
        event.eventType === 'subscription.updated' &&
        event.payload?.contentId &&
        event.payload?.notify !== false &&
        Date.parse(event.createdAt ?? '') >= openedAt &&
        sharedStateStore.getSnapshot().notificationsEnabled
      ) {
        setNotice(t('订阅有新内容'));
      }
      schedule(event);
    });

    return () => {
      live = false;
      colorScheme.removeEventListener('change', themeChanged);
      window.removeEventListener('languagechange', themeChanged);
      window.removeEventListener('hp:invalidate', invalidateBrowse);
      if (timer) clearTimeout(timer);
      stop();
      window.removeEventListener('hp:committed', committed);
      window.removeEventListener('hp:invalidate', schedule);
    };
  }, []);

  const rootDestinations = useRef<Record<string, string>>({});
  if (currentPath === '/discover' || currentPath === '/browse' || currentPath === '/sites' || (currentPath === '/' && !preferSubscriptionsHome)) {
    rootDestinations.current['/discover'] = currentPath === '/browse' ? '/discover' : location;
  }
  if (currentPath === '/subscriptions' || (currentPath === '/' && preferSubscriptionsHome)) {
    rootDestinations.current['/subscriptions'] = location;
  }
  if (currentPath === '/library' || currentPath === '/history' || currentPath === '/downloads') {
    rootDestinations.current['/library'] = location;
  }

  const previousPath = useRef(window.location.pathname);
  useEffect(() => {
    const path = location.split('?')[0]!.split('#')[0]!;
    if (previousPath.current !== path) {
      previousPath.current = path;
      if (!location.includes('#')) document.getElementById('page-content')?.focus({ preventScroll: true });
    }
  }, [location]);

  const navigate = useCallback((to: string, replace = false) => {
    if (to === currentRoute()) return;
    if (!window.dispatchEvent(new CustomEvent('hp:before-navigate', { cancelable: true }))) return;
    if (consumeBackDismissForNavigation(replace)) {
      // 弹层已经占了一次历史记录。进入目标后，后退应直接抵达打开弹层的页面。
      window.history.replaceState({ hpFrom: currentRoute() }, '', to);
    } else if (replace) {
      window.history.replaceState(window.history.state ?? {}, '', to);
    } else {
      recordInternalPush();
      window.history.pushState({ hpFrom: currentRoute() }, '', to);
    }
    setLocation(to);
  }, []);

  const topbarSearchHref = (() => {
    const domainCat = currentPath.startsWith('/domain/')
      ? decodeURIComponent(currentPath.split('/')[2] ?? '')
      : '';
    const isDiscoverView =
      currentPath === '/' || currentPath === '/discover' || currentPath === '/sites' || Boolean(domainCat);
    const dim = typeof preferences.settings.homeDimension === 'string' ? preferences.settings.homeDimension : 'all';
    const media = typeof preferences.settings.homeMedia === 'string' ? preferences.settings.homeMedia : 'all';
    return buildSearchHref({
      category: domainCat || undefined,
      incognito: shared.incognito === true,
      discoverFallback: isDiscoverView
        ? {
            dimension: dim,
            media,
            sources: sourceNameState.data,
          }
        : undefined,
    });
  })();

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        if (event.isComposing || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        const searchInput = document.querySelector<HTMLInputElement>('.search-box input');
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        } else {
          navigate(topbarSearchHref);
        }
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [navigate, topbarSearchHref]);

  const active =
    currentPath === '/'
      ? preferSubscriptionsHome
        ? '/subscriptions'
        : '/discover'
      : currentPath.startsWith('/subscriptions')
        ? '/subscriptions'
        : currentPath === '/library' ||
            currentPath === '/history' ||
            currentPath === '/downloads' ||
            currentPath.startsWith('/offline/')
          ? '/library'
          : currentPath === '/settings' || currentPath === '/sources' || currentPath === '/logs' || currentPath === '/licenses'
            ? '/settings'
            : '/discover';

  const rootNavigation =
    /^\/(?:discover|subscriptions|library|history|downloads|browse|sites|sources|rankings|domain(?:\/[^/?#]+)?|settings)?(?:[?#]|$)/.test(
      location,
    ) && !(window.location.pathname === '/settings' && new URLSearchParams(window.location.search).has('section'));

  const primaryNavRoutes: Route[] = [
    { path: '/discover', label: '发现', href: rootDestinations.current['/discover'] ?? '/discover' },
    { path: '/subscriptions', label: '订阅', href: rootDestinations.current['/subscriptions'] ?? '/subscriptions', badge: unreadSubscriptions || undefined },
    { path: '/library', label: '书架', href: rootDestinations.current['/library'] ?? '/library', badge: pendingDownloads || undefined },
    { path: '/settings', label: '设置', href: '/settings' },
  ];

  return (
    <AppNavigate.Provider value={navigate}>
      <PreferenceContext.Provider value={preferences.settings}>
        <SourceCatalog.Provider value={sourceNameState}>
          <SourceNames.Provider value={sourceNames}>
            <CategoryCatalog.Provider value={categoryCatalog}>
            <div
              data-navigation-collapsed={navigationCollapsed}
              className={'app-shell' + (rootNavigation ? ' has-root-navigation' : '') + (isConsuming ? ' is-consuming' : '')}
            >
              <aside
                id="primary-navigation"
                className="sidebar"
                aria-label={t('主导航')}
              >
                <a className="brand" href={preferSubscriptionsHome ? '/subscriptions' : '/discover'} onClick={(event) => navigateClick(event, navigate, preferSubscriptionsHome ? '/subscriptions' : '/discover')}>
                  <span className="brand-mark">
                    <img src={appIcon} alt="" />
                  </span>
                  <span className="brand-copy">
                    <strong>PulpPark</strong>
                    <small>{t('允许起飞')}</small>
                  </span>
                </a>
                <nav>
                  <section className="navigation-group">
                    {primaryNavRoutes.slice(0, 3).map((route) => (
                      <NavLink key={route.path} route={route} active={active === route.path} navigate={navigate} replace={rootNavigation} />
                    ))}
                  </section>
                  <section className="navigation-group navigation-group-secondary">
                    <NavLink route={primaryNavRoutes[3]!} active={active === '/settings'} navigate={navigate} replace={rootNavigation} />
                  </section>
                </nav>
                <div className="sidebar-footer desktop-preferences">
                  <div className="desktop-theme-options" role="group" aria-label={t('主题')}>
                    {(['light', 'dark'] as const).map((optionTheme) => (
                      <button
                        key={optionTheme}
                        type="button"
                        aria-pressed={theme === optionTheme}
                        onClick={() => setTheme(optionTheme)}
                      >
                        {t(optionTheme === 'light' ? '浅色' : '深色')}
                      </button>
                    ))}
                  </div>
                  <a
                    className="desktop-language"
                    title={t('界面语言')}
                    href="/settings?section=appearance"
                    onClick={(event) => navigateClick(event, navigate, '/settings?section=appearance')}
                  >
                    {languageNames[language]}
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                      <path d="m9 5 7 7-7 7" />
                    </svg>
                  </a>
                </div>
              </aside>

              <div className="main-column">
                <header className="topbar">
                  <button
                    type="button"
                    className="desktop-navigation-toggle"
                    aria-controls="primary-navigation"
                    aria-expanded={!navigationCollapsed}
                    aria-label={t(navigationCollapsed ? '展开' : '收起') + ' ' + t('主导航')}
                    title={t(navigationCollapsed ? '展开' : '收起') + ' ' + t('主导航')}
                    onClick={toggleNavigation}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <path d="M9 4v16" />
                      <path d={navigationCollapsed ? 'm13 9 3 3-3 3' : 'm16 9-3 3 3 3'} />
                    </svg>
                  </button>
                  <MobileTopbarBack location={location} navigate={navigate} />
                  <LocationTrail location={location} navigate={navigate} />
                  <div
                    className="topbar-drag-spacer"
                    data-tauri-drag-region=""
                    aria-hidden="true"
                    onDoubleClick={() => void tauriWindowAction('toggleMaximize')}
                  />
                  <div className="top-actions">
                    {!location.split('?')[0]!.startsWith('/search') ? (
                      <a
                        className="workspace-search"
                        href={topbarSearchHref}
                        onClick={(event) => navigateClick(event, navigate, topbarSearchHref)}
                        aria-label={t('全局搜索')}
                      >
                        <NavigationIcon name="/search" />
                        <span className="workspace-search-text">{t('搜索作品、标签或番号')}</span>
                        <kbd className="workspace-search-kbd" aria-hidden="true">Ctrl K</kbd>
                      </a>
                    ) : null}
                    <GlobalStatus syncError={syncError} navigate={navigate} />
                    <TauriWindowControls />
                  </div>
                </header>

                <main id="main-content" className="content">
                  <a className="skip-link" href="#page-content">
                    {t('跳到页面内容')}
                  </a>
                  <AppUpdateBanner incognito={shared.incognito === true} />
                  {syncError ? (
                    <StatusMessage tone="danger" title={t('状态同步失败')}>
                      {syncError}
                      <button className="chip" onClick={() => window.dispatchEvent(new Event('hp:invalidate'))}>
                        {t('重试同步')}
                      </button>
                    </StatusMessage>
                  ) : null}
                  {notice && shared.notificationsEnabled ? (
                    <StatusMessage title={notice}>
                      <a href="/subscriptions?view=updates" onClick={(event) => navigateClick(event, navigate, '/subscriptions?view=updates')}>
                        {t('查看订阅更新')}
                      </a>
                      <button className="chip" onClick={() => setNotice('')}>
                        {t('关闭通知')}
                      </button>
                    </StatusMessage>
                  ) : null}
                  <div id="page-content" tabIndex={-1}>
                    <DesktopBack location={location} navigate={navigate} />
                    <RouterSwitch
                      location={location}
                      navigate={navigate}
                      incognito={shared.incognito}
                      preferSubscriptionsHome={preferSubscriptionsHome}
                    />
                    <DesktopScrollTop location={location} />
                  </div>
                </main>
              </div>
              {rootNavigation ? (
                <MobileNav
                  routes={primaryNavRoutes}
                  active={active}
                  navigate={navigate}
                />
              ) : null}
            </div>
            </CategoryCatalog.Provider>
          </SourceNames.Provider>
        </SourceCatalog.Provider>
      </PreferenceContext.Provider>
    </AppNavigate.Provider>
  );
}

function LocationTrail({ location, navigate }: { location: string; navigate: (url: string) => void }) {
  const prefs = usePreferences();
  const preferSubscriptionsHome = prefs.settings.defaultHomeTab === 'subscriptions';
  const path = location.split('?')[0]!.split('#')[0]!;
  const parts = path.split('/');
  const nested = ['source', 'work', 'read', 'watch', 'channel', 'post', 'album'].includes(parts[1] ?? '');
  const source = nested ? decodeURIComponent(parts[2] ?? '') : '';
  const state = useAsync(() => (source ? api.source(source) : Promise.resolve(undefined)), [source]);
  const category = parts[1] === 'domain' ? decodeURIComponent(parts[2] ?? '') : String(state.data?.manifest?.category ?? '');
  const settingsSection = path === '/settings' ? new URLSearchParams(location.split('?')[1] ?? '').get('section') : null;
  const settingsTitle =
    settingsSection && Object.hasOwn(settingsSectionTitles, settingsSection)
      ? settingsSectionTitles[settingsSection as keyof typeof settingsSectionTitles]
      : undefined;
  const label =
    settingsTitle ??
    routes.find((route) => route.path === path)?.label ??
    (
      {
        domain: categoryLabels[category] ?? category,
        source: String(state.data?.manifest?.name ?? source),
        work: '作品详情',
        read: '阅读',
        watch: '播放',
        rankings: '榜单',
        channel: '频道',
        post: '帖子',
        album: '相册',
        tavern: '角色卡',
        offline: '离线内容',
        sites: '全部站点',
        history: '历史',
        'reverse-search': '图片反搜',
        logs: '诊断日志',
        licenses: '开源许可',
      } as Record<string, string>
    )[parts[1] ?? ''] ??
    '页面';
  const link = (href: string, text: string) => (
    <a href={href} onClick={(event) => navigateClick(event, navigate, href)}>
      {t(text)}
    </a>
  );
  return (
    <nav className="breadcrumbs" aria-label={t('当前位置')}>
      {['sites', 'domain', 'source', 'work', 'read', 'watch', 'channel', 'post', 'album', 'rankings', 'search', 'reverse-search', 'tavern'].includes(parts[1] ?? '') ? (
        <span className="breadcrumb-parent">
          {link('/discover', '发现')}
          <span aria-hidden="true">/</span>
        </span>
      ) : ['sources', 'logs', 'licenses'].includes(parts[1] ?? '') ? (
        <span className="breadcrumb-parent">
          {link('/settings', '设置')}
          <span aria-hidden="true">/</span>
        </span>
      ) : ['history', 'downloads', 'offline'].includes(parts[1] ?? '') ? (
        <span className="breadcrumb-parent">
          {link('/library', '书架')}
          <span aria-hidden="true">/</span>
        </span>
      ) : null}
      {settingsTitle ? (
        <span className="breadcrumb-parent">
          {link('/settings', '设置')}
          <span aria-hidden="true">/</span>
        </span>
      ) : null}
      {nested && category ? (
        <span className="breadcrumb-parent">
          {link(domainHref(category), categoryLabels[category] ?? category)}
          <span aria-hidden="true">/</span>
        </span>
      ) : null}
      {source && parts[1] !== 'source' ? (
        <span className="breadcrumb-parent">
          {link('/source/' + encodeURIComponent(source), String(state.data?.manifest?.name ?? source))}
          <span aria-hidden="true">/</span>
        </span>
      ) : null}
      <strong aria-current="page">{t(path === '/' ? (preferSubscriptionsHome ? '订阅' : '发现') : label)}</strong>
    </nav>
  );
}

function ConnectionNotice() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) window.dispatchEvent(new Event('hp:retry-read'));
    };
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online ? null : <aside className="instance-status" role="status">
    {t('浏览器离线。已载入的页面可以查看，读取实例文件和保存更改需要重新连接。')}
  </aside>;
}

function GlobalStatus({ syncError, navigate }: { syncError: string; navigate: (to: string) => void }) {
  const shared = useSharedState();
  const subVersion = useServerVersion(['subscription.updated', 'subscription.contentSeen', 'backup.restored']);
  const updates = useAsync(() => api.subscriptions({ limit: 1 }), [], undefined, { refreshKey: subVersion });
  const unread = Number(updates.data?.unreadCount ?? 0);
  const pending = Object.values(shared.downloads).filter((task) => !['completed', 'cancelled'].includes(task.status)).length;
  return (
    <>
      {shared.incognito ? (
        <a
          className="chip top-status-pill top-incognito-pill"
          href="/settings?section=privacy"
          onClick={(event) => navigateClick(event, navigate, '/settings?section=privacy')}
        >
          <span>{t('无痕模式')}</span>
        </a>
      ) : null}
      {unread > 0 ? (
        <a
          className="chip top-status-pill"
          href="/subscriptions?view=updates"
          onClick={(event) => navigateClick(event, navigate, '/subscriptions?view=updates')}
        >
          <span>{t('更新')}</span>
          <strong>{unread}</strong>
        </a>
      ) : null}
      {pending > 0 ? (
        <a className="chip top-status-pill" href="/downloads" onClick={(event) => navigateClick(event, navigate, '/downloads')}>
          <span>{t('下载')}</span>
          <strong>{pending}</strong>
        </a>
      ) : null}
      {navigator.onLine && syncError ? (
        <span className="instance-status" role="status">
          {t('同步异常')}
        </span>
      ) : null}
    </>
  );
}

function scrollActiveViewToTop(routePath: string) {
  if (typeof window === 'undefined') return;
  const behavior: ScrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth';
  try {
    window.scrollTo({ top: 0, behavior });
  } catch {
    window.scrollTo(0, 0);
  }
  const containers = document.querySelectorAll<HTMLElement>(
    '#main-content, .main-column, [data-keep-alive-active="true"]',
  );
  for (const el of containers) {
    if (el.scrollTop > 0) {
      try {
        el.scrollTo({ top: 0, behavior });
      } catch {
        el.scrollTop = 0;
      }
    }
  }
  window.dispatchEvent(new CustomEvent('hp:scroll-top', { detail: { path: routePath } }));
}

function NavLink({
  route,
  active,
  navigate,
  replace = false,
}: {
  route: Route;
  active: boolean;
  navigate: (to: string, replace?: boolean) => void;
  replace?: boolean;
}) {
  const href = route.href ?? route.path;
  const lastActiveTapRef = useRef(0);
  return (
    <a
      href={href}
      className={'nav-link ' + (active ? 'active' : '')}
      title={t(route.label)}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
          return;
        }
        if (active) {
          const now = Date.now();
          if (now - lastActiveTapRef.current <= 380) {
            event.preventDefault();
            lastActiveTapRef.current = 0;
            scrollActiveViewToTop(route.path);
            return;
          }
          lastActiveTapRef.current = now;
          if (currentRoute() === href) {
            event.preventDefault();
            return;
          }
        } else {
          lastActiveTapRef.current = 0;
        }
        navigateClick(event, navigate, href, replace);
      }}
    >
      <span aria-hidden="true" className="nav-icon">
        <NavigationIcon name={route.path} />
      </span>
      <span className="nav-label">{t(route.label)}</span>
      {route.badge ? (
        <span className="nav-badge" aria-label={String(route.badge)}>
          {route.badge > 99 ? '99+' : route.badge}
        </span>
      ) : null}
    </a>
  );
}

function MobileNav({
  active,
  navigate,
  routes: items,
}: {
  active: string;
  navigate: (to: string, replace?: boolean) => void;
  routes: Route[];
}) {
  return (
    <nav className="mobile-nav" aria-label={t('移动端导航')}>
      {items.map((route) => (
        <NavLink
          key={route.path}
          route={route}
          active={active === route.path}
          navigate={navigate}
          replace
        />
      ))}
    </nav>
  );
}

function RouterSwitch({
  location,
  navigate,
  incognito,
  preferSubscriptionsHome = false,
}: {
  location: string;
  navigate: (to: string, replace?: boolean) => void;
  incognito?: boolean;
  preferSubscriptionsHome?: boolean;
}) {
  const [path, search] = location.split('#')[0]!.split('?');
  const params = new URLSearchParams(search?.split('#')[0]);
  const query = params.get('q') ?? '';

  const isDiscoverRoot = path === '/discover' || path === '/browse' || (path === '/' && !preferSubscriptionsHome);
  const isSubscriptionsRoot = path === '/subscriptions' || (path === '/' && preferSubscriptionsHome);
  const isLibraryRoot = path === '/library';
  const isDownloadsRoot = path === '/downloads';
  const isSettingsRoot = path === '/settings';

  const [mountedRoots, setMountedRoots] = useState(() => ({
    discover: isDiscoverRoot,
    subscriptions: isSubscriptionsRoot,
    library: isLibraryRoot,
    downloads: isDownloadsRoot,
    settings: isSettingsRoot,
  }));

  useEffect(() => {
    setMountedRoots((prev) => ({
      discover: prev.discover || isDiscoverRoot,
      subscriptions: prev.subscriptions || isSubscriptionsRoot,
      library: prev.library || isLibraryRoot,
      downloads: prev.downloads || isDownloadsRoot,
      settings: prev.settings || isSettingsRoot,
    }));
  }, [isDiscoverRoot, isSubscriptionsRoot, isLibraryRoot, isDownloadsRoot, isSettingsRoot]);

  const isAnyRoot = isDiscoverRoot || isSubscriptionsRoot || isLibraryRoot || isDownloadsRoot || isSettingsRoot;

  return (
    <>
      {mountedRoots.discover ? (
        <KeepAliveView active={isDiscoverRoot} storageKey="/discover" incognito={incognito}>
          <DiscoverPage navigate={navigate} />
        </KeepAliveView>
      ) : null}
      {mountedRoots.subscriptions ? (
        <KeepAliveView active={isSubscriptionsRoot} storageKey="/subscriptions" incognito={incognito}>
          <SubscriptionsPage navigate={navigate} />
        </KeepAliveView>
      ) : null}
      {mountedRoots.library ? (
        <KeepAliveView active={isLibraryRoot} storageKey="/library" incognito={incognito}>
          <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
            <LibraryPage
              navigate={navigate}
              view={params.get('view') === 'recent' ? 'recent' : 'favorites'}
              category={params.get('category') ?? ''}
            />
          </Suspense>
        </KeepAliveView>
      ) : null}
      {mountedRoots.downloads ? (
        <KeepAliveView active={isDownloadsRoot} storageKey="/downloads" incognito={incognito}>
          <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
            <DownloadsPage active={isDownloadsRoot} search={isDownloadsRoot ? (search ?? '') : undefined} navigate={navigate} />
          </Suspense>
        </KeepAliveView>
      ) : null}
      {mountedRoots.settings ? (
        <KeepAliveView active={isSettingsRoot} storageKey="/settings" incognito={incognito}>
          <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
            <SettingsPage navigate={navigate} />
          </Suspense>
        </KeepAliveView>
      ) : null}

      {!isAnyRoot ? (
        <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
          {path === '/open-comment' ? (
            <CommentLinkDestination />
          ) : path === '/game-download' ? (
            <GameDownloadRecovery />
          ) : path === '/sites' ? (
            <DiscoverPage sitesOnly navigate={navigate} />
          ) : path === '/discover' ? (
            <DiscoverPage navigate={navigate} />
          ) : path === '/history' ? (
            <LibraryPage view={params.get('mode') === 'continue' ? 'continue' : 'history'} category="" navigate={navigate} />
          ) : path.startsWith('/domain/') ? (
            <DiscoverPage key={path} category={decodeURIComponent(path.split('/')[2] ?? '')} navigate={navigate} />
          ) : path === '/rankings' ? (
            <RankingsPage search={search ?? ''} navigate={navigate} />
          ) : path === '/reverse-search' || (path === '/search' && params.get('mode') === 'reverse') ? (
            <ReverseSearch navigate={navigate} />
          ) : path === '/search' ? (
            <SearchPage
              selection={JSON.stringify({
                sources: params.getAll('sources'),
                mediaKind: params.get('mediaKind') ?? undefined,
                category: params.get('category') ?? undefined,
              })}
              initialKeywords={params.get('keywords') ?? ''}
              initialFilters={params.get('filters') ?? ''}
              initialQuery={query}
              initialScope={params.get('scope') ?? 'all'}
              initialSource={params.get('source') ?? ''}
              initialCursor={params.get('cursor') ?? ''}
              initialLimit={Number(params.get('limit') ?? '24')}
              initialView={
                params.get('view') === 'grouped'
                  ? 'grouped'
                  : params.get('view') === 'grid'
                    ? 'grid'
                    : params.get('view') === 'list'
                      ? 'list'
                      : 'grouped'
              }
              navigate={navigate}
            />
          ) : path.startsWith('/album/') ? (
            <AlbumPage key={path + '?' + (search ?? '')} source={decodeURIComponent(path.split('/')[2] ?? '')} search={search ?? ''} navigate={navigate} />
          ) : path === '/sources' ? (
            <SourcesPage navigate={navigate} />
          ) : path.startsWith('/source/') ? (
            <SourcePage
              key={decodeURIComponent(path.split('/')[2] ?? '')}
              source={decodeURIComponent(path.split('/')[2] ?? '')}
              navigate={navigate}
              renderEmbeddedReader={(parts, active) => (
                <ReaderPage key={JSON.stringify(parts)} active={active} embedded mode="watch" parts={parts} navigate={navigate} />
              )}
            />
          ) : path.startsWith('/work/') ? (
            <WorkPage
              key={path}
              parts={path.split('/').slice(2)}
              directory={params.get('directory') ?? undefined}
              requestedChapter={params.get('chapter') ?? undefined}
              navigate={navigate}
              renderArticleReader={(parts) => <ReaderPage key={parts.join(':')} mode="read" parts={parts} navigate={navigate} embedded />}
            />
          ) : path.startsWith('/read/') || path.startsWith('/watch/') ? (
            <ReaderPage
              key={JSON.stringify([path, params.get('page')])}
              requestedPage={Number(params.get('page'))}
              mode={path.startsWith('/watch/') ? 'watch' : 'read'}
              parts={path.split('/').slice(2)}
              navigate={navigate}
            />
          ) : path.startsWith('/channel/') ? (
            <ChannelPage
              source={decodeURIComponent(path.split('/')[2] ?? '')}
              target={params.get('target') ?? undefined}
              kind={params.get('kind') ?? undefined}
              navigate={navigate}
            />
          ) : path.startsWith('/post/') ? (
            <PostPage source={decodeURIComponent(path.split('/')[2] ?? '')} workId={decodeURIComponent(path.split('/')[3] ?? '')} />
          ) : path === '/tavern' ? (
            <TavernLibraryPage navigate={navigate} />
          ) : path.startsWith('/offline/') ? (
            <OfflinePage taskId={decodeURIComponent(path.slice('/offline/'.length))} />
          ) : path === '/logs' ? (
            <LogsPage navigate={navigate} />
          ) : path === '/licenses' ? (
            <LicensesPage navigate={navigate} />
          ) : (
            <>
              <PageHeader title={t('页面不存在')} description={t('请检查链接，或返回发现继续浏览。')} />
              <a href="/discover" onClick={(event) => navigateClick(event, navigate, '/discover')}>
                {t('返回发现')}
              </a>
            </>
          )}
        </Suspense>
      ) : null}
    </>
  );
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidMount() {
    window.addEventListener('popstate', this.reset);
  }

  componentWillUnmount() {
    window.removeEventListener('popstate', this.reset);
  }

  reset = () => {
    if (this.state.error) this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error.message || String(this.state.error);
    return (
      <main className="session-gate">
        <section className="session-panel">
          <div className="session-brand">
            <img src={appIcon} alt="" />
            <strong>PulpPark</strong>
          </div>
          <h1>{t('操作未完成，请重试。')}</h1>
          <p style={{ overflowWrap: 'anywhere' }}>{message}</p>
          <div className="action-row">
            <button type="button" className="primary-link" onClick={this.reset}>
              {t('重试')}
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                window.history.pushState(null, '', '/');
                this.setState({ error: null });
              }}
            >
              {t('返回首页')}
            </button>
            <button type="button" className="chip" onClick={() => window.location.reload()}>
              {t('刷新')}
            </button>
          </div>
        </section>
      </main>
    );
  }
}

if (
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  !isTauriEnvironment() &&
  !((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV)
) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <ConfirmProvider translate={t}>
        <ConnectionNotice />
        <SessionGate />
        <ToastHost />
      </ConfirmProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
