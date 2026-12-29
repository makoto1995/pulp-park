import { useEffect, useState } from 'react';
import { AdaptiveSheet } from '@hentai-park/design-system';
import { t } from './i18n.js';

export function FileActionsDialog({ label, loadFile, shareLabel, close }: {
  label: string;
  loadFile: (signal: AbortSignal) => Promise<File>;
  shareLabel: string;
  close: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFile(undefined);
    setError(false);
    void loadFile(controller.signal).then(value => {
      if (!controller.signal.aborted) setFile(value);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [loadFile, attempt]);

  function save() {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    close();
  }
  async function share() {
    if (!file) return;
    try {
      await navigator.share({ files: [file] });
      close();
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === 'AbortError') close();
      else setError(true);
    }
  }
  const canShare = file && navigator.canShare?.({ files: [file] });
  return (
    <AdaptiveSheet open title={label} closeLabel={t('取消')} onClose={close}>
      <div className="file-actions-sheet">
        {error ? (
          <p role="alert" className="action-row">
            <span>{t('操作失败，请重试')}</span>
            {!file && <button type="button" className="chip" onClick={() => setAttempt(value => value + 1)}>{t('重试')}</button>}
          </p>
        ) : null}
        {!file && !error ? <p role="status" className="muted">{t('正在加载')}</p> : null}
        {file && (!canShare || error) ? <p className="muted">{t('保存文件后，可从系统下载列表分享。')}</p> : null}
        <div className="action-row">
          <button type="button" className="primary-link" disabled={!file} onClick={save}>{t('保存')}</button>
          {canShare ? <button type="button" className="chip" onClick={() => void share()}>{shareLabel}</button> : null}
          <button type="button" className="chip" onClick={close}>{t('取消')}</button>
        </div>
      </div>
    </AdaptiveSheet>
  );
}
