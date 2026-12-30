import { useEffect, useRef, useState } from 'react';
import { request } from '../api/client';
import { decodeFrame, type FrameArray } from '../api/frame';
import type { Lane } from '../api/types';
import { useText } from '../language';
import { colorLut } from '../render/colormap';
import { frameValue, type SpectralFrame, type SpectralGrid } from '../render/spectrogram';

const magma = colorLut('magma');
type Point = { time: number; hz: number };

function Spectrum({ lane, channel, fft, hop, range, duration, pin, select }: {
  lane: Lane; channel: number; fft: number; hop: number; range: number; duration: number;
  pin: Point | null; select: (point: Point) => void;
}) {
  const t = useText();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [grid, setGrid] = useState<SpectralFrame>();
  const [error, setError] = useState('');
  const nyquist = lane.sr / 2;
  const query = new URLSearchParams({
    channel: String(channel), t0: String(lane.offset), t1: String(lane.offset + lane.samples/lane.sr),
    n_fft: String(fft), hop: String(hop), window: 'hann', window_param: '0', win_length: String(fft),
    mode: 'stft', yscale: 'linear', f_lo: '0', f_hi: String(nyquist), height: String(fft/2+1), width: '2048',
  }).toString();
  useEffect(() => {
    const ctrl = new AbortController();
    setGrid(undefined); setError('');
    void request('/lanes/' + lane.id + '/spectrogram?' + query, {signal: ctrl.signal})
      .then(response => response.arrayBuffer()).then(buffer => {
        if (ctrl.signal.aborted) return;
        const { header, arrays } = decodeFrame(buffer);
        setGrid({ ...header as unknown as SpectralGrid, dtype: 'f16', data: (arrays as FrameArray).data as Uint16Array });
      }).catch((err: unknown) => { if (!ctrl.signal.aborted) setError(String(err)); });
    return () => ctrl.abort();
  }, [query, lane.id, lane.version]);
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!ctx || !element || !grid) return;
    // The server supplies calibrated dB. Map its exact frame centers to the shared time axis.
    element.width = grid.cols; element.height = grid.rows;
    const image = ctx.createImageData(grid.cols, grid.rows);
    for (let row=0; row<grid.rows; row++) for (let col=0; col<grid.cols; col++) {
      const db = frameValue(grid, row, col) - grid.lane_db_max;
      const index = Math.max(0, Math.min(255, Math.round(255 * (1 + db / range)))) * 4;
      const pixel = ((grid.rows - 1 - row) * grid.cols + col) * 4;
      image.data[pixel] = magma[index]; image.data[pixel + 1] = magma[index + 1];
      image.data[pixel + 2] = magma[index + 2]; image.data[pixel + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }, [grid, range]);
  const column = grid && pin ? Math.round((pin.time + lane.offset - grid.col_t0) / grid.col_dt) : -1;
  const row = pin ? Math.round(pin.hz * fft / lane.sr) : -1;
  const value = grid && pin && pin.time < lane.samples/lane.sr && pin.hz <= nyquist && column >= 0 && column < grid.cols
    ? frameValue(grid, row, column) - grid.lane_db_max : null;
  return <div className="rir-spectrum">
    <div><b>{lane.name}</b><span>{(1000*lane.samples/lane.sr).toFixed(1)} ms · {lane.sr} Hz</span></div>
    <div className="rir-spectrum-plot" onClick={e => {
      const box = e.currentTarget.getBoundingClientRect();
      select({time: duration*(e.clientX - box.left)/box.width, hz: nyquist*(box.bottom - e.clientY)/box.height});
    }}>
      {grid && <div style={{width: 100 * lane.samples/lane.sr/duration + '%'}}>
        <canvas aria-label={'STFT ' + lane.name} ref={canvas} style={{
          left: (grid.col_t0 - lane.offset - grid.col_dt/2) * lane.sr/lane.samples * 100 + '%',
          width: grid.cols * grid.col_dt * lane.sr/lane.samples * 100 + '%',
        }} />
      </div>}
      {pin && <><i style={{left: pin.time/duration*100+'%'}} />
        {pin.hz <= nyquist && <i style={{bottom: pin.hz/nyquist*100+'%'}} />}</>}
      {[0, 1, 2, 3, 4].map(i => <small key={i} style={{bottom: i*25+'%'}}>{+(nyquist*i/4000).toFixed(1)}</small>)}
      {error && <span role="alert">{error}</span>}
    </div>
    <div className="rir-spectrum-x">{[0,1,2,3,4].map(i => <small key={i}>{Math.round(duration*i*250)}</small>)}</div>
    <div><span>kHz · ms</span><b>{pin ? (value === null ? '—' : value.toFixed(2) + ' dB') : t('Click to measure')}</b></div>
  </div>;
}

export function RirSpectra({ lanes, channel }: { lanes: Lane[]; channel: number }) {
  const t = useText();
  const [fft, setFft] = useState(1024);
  const [hop, setHop] = useState(32);
  const [range, setRange] = useState(70);
  const [pin, select] = useState<Point | null>(null);
  const duration = Math.max(...lanes.map(lane => lane.samples/lane.sr));
  return <>
    <div className="arrival-controls">
      <label>Hann · FFT <select value={fft} onChange={e => setFft(+e.target.value)}>
        {[128,256,512,1024,2048].map(n => <option key={n}>{n}</option>)}</select></label>
      <label>{t('Hop')} <select value={hop} onChange={e => setHop(+e.target.value)}>
        {[8,16,32,64,128].map(n => <option key={n}>{n}</option>)}</select></label>
      <label>{t('Dynamic range')} <select value={range} onChange={e => setRange(+e.target.value)}>
        {[40,60,70,80,100,120].map(n => <option value={n} key={n}>{n} dB</option>)}</select></label>
      <span>−{range} <i className="rir-palette" /> 0 dB · {t('Per-channel STFT peak')}</span>
      {pin && <button onClick={() => select(null)}>{(pin.time*1000).toFixed(2)} ms · {pin.hz.toFixed(1)} Hz ×</button>}
    </div>
    <div className="rir-spectra">
      {lanes.map(lane => <Spectrum key={lane.id} {...{lane, channel, fft, hop, range, duration, pin, select}} />)}
    </div>
  </>;
}
