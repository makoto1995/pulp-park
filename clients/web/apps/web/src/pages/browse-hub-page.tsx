import { useContext, useMemo, useState, type FormEvent } from 'react';
import { SourceCatalog, navigateClick } from '../app/app-context.js';
import { FeatureIcon, NavigationIcon, categoryLabels, domainHref, domainOrder } from '../browse-ui.js';
import { t } from '../i18n.js';
import { PageHeader } from '../page-ui.js';
import { AccountLoginSpotlight } from '../subscription-condition.js';

export function BrowseHubPage({ navigate }: { navigate: (to: string) => void }) {
  const sources = useContext(SourceCatalog);
  const [query, setQuery] = useState('');

  const enabledSources = useMemo(
    () => (sources.data ?? []).filter((item) => item.installed !== false && item.enabled),
    [sources.data],
  );

  const hasRankings = useMemo(
    () => enabledSources.some((item) => Array.isArray(item.manifest?.rankings) && item.manifest.rankings.length > 0),
    [enabledSources],
  );
  const hasReverse = useMemo(
    () =>
      enabledSources.some(
        (item) => (item.manifest?.capabilities as Record<string, unknown> | undefined)?.reverseSearch === true,
      ),
    [enabledSources],
  );

  const domainCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of enabledSources) {
      const cat = String(item.manifest?.category ?? 'other');
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return domainOrder
      .map((cat) => ({ key: cat, count: counts.get(cat) ?? 0 }))
      .filter((entry) => entry.count > 0);
  }, [enabledSources]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? '/search?q=' + encodeURIComponent(trimmed) : '/search');
  };

  return (
    <div className="browse-hub">
      <PageHeader title={t('来源')} />

      <form className="browse-hub-search" onSubmit={submitSearch} role="search">
        <span className="browse-hub-search-icon" aria-hidden="true">
          <NavigationIcon name="/search" />
        </span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('搜索作品、标签或番号')}
          aria-label={t('全局搜索')}
        />
        <button type="submit" className="primary-link">
          {t('搜索')}
        </button>
      </form>

      <section className="browse-hub-entries" aria-label={t('来源')}>
        <a
          className="browse-hub-card"
          href="/sites"
          onClick={(event) => navigateClick(event, navigate, '/sites')}
        >
          <span className="browse-hub-card-icon" aria-hidden="true">
            <NavigationIcon name="/sites" />
          </span>
          <span className="browse-hub-card-copy">
            <strong>{t('站点目录')}</strong>
            <small>{enabledSources.length} {t('个站点')}</small>
          </span>
        </a>

        <a
          className="browse-hub-card"
          href="/discover"
          onClick={(event) => navigateClick(event, navigate, '/discover')}
        >
          <span className="browse-hub-card-icon" aria-hidden="true">
            <NavigationIcon name="/discover" />
          </span>
          <span className="browse-hub-card-copy">
            <strong>{t('推荐')}</strong>
            <small>{t('发现')}</small>
          </span>
        </a>

        <a
          className="browse-hub-card"
          href="/search"
          onClick={(event) => navigateClick(event, navigate, '/search')}
        >
          <span className="browse-hub-card-icon" aria-hidden="true">
            <NavigationIcon name="/search" />
          </span>
          <span className="browse-hub-card-copy">
            <strong>{t('搜索')}</strong>
            <small>{t('全局搜索')}</small>
          </span>
        </a>

        <a
          className="browse-hub-card"
          href="/sources"
          onClick={(event) => navigateClick(event, navigate, '/sources')}
        >
          <span className="browse-hub-card-icon" aria-hidden="true">
            <NavigationIcon name="/sources" />
          </span>
          <span className="browse-hub-card-copy">
            <strong>{t('站点管理')}</strong>
            <small>{t('管理')}</small>
          </span>
        </a>

        {hasRankings ? (
          <a
            className="browse-hub-card"
            href="/rankings"
            onClick={(event) => navigateClick(event, navigate, '/rankings')}
          >
            <span className="browse-hub-card-icon" aria-hidden="true">
              <FeatureIcon name="rankings" />
            </span>
            <span className="browse-hub-card-copy">
              <strong>{t('排行榜')}</strong>
              <small>{t('榜单')}</small>
            </span>
          </a>
        ) : null}

        {hasReverse ? (
          <a
            className="browse-hub-card"
            href="/search?mode=reverse#reverse-search"
            onClick={(event) => navigateClick(event, navigate, '/search?mode=reverse#reverse-search')}
          >
            <span className="browse-hub-card-icon" aria-hidden="true">
              <FeatureIcon name="reverse" />
            </span>
            <span className="browse-hub-card-copy">
              <strong>{t('图片反搜')}</strong>
              <small>{t('以图搜图')}</small>
            </span>
          </a>
        ) : null}
      </section>

      <AccountLoginSpotlight navigate={navigate} sources={enabledSources} />

      {domainCounts.length > 0 ? (
        <section className="browse-hub-domains" aria-label={t('内容领域')}>
          <div className="section-header">
            <h2>{t('内容领域')}</h2>
            <a href="/sites" onClick={(event) => navigateClick(event, navigate, '/sites')}>
              {t('全部站点')}
            </a>
          </div>
          <div className="browse-hub-domain-grid">
            {domainCounts.map((entry) => (
              <a
                key={entry.key}
                className="browse-hub-domain-pill"
                href={domainHref(entry.key)}
                onClick={(event) => navigateClick(event, navigate, domainHref(entry.key))}
              >
                <span>{t(categoryLabels[entry.key] ?? entry.key)}</span>
                <small>{entry.count}</small>
              </a>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
