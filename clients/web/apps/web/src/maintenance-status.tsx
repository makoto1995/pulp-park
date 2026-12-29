import {useContext,useEffect,useState} from 'react';
import {request} from './api.js';
import {AppNavigate,navigateClick} from './app/app-context.js';
import {t} from './i18n.js';
export function MaintenanceStatus(){
 const navigate=useContext(AppNavigate);
 const [value,setValue]=useState<Record<string,{at:string;status:string;result?:{updates?:Array<{entry:{key:string;version:string}}>}}>>({}),[error,setError]=useState(''),[files,setFiles]=useState<string[]>([]);
 useEffect(()=>{void request<{items:string[]}>('/api/v1/maintenance/backups').then(value=>setFiles(value.items)).catch(error=>setError(String(error.message)));void request<typeof value>('/api/v1/maintenance').then(setValue).catch(error=>setError(String(error.message)));},[]);
 const entries=Object.entries(value).filter(([,item])=>Boolean(item));
 return <details className="advanced-options maintenance-status-disclosure">
   <summary>{t('自动任务状态')}</summary>
   <div className="maintenance-status-body">
     {entries.length ? <ul className="maintenance-status-list">
       {entries.map(([key,item])=>(
         <li key={key} className="maintenance-status-row">
           <div className="maintenance-status-main">
             <strong>{t(key==='backup'?'备份':key==='library'?'收藏更新':'站点更新')}</strong>
             <span className="muted tabular-num">{new Date(item.at).toLocaleString()}</span>
           </div>
           <span className={`maintenance-status-state${item.status==='completed'?'':' is-error'}`}>
             {t(item.status==='completed'?'已完成':'失败')}
           </span>
           {item.result?.updates?.length ? (
             <div className="tag-row" style={{flexBasis:'100%',margin:'6px 0 0'}}>
               {item.result.updates.map(update=>{
                 const href='/source/'+encodeURIComponent(update.entry.key);
                 return <a key={update.entry.key} className="chip" href={href} onClick={(e)=>navigateClick(e,navigate,href)}>
                   <span>{update.entry.key}</span>
                   <code className="meta-code-tag tabular-num">{update.entry.version}</code>
                 </a>;
               })}
             </div>
           ) : null}
         </li>
       ))}
     </ul> : !error ? <p className="muted">{t('暂无内容')}</p> : null}
     {error?<p role="status">{error}</p>:null}
     {files.length ? <ul className="maintenance-backup-files">{files.map(name=><li key={name}><a className="clickable-list-row" href={'/api/v1/maintenance/backups/'+encodeURIComponent(name)} download>{name}</a></li>)}</ul> : null}
   </div>
 </details>;
}
