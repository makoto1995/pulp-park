// 读取作品详情和章节。验证完成后按当前作品及失败阶段恢复读取，避免重复加载已成功的内容。
import { CombinedTagSearch, DetailTag, DetailTagActions } from './detail-tag-actions.js';
import { WorkHeading } from './work-heading.js';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { EmptyState, StatusMessage, showToast } from '@hentai-park/design-system';
import { workIdentityKey, type WorkTag } from '@hentai-park/domain-model';
import { api, type ApiChapter } from '../api.js';
import { SourceCatalog, SourceNames, navigateClick } from '../app/app-context.js';
import { mediaLabels } from '../browse-ui.js';
import { SourceAvatar } from '../home-source.js';
import { CategoryEditor, ChapterDownloads } from '../collection-controls.js';
import { WorkAuthors, WorkDetails, WorkFacts } from '../content-controls.js';
import { CoverImage } from '../cover-image.js';
import { MetadataCodeSearch } from '../ranking-search.js';
import { GameResources, TavernSourcePanel } from '../extended-pages.js';
import { t } from '../i18n.js';
import { TranslateText } from '../language-tools.js';
import { useBackDismissable, useSharedSelector } from '../native.js';
import { StateView, errorMessage, useAsync, useServerVersion } from '../page-ui.js';
import { FavoriteButton } from '../shared/favorite-button.js';
import { MediaDownloadButton } from '../shared/media-download-button.js';
import { QuickSubscribeButton, hasUpdateDimension } from '../subscription-condition.js';
import { TagPackReminder } from '../tag-pack-reminder.js';
import { openExternalUrl } from '../tauri-bridge.js';
import { useOpenedSubscription } from '../subscription-navigation.js';
import {
  // 章节续页受阻时保留已读目录，只恢复该页。
  ReadVerification,
  // 确认目录失败是否具备原地验证能力。
  verificationIdOf,
} from '../source-login-controls.js';

const NAMESPACE_LABELS: Record<string, string> = {
  female: '女性标签',
  male: '男性标签',
  artist: '画师 / 作者',
  group: '社团',
  circle: '社团',
  va: '声优',
  cv: '声优',
  actor: '演员',
  actress: '演员',
  series: '系列',
  parody: '原作',
  character: '角色',
  language: '语言',
  cosplayer: '出演',
  category: '分类',
  genre: '题材',
  maker: '制作商',
  studio: '制作商',
  publisher: '发行商',
  mixed: '混合',
  tag: '标签',
  other: '其他标签',
};

function WorkIdentityActions({ title, id, code, address }: {
  title: string; id: string; code: unknown; address?: string;
}) {
  const [error, setError] = useState(false);
  let url: string | undefined;
  try {
    const original = new URL(address ?? '');
    if (original.protocol === 'https:' && !original.username && !original.password) url = original.href;
  } catch { /* An absent or invalid original is not a shareable link. */ }
  const copy = async (value: string) => {
    setError(false);
    try { await navigator.clipboard.writeText(value); showToast(t('已复制'), 'success'); }
    catch { setError(true); }
  };
  const share = async () => {
    if (!url) return;
    setError(false);
    try { await navigator.share({ title, text: title, url }); }
    catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) setError(true); }
  };
  const nativeShare = !!url && typeof navigator.share === 'function' &&
    (!navigator.canShare || navigator.canShare({ title, text: title, url }));
  return <div className="action-row">
    <button type="button" className="chip" onClick={() => void copy(title)}>{t('复制标题')}</button>
    <button type="button" className="chip" onClick={() => void copy(id)}>{t('复制作品编号')}</button>
    {typeof code === 'string' && code.trim() && code !== id &&
      <button type="button" className="chip" onClick={() => void copy(code)}>{t('复制资料编号')}</button>}
    {url && (
      <a
        className="secondary-link"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          event.preventDefault();
          void openExternalUrl(url!);
        }}
      >
        {t('打开原站')}
      </a>
    )}
    {url && (nativeShare
      ? <button type="button" className="chip" onClick={() => void share()}>{t('分享链接')}</button>
      : <button type="button" className="chip" onClick={() => void copy(title + '\n' + url)}>{t('复制标题与链接')}</button>)}
    {error && <p role="alert">{t('操作失败，请重试')}</p>}
  </div>;
}

export function WorkPage({
  parts,
  directory,
  requestedChapter,
  navigate,
  renderArticleReader,
}: {
  parts: string[];
  directory?: string;
  requestedChapter?: string;
  navigate: (to: string, replace?: boolean) => void;
  renderArticleReader: (parts: string[]) => ReactNode;
}) {
  const sourceNames = useContext(SourceNames);
  const sourceCatalog = useContext(SourceCatalog);
  const source = decodeURIComponent(parts[0] ?? '');
  const id = decodeURIComponent(parts[1] ?? '');
  const sourceRecord = sourceCatalog.data?.find((item) => item.source === source);
  const identity = workIdentityKey({ source, id });
  const isFavorited = useSharedSelector((s) => s.collections[identity]?.favorite === true);
  const [readRetry, retryRead] = useState<{ error: unknown }>();
  const interrupted = useRef<{
    error: unknown;
    work: Awaited<ReturnType<typeof api.work>>;
    chapters?: Awaited<ReturnType<typeof api.chapters>>;
    cursors: Set<string>;
  } | undefined>(undefined);
  const state = useAsync(
    async (signal) => {
      // 首次定位章节可能读过多页。仅当前错误触发的重试可接续，换作品或重新进入都从详情开始。
      const saved = readRetry && interrupted.current?.error === readRetry.error ? interrupted.current : undefined;
      interrupted.current = undefined;
      const work = saved?.work ?? await api.work(source, id, signal);
      let chapters = saved?.chapters;
      const cursors = saved?.cursors ?? new Set<string>();
      try {
        if (!chapters && !work.capabilities.metadataOnly && !['game', 'tavern'].includes(work.mediaKind)) {
          chapters = await api.chapters(source, id, { directoryId: directory }, signal);
        }
        while (requestedChapter && chapters && !chapters.items.some(row => row.chapterId === requestedChapter)) {
          const next = chapters.page?.nextCursor;
          if (!next || cursors.has(next)) break;
          const page = await api.chapters(source, id, { directoryId: directory, cursor: next }, signal);
          cursors.add(next);
          chapters.items = chapters.items.concat(page.items);
          chapters.page = page.page;
        }
      } catch (error) {
        if (!signal.aborted && verificationIdOf(error)) interrupted.current = { error, work, chapters, cursors };
        throw error;
      }
      return [work, chapters] as const;
    },
    [source, id, directory, requestedChapter],
    undefined,
    { cacheKey: 'work:' + JSON.stringify([source, id, directory, requestedChapter]), refreshKey: readRetry },
  );
  const historyVersion = useServerVersion();
  const resume = useAsync(() => api.history({ source, workId: id, resume: true, limit: 1 }), [source, id, historyVersion]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState<ApiChapter[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [moreError, setMoreError] = useState<unknown>();
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRequest = useRef<AbortController | undefined>(undefined);
  const [activeTag, setActiveTag] = useState<WorkTag>();
  useBackDismissable(Boolean(activeTag), () => setActiveTag(undefined));

  useEffect(() => {
    setExtra([]);
    setCursor(state.data?.[1]?.page?.nextCursor);
    setMoreError(undefined);
    setLoadingMore(false);
    return () => {
      pageRequest.current?.abort();
      pageRequest.current = undefined;
    };
  }, [state.data]);

  const work = state.data?.[0];
  const chapters = [...(state.data?.[1]?.items ?? []), ...extra];
  const requested = requestedChapter ? chapters.find(row => row.chapterId === requestedChapter) : undefined;
  const confirmed = Boolean(work && work.source === source && work.workId === id && !state.refreshing && !state.error);
  const updateRead = useOpenedSubscription(confirmed && (!requestedChapter || Boolean(requested)));
  const kind = work?.mediaKind;
  const playback = kind === 'video' || kind === 'voice';
  const webVideoOnly = playback && work?.capabilities.webVideo === true && work.capabilities.videos !== true;
  const canRead = Boolean(
    chapters.length &&
      work?.capabilities.metadataOnly !== true &&
      (playback
        ? work?.capabilities.videos || work?.capabilities.webVideo
        : kind === 'article' || work?.capabilities.chapter || work?.capabilities.textChapter),
  );
  const canDownload = Boolean(
    !webVideoOnly &&
      work?.category !== 'live' &&
      chapters.length &&
      work?.capabilities.metadataOnly !== true &&
      (work?.capabilities.chapter ||
        work?.capabilities.textChapter ||
        work?.capabilities.videos ||
        work?.capabilities.voiceResource ||
        kind === 'article'),
  );
  const readable = (chapter: ApiChapter) =>
    chapter.nodeType ? ['audio', 'video', 'subtitle', 'image', 'script'].includes(chapter.nodeType) : canRead;
  const firstReadable = chapters.find(readable);
  const lastRead = resume.data?.items[0];
  const resumeChapter =
    lastRead?.chapterId &&
    work &&
    work.category !== 'live' &&
    !work.capabilities.metadataOnly &&
    !['game', 'tavern'].includes(work.mediaKind)
      ? { chapterId: lastRead.chapterId, nodeType: lastRead.nodeType ?? undefined }
      : undefined;
  const primaryChapter = resumeChapter ?? firstReadable;
  const [temporarilyVisible, setTemporarilyVisible] = useState(false);
  useEffect(() => setTemporarilyVisible(false), [source, id]);

  const chapterHref = (chapter: Pick<ApiChapter, 'chapterId' | 'nodeType'>) =>
    chapter.nodeType === 'directory'
      ? '/work/' + [source, id].map(encodeURIComponent).join('/') + '?directory=' + encodeURIComponent(chapter.chapterId)
      : (chapter.nodeType ? (['audio', 'video'].includes(chapter.nodeType) ? '/watch/' : '/read/') : playback ? '/watch/' : '/read/') +
        [source, id, chapter.chapterId].map(encodeURIComponent).join('/');
  const requestedHref = confirmed && requested && readable(requested) ? chapterHref(requested) : undefined;
  useEffect(() => {
    if (requestedHref) navigate(requestedHref, true);
  }, [requestedHref, navigate]);

  const operate = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(t('正在提交…'));
    try {
      await action();
      setMessage(t('操作已完成'));
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const renderTag = (tag: WorkTag, index: number) => <DetailTag key={index} tag={tag} navigate={navigate} more={() => setActiveTag(tag)} />;
  const tagSheet = activeTag && <DetailTagActions key={JSON.stringify(activeTag)} tag={activeTag}
    subscribable={work?.capabilities.subscriptionUpdates === true} navigate={navigate} close={() => setActiveTag(undefined)} />;

  const more = async () => {
    if (!cursor || pageRequest.current) return;
    const request = pageRequest.current = new AbortController();
    setMoreError(undefined);
    setLoadingMore(true);
    try {
      const value = await api.chapters(source, id, { directoryId: directory, cursor }, request.signal);
      if (request.signal.aborted) return;
      setExtra((rows) => [...rows, ...value.items]);
      setCursor(value.page?.nextCursor);
    } catch (error) {
      if (!request.signal.aborted) setMoreError(error);
    } finally {
      if (pageRequest.current === request) {
        pageRequest.current = undefined;
        setLoadingMore(false);
      }
    }
  };
  const loadMore = cursor ? <div className="action-row">
    {moreError ? <>
      <span role="status">{errorMessage(moreError)}</span>
      <ReadVerification source={source} error={moreError} onRetry={() => void more()} />
    </> : null}
    <button className="chip" disabled={busy || loadingMore} onClick={more}>
      {t(loadingMore ? '正在加载' : moreError ? '重试' : '加载更多章节')}
    </button>
  </div> : null;

  if (work && !temporarilyVisible && work.blocked) {
    return (
      <StatusMessage tone="warning" title={t('内容已被屏蔽')}>
        {t('该作品命中实例屏蔽词。')}
        <button className="chip" onClick={() => setTemporarilyVisible(true)}>
          {t('临时显示此作品')}
        </button>
      </StatusMessage>
    );
  }

  if (work?.mediaKind === 'article' && !work.capabilities.metadataOnly && firstReadable) {
    return (
      <div className="article-work-shell">
        <div className="article-work-topbar">
          <a
            className="work-source-pill"
            href={'/source/' + encodeURIComponent(source)}
            onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(source))}
          >
            <SourceAvatar
              sourceKey={source}
              name={sourceNames[source] ?? source}
              category={String(sourceRecord?.manifest?.category ?? work.category ?? '')}
              brandColor={sourceRecord?.manifest?.color}
              size="sm"
            />
            <span>{sourceNames[source] ?? source}</span>
          </a>
          <div className="article-work-topbar-actions">
            <button
              type="button"
              className="chip"
              title={t('跳到底部')}
              onClick={() => {
                document.querySelector('.article-work-footer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            >
              {t('跳到底部')}
            </button>
            <FavoriteButton key={workIdentityKey({ source, id })} work={work} className="chip media-fav-btn" navigate={navigate} disabled={busy} />
            {canDownload ? (
              <MediaDownloadButton
                source={source}
                workId={id}
                chapterId={firstReadable.chapterId}
                chapterTitle={firstReadable.title || work.title}
                mediaKind="article"
                navigate={navigate}
                disabled={busy}
              />
            ) : null}
          </div>
        </div>
        {message ? <p role="status">{message}</p> : null}
        {updateRead.error ? <button className="chip" onClick={updateRead.retry}>{t('标为已读')}</button> : null}
        {tagSheet}
        <CombinedTagSearch key={workIdentityKey({source,id})} tags={work.tags ?? []} maxTerms={work.tagSearchMaxTerms} maxLength={work.tagSearchMaxLength} navigate={navigate} />
        {renderArticleReader([source, id, firstReadable.chapterId].map(encodeURIComponent))}
        <div className="article-work-footer">
          <details className="detail-secondary">
            <summary>{t('更多')}</summary>
            <CategoryEditor source={source} workId={id} title={work.title} />
            <div className="tag-row">
              {(work.tags ?? []).map(renderTag)}
            </div>
            <WorkIdentityActions key={workIdentityKey({ source, id })} title={work.title} id={id} code={work.workCode} address={work.sourceUrl} />
            {chapters.length > 1 ? (
              <ul className="chapter-list">
                {chapters.map((chapter) => (
                  <li key={chapter.chapterId}>
                    <a href={chapterHref(chapter)} onClick={(event) => navigateClick(event, navigate, chapterHref(chapter))}>
                      {chapter.title}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            {loadMore}
          </details>
          <WorkDetails
            work={work}
            source={source}
            workId={id}
            navigate={navigate}
            readHref={kind === 'comic' && primaryChapter ? chapterHref(primaryChapter) : undefined}
          />
        </div>
      </div>
    );
  }

  if (state.loading && !work) {
    return (
      <div className="work-detail-shell">
        <a
          className="back-link"
          href={'/source/' + encodeURIComponent(source)}
          onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(source))}
        >
          {t('返回站点')}
        </a>
        <section className="detail-layout work-overview detail-skeleton" aria-busy="true" aria-label={t('正在加载')}>
          <div className="detail-cover skeleton-block" />
          <div className="work-overview-content">
            <div className="skeleton-line skeleton-line-title" />
            <div className="skeleton-line skeleton-line-meta" />
            <div className="skeleton-actions">
              <span className="skeleton-button" />
              <span className="skeleton-button" />
              <span className="skeleton-button" />
            </div>
            <div className="skeleton-facts">
              <span />
              <span />
              <span />
            </div>
          </div>
        </section>
      </div>
    );
  }

  const groupedTags = new Map<string, WorkTag[]>();
  for (const tag of work?.tags ?? []) {
    const ns = tag.namespace || 'other';
    groupedTags.set(ns, [...(groupedTags.get(ns) ?? []), tag]);
  }
  const hasMultipleNamespaces =
    groupedTags.size > 1 || (groupedTags.size === 1 && !groupedTags.has('other') && !groupedTags.has('tag'));
  const singleDirectDownload =
    canDownload &&
    !cursor &&
    chapters.length === 1 &&
    firstReadable &&
    (kind === 'video' || kind === 'voice');

  return (
    <div className="work-detail-shell">
      <a
        className="back-link"
        href={'/source/' + encodeURIComponent(source)}
        onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(source))}
      >
        {t('返回站点')}
      </a>
      <StateView loading={false} error={state.error} empty={false}
        read={{ source, onRetry: () => retryRead({ error: state.error }) }}>
        {work ? (
          <>
            <section
              className={
                'detail-layout work-overview detail-' +
                work.mediaKind +
                (work.capabilities.metadataOnly ? ' detail-metadata detail-category-' + work.category : '') +
                (!work.coverAuthorization ? ' without-cover' : '')
              }
            >
              <div className={'detail-cover ' + (!work.coverAuthorization ? 'cover-empty' : '')}>
                {work.coverAuthorization ? (
                  <CoverImage
                    authorization={work.coverAuthorization}
                    alt={work.title + t('封面')}
                    className="cover-image"
                    retryLabel={t('重试封面')}
                    eager
                    allowUnblur
                  />
                ) : null}
                {playback && primaryChapter ? (
                  <a
                    className="detail-cover-play"
                    href={chapterHref(primaryChapter)}
                    aria-label={resumeChapter ? t('继续播放') : t('开始播放')}
                    title={resumeChapter ? t('继续播放') : t('开始播放')}
                    onClick={(event) => navigateClick(event, navigate, chapterHref(primaryChapter))}
                  >
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M8 5.14v14l11-7-11-7z" />
                    </svg>
                  </a>
                ) : null}
                <span className="cover-kind">
                  {t(work.capabilities.metadataOnly ? '资料' : mediaLabels[kind ?? ''] ?? kind ?? '')}
                </span>
              </div>

              <div className="work-overview-content">
                <WorkHeading title={work.title} subtitle={typeof work.subtitle === 'string' ? work.subtitle : undefined}>
                  <div className="work-identity-strip">
                    <a
                      className="work-source-pill"
                      href={'/source/' + encodeURIComponent(work.source)}
                      onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(work.source))}
                    >
                      <SourceAvatar
                        sourceKey={work.source}
                        name={sourceNames[work.source] ?? work.source}
                        category={String(sourceRecord?.manifest?.category ?? work.category ?? '')}
                        brandColor={sourceRecord?.manifest?.color}
                        size="sm"
                      />
                      <span>{sourceNames[work.source] ?? work.source}</span>
                    </a>
                    {(() => {
                      const code = typeof work.workCode === 'string' && work.workCode ? work.workCode : work.workId;
                      if (!code || /^https?:\/\//i.test(code) || code.length > 28) return null;
                      return <span className="work-code-pill">{code}</span>;
                    })()}
                  </div>
                </WorkHeading>
                {Array.isArray(work.actors) && work.actors.length ? (
                  <div className="work-actors-row">
                    <small className="muted">{t('出演：')}</small>
                    <div className="work-summary-list">
                      {work.actors.map((actor, idx) => (
                        <span key={idx} className="work-summary-item">{actor}</span>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="action-row">
                  {work.capabilities.metadataOnly && typeof work.workCode === 'string' && work.workCode ? (
                    <MetadataCodeSearch category={work.category ?? ''} keyword={work.workCode} navigate={navigate} />
                  ) : null}
                  {primaryChapter ? (
                    <a
                      className="primary-link"
                      href={chapterHref(primaryChapter)}
                      onClick={(event) => navigateClick(event, navigate, chapterHref(primaryChapter))}
                    >
                      {primaryChapter.nodeType && !['audio', 'video'].includes(primaryChapter.nodeType)
                        ? t('查看附件')
                        : resumeChapter
                          ? playback
                            ? t('继续播放')
                            : t('继续阅读')
                          : webVideoOnly
                            ? t('打开网页播放器')
                            : playback
                              ? t('开始播放')
                              : t('开始阅读')}
                    </a>
                  ) : null}
                  {singleDirectDownload ? (
                    <MediaDownloadButton
                      source={source}
                      workId={id}
                      chapterId={firstReadable.chapterId}
                      chapterTitle={firstReadable.title || work.title}
                      mediaKind={kind === 'voice' ? 'voice' : 'video'}
                      navigate={navigate}
                      disabled={busy}
                    />
                  ) : canDownload ? (
                    <a
                      className="secondary-link"
                      href="#chapter-downloads"
                      onClick={(event) => {
                        event.preventDefault();
                        if (window.location.hash !== '#chapter-downloads') {
                          window.history.pushState({ ...window.history.state, chapterSelection: true }, '', '#chapter-downloads');
                          window.dispatchEvent(new HashChangeEvent('hashchange'));
                        }
                        document.getElementById('chapter-downloads')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }}
                    >
                      {t('选择章节下载')}
                    </a>
                  ) : null}
                  {!work.capabilities.metadataOnly ? (
                    <>
                      <FavoriteButton key={identity} work={work} className="secondary-link" navigate={navigate} disabled={busy} />
                      {isFavorited ? (
                        <CategoryEditor
                          key={identity + ':inline'}
                          source={source}
                          workId={id}
                          title={work.title}
                          label={t('分类')}
                        />
                      ) : null}
                      {chapters.length > 0 && hasUpdateDimension(sourceRecord?.manifest, 'work') ? (
                        <QuickSubscribeButton
                          source={source}
                          dimension="work"
                          target={id}
                          label={work.title || id}
                          buttonLabel={t('追更连载')}
                          subscribedLabel={t('已追更')}
                          className="secondary-link"
                          disabled={busy}
                        />
                      ) : null}
                    </>
                  ) : (
                    <span className="muted">{t('资料条目 · 仅供查询原站信息')}</span>
                  )}
                </div>

                {resumeChapter ? (
                  <p className="chapter-state tabular-num">
                    <span>{lastRead?.chapterTitle ?? resumeChapter.chapterId}</span>
                    {lastRead?.page != null ? (
                      <code className="meta-code-tag">{`${lastRead.page + 1}P`}</code>
                    ) : lastRead?.position ? (
                      <code className="meta-code-tag">{Math.floor(lastRead.position)}{t('秒')}</code>
                    ) : null}
                  </p>
                ) : null}
                {message ? <p role="status">{message}</p> : null}
                {updateRead.error ? <button className="chip" onClick={updateRead.retry}>{t('标为已读')}</button> : null}

                {work.capabilities.tavernAsset ? <TavernSourcePanel source={source} workId={id} sourceUrl={work.sourceUrl} /> : null}

                <WorkFacts work={work} />
              </div>
            </section>

            {work.capabilities.onlineGame || work.capabilities.gameResources ? (
              <GameResources
                key={'game:' + workIdentityKey({ source, id })}
                source={source}
                workId={id}
                title={work.title}
                online={work.capabilities.onlineGame === true}
              />
            ) : null}

            <section className="detail-body">
              {work.summary?.trim() ? (
                <div className="detail-summary-block">
                  <h2 className="detail-section-heading">{t('简介')}</h2>
                  <p className="lead">{work.summary}</p>
                  <TranslateText text={work.summary} />
                </div>
              ) : null}

              <WorkAuthors work={work} source={source} navigate={navigate} />

              {hasMultipleNamespaces ? (
                <div className="detail-tag-groups">
                  {[...groupedTags.entries()].map(([ns, tags]) => (
                    <div key={ns} className="detail-tag-group-row">
                      <small className="detail-tag-namespace">
                        {t(NAMESPACE_LABELS[ns] ?? ns)}
                      </small>
                      <div className="tag-row">
                        {tags.map(renderTag)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : work.tags?.length ? (
                <div className="tag-row detail-flat-tags">
                  {work.tags.map(renderTag)}
                </div>
              ) : null}
            </section>

            {tagSheet}
            <CombinedTagSearch key={workIdentityKey({source,id})} tags={work.tags ?? []} maxTerms={work.tagSearchMaxTerms} maxLength={work.tagSearchMaxLength} navigate={navigate} />

            {!work.capabilities.metadataOnly &&
            !webVideoOnly &&
            work.category !== 'live' &&
            !['game', 'tavern'].includes(work.mediaKind) ? (
              <section className={`section-block detail-chapters-section${kind === 'voice' ? ' voice-files-section' : ''}`}>
                {work.voiceRoot ? (
                  <nav className="voice-breadcrumb" aria-label={t('音声目录导航')}>
                    <a
                      href={'/work/' + [source, id].map(encodeURIComponent).join('/')}
                      onClick={(event) =>
                        navigateClick(event, navigate, '/work/' + [source, id].map(encodeURIComponent).join('/'))
                      }
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                      <span>{work.voiceRoot.name}</span>
                    </a>
                    {directory ? <span className="voice-breadcrumb-sep">/ {t('当前目录')}</span> : null}
                  </nav>
                ) : null}
                {chapters.length ? (
                  <ChapterDownloads
                    key={workIdentityKey({ source, id }) + ':' + (directory ?? '')}
                    source={source}
                    workId={id}
                    chapters={chapters}
                    isVideo={kind === 'video'}
                    allowDownload={canDownload}
                    hasMore={Boolean(cursor)}
                    renderChapter={(chapter) => {
                      const nodeIcon =
                        chapter.nodeType === 'directory' ? (
                          <svg className="voice-node-icon is-dir" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                          </svg>
                        ) : chapter.nodeType === 'audio' ? (
                          <svg className="voice-node-icon is-audio" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
                            <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
                          </svg>
                        ) : chapter.nodeType === 'video' ? (
                          <svg className="voice-node-icon is-video" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="2" y="5" width="20" height="14" rx="2" />
                            <path d="m10 9 5 3-5 3V9Z" fill="currentColor" stroke="none" />
                          </svg>
                        ) : chapter.nodeType === 'subtitle' || chapter.nodeType === 'script' ? (
                          <svg className="voice-node-icon is-text" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <path d="M14 2v6h6M8 13h8M8 17h5" />
                          </svg>
                        ) : chapter.nodeType === 'image' ? (
                          <svg className="voice-node-icon is-image" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="3" y="3" width="18" height="18" rx="2" />
                            <circle cx="9" cy="9" r="2" />
                            <path d="m21 15-5-5L5 21" />
                          </svg>
                        ) : null;
                      return readable(chapter) || chapter.nodeType === 'directory' ? (
                        <a
                          href={chapterHref(chapter)}
                          className={chapter.nodeType ? `voice-file-row is-${chapter.nodeType}` : undefined}
                          onClick={(event) => navigateClick(event, navigate, chapterHref(chapter))}
                        >
                          <span className="voice-file-main">
                            {nodeIcon}
                            <span>{chapter.title}</span>
                          </span>
                          <span className="chapter-state">
                            {t(
                              (
                                {
                                  directory: '目录',
                                  audio: '音频',
                                  video: '视频',
                                  subtitle: '字幕',
                                  image: '图片',
                                  script: '文本',
                                  other: '文件',
                                  unread: '未读',
                                  reading: '阅读中',
                                  read: '已读',
                                  completed: '已读',
                                } as Record<string, string>
                              )[chapter.nodeType ?? chapter.readState] ?? '',
                            )}
                          </span>
                        </a>
                      ) : (
                        <span className="voice-file-row is-disabled">
                          <span className="voice-file-main">
                            {nodeIcon}
                            <span>{chapter.title}</span>
                          </span>
                          <small className="chapter-state">{t('当前来源能力不支持站内阅读或播放')}</small>
                        </span>
                      );
                    }}
                  />
                ) : (
                  <EmptyState title={t('暂无章节')} detail={t('服务端没有返回可阅读章节。')} />
                )}
                {loadMore}
              </section>
            ) : null}

            <WorkDetails
              work={work}
              source={source}
              workId={id}
              navigate={navigate}
              hideAuthors
              readHref={kind === 'comic' && primaryChapter ? chapterHref(primaryChapter) : undefined}
            />

            <details className="detail-secondary detail-more-drawer">
              <summary>{t('更多')}</summary>
              {!work.capabilities.metadataOnly ? (
                <CategoryEditor
                  key={identity + ':more'}
                  source={source}
                  workId={id}
                  title={work.title}
                />
              ) : null}
              {work.tags?.length ? <TagPackReminder source={source} /> : null}
              <WorkIdentityActions key={identity} title={work.title} id={id} code={work.workCode} address={work.sourceUrl} />
            </details>
          </>
        ) : null}
      </StateView>
    </div>
  );
}
