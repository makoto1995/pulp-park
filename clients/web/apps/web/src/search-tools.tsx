import { useEffect, useRef, useState } from 'react';
import { languages } from '@hentai-park/domain-model';
import { api, request } from './api.js';
import { languageNames, t } from './i18n.js';
import { usePreferences } from './preferences.js';
// 实例无痕状态可能先于偏好刷新，通过共享状态停止输入联想。
import { useSharedState } from './native.js';

/** 组合框和站内筛选共用授权。退出无痕或开启设置后，等下次输入再联网。 */
export function useSearchInputPrivacy() {
  const prefs = usePreferences();
  const { incognito } = useSharedState();
  const privateMode = incognito !== false || !prefs.ready || prefs.settings.incognito === true;
  const enabled = !privateMode && prefs.settings.onlineSearchSuggestions === true;
  const [typed, setTyped] = useState(false);
  useEffect(() => {
    if (!enabled) setTyped(false);
  }, [enabled]);
  return { incognito, allowSuggestions: enabled && typed, recordInput: () => setTyped(enabled) };
}

type Candidate = { source: string; type: string; workId?: string; href?: string; url?: string };

export function SearchTools({
  keyword,
  source,
  navigate,
  search,
  requestSuggestions,
  embedded = false,
}: {
  keyword: string;
  source: string;
  navigate: (href: string) => void;
  search: (keyword: string, keywords?: string[]) => void;
  requestSuggestions: boolean;
  embedded?: boolean;
}) {
  const prefs = usePreferences();
  useEffect(() => {
    if (prefs.ready && Array.isArray(prefs.settings.translateTargets)) {
      setLocales(
        (prefs.settings.translateTargets as string[]).map(
          (value) => Object.entries(languages).find(([, item]) => item.translationId === value)?.[0] ?? value,
        ),
      );
    }
  }, [prefs.ready, prefs.settings.translateTargets]);

  const [caps, setCaps] = useState<Record<string, unknown>>({});
  useEffect(() => {
    setCaps({});
    if (!source) return;
    const abort = new AbortController();
    void api
      .source(source, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setCaps((value.manifest?.capabilities ?? {}) as Record<string, unknown>);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [source]);

  const [suggestions, setSuggestions] = useState<Array<{ label: string; keyword: string }>>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [locales, setLocales] = useState(['en', 'ja']);
  const [words, setWords] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    active.current?.abort();
    setBusy(false);
    setWords([]);
    setCandidates([]);
    setError('');
    setSuggestions([]);
    // 组合框已经请求过联想；仅独立站点表单在用户允许时自行请求。
    if (!requestSuggestions || !source || !keyword.trim() || caps.searchSuggestions !== true) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void api
        .suggestions(keyword, source, abort.signal)
        .then((value) => {
          if (!abort.signal.aborted) setSuggestions(value.items);
        })
        .catch(() => {});
    }, 300);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [keyword, source, caps.searchSuggestions, requestSuggestions]);

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    active.current?.abort();
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setError('');
    try {
      await action(abort.signal);
    } catch (reason) {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (active.current === abort) setBusy(false);
    }
  };

  const body = (
    <div className="search-tools-body">
      {suggestions.length ? (
        <div className="tag-row">
          {suggestions.map((item) => (
            <button className="chip" type="button" key={item.keyword} onClick={() => search(item.keyword)}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      <section className="scope-sheet-section">
        <h3>{t('链接与番号直达')}</h3>
        <div className="action-row" style={{ margin: 0 }}>
          <button
            className="chip"
            type="button"
            disabled={busy || !keyword.trim()}
            onClick={() =>
              void run(async (signal) => {
                const result = await request<{ items: Candidate[] }>('/api/v1/search/resolve', {
                  method: 'POST',
                  body: JSON.stringify({ input: keyword, source: source || undefined }),
                  signal,
                });
                setCandidates(result.items);
                if (!result.items.length) setError(t('没有识别到可打开的站点内容。'));
              })
            }
          >
            {t('识别链接或编号')}
          </button>
          {source && caps.random === true ? (
            <button
              className="chip"
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async (signal) => {
                  const result = await request<{ href: string }>(
                    '/api/v1/sources/' + encodeURIComponent(source) + '/random',
                    { method: 'POST', body: '{}', signal },
                  );
                  navigate(result.href);
                })
              }
            >
              {t('随机作品')}
            </button>
          ) : null}
        </div>
        {candidates.length ? (
          <ul className="search-candidate-list">
            {candidates.map((item, index) => (
              <li key={index}>
                {item.href ? (
                  <a
                    className="clickable-list-row"
                    href={item.href}
                    onClick={(event) => {
                      event.preventDefault();
                      navigate(item.href!);
                    }}
                  >
                    <strong>{item.source}</strong>
                    <code className="meta-code-tag">{item.workId ?? item.type}</code>
                  </a>
                ) : item.url ? (
                  <a className="clickable-list-row" href={item.url} target="_blank" rel="noreferrer">
                    <strong>{item.source}</strong>
                    <span className="muted">{t('打开外部链接')}</span>
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="scope-sheet-section">
        <h3>{t('翻译关键词后合并搜索')}</h3>
        <p className="muted search-tools-note">
          {t('点击翻译后，关键词会发送至 Google 翻译。若遇限流或连接故障，关键词会发送至微软翻译。原词和筛选条件会保留。')}
        </p>
        <div className="multi-pill-group">
          {Object.entries(languages).map(([locale, info]) => {
            const checked = locales.includes(locale);
            return (
              <button
                key={locale}
                type="button"
                className={`chip ${checked ? 'active' : ''}`}
                aria-pressed={checked}
                onClick={() => {
                  const next = checked ? locales.filter((item) => item !== locale) : [...locales, locale];
                  setLocales(next);
                  void prefs.save({
                    translateTargets: next.map((value) => languages[value as keyof typeof languages].translationId),
                  });
                }}
              >
                {languageNames[locale] ?? info.name}
              </button>
            );
          })}
        </div>
        <div className="action-row" style={{ margin: '10px 0 0' }}>
          <button
            className="chip"
            type="button"
            disabled={busy || !keyword.trim() || !locales.length}
            onClick={() =>
              void run(async (signal) => {
                const result = await request<{ translations: Record<string, string>; failed: number }>(
                  '/api/v1/search/translate',
                  {
                    method: 'POST',
                    body: JSON.stringify({ text: keyword, locales, confirmed: true }),
                    signal,
                  },
                );
                setWords([...new Set([keyword, ...Object.values(result.translations)])].slice(0, 8));
                if (result.failed) setError(t('部分语言翻译失败，已保留成功结果和原词。'));
              })
            }
          >
            {t('翻译关键词')}
          </button>
          {words.length ? (
            <button className="primary-link" type="button" onClick={() => search(keyword, words)}>
              {t('合并搜索这些关键词')}
            </button>
          ) : null}
        </div>
        {words.length ? (
          <div className="tag-row" style={{ marginTop: 8 }}>
            {words.map((word) => (
              <button className="chip" type="button" key={word} onClick={() => search(word)}>
                {word}
              </button>
            ))}
          </div>
        ) : null}
      </section>

      {busy ? (
        <button
          className="chip"
          type="button"
          onClick={() => {
            active.current?.abort();
            setBusy(false);
          }}
        >
          {t('取消')}
        </button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );

  if (embedded) return body;

  return (
    <details className="search-tools">
      <summary>{t('建议、链接解析与多语言搜索')}</summary>
      {body}
    </details>
  );
}
