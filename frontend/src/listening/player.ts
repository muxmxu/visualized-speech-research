import type { Interval, Track } from './model';

// One clock and one source. All buffers retain their own sample rates.
export class ListeningPlayer {
  private context = new AudioContext();
  private output = this.context.createGain();
  private buffers = new WeakMap<Track, AudioBuffer>();
  private source: AudioBufferSourceNode | null = null;
  private start = 0;
  private offset = 0;
  private end = 0;
  private frame = 0;
  private loop: Interval = null;

  constructor(private tick: (seconds: number, running: boolean) => void) {
    this.output.connect(this.context.destination);
  }

  level(gain: number) { this.output.gain.value = gain; }

  get position() {
    const time = this.offset + this.context.currentTime - this.start;
    if (this.loop && time >= this.loop[1]) {
      return this.loop[0] + (time - this.loop[0]) % (this.loop[1] - this.loop[0]);
    }
    return Math.min(this.end, time);
  }

  play(track: Track, position: number, loop: Interval) {
    void this.context.resume();
    let buffer = this.buffers.get(track);
    if (!buffer) {
      buffer = this.context.createBuffer(track.channels, track.frames, track.sr);
      for (let i = 0; i < track.channels; i++) {
        buffer.getChannelData(i).set(track.pcm.subarray(i * track.frames, (i + 1) * track.frames));
      }
      this.buffers.set(track, buffer);
    }
    this.stop();
    const source = this.context.createBufferSource();
    this.source = source;
    source.buffer = buffer;
    source.connect(this.output);
    this.loop = loop;
    this.end = track.duration;
    if (loop) {
      source.loop = true;
      source.loopStart = loop[0];
      source.loopEnd = loop[1];
      if (position < loop[0] || position >= loop[1]) position = loop[0];
    }
    this.start = this.context.currentTime;
    this.offset = position >= track.duration ? 0 : position;
    source.start(this.start, this.offset);
    source.onended = () => {
      cancelAnimationFrame(this.frame);
      source.disconnect();
      this.source = null;
      this.tick(track.duration, false);
    };
    const update = () => {
      this.tick(this.position, true);
      this.frame = requestAnimationFrame(update);
    };
    update();
  }

  stop() {
    cancelAnimationFrame(this.frame);
    if (this.source) {
      this.source.onended = null;
      this.source.stop();
      this.source.disconnect();
      this.source = null;
    }
  }

  dispose() {
    this.stop();
    this.output.disconnect();
    void this.context.close();
  }
}
