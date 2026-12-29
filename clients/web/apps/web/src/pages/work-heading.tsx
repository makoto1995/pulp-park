import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AdaptiveSheet, showToast } from '@hentai-park/design-system';
import { t } from '../i18n.js';
import { useBackDismissable } from '../native.js';

export function WorkHeading({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef({ x: 0, y: 0 });
  const cancel = () => clearTimeout(hold.current);
  useEffect(() => cancel, [title]);
  useBackDismissable(open, () => setOpen(false));

  useLayoutEffect(() => {
    const text = heading.current!;
    const summary = text.closest<HTMLElement>('.work-heading')!;
    const column = summary.parentElement!;
    const cover = column.parentElement!.querySelector<HTMLElement>('.detail-cover')!;
    const measure = () => {
      const image = cover.getBoundingClientRect();
      const info = summary.getBoundingClientRect();
      const paired = image.width > 0 && (image.right <= info.left || info.right <= image.left);
      const block = getComputedStyle(column).display === 'contents' ? summary : column;
      const other = block.getBoundingClientRect().height - text.getBoundingClientRect().height;
      const line = parseFloat(getComputedStyle(text).lineHeight);
      const count = paired && line ? Math.floor((image.height - other) / line) : 3;
      text.style.webkitLineClamp = String(Math.max(1, Math.min(count, 6)));
    };
    const observer = new ResizeObserver(measure);
    for (const element of [cover, column, summary, text]) observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [title, subtitle]);

  const full = subtitle && subtitle !== title ? title + '\n' + subtitle : title;
  const copyTitle = async () => {
    try {
      await navigator.clipboard.writeText(full);
      showToast(t('已复制'), 'success');
      setOpen(false);
    } catch {
      showToast(t('复制失败，请重试'), 'danger');
    }
  };
  return (
    <div className="work-heading">
      <div className="work-title" title={full} tabIndex={0} aria-haspopup="dialog"
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(true); }
        }}
        onPointerDown={event => {
          if (event.pointerType === 'mouse' || !event.isPrimary) return;
          cancel();
          origin.current = { x: event.clientX, y: event.clientY };
          hold.current = setTimeout(() => setOpen(true), 500);
        }}
        onPointerMove={event => {
          if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 10) cancel();
        }}
        onPointerCancel={cancel} onPointerUp={cancel} onPointerLeave={cancel}>
        <h1 ref={heading}>{title}</h1>
        {subtitle && subtitle !== title && <p className="chapter-state">{subtitle}</p>}
      </div>
      {children}
      <AdaptiveSheet
        open={open}
        title={t('标题')}
        closeLabel={t('关闭')}
        onClose={() => setOpen(false)}
        footer={
          navigator.clipboard ? (
            <button type="button" className="primary-link" onClick={() => void copyTitle()}>
              {t('复制')}
            </button>
          ) : undefined
        }
      >
        <p className="work-title-full-copy">{full}</p>
      </AdaptiveSheet>
    </div>
  );
}
