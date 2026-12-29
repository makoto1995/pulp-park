import { useEffect, useMemo, useState } from 'react';
import { AdaptiveSheet, confirmAction } from '@hentai-park/design-system';
import { api, type Source } from './api.js';
import { clearBrowserBrowseCache } from './browse-session-cache.js';
import { clearBrowserCoverCache } from './cover-image.js';
import { t } from './i18n.js';

export function StorageControls() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [stats, setStats] = useState<{ databaseBytes: number; downloadBytes: number; backupBytes: number; backupCount: number }>();
  const [cookieSheetOpen, setCookieSheetOpen] = useState(false);
  const [siteFilter, setSiteFilter] = useState('');
  const [sites, setSites] = useState<Source[]>([]);
  const [chosen, setChosen] = useState('');

  useEffect(() => {
    void api.storage().then(setStats).catch(() => undefined);
  }, []);

  const size = (value: number) => {
    if (value >= 1073741824) return (value / 1073741824).toFixed(1) + ' GiB';
    if (value >= 1048576) return (value / 1048576).toFixed(1) + ' MiB';
    if (value >= 1024) return (value / 1024).toFixed(1) + ' KiB';
    return value + ' B';
  };

  const siteName = (site: Source) => (typeof site.manifest?.name === 'string' ? site.manifest.name : site.source);

  const filteredSites = useMemo(() => {
    const q = siteFilter.trim().toLocaleLowerCase();
    if (!q) return sites;
    return sites.filter((site) => siteName(site).toLocaleLowerCase().includes(q) || site.source.toLocaleLowerCase().includes(q));
  }, [sites, siteFilter]);

  const chooseSite = async () => {
    setNotice('');
    setSiteFilter('');
    if (sites.length) {
      setChosen('');
      setCookieSheetOpen(true);
      return;
    }
    setBusy(true);
    try {
      const installed: Source[] = [];
      let cursor: string | null = null;
      do {
        const page = await api.sources({ limit: 500, cursor: cursor ?? undefined, summary: 'minimal' });
        installed.push(...page.items.filter((site) => site.installed !== false));
        cursor = page.page?.nextCursor ?? null;
      } while (cursor);
      setSites(installed);
      setChosen('');
      setCookieSheetOpen(true);
    } catch {
      setNotice(t('操作未完成，请重试。'));
    } finally {
      setBusy(false);
    }
  };

  const clearCookies = async (targetSource = chosen) => {
    const site = sites.find((entry) => entry.source === targetSource);
    if (!site) return;
    setBusy(true);
    setCookieSheetOpen(false);
    try {
      await api.clearSiteCookies(site.source);
      setNotice(t('已清除 {value0} 的 Cookie', { value0: siteName(site) }));
    } catch {
      setNotice(t('操作未完成，请重试。'));
    } finally {
      setBusy(false);
    }
  };

  const clear = async (action: () => Promise<void>) => {
    setBusy(true);
    setNotice('');
    try {
      await action();
      setNotice(t('缓存已清除'));
    } catch {
      setNotice(t('操作未完成，请重试。'));
    } finally {
      setBusy(false);
    }
  };

  const deleteRead = async () => {
    const ok = await confirmAction({
      title: t('删除已读章节的下载'),
      description: t('只删除标记为已读的漫画章节，本地导入不受影响'),
      confirmLabel: t('删除'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setNotice('');
    try {
      const result = await api.deleteReadDownloads();
      setNotice(`${t('已加入删除队列')} (${result.count})`);
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch {
      setNotice(t('操作未完成，请重试。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="storage-controls-section">
      <h3>{t('浏览器缓存')}</h3>
      {stats ? (
        <dl className="storage-stats">
          <div>
            <dt>{t('书库数据库')}</dt>
            <dd className="tabular-num">{size(stats.databaseBytes)}</dd>
          </div>
          <div>
            <dt>{t('全部下载')}</dt>
            <dd className="tabular-num">{size(stats.downloadBytes)}</dd>
          </div>
          <div>
            <dt>{t('备份文件')}</dt>
            <dd className="tabular-num">
              <span>{size(stats.backupBytes)}</span>
              <small className="muted">({stats.backupCount})</small>
            </dd>
          </div>
        </dl>
      ) : null}

      <div className="action-row">
        <button type="button" className="chip" disabled={busy} onClick={() => void clear(clearBrowserBrowseCache)}>
          {t('清除主页数据缓存')}
        </button>
        <button type="button" className="chip" disabled={busy} onClick={() => void clear(clearBrowserCoverCache)}>
          {t('清除封面缓存')}
        </button>
        <button type="button" className="chip" disabled={busy} onClick={() => void chooseSite()}>
          {t('清除某个站点的 Cookie')}
        </button>
        <button type="button" className="chip danger-action" disabled={busy} onClick={() => void deleteRead()}>
          {t('删除已读章节的下载')}
        </button>
      </div>

      <AdaptiveSheet
        open={cookieSheetOpen}
        title={t('清除哪个站点的 Cookie？')}
        closeLabel={t('取消')}
        onClose={() => {
          if (!busy) setCookieSheetOpen(false);
        }}
      >
        <div className="storage-cookie-sheet">
          <input
            type="search"
            value={siteFilter}
            aria-label={t('筛选站点')}
            placeholder={t('筛选站点')}
            onChange={(event) => setSiteFilter(event.target.value)}
          />
          <ul className="storage-cookie-site-list" role="listbox" aria-label={t('站点')}>
            {filteredSites.map((site) => {
              const selected = chosen === site.source;
              return (
                <li key={site.source}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`storage-cookie-site-row${selected ? ' is-selected' : ''}`}
                    onClick={() => setChosen(site.source)}
                  >
                    <span>{siteName(site)}</span>
                    <span className="meta-code-tag">{site.source}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="action-row">
            <button type="button" className="chip" disabled={busy} onClick={() => setCookieSheetOpen(false)}>
              {t('取消')}
            </button>
            <button type="button" className="primary-link" disabled={busy || !chosen} onClick={() => void clearCookies()}>
              {t('清除')}
            </button>
          </div>
        </div>
      </AdaptiveSheet>

      {notice ? <p role="status">{notice}</p> : null}
    </section>
  );
}
