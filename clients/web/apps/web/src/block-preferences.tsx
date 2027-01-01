import { useEffect, useState } from 'react';
import { AdaptiveSheet, showToast } from '@hentai-park/design-system';
import {
  blockPresets,
  countActiveBlockRules,
  knownAliasesForRule,
  validateBlockRule,
} from '@hentai-park/domain-model';
import { api } from './api.js';
import { t } from './i18n.js';

const lines = (value: string) => value.split('\n').map((v) => v.trim()).filter(Boolean);

const splitQuickBatch = (value: string) =>
  value
    .split(/[\n,，;；]+/)
    .map((v) => v.trim())
    .filter(Boolean);

type RuleScope = 'plain' | 'tag' | 'title' | 'author' | 'source' | 'regex';

export function BlockPreferences({
  settings,
  onChange,
  compact = false,
}: {
  settings: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  compact?: boolean;
}) {
  const blockedWords = Array.isArray(settings.blockedWords) ? (settings.blockedWords as string[]) : [];
  const blockedAuthors = Array.isArray(settings.blockedAuthors) ? (settings.blockedAuthors as string[]) : [];
  const blockedWorks = Array.isArray(settings.blockedWorks) ? (settings.blockedWorks as string[]) : [];
  const aliases = (settings.blockedTagAliases ?? {}) as Record<string, string[]>;
  const presets = (settings.blockPresets ?? {}) as Record<string, Record<string, unknown>>;
  const authorWorks = (settings.blockedAuthorWorks ?? {}) as Record<string, string[]>;
  const filterSubs = settings.filterSubscriptionsByBlockRules !== false;

  const [ruleDraft, setRuleDraft] = useState('');
  const [ruleScope, setRuleScope] = useState<RuleScope>('plain');
  const [ruleError, setRuleError] = useState('');
  const [batchDraft, setBatchDraft] = useState('');
  const [batchOpen, setBatchOpen] = useState(false);
  const [aliasOpen, setAliasOpen] = useState(false);
  const [authorWorksOpen, setAuthorWorksOpen] = useState(false);
  const [openPresetAliases, setOpenPresetAliases] = useState<Record<string, boolean>>({});
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);

  const addStructuredRule = () => {
    const clean = ruleDraft.trim();
    if (!clean) return;
    const candidate = ruleScope === 'plain' ? clean : `${ruleScope}:${clean}`;
    const validation = validateBlockRule(candidate);
    if (validation !== null) {
      setRuleError(t(validation));
      return;
    }
    setRuleError('');
    if (!blockedWords.includes(candidate)) {
      const autoAliases = knownAliasesForRule(candidate);
      onChange({
        blockedWords: [...blockedWords, candidate],
        ...(autoAliases.length
          ? {
              blockedTagAliases: {
                ...aliases,
                [candidate]: [...new Set([...(aliases[candidate] ?? []), ...autoAliases])],
              },
            }
          : {}),
      });
    }
    setRuleDraft('');
  };

  const applyBatchImport = () => {
    const entries = splitQuickBatch(batchDraft);
    if (!entries.length) return;
    const nextWords = [...blockedWords];
    const nextAliases = { ...aliases };
    let invalid = '';
    for (const entry of entries) {
      const err = validateBlockRule(entry);
      if (err !== null) {
        invalid = t(err);
        continue;
      }
      if (!nextWords.includes(entry)) {
        nextWords.push(entry);
        const autoAliases = knownAliasesForRule(entry);
        if (autoAliases.length) {
          nextAliases[entry] = [...new Set([...(nextAliases[entry] ?? []), ...autoAliases])];
        }
      }
    }
    if (invalid) setRuleError(invalid);
    else setRuleError('');
    onChange({
      blockedWords: nextWords,
      blockedTagAliases: nextAliases,
    });
    setBatchDraft('');
  };

  return (
    <div className="block-prefs-root">
      <label className="settings-toggle block-sub-toggle">
        <span>
          <strong>{t('统一过滤订阅更新')}</strong>
          <small className="muted" style={{ display: 'block', marginTop: 2 }}>
            {t('开启后，屏蔽词、屏蔽作者、屏蔽作品与启用预设将统一过滤所有站点的订阅更新和收藏追更。')}
          </small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={filterSubs}
          onChange={(e) => onChange({ filterSubscriptionsByBlockRules: e.target.checked })}
        />
      </label>

      <section className="block-rule-editor">
        <div className="search-scope-rail" role="tablist" aria-label={t('规则类型')}>
          {(
            [
              ['plain', '关键词'],
              ['title', '标题'],
              ['tag', '标签'],
              ['author', '作者'],
              ['source', '站点'],
              ['regex', '正则'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              role="tab"
              aria-selected={ruleScope === val}
              className={`chip ${ruleScope === val ? 'active' : ''}`}
              onClick={() => setRuleScope(val)}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <div className="album-target-inline">
          <input
            aria-label={t('新增屏蔽规则')}
            value={ruleDraft}
            onChange={(e) => {
              setRuleDraft(e.target.value);
              setRuleError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addStructuredRule();
              }
            }}
            placeholder={
              ruleScope === 'regex'
                ? '^(NTR|牛头人)'
                : ruleScope === 'source'
                  ? 'twitter'
                  : ruleScope === 'tag'
                    ? 'female:netorare'
                    : t('输入要屏蔽的词，按回车添加')
            }
          />
          <button type="button" className="primary-link" disabled={!ruleDraft.trim()} onClick={addStructuredRule}>
            {t('添加规则')}
          </button>
        </div>
        {ruleError ? <p role="alert">{ruleError}</p> : null}

        {blockedWords.length > 0 ? (
          <div className="multi-pill-group">
            {blockedWords.map((word) => (
              <button
                key={word}
                type="button"
                className="chip"
                title={t('点击移除此屏蔽规则')}
                onClick={() => onChange({ blockedWords: blockedWords.filter((w) => w !== word) })}
              >
                {word} ×
              </button>
            ))}
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {t('尚未添加自定义屏蔽词。可直接输入关键词，或启用下方预设包。')}
          </p>
        )}

        {blockedAuthors.length > 0 ? (
          <div className="block-pill-section">
            <small className="muted">{t('已屏蔽作者')}</small>
            <div className="multi-pill-group">
              {blockedAuthors.map((author) => (
                <button
                  key={author}
                  type="button"
                  className="chip"
                  title={t('点击移除此屏蔽规则')}
                  onClick={() => onChange({ blockedAuthors: blockedAuthors.filter((a) => a !== author) })}
                >
                  {t('作者')}：{author} ×
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {blockedWorks.length > 0 ? (
          <div className="block-pill-section">
            <small className="muted">{t('已屏蔽作品')}</small>
            <div className="multi-pill-group">
              {blockedWorks.map((work) => (
                <button
                  key={work}
                  type="button"
                  className="chip"
                  title={t('点击移除此屏蔽规则')}
                  onClick={() => onChange({ blockedWorks: blockedWorks.filter((w) => w !== work) })}
                >
                  {work} ×
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <div className="settings-action-list">
        <button type="button" className="settings-nav-row" onClick={() => setBatchOpen(true)}>
          <span>{t('批量导入屏蔽词')}</span>
          <span className="settings-nav-row-meta" aria-hidden="true">›</span>
        </button>
        {!compact && blockedWords.length > 0 ? (
          <button type="button" className="settings-nav-row" onClick={() => setAliasOpen(true)}>
            <span>{t('屏蔽词别名')}</span>
            <span className="settings-nav-row-meta tabular-num">
              <span>{blockedWords.length}</span>
              <span aria-hidden="true">›</span>
            </span>
          </button>
        ) : null}
        {!compact && blockedAuthors.length > 0 ? (
          <button type="button" className="settings-nav-row" onClick={() => setAuthorWorksOpen(true)}>
            <span>{t('作者关联作品')}</span>
            <span className="settings-nav-row-meta tabular-num">
              <span>{blockedAuthors.length}</span>
              <span aria-hidden="true">›</span>
            </span>
          </button>
        ) : null}
      </div>

      <AdaptiveSheet
        open={batchOpen}
        title={t('批量导入屏蔽词')}
        closeLabel={t('关闭')}
        onClose={() => setBatchOpen(false)}
      >
        <div className="block-preset-editor">
          <textarea
            rows={5}
            value={batchDraft}
            onChange={(e) => setBatchDraft(e.target.value)}
            placeholder={t('每行一个，或用逗号分隔；支持 title:、author:、tag:、source:、regex: 前缀')}
          />
          <div className="action-row" style={{ margin: 0 }}>
            <button
              type="button"
              className="primary-link"
              disabled={!batchDraft.trim()}
              onClick={() => {
                applyBatchImport();
                setBatchOpen(false);
              }}
            >
              {t('批量添加')}
            </button>
          </div>
        </div>
      </AdaptiveSheet>

      <AdaptiveSheet
        open={aliasOpen}
        title={t('屏蔽词别名')}
        closeLabel={t('关闭')}
        onClose={() => setAliasOpen(false)}
      >
        <div className="block-preset-editor">
          {blockedWords.map((entry) => (
            <label key={entry} className="block-preset-field">
              <span className="block-alias-label-row">
                <span>{entry}</span>
                {knownAliasesForRule(entry).length ? (
                  <button
                    type="button"
                    className="chip"
                    onClick={() =>
                      onChange({
                        blockedTagAliases: {
                          ...aliases,
                          [entry]: [...new Set([...(aliases[entry] ?? []), ...knownAliasesForRule(entry)])],
                        },
                      })
                    }
                  >
                    {t('填入常见同义词')}
                  </button>
                ) : null}
              </span>
              <textarea
                rows={3}
                aria-label={entry + ' ' + t('别名')}
                value={(aliases[entry] ?? []).join('\n')}
                onChange={(event) =>
                  onChange({ blockedTagAliases: { ...aliases, [entry]: lines(event.target.value) } })
                }
              />
            </label>
          ))}
        </div>
      </AdaptiveSheet>

      <AdaptiveSheet
        open={authorWorksOpen}
        title={t('作者关联作品')}
        closeLabel={t('关闭')}
        onClose={() => setAuthorWorksOpen(false)}
      >
        <div className="block-preset-editor">
          {blockedAuthors.map((author) => (
            <label key={author} className="block-preset-field">
              <span>{author}</span>
              <textarea
                rows={3}
                aria-label={author + ' ' + t('关联作品')}
                placeholder="source:id"
                value={(authorWorks[author] ?? []).join('\n')}
                onChange={(event) =>
                  onChange({ blockedAuthorWorks: { ...authorWorks, [author]: lines(event.target.value) } })
                }
              />
            </label>
          ))}
        </div>
      </AdaptiveSheet>

      <h3 className="block-preset-heading">{t('10大常见雷点预设包')}</h3>
      <div className="block-preset-list">
        {blockPresets.map((preset) => {
          const config = presets[preset.id] ?? {};
          const isOn = config.on === true;
          const activeCount = new Set([
            ...(Array.isArray(config.entries) ? (config.entries as string[]) : preset.entries),
            ...(config.strong === true
              ? Array.isArray(config.strongEntries)
                ? (config.strongEntries as string[])
                : preset.strongEntries
              : []),
          ]).size;
          const update = (patch: Record<string, unknown>) =>
            onChange({ blockPresets: { ...presets, [preset.id]: { ...config, ...patch } } });
          return (
            <div key={preset.id} className="block-preset-row">
              <div className="block-preset-row-main">
                <strong>{t(preset.name)}</strong>
                <span className="muted tabular-num">{isOn ? activeCount : preset.entries.length}</span>
              </div>
              <div className="block-preset-row-actions">
                {!compact ? (
                  <button
                    type="button"
                    className="chip ghost-button"
                    onClick={() => setEditingPresetId(preset.id)}
                  >
                    {t('设置')}
                  </button>
                ) : null}
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t(preset.name)}
                  checked={isOn}
                  onChange={(event) => update({ on: event.target.checked })}
                />
              </div>
            </div>
          );
        })}
      </div>

      {!compact && editingPresetId ? (() => {
        const preset = blockPresets.find((item) => item.id === editingPresetId);
        if (!preset) return null;
        const config = presets[preset.id] ?? {};
        const isOn = config.on === true;
        const hasStrong = preset.strongEntries.length > 0 || (Array.isArray(config.strongEntries) && config.strongEntries.length > 0);
        const update = (patch: Record<string, unknown>) =>
          onChange({ blockPresets: { ...presets, [preset.id]: { ...config, ...patch } } });
        const aliasesVisible = openPresetAliases[preset.id] === true;
        return (
          <AdaptiveSheet
            open
            title={t(preset.name)}
            closeLabel={t('关闭')}
            onClose={() => setEditingPresetId(null)}
          >
            <div className="block-preset-body">
              <div className="block-preset-controls">
                <label className="settings-inline-check">
                  <input
                    type="checkbox"
                    checked={isOn}
                    onChange={(event) => update({ on: event.target.checked })}
                  />
                  {t('启用预设')}
                </label>
                <label className="settings-inline-check">
                  <input
                    type="checkbox"
                    checked={config.title === true}
                    onChange={(event) => update({ title: event.target.checked })}
                  />
                  {t('同时匹配标题')}
                </label>
                {hasStrong ? (
                  <label className="settings-inline-check">
                    <input
                      type="checkbox"
                      checked={config.strong === true}
                      onChange={(event) => update({ strong: event.target.checked })}
                    />
                    {t('启用强规则')}
                  </label>
                ) : null}
              </div>
              <label className="block-preset-field">
                <span>{t('屏蔽词')}</span>
                <textarea
                  rows={5}
                  value={((config.entries ?? preset.entries) as readonly string[]).join('\n')}
                  onChange={(event) => update({ entries: lines(event.target.value) })}
                />
              </label>
              {hasStrong ? (
                <label className="block-preset-field">
                  <span>{t('强规则')}</span>
                  <textarea
                    rows={4}
                    value={((config.strongEntries ?? preset.strongEntries) as readonly string[]).join('\n')}
                    onChange={(event) => update({ strongEntries: lines(event.target.value) })}
                  />
                </label>
              ) : null}
              <div className="block-preset-actions">
                <button
                  type="button"
                  className="chip"
                  aria-expanded={aliasesVisible}
                  onClick={() =>
                    setOpenPresetAliases((prev) => ({ ...prev, [preset.id]: !aliasesVisible }))
                  }
                >
                  {t('别名')}
                </button>
                <button
                  type="button"
                  className="chip"
                  onClick={() => update({ entries: [...preset.entries], strongEntries: [...preset.strongEntries], aliases: {} })}
                >
                  {t('恢复默认规则')}
                </button>
              </div>
              {aliasesVisible ? (
                <div className="block-preset-aliases-body">
                  {((config.entries ?? preset.entries) as readonly string[]).map((entry) => (
                    <label key={entry} className="block-preset-field">
                      <span>{entry}</span>
                      <textarea
                        rows={2}
                        value={((config.aliases as Record<string, string[]> | undefined)?.[entry] ?? []).join('\n')}
                        onChange={(event) =>
                          update({
                            aliases: { ...((config.aliases as object) ?? {}), [entry]: lines(event.target.value) },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              ) : null}
            </div>
          </AdaptiveSheet>
        );
      })() : null}
    </div>
  );
}

export function BlockRulesSheet({
  open,
  onClose,
  settings,
  onSettingsUpdated,
  onOpenFullSettings,
}: {
  open: boolean;
  onClose: () => void;
  settings: Record<string, unknown>;
  onSettingsUpdated?: (next: Record<string, unknown>) => void;
  onOpenFullSettings?: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(settings);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setSaveError('');
    }
  }, [open, settings]);

  const applyPatch = async (patch: Record<string, unknown>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setSaving(true);
    setSaveError('');
    try {
      const res = await api.updateSettings(patch);
      const merged = res.settings ?? next;
      setDraft(merged);
      onSettingsUpdated?.(merged);
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : t('保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const activeCount = countActiveBlockRules(draft);

  return (
    <AdaptiveSheet
      open={open}
      title={t('订阅屏蔽词')}
      onClose={onClose}
      footer={
        <div className="block-sheet-footer">
          <span className="muted">
            {saving
              ? t('正在保存')
              : t('已生效 {count} 条规则', { count: activeCount })}
          </span>
          <div className="action-row">
            {onOpenFullSettings ? (
              <button
                type="button"
                className="chip"
                onClick={() => {
                  onClose();
                  onOpenFullSettings();
                }}
              >
                {t('前往完整内容过滤设置')}
              </button>
            ) : null}
            <button type="button" className="primary-link" onClick={onClose}>
              {t('完成')}
            </button>
          </div>
        </div>
      }
    >
      {saveError ? <p role="alert">{saveError}</p> : null}
      <BlockPreferences settings={draft} onChange={(patch) => void applyPatch(patch)} compact />
    </AdaptiveSheet>
  );
}

export function QuickBlockSheet({
  open,
  onClose,
  item,
  sourceName,
  settings,
  onSettingsUpdated,
}: {
  open: boolean;
  onClose: () => void;
  item: {
    source: string;
    workId?: string;
    title?: string;
    author?: string;
  } | null;
  sourceName?: string;
  settings: Record<string, unknown>;
  onSettingsUpdated?: (next: Record<string, unknown>) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setKeyword('');
      setError('');
    }
  }, [open, item]);

  const commit = async (patch: Record<string, unknown>, label: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await api.updateSettings(patch);
      onSettingsUpdated?.(res.settings ?? { ...settings, ...patch });
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(t('已添加屏蔽规则：{rule}', { rule: label }));
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('操作未完成，请重试。'));
    } finally {
      setBusy(false);
    }
  };

  if (!item) return null;

  const blockedWords = Array.isArray(settings.blockedWords) ? (settings.blockedWords as string[]) : [];
  const blockedAuthors = Array.isArray(settings.blockedAuthors) ? (settings.blockedAuthors as string[]) : [];
  const blockedWorks = Array.isArray(settings.blockedWorks) ? (settings.blockedWorks as string[]) : [];

  const addWord = (word: string) => {
    const clean = word.trim();
    const err = validateBlockRule(clean);
    if (err) {
      setError(t(err));
      return;
    }
    const nextWords = blockedWords.includes(clean) ? blockedWords : [...blockedWords, clean];
    const autoAliases = knownAliasesForRule(clean);
    const aliases = (settings.blockedTagAliases ?? {}) as Record<string, string[]>;
    void commit(
      {
        blockedWords: nextWords,
        ...(autoAliases.length
          ? {
              blockedTagAliases: {
                ...aliases,
                [clean]: [...new Set([...(aliases[clean] ?? []), ...autoAliases])],
              },
            }
          : {}),
      },
      clean,
    );
  };

  const addAuthor = () => {
    if (!item.author) return;
    const key = `${item.source}:${item.author}`;
    const next = blockedAuthors.includes(key) ? blockedAuthors : [...blockedAuthors, key];
    void commit({ blockedAuthors: next }, item.author);
  };

  const addWork = () => {
    if (!item.workId) return;
    const key = `${item.source}:${item.workId}`;
    const next = blockedWorks.includes(key) ? blockedWorks : [...blockedWorks, key];
    void commit({ blockedWorks: next }, item.title || key);
  };

  const addSource = () => {
    const rule = `source:${item.source}`;
    addWord(rule);
  };

  return (
    <AdaptiveSheet open={open} title={t('快捷屏蔽')} onClose={onClose}>
      <div className="quick-block-sheet">
        {item.title ? <p className="muted quick-block-preview">{item.title}</p> : null}
        {error ? <p role="alert">{error}</p> : null}

        <div className="quick-block-options">
          {item.author ? (
            <button type="button" className="chip" disabled={busy} onClick={addAuthor}>
              {t('屏蔽作者：{name}', { name: item.author })}
            </button>
          ) : null}
          {item.workId ? (
            <button type="button" className="chip" disabled={busy} onClick={addWork}>
              {t('屏蔽此作品')}
            </button>
          ) : null}
          <button type="button" className="chip" disabled={busy} onClick={addSource}>
            {t('屏蔽此站点更新：{name}', { name: sourceName || item.source })}
          </button>
        </div>

        <form
          className="form-row"
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (keyword.trim()) addWord(keyword);
          }}
        >
          <label style={{ flex: 1 }}>
            {t('按关键词屏蔽')}
            <input
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setError('');
              }}
              placeholder={t('输入标题或内容中的关键词')}
              disabled={busy}
            />
          </label>
          <button type="submit" className="primary-link" disabled={busy || !keyword.trim()}>
            {t('添加屏蔽词')}
          </button>
        </form>
      </div>
    </AdaptiveSheet>
  );
}
