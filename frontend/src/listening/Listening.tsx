import { useEffect, useRef, useState } from 'react';
import {
  IconArrowLeft, IconChevronLeft, IconChevronRight, IconHeadphones, IconFolderOpen, IconPlayerPlayFilled,
  IconPlayerPauseFilled, IconRepeat, IconVolume, IconVolumeOff, IconWaveSine, IconX, IconSearch, IconPlayerSkipBack,
} from '@tabler/icons-react';
import { body, json } from '../api/client';
import { choosePair, limitSelection, loadScene, loadSpectra, moveRange,
  type Pair, type Interval, type Pack, type PackChoice, type Track, type Spectra } from './model';
import { Axis, gradient, Plot, Scale, Spectrogram, Wave } from './Plots';
import { ListeningPlayer } from './player';
import './listening.css';

type Import = { path: string; scene: number; indices: number[] };
type Settings = { visible: boolean; edit: (spec: Import, at: number, interval: Interval, loop: boolean) => void; busy: boolean };
const number = (n: number) => String(n+1).padStart(2,'0');
const seconds = (t: number) => t.toFixed(3) + ' s';
const hz = (f: number) => f >= 1000 ? Number((f / 1000).toFixed(2)) + 'k' : Math.round(f);
const readable = (v: unknown): string => {
  if (Array.isArray(v)) return v.map(readable).join(' · ');
  if (v && typeof v === 'object') return Object.entries(v).map(([k,value]) => k+'  '+readable(value)).join(' · ');
  return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
};

function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  const fn = useRef(load); fn.current = load;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void fn.current(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({key, data});
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState({key, error: String(error)});
    });
    return () => controller.abort();
  }, [key]);
  return state?.key === key ? state : undefined;
}

function Loading({ error, label }: { error?: string; label: string }) {
  return <div className="lr-loading" role="status">{error ? '无法加载 · '+error : label+'…'}</div>;
}

export function Listening({ initial, close, ...settings }: Settings & { initial: string; close: () => void }) {
  const [path,setPath] = useState(() => initial || localStorage.getItem('vsr-listening-root') || '');
  const [root,setRoot] = useState(path);
  const [pick,setPick] = useState(!path);
  const [target,setTarget] = useState('');
  const [search,setSearch] = useState('');
  const library = useLoad<PackChoice[]>(root, signal => json('/listening/catalog',{...body({path:root}),signal}));
  const choices = library?.data;
  const current = choices?.find(p => p.root === target) ?? choices?.[0];
  const source = current?.root ?? '';
  const metadata = useLoad<Pack>(source, signal => json('/listening/pack',{...body({path:source}),signal}));
  useEffect(() => { if (choices) localStorage.setItem('vsr-listening-root',root); }, [choices,root]);
  return <div className="listen-room" hidden={!settings.visible} lang="zh-CN">
    <nav><div className="lr-wrap lr-nav">
      <div className="lr-brand"><IconHeadphones size={25}/> 对比试听 <span>VSR</span></div>
      <div className="lr-tools">
        <button onClick={() => setPick(!pick)} aria-expanded={pick}><IconFolderOpen size={17}/>试听包{choices && choices.length>1 && ' · '+choices.length}</button>
        <button form="lr-workbench" type="submit" disabled={settings.busy}
          onClick={event => { if (!event.currentTarget.form) close(); }}>
          <IconArrowLeft size={16}/>工作台
        </button>
      </div>
    </div></nav>
    <div className="lr-wrap">
      {(pick || library?.error) && <div className="lr-card lr-library">
        <form onSubmit={e => {
          e.preventDefault(); setTarget(''); setRoot(path.trim()); setSearch(''); setPick(false);
        }}>
          <input placeholder="粘贴试听包、manifest.json、场景目录或 WAV 的路径" aria-label="试听包路径" value={path} onChange={e=>setPath(e.target.value)}/>
          <button className="lr-primary" disabled={!path.trim()}>打开</button>
        </form>
        {choices && choices.length > 1 && <>
          <div className="lr-filter"><IconSearch size={16}/><input aria-label="搜索试听包" placeholder="按包名筛选" value={search} onChange={e=>setSearch(e.target.value)}/></div>
          <div className="lr-pack-list">{choices.filter(p=>p.name.toLowerCase().includes(search.toLowerCase())).map(p=>
            <button key={p.root} title={p.root} aria-pressed={p.root===source}
              onClick={() => { setTarget(p.root); setPick(false); }}>{p.name}</button>)}</div>
        </>}
      </div>}
      {!root && <div className="lr-empty"><IconWaveSine size={52}/><h1>打开一组试听音频</h1>
        <p>选择含场景清单 manifest.json 的目录，或从工作台的 Files 双击 comparison.toml。</p></div>}
      {root && (metadata?.data && current ? <Comparison key={root+source} choice={current} pack={metadata.data} {...settings} visible={settings.visible && !pick}/>
        : <Loading error={library?.error ?? metadata?.error} label="正在读取试听包"/>)}
    </div>
  </div>;
}

type Pick = { active:number; pair:Pair; dual:boolean; showSpectrum:boolean };
function Comparison({ choice, pack, ...settings }: Settings & { choice:PackChoice; pack:Pack }) {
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
      <span>{scenes.length} 个场景 · {config.conditions.length} 个条件</span>
    </div>
    <div className="lr-layout">
      <aside className="lr-card">
        <div className="lr-side-head"><strong>场景 <small>{shown.length}</small></strong>
          {references.length>1 && <select aria-label="筛选反射系数" value={filter} onChange={e=>{
            const value=e.target.value;
            setFilter(value);
            if (value && String(scene.r)!==value) setIndex(scenes.findIndex(s=>String(s.r)===value));
          }}><option value="">全部 r</option>{references.map(r=><option key={r} value={r}>r = {r}</option>)}</select>}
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
            <div><button aria-label="上一场景" disabled={at===0} onClick={()=>step(-1)}><IconChevronLeft size={18}/></button>
              <button aria-label="下一场景" disabled={at===shown.length-1} onClick={()=>step(1)}><IconChevronRight size={18}/></button></div>
          </div>
          {data?.data ? <Audition key={index} {...settings} pack={pack} tracks={data.data} index={index} path={choice.root}
            pick={pick} setPick={setPick} step={step} gain={gain} muted={muted} setGain={setGain} setMuted={setMuted}/> :
            <Loading error={data?.error} label="正在加载当前场景"/>}
        </div>
        <details className="lr-card lr-details">
          <summary>实验详情与来源</summary>
          <div>
            <p>{config.context}</p><p>{config.common}</p>
            <p>{readable(scene.speakers)} {scene.info}</p>
            {config.conditions.map(c=><section key={c.id}><strong>{c.label}</strong><p>{c.note} {c.description}</p><p>{readable(c.facts)}</p></section>)}
            {config.comparisons.map((item,i)=><section key={i}><strong>{item.title}</strong><p>{item.body}</p></section>)}
            {config.sections.map((item,i)=><section key={i}><strong>{item.title}</strong>{item.items.map((s,j)=><p key={j}>{s}</p>)}</section>)}
            <p>{config.selection}</p><p>{config.format}</p><p>{config.caption}</p><p>{config.provenance}</p>
            <p>{readable(pack.arms)}</p><p>{pack.base_hash}</p>
            {data?.data?.map((t,i)=><section key={t.file}><strong>{config.conditions[i].label} · {t.file}</strong>
              <p>{t.channels} ch · {t.sr} Hz · {t.frames} samples</p><p>{readable(t.source)}</p>
              <small>{t.sha256 ? 'SHA-256  '+t.sha256 : '未提供文件摘要'}</small></section>)}
          </div>
        </details>
      </main>
    </div>
  </>;
}

function Audition({ pack, tracks, index, path, visible, pick, setPick, step, gain, muted, setGain, setMuted, edit, busy }: Settings & {
  pack:Pack; tracks:Track[]; index:number; path:string; pick:Pick; setPick:(pick:Pick)=>void; step:(n:number)=>void;
  gain:number; muted:boolean; setGain:(v:number)=>void; setMuted:(v:boolean)=>void;
}) {
  const { active, pair, dual, showSpectrum } = pick;
  const conditions = pack.config.conditions;
  const extent = Math.max(...tracks.map(t=>t.duration));
  const maxHz = Math.max(...tracks.map(t=>t.sr))/2;
  const [time,setTime] = useState<Pair>([0,extent]);
  const [frequency,setFrequency] = useState<Pair>([0,maxHz]);
  const [hover,setHover] = useState<number | null>(null);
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
  function openWorkbench() {
    const indices=dual?[active,pair[0]===active?pair[1]:pair[0]]:[active];
    const at=now();
    pause();
    edit({path,scene:index,indices},at,region,loop);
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
  const swatch=(i:number)=>i===active?'#008474':'#9aaeb6';
  return <>
    <div className="lr-transport">
      <button className="lr-primary lr-round" aria-label={playing?'暂停':'播放'} onClick={toggle}>
        {playing?<IconPlayerPauseFilled size={17}/>:<IconPlayerPlayFilled size={17}/>}</button>
      <button aria-label="从头播放" title="Home" onClick={()=>play(active,loop && region?region[0]:0)}><IconPlayerSkipBack size={17}/></button>
      <span className="lr-clock">{position.toFixed(3)} <small>/ {duration.toFixed(3)} s</small></span>
      <button aria-pressed={loop} onClick={()=>repeat(!loop,region)} title="L"><IconRepeat size={17}/>循环</button>
      <span className="lr-spacer"/>
      <button aria-label={muted?'取消静音':'静音'} title="M" onClick={()=>setMuted(!muted)}>{muted?<IconVolumeOff size={17}/>:<IconVolume size={17}/>}</button>
      <input type="range" aria-label="试听音量" min={0} max={1} step=".01" value={gain} onChange={e=>{ setGain(e.target.valueAsNumber); setMuted(false); }}/>
      <button aria-pressed={dual} onClick={setDual}>A/B 对比</button>
      <button aria-pressed={showSpectrum} onClick={()=>{ setRequested(true); setPick({...pick,showSpectrum:!showSpectrum}); }}>
        <IconWaveSine size={17}/>频谱</button>
    </div>
    {region && <div className="lr-selection">选段 {seconds(region[0])} – {seconds(region[1])}
      <button onClick={()=>repeat(false,null)} title="Esc"><IconX size={14}/>清除</button></div>}
    {dual && <div className="lr-pickers">{pair.map((v,slot)=>
      <label key={slot}><button aria-pressed={v===active} onClick={()=>play(v)}>{slot?'B':'A'} <IconPlayerPlayFilled size={12}/></button>
        <select aria-label={slot?'B 条件':'A 条件'} value={v} onChange={e=>choose(slot,Number(e.target.value))}>
          {conditions.map((c,i)=><option key={c.id} value={i}>{c.label}</option>)}
        </select></label>)}</div>}
    <div className="lr-overview"><div className="lr-row lr-top"><small>{dual?'A / B 切换试听':'点击条件切换试听'}</small><Axis range={[0,extent]}/></div>
      <div className="lr-rows" ref={rows}>{displayed.map((i,slot)=>{
        const c=conditions[i],track=tracks[i];
        return <div key={c.id} className="lr-row lr-track" data-current={active===i}>
          <button className="lr-name" title={c.label+' · '+c.note} aria-pressed={active===i} onClick={()=>active===i && playing?pause():play(i)}>
            <span className="lr-num">{active===i && playing?<IconPlayerPauseFilled size={12}/>:dual?(slot?'B':'A'):c.label.startsWith(number(i)+' ')?<IconPlayerPlayFilled size={12}/>:number(i)}</span>
            <span><strong>{c.label}</strong><small>{c.note}</small></span>
          </button>
          <Plot {...plotProps} range={[0,extent]} label={'波形 '+c.label} choose={(t,end)=>select(i,t,end)}>
            <div className="lr-envelope" style={{width:track.duration/extent*100+'%'}}><Wave track={track} color={swatch(i)}/></div>
          </Plot>
        </div>;
      })}</div>
    </div>
    <form id="lr-workbench" className="lr-bottom" onSubmit={event=>{ event.preventDefault(); openWorkbench(); }}>
      <span title={conditions[active].note}>当前 · {conditions[active].label}</span>
      <button type="button" aria-expanded={help} onClick={()=>setHelp(!help)}>快捷键</button>
      <button type="submit" disabled={busy}>{dual?'编辑 A/B':'编辑当前音频'} ↗</button>
    </form>
    {help && <p className="lr-hint">空格 播放或暂停 · 1–9 切换条件 · A / B 切换对比 · ↑ ↓ 切换场景 · ← → 跳转一秒 · 拖动选段循环 · Esc 清除 · M 静音 · L 循环</p>}
    {showSpectrum && <section className="lr-spectrum">
      <div className="lr-spec-tools">
        <Scale label="时间" extent={extent} range={time} change={setTime}/>
        <Scale label="频率" extent={maxHz} range={frequency} change={setFrequency}/>
        <button disabled={!region} onClick={()=>{ if(region) setTime(region); }}>放大选段</button>
        <button onClick={()=>{setTime([0,extent]); setFrequency([0,maxHz]);}}>恢复全图</button>
      </div>
      {spectra?.data ? <>
        <div className="lr-spec-key"><span>{hover===null?'Shift + 拖动平移':seconds(hover)}</span>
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
              <Plot {...plotProps} range={time} label={'频谱 '+conditions[i].label} choose={(t,end)=>select(i,t,end)} pan={(x,y)=>{
                setTime(old=>moveRange(old,extent,(old[1]-old[0])*x));
                setFrequency(old=>moveRange(old,maxHz,(old[1]-old[0])*y));
              }}>
                <Spectrogram track={track} frame={grid} time={time} frequency={frequency}/>
              </Plot>
              <small>Hz</small><Axis range={time}/>
            </div>
          </div>;
        })}
        <small>同一场景共用色标。若 WAV 已分别归一化，颜色仅表示当前文件的电平。</small>
      </> : <Loading error={spectra?.error} label="正在计算同场景频谱"/>}
    </section>}
  </>;
}
