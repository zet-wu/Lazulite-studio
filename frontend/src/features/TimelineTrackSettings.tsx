import {useRef} from 'react';
import {useTranslation} from 'react-i18next';
import {DEFAULT_TRACK_ORDER, timelineLayers, useTimelineTrackOrder, useTimelineVisibility, type TimelineTrack} from '../adapters/timeline-preferences';
import {IconButton} from '../shared/Controls';
import {SettingToggle} from '../shared/SettingsFields';
import styles from './editor/studio-settings.module.css';

export function TimelineTrackSettings() {
 const {t}=useTranslation();
 const [order,save]=useTimelineTrackOrder();
 const [visible,setVisible]=useTimelineVisibility();
 const dragged=useRef<TimelineTrack|null>(null);
 const move=(id:TimelineTrack,to:number)=>{
  const next=order.filter(key=>key!==id);next.splice(to,0,id);save(next);
 };
 return <section aria-label={t('media.layers')}>
  <div className={styles.trackHeading}><h3>{t('media.layers')}</h3><button data-role="secondary" onClick={()=>save(DEFAULT_TRACK_ORDER)}>{t('settings.trackOrderReset')}</button></div>
  <ol className={styles.trackCards}>{order.map((id,index)=>{
   const name=t(timelineLayers[id]);
   return <li key={id} className={styles.trackCard} data-track-id={id} onDragOver={event=>{if(dragged.current){event.preventDefault();event.dataTransfer.dropEffect='move';}}} onDrop={event=>{event.preventDefault();if(dragged.current)move(dragged.current,index);dragged.current=null;}}>
    <div className={styles.trackControls}>
     <button type="button" data-role="inline" className={styles.trackGrip} aria-label={t('settings.reorderTrack',{track:name})} draggable onDragStart={event=>{dragged.current=id;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',id);}} onDragEnd={()=>{dragged.current=null;}} onKeyDown={event=>{const delta=event.key==='ArrowUp'?-1:event.key==='ArrowDown'?1:0;if(delta){event.preventDefault();if(index+delta>=0&&index+delta<order.length)move(id,index+delta);}}}><svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true">{[4,9].flatMap(x=>[4,9,14].map(y=><circle key={`${x}:${y}`} cx={x} cy={y} r="1" fill="currentColor"/>))}</svg></button>
     <span className={styles.trackName}>{name}{(id==='energy'||id==='segments')&&<small>{t('editor.audio')}</small>}</span>
     <IconButton icon="up" data-role="inline" label={t('settings.moveTrackUp',{track:name})} disabled={index===0} onClick={()=>move(id,index-1)}/>
     <IconButton icon="down" data-role="inline" label={t('settings.moveTrackDown',{track:name})} disabled={index===order.length-1} onClick={()=>move(id,index+1)}/>
     <SettingToggle label={name} checked={visible[id]} onChange={value=>setVisible(id,value)}/>
    </div>
    {id==='expanded'&&<div className={styles.trackChildren}>{(['word','ruby','romanization'] as const).map(key=><label key={key}><input type="checkbox" checked={visible[key]} onChange={event=>setVisible(key,event.target.checked)}/>{t(timelineLayers[key])}</label>)}</div>}
   </li>;
  })}</ol>
 </section>;
}
