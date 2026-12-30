/** TinyASR through its C API: the native library (`bun:ffi`) or the maker's or our own WebAssembly build, one face for both. */
import { CString, dlopen, ptr } from 'bun:ffi';
export interface Tiny { version: number; load(asr: Uint8Array, vad: Uint8Array): string | undefined; threads(n: number): void; langs(): string[]; hint(text: string | undefined): void;
  /** The careful pass over a whole recording. */ whole(pcm: Float32Array, lang: string, beam?: number): string;
  /** As in a call: sound in pieces of `ms`; the words that stand, and the last end-of-turn it named. */ live(pcm: Float32Array, lang: string, ms?: number): { text: string; eou: number[]; finishMs: number; slowestMs: number } }
const joinWords = (list: { text: string; join?: boolean }[]): string => list.map((w, i) => (i > 0 && w.join !== true ? ' ' : '') + w.text).join('').trim();
type Raw = { call(name: string, ...args: (number | bigint | Uint8Array | Float32Array | null)[]): number; text(p: number): string | undefined; clock: number };
const over = (raw: Raw): Tiny => {
  let m = 0, hinted: string | undefined; const err = new Uint8Array(512), z = (s: string) => new TextEncoder().encode(`${s}\0`);
  const said = (): string => new TextDecoder().decode(err.subarray(0, Math.max(0, err.indexOf(0))));
  const fail = (what: string): never => { throw new Error(`${what}: ${said()}`); };
  return {
    version: raw.call('tinyasr_version'),
    load: (asr, vad) => { err.fill(0); m = raw.call('tinyasr_load', asr, asr.length, vad, vad.length, err, 512); return m === 0 ? said() || 'refused without a word' : undefined; },
    threads: n => void raw.call('tinyasr_set_threads', m, n),
    langs: () => Array.from({ length: raw.call('tinyasr_lang_count', m) }, (_, i) => raw.text(raw.call('tinyasr_lang', m, i)) ?? ''),
    hint: text => { hinted = text; },
    whole: (pcm, lang, beam = 0) => {
      const f = raw.call('tinyasr_file_new', m, z(lang), beam, err, 512); if (f === 0) fail('file');
      if (hinted !== undefined) raw.call('tinyasr_file_set_context', f, z(hinted), null, null, 0);
      const out: { text: string; join?: boolean }[] = []; const drain = () => { for (let p = raw.call('tinyasr_file_next', f); p !== 0; p = raw.call('tinyasr_file_next', f)) out.push(...(JSON.parse(raw.text(p) ?? '[]') as { text: string }[])); };
      for (let at = 0; at < pcm.length; at += 16_000) { const part = pcm.slice(at, at + 16_000); raw.call('tinyasr_file_push', f, part, part.length); drain(); }
      raw.call('tinyasr_file_finish', f); drain(); raw.call('tinyasr_file_free', f); return joinWords(out);
    },
    live: (pcm, lang, ms = 80) => {
      const s = raw.call('tinyasr_session_new', m, z(lang), raw.clock, 0, 0, err, 512); if (s === 0) fail('session');
      if (hinted !== undefined) raw.call('tinyasr_session_set_context', s, z(hinted), null, null, 0);
      let stands: { text: string; join?: boolean }[] = []; const eou: number[] = [];
      const take = (p: number) => { for (const e of JSON.parse(raw.text(p) ?? '[]') as { type: string; words?: { text: string }[]; at?: number; p?: number }[]) { if (e.type === 'commit') stands.push(...(e.words ?? [])); if (e.type === 'replace') stands = [...(e.words ?? [])]; if (e.type === 'eou' && (e.p ?? 0) > 0.5) eou.push(e.at ?? -1); } };
      let slowestMs = 0; const step = 16 * ms; for (let at = 0; at < pcm.length; at += step) { const part = pcm.slice(at, at + step); const t = performance.now(); const p = raw.call('tinyasr_session_push', s, part, part.length); slowestMs = Math.max(slowestMs, performance.now() - t); take(p); } const ends = performance.now();
      const last = raw.call('tinyasr_session_finish', s), finishMs = performance.now() - ends; take(last); raw.call('tinyasr_session_free', s); return { text: joinWords(stands), eou, finishMs, slowestMs };
    },
  };
};
export const native = (path: string): Tiny => {
  const p = 'ptr', n = 'usize', i = 'u32', v = 'void';
  const lib = dlopen(path, { tinyasr_version: { args: [], returns: i }, tinyasr_load: { args: [p, n, p, n, p, n], returns: p }, tinyasr_set_threads: { args: [p, i], returns: v }, tinyasr_lang_count: { args: [p], returns: i }, tinyasr_lang: { args: [p, i], returns: p },
    tinyasr_file_new: { args: [p, p, i, p, n], returns: p }, tinyasr_file_set_context: { args: [p, p, p, p, 'f32'], returns: v }, tinyasr_file_push: { args: [p, p, n], returns: v }, tinyasr_file_finish: { args: [p], returns: v }, tinyasr_file_next: { args: [p], returns: p }, tinyasr_file_free: { args: [p], returns: v },
    tinyasr_session_new: { args: [p, p, p, i, 'i32', p, n], returns: p }, tinyasr_session_set_context: { args: [p, p, p, p, 'f32'], returns: v }, tinyasr_session_push: { args: [p, p, n], returns: p }, tinyasr_session_finish: { args: [p], returns: p }, tinyasr_session_free: { args: [p], returns: v } } as const);
  const symbols = lib.symbols as unknown as Record<string, (...a: unknown[]) => unknown>;
  return over({ clock: 0, call: (name, ...args) => Number(symbols[name]!(...args.map(a => (typeof a === 'object' && a !== null ? (a.length === 0 ? null : ptr(a)) : a === 0 && name !== 'tinyasr_lang' ? (a as number) : a))) ?? 0), text: at => (at === 0 ? undefined : new CString(at as never).toString()) });
};
export const wasm = async (path: string): Promise<Tiny & { memory(): number }> => {
  const { instance } = await WebAssembly.instantiate(await Bun.file(path).arrayBuffer(), { env: { now: () => performance.now() / 1000 } });
  const x = instance.exports as unknown as Record<string, (...a: number[]) => number> & { memory: WebAssembly.Memory }; const heap = () => new Uint8Array(x.memory.buffer);
  const tiny = over({ clock: x.tinyasr_clock!(), text: at => { if (at === 0) return undefined; const h = heap(); return new TextDecoder().decode(h.slice(at, h.indexOf(0, at))); },
    call: (name, ...args) => {
      const lent: { at: number; from: Uint8Array | Float32Array; size: number }[] = [];
      const flat = args.map(a => { if (a === null) return 0; if (typeof a !== 'object') return Number(a); const size = Math.max(1, a.byteLength), at = x.tinyasr_alloc!(size); heap().set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at); lent.push({ at, from: a, size }); return at; });
      const got = x[name]!(...flat); for (const one of lent) { if (one.size === 512 && one.from instanceof Uint8Array) one.from.set(heap().subarray(one.at, one.at + 512)); x.tinyasr_dealloc!(one.at, one.size); } return got ?? 0;
    } });
  return { ...tiny, memory: () => x.memory.buffer.byteLength };
};
export const open = async (kind: string): Promise<Tiny> => (kind === 'wasm' ? await wasm(process.env.TINY_WASM ?? '') : native(process.env.TINY_SO ?? ''));
export const pcmOf = async (path: string): Promise<Float32Array> => { const b = new Uint8Array(await Bun.file(path).arrayBuffer()); const v = new DataView(b.buffer); let at = 12; while (new TextDecoder().decode(b.subarray(at, at + 4)) !== 'data') at += 8 + v.getUint32(at + 4, true); const n = Math.min(v.getUint32(at + 4, true), b.length - at - 8) >> 1; return Float32Array.from({ length: n }, (_, i) => v.getInt16(at + 8 + 2 * i, true) / 32768); };
