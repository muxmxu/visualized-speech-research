import { LanguageSwitch, useLanguage, useText } from '../language';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  IconArrowLeft, IconChevronLeft, IconChevronRight, IconHeadphones, IconFolderOpen, IconPlayerPlayFilled,
  IconPlayerPauseFilled, IconRepeat, IconVolume, IconVolumeOff, IconWaveSine, IconX, IconSearch, IconPlayerSkipBack,
} from '@tabler/icons-react';
import { ApiError, body, json } from '../api/client';
import { choosePair, factKeys, isRecord, limitSelection, loadScene, loadSpectra, moveRange, probe, zoomRange,
  type Pair, type Interval, type Pack, type PackChoice, type Scene, type Track, type Spectra } from './model';
import { Axis, gradient, Plot, Scale, Spectrogram, Wave } from './Plots';
import { ListeningPlayer } from './player';
import './listening.css';

type Import = { path: string; scene: number; indices: number[] };
// `edit` and `close` are absent on the shared read-only page.
type Settings = { visible: boolean; edit?: (spec: Import, at: number, interval: Interval, loop: boolean) => void; busy?: boolean };
const number = (n: number) => String(n+1).padStart(2,'0');
const seconds = (t: number) => t.toFixed(3) + ' s';
const hz = (f: number) => f >= 1000 ? Number((f / 1000).toFixed(2)) + 'k' : Math.round(f);
const readable = (v: unknown): string => {
  if (Array.isArray(v)) return v.map(readable).join(' · ');
  if (v && typeof v === 'object') return Object.entries(v).map(([k,value]) => k+'  '+readable(value)).join(' · ');
  return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
};

function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string; status?: number }>();
  const fn = useRef(load); fn.current = load;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void fn.current(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({key, data});
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState({key, error: String(error), status: error instanceof ApiError ? error.status : undefined});
    });
    return () => controller.abort();
  }, [key]);
  return state?.key === key ? state : undefined;
}

function Loading({ error, label }: { error?: string; label: string }) {
  const t = useText('zh');
  return <div className="lr-loading" role="status">{error ? t('Could not load')+' · '+error : label+'…'}</div>;
}

export function Listening({ initial, close, ...settings }: Settings & { initial: string; close?: () => void }) {
  const t = useText('zh');
  const language = useLanguage() ?? 'zh';
  const shared = !close;
  const [path,setPath] = useState(() => initial || (shared ? '' : localStorage.getItem('vsr-listening-root') ?? ''));
  const [root,setRoot] = useState(path);
  const [pick,setPick] = useState(!path);
  const [target,setTarget] = useState(shared ? initial : '');
  const [search,setSearch] = useState('');
  const library = useLoad<PackChoice[]>(shared ? 'shared' : root, signal => json('/listening/catalog',shared ? {signal} : {...body({path:root}),signal}));
  const choices = library?.data;
  const current = choices?.find(p => p.root === target) ?? choices?.[0];
  // The shared page opens a linked pack without waiting for the catalog, which queries other nodes.
  const source = shared ? target : current?.root ?? '';
  const name = shared ? source.slice(source.lastIndexOf('/')+1) : current?.name ?? '';
  const choice = shared ? {root:source,name} : current;
  const metadata = useLoad<Pack>(source, signal => json('/listening/pack',{...body({path:source}),signal}));
  const unshared = metadata?.status === 404;
  const nodes = new Set(choices?.flatMap(p => p.node ?? [])).size;
  const count = choices?.filter(p => !p.error).length ?? 0;
  const title = metadata?.data ? metadata.data.config.title || name : '';
  useEffect(() => { if (choices && !shared) localStorage.setItem('vsr-listening-root',root); }, [choices,root,shared]);
  useEffect(() => {
    if (!title || !settings.visible) return;
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title,settings.visible]);
  function open(choice: PackChoice) {
    if (choice.url) { location.assign(choice.url); return; }
    setTarget(choice.root); setPick(false);
    if (shared) history.replaceState(null,'','#'+new URLSearchParams({listen:choice.root}).toString());
  }
  return <div className="listen-room" hidden={!settings.visible} lang={language === 'zh' ? 'zh-CN' : 'en'}>
    <nav><div className="lr-wrap lr-nav">
      <div className="lr-brand"><IconHeadphones size={25}/> {t('Listening comparison')} <span>VSR</span></div>
      <div className="lr-tools">
        <LanguageSwitch initial="zh" />
        <button onClick={() => setPick(!pick)} aria-expanded={pick}><IconFolderOpen size={17}/>{t('Packs')}{count>1 && ' · '+count}</button>
        {close && <button form="lr-workbench" type="submit" disabled={settings.busy}
          onClick={event => { if (!event.currentTarget.form) close(); }}>
          <IconArrowLeft size={16}/>{t('Workbench')}
        </button>}
      </div>
    </div></nav>
    <div className="lr-wrap">
      {(pick || unshared || (!shared && library?.error)) && <div className="lr-card lr-library">
        {!shared && <form onSubmit={e => {
          e.preventDefault(); setTarget(''); setRoot(path.trim()); setSearch(''); setPick(false);
        }}>
          <input placeholder={t('Paste a pack, manifest.json, scene directory or WAV path')} aria-label={t('Pack path')} value={path} onChange={e=>setPath(e.target.value)}/>
          <button className="lr-primary" disabled={!path.trim()}>{t('Open')}</button>
        </form>}
        {shared && !choices && <Loading error={library?.error} label={t('Reading pack list')}/>}
        {shared && choices?.length === 0 && <p>{t('No packs are shared yet.')}</p>}
        {choices && choices.length > (shared ? 0 : 1) && <>
          <div className="lr-filter"><IconSearch size={16}/><input aria-label={t('Search packs')} placeholder={t('Filter by name')} value={search} onChange={e=>setSearch(e.target.value)}/></div>
          <div className="lr-pack-list">{choices.filter(p=>p.name.toLowerCase().includes(search.toLowerCase())).map(p=>
            <button key={(p.url ?? p.root)+p.name} title={p.error ?? p.root} disabled={!!p.error} aria-pressed={!p.url && p.root===source}
              onClick={() => open(p)}>{p.name}{nodes>1 && p.node && <small> · {p.node}</small>}{p.error && <small> · {t('Unreachable')}</small>}</button>)}</div>
        </>}
      </div>}
      {!shared && !root && <div className="lr-empty"><IconWaveSine size={52}/><h1>{t('Open a listening pack')}</h1>
        <p>{t('Choose a folder containing manifest.json or double-click comparison.toml in the workbench Files panel.')}</p></div>}
      {(shared ? source : root) && (unshared ? <div className="lr-empty" role="status">{t('This pack is not shared')}</div>
        : metadata?.data && choice ? <Comparison key={root+source} choice={choice} pack={metadata.data} {...settings} visible={settings.visible && !pick}/>
        : <Loading error={(shared ? undefined : library?.error) ?? metadata?.error} label={t('Reading pack')}/>)}
    </div>
  </div>;
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return <section><h2>{title}</h2>{children}</section>;
}

function Fields({ label, fields }: { label: string; fields: Record<string, unknown> }) {
  const entries = Object.entries(fields);
  return entries.length > 0 && <><strong>{label}</strong>{entries.map(([key,value])=><p key={key}>{key+'  '+readable(value)}</p>)}</>;
}

const sceneKeys = ['dir','sample_id','r','speakers','info'];
function Details({ pack, scene, tracks }: { pack: Pack; scene: Scene; tracks?: Track[] }) {
  const t = useText('zh');
  const {config,arms,extra} = pack;
  const keys = factKeys(config.conditions);
  const label = (id: string) => config.conditions.find(c=>c.id===id)?.label ?? id;
  return <details className="lr-card lr-details">
    <summary>{t('Experiment details and sources')}</summary>
    <div>
      {config.context && <Block title={t('Background')}><p>{config.context}</p></Block>}
      {config.common && <Block title={t('Held constant')}><p>{config.common}</p></Block>}
      <Block title={t('Conditions')}>
        <p>{config.caption}</p>
        {config.conditions.map(c=><div key={c.id}><strong>{c.label}</strong><p>{c.note} {c.description}</p>
          {!isRecord(c.facts) && <p>{readable(c.facts)}</p>}</div>)}
        {keys.length > 0 && <div className="lr-facts"><table>
          <thead><tr><td/>{config.conditions.map(c=><th key={c.id} scope="col">{c.label}</th>)}</tr></thead>
          <tbody>{keys.map(key=><tr key={key}><th scope="row">{key}</th>{config.conditions.map(c=>
            <td key={c.id}>{(isRecord(c.facts) && readable(c.facts[key])) || t('Unknown')}</td>)}</tr>)}</tbody>
        </table></div>}
      </Block>
      {config.comparisons.length > 0 && <Block title={t('Comparisons')}>{config.comparisons.map((item,i)=>
        <div key={i}><strong>{item.title}</strong><p>{item.body}</p></div>)}</Block>}
      {config.sections.map((item,i)=><Block key={i} title={item.title}>{item.items.map((s,j)=><p key={j}>{s}</p>)}</Block>)}
      <Block title={t('Scene selection')}><p>{config.selection}</p><p>{readable(scene.speakers)} {scene.info}</p></Block>
      {config.format && <Block title={t('Audio format')}><p>{config.format}</p></Block>}
      <Block title={t('Provenance')}>
        <p>{config.provenance}</p>
        {isRecord(arms) ? Object.entries(arms).map(([id,value])=><div key={id}><strong>{label(id)}</strong><p>{readable(value)}</p></div>)
          : <p>{readable(arms)}</p>}
        {pack.base_hash && <p>{t('Frozen BSS')} SHA-256  {pack.base_hash}</p>}
        {tracks?.map((track,i)=><div key={track.file}><strong>{config.conditions[i].label} · {track.file}</strong>
          <p>{track.channels} {t('ch')} · {track.sr} Hz · {track.frames} {t('samples')}</p><p>{readable(track.source)}</p>
          <small>{track.sha256 ? 'SHA-256  '+track.sha256 : t('No file digest provided')}</small></div>)}
      </Block>
      <details><summary>{t('Other manifest records')}</summary>
        <Fields label={t('Manifest')} fields={extra}/>
        <Fields label={t('Current scene')} fields={Object.fromEntries(Object.entries(scene).filter(([key])=>!sceneKeys.includes(key)))}/>
        {tracks?.map((track,i)=><Fields key={track.file} label={config.conditions[i].label} fields={track.extra}/>)}
      </details>
    </div>
  </details>;
}

type Pick = { active:number; pair:Pair; dual:boolean; showSpectrum:boolean };
function Comparison({ choice, pack, ...settings }: Settings & { choice:PackChoice; pack:Pack }) {
  const t = useText('zh');
  const {config,scenes}=pack;
  const [index,setIndex]=useState(choice.scene ?? 0);
  const [filter,setFilter]=useState('');
  const [pick,setPick]=useState<Pick>({active:choice.condition ?? 0,pair:[0,1],dual:false,showSpectrum:false});
  const [gain,setGain]=useState(1);
  const [muted,setMuted]=useState(false);
  const scene=scenes[index];
  const data=useLoad(String(index),signal=>loadScene(choice.root,index,signal));
  const references = [...new Set(scenes.flatMap(s=>s.r===null?[]:[String(s.r)]))].sort();
  const shown=scenes.map((s,i)=>({s,i})).filter(({s})=>!filter || String(s.r)===filter);
  const at=shown.findIndex(item=>item.i===index);
  const step=(by:number) => { const item=shown.at(at+by); if (at+by>=0 && item) setIndex(item.i); };
  useEffect(()=>{
    const selected=document.querySelector('.lr-scenes [aria-current=true]');
    selected?.scrollIntoView({block:'nearest'});
  },[index]);
  return <>
    <div className="lr-title">
      <div><h1>{config.title || choice.name}</h1>{config.question && <p>{config.question}</p>}</div>
      <span>{scenes.length} {t(scenes.length === 1 ? 'scene' : 'scenes')} · {config.conditions.length} {t(config.conditions.length === 1 ? 'condition' : 'conditions')}</span>
    </div>
    <div className="lr-layout">
      <aside className="lr-card">
        <div className="lr-side-head"><strong>{t('Scenes')} <small>{shown.length}</small></strong>
          {references.length>1 && <select aria-label={t('Filter by reflection coefficient')} value={filter} onChange={e=>{
            const value=e.target.value;
            setFilter(value);
            if (value && String(scene.r)!==value) setIndex(scenes.findIndex(s=>String(s.r)===value));
          }}><option value="">{t('All r')}</option>{references.map(r=><option key={r} value={r}>r = {r}</option>)}</select>}
        </div>
        <div className="lr-scenes">{shown.map(({s,i})=>
          <button key={s.dir} aria-current={i===index} title={s.sample_id || s.dir} onClick={()=>setIndex(i)}>
            <small>{number(i)}</small><span>{s.sample_id || s.dir}</span>{s.r!==null && <em>{s.r}</em>}
          </button>)}</div>
      </aside>
      <main>
        <div className="lr-card">
          <div className="lr-summary">
            <div><b>{number(index)}</b> <strong>{scene.sample_id || scene.dir}</strong>
              {scene.r!==null && <small>r = {scene.r}</small>}</div>
            <div><button aria-label={t('Previous scene')} disabled={at===0} onClick={()=>step(-1)}><IconChevronLeft size={18}/></button>
              <button aria-label={t('Next scene')} disabled={at===shown.length-1} onClick={()=>step(1)}><IconChevronRight size={18}/></button></div>
          </div>
          {data?.data ? <Audition key={index} {...settings} pack={pack} tracks={data.data} index={index} path={choice.root}
            pick={pick} setPick={setPick} step={step} gain={gain} muted={muted} setGain={setGain} setMuted={setMuted}/> :
            <Loading error={data?.error} label={t('Loading scene')}/>}
        </div>
        <Details pack={pack} scene={scene} tracks={data?.data}/>
      </main>
    </div>
  </>;
}

function Audition({ pack, tracks, index, path, visible, pick, setPick, step, gain, muted, setGain, setMuted, edit, busy }: Settings & {
  pack:Pack; tracks:Track[]; index:number; path:string; pick:Pick; setPick:(pick:Pick)=>void; step:(n:number)=>void;
  gain:number; muted:boolean; setGain:(v:number)=>void; setMuted:(v:boolean)=>void;
}) {
  const t = useText('zh');
  const { active, pair, dual, showSpectrum } = pick;
  const conditions = pack.config.conditions;
  const extent = Math.max(...tracks.map(t=>t.duration));
  const maxHz = Math.max(...tracks.map(t=>t.sr))/2;
  const [time,setTime] = useState<Pair>([0,extent]);
  const [frequency,setFrequency] = useState<Pair>([0,maxHz]);
  const [hover,setHover] = useState<number | null>(null);
  const [pointed,setPointed] = useState<{ y: number; channels: number } | null>(null);
  const [region,setRegion] = useState<Interval>(null);
  const [loop,setLoop] = useState(false);
  const [position,setPosition] = useState(0);
  const [playing,setPlaying] = useState(false);
  const [help,setHelp] = useState(false);
  const player = useRef<ListeningPlayer | null>(null);
  const [requested,setRequested]=useState(showSpectrum);
  const spectra = useLoad<Spectra>(requested?'spectra':'',signal=>loadSpectra(path,index,signal));
  const duration=tracks[active].duration;
  const now=() => playing && player.current ? player.current.position : position;
  function play(i:number, at=now(), target=region, repeat=loop) {
    const track = tracks[i];
    const limited=limitSelection(target,track.duration);
    const looping=repeat && (!target || !!limited);
    setRegion(limited); setLoop(looping);
    const next = dual && !pair.includes(i) ? choosePair(pair,1,i) : pair;
    setPick({...pick, active:i, pair:next});
    player.current ??= new ListeningPlayer((t, running) => { setPosition(t); setPlaying(running); });
    player.current.level(muted?0:gain);
    player.current.play(track, at, looping ? limited ?? [0,track.duration] : null);
  }
  function pause() {
    setPosition(now()); player.current?.stop(); setPlaying(false);
  }
  function openWorkbench(send: NonNullable<Settings['edit']>) {
    const indices=dual?[active,pair[0]===active?pair[1]:pair[0]]:[active];
    const at=now();
    pause();
    send({path,scene:index,indices},at,region,loop);
  }
  function toggle() { if (playing) pause(); else play(active); }
  function seek(at:number) {
    const t=Math.max(0,Math.min(duration,at));
    const clear=region && (t<region[0] || t>=region[1]);
    if (clear) { setRegion(null); setLoop(false); }
    if (playing) play(active,t,clear?null:region,clear?false:loop);
    else setPosition(t);
  }
  function select(i:number,start:number,end?:number) {
    const t=tracks[i].duration;
    if (start>=t) return;
    if (end!==undefined && end>start) play(i,start,[start,Math.min(end,t)],true);
    else {
      const clear=region && (start<region[0] || start>=region[1]);
      play(i,start,clear?null:region,clear?false:loop);
    }
  }
  function repeat(next:boolean, range:Interval) {
    setLoop(next); setRegion(range);
    if (playing) play(active,now(),range,next);
    else if (next && range && (position<range[0] || position>=range[1])) setPosition(range[0]);
  }
  function setDual() {
    const next:Pair=pair.includes(active)?pair:[active,pair[1]];
    setPick({...pick,dual:!dual,pair:next});
  }
  function choose(slot:number,i:number) {
    const next=choosePair(pair,slot,i);
    if (next.includes(active)) { setPick({...pick,pair:next}); return; }
    if (playing) play(i);
    else {
      setRegion(limitSelection(region,tracks[i].duration));
      setPosition(Math.min(position,tracks[i].duration));
    }
    setPick({...pick,pair:next,active:i});
  }
  useEffect(()=>()=>player.current?.dispose(),[]);
  useEffect(()=>{ if (!visible) pause(); }, [visible]);
  useEffect(()=>{ player.current?.level(muted?0:gain); },[gain,muted]);
  useEffect(()=>{
    if (!visible) return;
    const keys=(event:KeyboardEvent)=>{
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const key=event.key.toLowerCase();
      if (event.target instanceof HTMLSelectElement && ['arrowup','arrowdown','arrowleft','arrowright',' '].includes(key)) return;
      if (event.target instanceof HTMLInputElement && key.startsWith('arrow')) return;
      const actions:Record<string,()=>void>={
        ' ':toggle, l:()=>repeat(!loop,region), escape:()=>repeat(false,null),
        m:()=>setMuted(!muted), home:()=>play(active,region && loop?region[0]:0),
        arrowup:()=>step(-1), arrowdown:()=>step(1), arrowleft:()=>seek(now()-1), arrowright:()=>seek(now()+1),
        '?':()=>setHelp(!help),
      };
      if (dual) { actions.a=()=>play(pair[0]); actions.b=()=>play(pair[1]); }
      if (/^[1-9]$/.test(key) && Number(key)<=tracks.length) actions[key]=()=>play(Number(key)-1);
      if (Object.hasOwn(actions,key)) {
        event.preventDefault();
        if (!event.repeat || key.startsWith('arrow')) actions[key]();
      }
    };
    window.addEventListener('keydown',keys);
    return ()=>window.removeEventListener('keydown',keys);
  });
  const displayed=dual?pair:tracks.map((_,i)=>i);
  const focus=dual?pair:[active];
  const plotProps={position,region,hover,onHover:setHover};
  const rows=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const list=rows.current as HTMLDivElement;
    const current=list.querySelector('[data-current=true]') as HTMLElement;
    const bounds=list.getBoundingClientRect(), row=current.getBoundingClientRect();
    if(row.top<bounds.top) list.scrollTop+=row.top-bounds.top;
    else if(row.bottom>bounds.bottom) list.scrollTop+=row.bottom-bounds.bottom;
  },[active,dual]);
  const reading=hover!==null && pointed ? probe(pointed.y,pointed.channels,frequency) : null;
  const swatch=(i:number)=>i===active?'#008474':'#9aaeb6';
  return <>
    <div className="lr-transport">
      <button className="lr-primary lr-round" aria-label={playing?t('Pause'):t('Play')} onClick={toggle}>
        {playing?<IconPlayerPauseFilled size={17}/>:<IconPlayerPlayFilled size={17}/>}</button>
      <button aria-label={t('Play from start')} title="Home" onClick={()=>play(active,loop && region?region[0]:0)}><IconPlayerSkipBack size={17}/></button>
      <span className="lr-clock">{position.toFixed(3)} <small>/ {duration.toFixed(3)} s</small></span>
      <button aria-pressed={loop} onClick={()=>repeat(!loop,region)} title="L"><IconRepeat size={17}/>{t('Loop')}</button>
      <span className="lr-spacer"/>
      <button aria-label={muted?t('Unmute'):t('Mute')} title="M" onClick={()=>setMuted(!muted)}>{muted?<IconVolumeOff size={17}/>:<IconVolume size={17}/>}</button>
      <input type="range" aria-label={t('Listening volume')} min={0} max={1} step=".01" value={gain} onChange={e=>{ setGain(e.target.valueAsNumber); setMuted(false); }}/>
      <button aria-pressed={dual} onClick={setDual}>{t('Compare A/B')}</button>
      <button aria-pressed={showSpectrum} onClick={()=>{ setRequested(true); setPick({...pick,showSpectrum:!showSpectrum}); }}>
        <IconWaveSine size={17}/>{t('Spectrogram')}</button>
    </div>
    {region && <div className="lr-selection">{t('Selection')} {seconds(region[0])} – {seconds(region[1])}
      <button onClick={()=>repeat(false,null)} title="Esc"><IconX size={14}/>{t('Clear')}</button></div>}
    {dual && <div className="lr-pickers">{pair.map((v,slot)=>
      <label key={slot}><button aria-pressed={v===active} onClick={()=>play(v)}>{slot?'B':'A'} <IconPlayerPlayFilled size={12}/></button>
        <select aria-label={slot?t('Condition B'):t('Condition A')} value={v} onChange={e=>choose(slot,Number(e.target.value))}>
          {conditions.map((c,i)=><option key={c.id} value={i}>{c.label}</option>)}
        </select></label>)}</div>}
    <div className="lr-overview"><div className="lr-row lr-top"><small>{dual?t('Switch between A and B'):t('Select a condition to listen')}</small><Axis range={[0,extent]}/></div>
      <div className="lr-rows" ref={rows}>{displayed.map((i,slot)=>{
        const c=conditions[i],track=tracks[i];
        return <div key={c.id} className="lr-row lr-track" data-current={active===i}>
          <button className="lr-name" title={c.label+' · '+c.note} aria-pressed={active===i} onClick={()=>active===i && playing?pause():play(i)}>
            <span className="lr-num">{active===i && playing?<IconPlayerPauseFilled size={12}/>:dual?(slot?'B':'A'):c.label.startsWith(number(i)+' ')?<IconPlayerPlayFilled size={12}/>:number(i)}</span>
            <span><strong>{c.label}</strong><small>{c.note}</small></span>
          </button>
          <Plot {...plotProps} range={[0,extent]} label={t('Waveform') + ' '+c.label} choose={(t,end)=>select(i,t,end)}>
            <div className="lr-envelope" style={{width:track.duration/extent*100+'%'}}><Wave track={track} color={swatch(i)}/></div>
          </Plot>
        </div>;
      })}</div>
    </div>
    <form id="lr-workbench" className="lr-bottom" onSubmit={edit && (event=>{ event.preventDefault(); openWorkbench(edit); })}>
      <span title={conditions[active].note}>{t('Current')} · {conditions[active].label}</span>
      <button type="button" aria-expanded={help} onClick={()=>setHelp(!help)}>{t('Shortcuts')}</button>
      {edit && <button type="submit" disabled={busy}>{dual?t('Edit A/B'):t('Edit current audio')} ↗</button>}
    </form>
    {help && <p className="lr-hint">{t('Space play or pause · 1–9 select condition · A / B compare · ↑ ↓ change scene · ← → skip one second · Drag to loop · Esc clear · M mute · L loop')} · {t('On the spectrogram, ⌘/Ctrl + wheel zooms time and Shift + wheel zooms frequency')}</p>}
    {showSpectrum && <section className="lr-spectrum">
      <div className="lr-spec-tools">
        <Scale label={t('Time')} extent={extent} range={time} change={setTime}/>
        <Scale label={t('Frequency')} extent={maxHz} range={frequency} change={setFrequency} anchor={0}/>
        <button disabled={!region} onClick={()=>{ if(region) setTime(region); }}>{t('Zoom to selection')}</button>
        <button onClick={()=>{setTime([0,extent]); setFrequency([0,maxHz]);}}>{t('Reset view')}</button>
      </div>
      {spectra?.data ? <>
        <div className="lr-spec-key"><span className="lr-reading">{hover===null?t('Shift + drag to pan'):seconds(hover)}
          {reading && ' · '+hz(reading.hz)+' Hz · '+reading.channel}</span>
          <span>{spectra.data.high-80} <i style={{background:gradient}}/> {spectra.data.high} dBFS</span>
        </div>
        {focus.map((i,k)=>{
          const track=tracks[i], grid=(spectra.data as Spectra).grids[String(i)];
          const fft=(grid.shape[1]-1)*2;
          return <div key={i} className="lr-group">
            <div><button aria-pressed={active===i} onClick={()=>play(i)}><IconPlayerPlayFilled size={13}/>{dual?(k?'B · ':'A · '):''}{conditions[i].label}</button>
              <small>{track.sr} Hz · Hann {fft} · FFT {fft} · hop {fft/4}</small></div>
            <div className="lr-grid">
              <div className="lr-freq">{Array.from({length:track.channels},(_,c)=>
                <span key={c}>{hz(frequency[1])}<b>{track.channels===1?'Mono':c?'R':'L'}</b>{hz(frequency[0])}</span>)}</div>
              <Plot {...plotProps} range={time} label={t('Spectrogram')+' '+conditions[i].label} choose={(t,end)=>select(i,t,end)}
                onHover={(t,y)=>{ setHover(t); setPointed(t===null?null:{y,channels:track.channels}); }}
                zoom={(vertical,factor,anchor)=>vertical ? setFrequency(old=>zoomRange(old,maxHz,factor,0))
                  : setTime(old=>zoomRange(old,extent,factor,anchor))}
                pan={(x,y)=>{
                setTime(old=>moveRange(old,extent,(old[1]-old[0])*x));
                setFrequency(old=>moveRange(old,maxHz,(old[1]-old[0])*y));
              }}>
                <Spectrogram track={track} frame={grid} time={time} frequency={frequency}/>
              </Plot>
              <small>Hz</small><Axis range={time}/>
            </div>
          </div>;
        })}
        <small>{t('All tracks in this scene share a color scale. If WAV files were normalized separately, colors reflect each file’s own levels.')}</small>
      </> : <Loading error={spectra?.error} label={t('Computing scene spectrograms')}/>}
    </section>}
  </>;
}
