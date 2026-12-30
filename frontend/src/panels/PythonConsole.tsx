import { useLayoutEffect, useRef, useState } from 'react';
import { body, json } from '../api/client';
import { useText } from '../language';

const examples = {
  'RIR': 'h, sr = vsr.session.audio(0)\nvsr.rir.arrivals(h, sr=sr)["peaks"][:6]',
  'Arrivals': 'vsr.display_rir()',
  'STFT': 'vsr.display_rir(view="stft")',
  'Audio': 'h, sr = vsr.session.audio(0)\nvsr.display.audio(h * 0.5, sr=sr, name="−6 dB")',
  'Spectrogram': 'h, sr = vsr.session.audio(0)\ndb, *_ = vsr.dsp.stft_db(h[0], sr, n_fft=512, win_length=512, hop=32)\nvsr.display.spectrogram(db[0], sr=sr, hop=32, value_scale="db")',
  'Curve': 'h, sr = vsr.session.audio(0)\nt = np.arange(h.shape[1]) / sr\nvsr.display.curve(t, np.abs(h), name="|h|")',
  'Events': 'h, sr = vsr.session.audio(0)\np = vsr.rir.arrivals(h, sr=sr)["peaks"]\nvsr.display.events([(a["sample"]/sr, (a["sample"]+1)/sr, str(a["sample"])) for a in p])',
};

export function PythonConsole({ capability, hidden }: { capability: string; hidden: boolean }) {
  const t = useText();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState(examples.RIR);
  const [log, setLog] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [position, setPosition] = useState(0);
  const output = useRef<HTMLPreElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const epoch = useRef(0);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const observer = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--console-height', node.offsetHeight + 'px'));
    observer.observe(node);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--console-height'); };
  }, []);
  useLayoutEffect(() => { if (output.current) output.current.scrollTop = output.current.scrollHeight; }, [log, open]);
  const headers = { 'X-VSR-Console': capability, 'Content-Type': 'application/json' };
  async function execute(reset: boolean) {
    if (!reset && (busy || !source.trim())) return;
    if (reset && !confirm(t('Stop Python and clear all console variables?'))) return;
    const id = ++epoch.current;
    setBusy(true);
    try {
      if (reset) {
        await json('/console', { method: 'DELETE', headers });
        setLog(''); setHistory([]); setPosition(0);
      } else {
        setHistory(old => [...old, source]); setPosition(history.length + 1);
        setLog(old => old + 'In [' + (history.length + 1) + ']  ' + source + '\n');
        const result = await json<{ output: string }>('/console', { ...body({ source }), headers });
        if (id === epoch.current) setLog(old => (old + result.output + '\n').slice(-131072));
      }
    } catch (error) {
      if (id === epoch.current) setLog(old => old + String(error) + '\n');
    } finally {
      if (id === epoch.current) setBusy(false);
    }
  }
  return <div hidden={hidden} ref={panel} className="python-panel">
    <div className="python-actions">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} IPython</button>
      <span>{t('Local Python · Full file access')}</span>
      {open && <><select aria-label={t('Examples')} value="" onChange={e => setSource(examples[e.target.value as keyof typeof examples])}>
        <option value="" disabled>{t('Examples')}</option>
        {Object.keys(examples).map(key => <option key={key}>{key}</option>)}
      </select><button disabled={busy || !source.trim()} onClick={() => void execute(false)}>
        {busy ? t('Running…') : t('Run cell')} · ⇧ Enter</button>
        <button onClick={() => void execute(true)}>{t('Restart Python')}</button></>}
      <small>vsr · np</small>
    </div>
    {open && <div className="python-cell">
      <textarea spellCheck={false} aria-label={t('Python code')} value={source} onChange={e => setSource(e.target.value)}
        onKeyDown={e => {
          if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void execute(false); }
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            const next = Math.max(0, Math.min(history.length, position + (e.key === 'ArrowUp' ? -1 : 1)));
            setPosition(next); setSource(next === history.length ? '' : history[next]);
          }
        }} />
      <pre ref={output} role="log">{log || t('Run a cell with Shift+Enter. Alt+↑/↓ recalls history.')}</pre>
    </div>}
  </div>;
}
