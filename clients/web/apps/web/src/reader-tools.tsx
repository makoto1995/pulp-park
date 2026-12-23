import {useReadingChrome} from './reading-chrome.js';
import {useState,type ReactNode} from 'react';
import {t} from './i18n.js';

/** Auxiliary reading controls stay available without displacing mobile content. */
export function ReaderTools({title,children}:{title:string;children:ReactNode}) {
  const chrome=useReadingChrome();
  const [open,setOpen]=useState(false);

  if (chrome.mobile) {
    return (
      <div className="reader-tools is-mobile">
        <div className="reader-tools-body">
          <header className="reader-panel-heading">
            <strong>{title}</strong>
            <button type="button" className="chip" onClick={chrome.toggle}>{t('关闭')}</button>
          </header>
          {children}
        </div>
      </div>
    );
  }

  return <details className="reader-tools" open={open} onToggle={event=>{setOpen(event.currentTarget.open);}}><summary>{title}</summary><div className="reader-tools-body">{children}</div></details>;
}
