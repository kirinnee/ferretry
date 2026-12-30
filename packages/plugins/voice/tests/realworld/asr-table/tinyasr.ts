/** tinyasr's WebAssembly (one thread) behind five calls. Runs in Bun and in a browser's worker alike: it needs only the bytes. */
interface Exports {
  readonly memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(a: number, an: number, v: number, vn: number, err: number, n: number): number;
  tinyasr_clock(): number;
  tinyasr_session_new(m: number, lang: number, clock: number, beam: number, low: number, err: number, n: number): number;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_finish(s: number): number;
  tinyasr_session_set_context(s: number, title: number, about: number, caption: number, score: number): void;
  tinyasr_session_free(s: number): void;
  tinyasr_file_new(m: number, lang: number, beam: number, err: number, n: number): number;
  tinyasr_file_set_context(f: number, title: number, about: number, caption: number, score: number): void;
  tinyasr_file_push(f: number, pcm: number, n: number): void;
  tinyasr_file_finish(f: number): void;
  tinyasr_file_next(f: number): number;
  tinyasr_file_free(f: number): void;
  tinylid_load(p: number, n: number): number;
  tinylid_set_vad(m: number, p: number, n: number): number;
  tinylid_detect(m: number, pcm: number, n: number, among: number, out: number, outLen: number, p: number): number;
}
interface Word {
  readonly text: string;
  /** It belongs to the word before it, without a space. */
  readonly join?: boolean;
}
type Event =
  | { readonly type: 'commit' | 'replace'; readonly words: readonly Word[] }
  | { readonly type: 'partial'; readonly open: readonly Word[]; readonly tail: readonly Word[] }
  | { readonly type: 'eou'; readonly at: number; readonly p: number };

const said = (words: readonly Word[]): string =>
  words.map((word, n) => `${n > 0 && word.join !== true ? ' ' : ''}${word.text}`).join('').trim();
export interface Live {
  readonly text: string;
  /** Wall time of the slowest single push, of all pushes, and of `finish` (ms). */
  readonly slowestMs: number;
  readonly pushMs: number;
  readonly finishMs: number;
  /** Seconds of sound that had been pushed when the first word was there. */
  readonly firstWordAt: number | null;
}

export class TinyAsr {
  private model = 0;
  private finder = 0;
  private constructor(private readonly x: Exports) {}

  static async start(wasm: BufferSource): Promise<TinyAsr> {
    const made = await WebAssembly.instantiate(await WebAssembly.compile(wasm), {
      env: { now: () => performance.now() / 1000 },
    });
    return new TinyAsr(made.exports as unknown as Exports);
  }
  memoryBytes(): number {
    return this.x.memory.buffer.byteLength;
  }
  load(asr: Uint8Array, vad: Uint8Array): void {
    const a = this.put(asr);
    const v = this.put(vad);
    this.model = this.asking(err => this.x.tinyasr_load(a, asr.length, v, vad.length, err, 512));
    this.x.tinyasr_dealloc(a, asr.length);
    this.x.tinyasr_dealloc(v, vad.length);
  }
  loadFinder(lid: Uint8Array, vad: Uint8Array): void {
    const p = this.put(lid);
    this.finder = this.x.tinylid_load(p, lid.length);
    this.x.tinyasr_dealloc(p, lid.length);
    if (this.finder === 0) throw new Error('the language finder did not load');
    const v = this.put(vad);
    this.x.tinylid_set_vad(this.finder, v, vad.length);
    this.x.tinyasr_dealloc(v, vad.length);
  }
  /** The language heard, one of `among` ("en,de,es"); `null`: no speech. */
  find(pcm: Float32Array, among: string): string | null {
    return this.withPcm(pcm, (at, n) => {
      const list = this.word(among);
      const out = this.x.tinyasr_alloc(32);
      const p = this.x.tinyasr_alloc(4);
      const found = this.x.tinylid_detect(this.finder, at, n, list.at, out, 32, p) === 1 ? this.read(out) : null;
      this.x.tinyasr_dealloc(list.at, list.n);
      this.x.tinyasr_dealloc(out, 32);
      this.x.tinyasr_dealloc(p, 4);
      return found;
    });
  }
  /** The whole recording at once, as after Stop. `beam` 1: greedy, 0: the library's own (4). */
  whole(pcm: Float32Array, lang: string, beam: number, hints?: string): string {
    const l = this.word(lang);
    const file = this.asking(err => this.x.tinyasr_file_new(this.model, l.at, beam, err, 512));
    this.x.tinyasr_dealloc(l.at, l.n);
    this.hint(hints, (t, d) => this.x.tinyasr_file_set_context(file, t, d, 0, 0));
    const out: Word[] = [];
    const drain = (): void => {
      for (let r = this.x.tinyasr_file_next(file); r !== 0; r = this.x.tinyasr_file_next(file))
        out.push(...(JSON.parse(this.read(r)) as Word[]));
    };
    for (let at = 0; at < pcm.length; at += 80_000) {
      this.withPcm(pcm.subarray(at, at + 80_000), (p, n) => this.x.tinyasr_file_push(file, p, n));
      drain();
    }
    this.x.tinyasr_file_finish(file);
    drain();
    this.x.tinyasr_file_free(file);
    return said(out);
  }
  /** The recording in pieces of 100 ms, as a call gives it. */
  live(pcm: Float32Array, lang: string, beam: number, hints?: string): Live {
    const l = this.word(lang);
    const s = this.asking(err => this.x.tinyasr_session_new(this.model, l.at, this.x.tinyasr_clock(), beam, 0, err, 512));
    this.x.tinyasr_dealloc(l.at, l.n);
    this.hint(hints, (t, d) => this.x.tinyasr_session_set_context(s, t, d, 0, 0));
    let done: Word[] = [];
    let firstWordAt: number | null = null;
    let slowestMs = 0;
    let pushMs = 0;
    const take = (events: readonly Event[], heard: number): void => {
      for (const event of events) {
        if (event.type === 'replace') done = [...event.words];
        else if (event.type === 'commit') done.push(...event.words);
        if (firstWordAt === null && event.type !== 'eou')
          if ((event.type === 'partial' ? [...event.open, ...event.tail] : event.words).length > 0) firstWordAt = heard / 16_000;
      }
    };
    for (let at = 0; at < pcm.length; at += 1600) {
      const began = performance.now();
      const events = this.withPcm(pcm.subarray(at, at + 1600), (p, n) => JSON.parse(this.read(this.x.tinyasr_session_push(s, p, n)))) as Event[];
      const ms = performance.now() - began;
      pushMs += ms;
      slowestMs = Math.max(slowestMs, ms);
      take(events, at + 1600);
    }
    const began = performance.now();
    take(JSON.parse(this.read(this.x.tinyasr_session_finish(s))) as Event[], pcm.length);
    const finishMs = performance.now() - began;
    this.x.tinyasr_session_free(s);
    return { text: said(done), slowestMs, pushMs, finishMs, firstWordAt };
  }

  private hint(hints: string | undefined, give: (title: number, about: number) => void): void {
    if (hints === undefined) return;
    const h = this.word(hints);
    give(0, h.at);
    this.x.tinyasr_dealloc(h.at, h.n);
  }
  private asking(make: (err: number) => number): number {
    const err = this.x.tinyasr_alloc(512);
    new Uint8Array(this.x.memory.buffer)[err] = 0;
    const made = make(err);
    const why = this.read(err);
    this.x.tinyasr_dealloc(err, 512);
    if (made === 0) throw new Error(why === '' ? 'refused without a reason' : why);
    return made;
  }
  private put(bytes: Uint8Array): number {
    const at = this.x.tinyasr_alloc(bytes.length);
    new Uint8Array(this.x.memory.buffer).set(bytes, at);
    return at;
  }
  private word(text: string): { at: number; n: number } {
    const bytes = new TextEncoder().encode(`${text}\0`);
    return { at: this.put(bytes), n: bytes.length };
  }
  private read(at: number): string {
    const all = new Uint8Array(this.x.memory.buffer);
    let end = at;
    while (all[end] !== 0) end += 1;
    return new TextDecoder().decode(all.slice(at, end));
  }
  private withPcm<T>(pcm: Float32Array, use: (at: number, n: number) => T): T {
    const at = this.x.tinyasr_alloc(pcm.length * 4);
    new Float32Array(this.x.memory.buffer, at, pcm.length).set(pcm);
    try {
      return use(at, pcm.length);
    } finally {
      this.x.tinyasr_dealloc(at, pcm.length * 4);
    }
  }
}
