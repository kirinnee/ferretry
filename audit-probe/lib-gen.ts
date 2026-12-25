// Sample generator from a JSON Schema (draft 2020 as z.toJSONSchema emits). One sample per (mode, variant): `variant`
// picks enum values and union branches in lockstep so every enum value / branch appears in some sample.
type J = any;
export function regexSample(pattern: string): string | undefined {
  // Tiny generator for the simple patterns our schemas use: literals, escapes, classes, {m,n} + * ?, groups, alternation (first).
  let i = 0;
  const src = pattern.replace(/^\^/, '').replace(/\$$/, '');
  function seq(): string {
    let out = '';
    while (i < src.length && src[i] !== ')' && src[i] !== '|') {
      let atom = '';
      const c = src[i] as string;
      if (c === '(') {
        i++;
        if (src.startsWith('?:', i)) i += 2;
        atom = alt();
        i++; // ')'
      } else if (c === '[') {
        i++;
        let neg = false;
        if (src[i] === '^') { neg = true; i++; }
        let first = '';
        while (i < src.length && src[i] !== ']') {
          if (src[i] === '\\') { first ||= esc(src[i + 1] as string); i += 2; continue; }
          if (first === '') first = src[i] as string;
          i++;
        }
        i++;
        atom = neg ? 'x' : first;
      } else if (c === '\\') {
        atom = esc(src[i + 1] as string);
        i += 2;
      } else if (c === '.') { atom = 'x'; i++; }
      else { atom = c; i++; }
      let times = 1;
      const q = src[i];
      if (q === '{') {
        const end = src.indexOf('}', i);
        const [m] = src.slice(i + 1, end).split(',');
        times = Number(m);
        i = end + 1;
      } else if (q === '+') { i++; }
      else if (q === '*' || q === '?') { times = 0; i++; }
      out += atom.repeat(times);
    }
    return out;
  }
  function alt(): string {
    const first = seq();
    while (src[i] === '|') { i++; seq(); }
    return first;
  }
  function esc(ch: string): string {
    return ch === 'd' ? '1' : ch === 'w' ? 'a' : ch === 's' ? ' ' : ch === 'D' || ch === 'W' ? '-' : ch === 'S' ? 'a' : ch;
  }
  try {
    const s = alt();
    return new RegExp(pattern, 'u').test(s) ? s : undefined;
  } catch {
    return undefined;
  }
}
const CANDIDATES = ['a', 'a1', 'abc', '1', 'id-1', 'x'.repeat(8), '2026-01-01T00:00:00.000Z', '2026-01-01', '00000000-0000-4000-8000-000000000001', 'ferretry', 'a/b', '/tmp/x', 'https://example.com/x', 'name@example.com', '10:00', '${secret:X}'];
function str(s: J, v: number): string {
  const min = s.minLength ?? 0, max = s.maxLength ?? 1e9;
  const fit = (x: string) => (x.length >= min && x.length <= max ? x : undefined);
  const pad = (x: string) => (x.length < min ? x + 'a'.repeat(min - x.length) : x.slice(0, max));
  if (s.format === 'date-time') return '2026-01-01T00:00:00.000Z';
  if (s.format === 'uuid') return '00000000-0000-4000-8000-000000000001';
  if (s.format === 'email') return 'a@example.com';
  if (s.format === 'uri' || s.format === 'url') return 'https://example.com/x';
  if (s.format === 'date') return '2026-01-01';
  if (s.pattern) {
    const p = regexSample(s.pattern);
    if (p !== undefined && fit(p) !== undefined) return p;
    for (const c of CANDIDATES) { const f = pad(c); if (new RegExp(s.pattern, 'u').test(f)) return f; }
    return pad('a');
  }
  return pad(['a', 'ab', 'abc'][v % 3] as string);
}
function num(s: J, v: number): number {
  let lo = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 0);
  if (s.exclusiveMinimum !== undefined && lo <= s.exclusiveMinimum) lo = s.exclusiveMinimum + 1;
  let x = lo + (v % 2);
  const hi = s.maximum ?? (s.exclusiveMaximum !== undefined ? s.exclusiveMaximum - 1 : undefined);
  if (hi !== undefined && x > hi) x = hi;
  return s.type === 'integer' ? Math.floor(x) : x;
}
function enumSize(s: any, d = 0): number {
  if (!s || typeof s !== 'object' || d > 3) return 1;
  let m = 1;
  if (Array.isArray(s.enum)) m = Math.max(m, s.enum.length);
  for (const k of ['anyOf', 'oneOf']) if (Array.isArray(s[k])) m = Math.max(m, s[k].length);
  for (const sub of Object.values<any>(s.properties ?? {})) m = Math.max(m, enumSize(sub, d + 1));
  if (s.items) m = Math.max(m, 1);
  return m;
}
export function gen(s: J, mode: 'min' | 'full', v: number, depth = 0): any {
  if (s === true || s === undefined || s === null) return 'x';
  if (s === false) return undefined;
  if (depth > 9) return undefined;
  if ('const' in s) return s.const;
  if (s.enum) return s.enum[v % s.enum.length];
  for (const key of ['anyOf', 'oneOf']) {
    if (s[key]) {
      const list = s[key] as J[];
      // prefer a non-null branch in min mode
      const at = (v + (mode === 'min' ? 0 : 0)) % list.length;
      return gen(list[at], mode, Math.floor(v / Math.max(1, list.length)) + v, depth + 1);
    }
  }
  if (s.allOf) return Object.assign({}, ...s.allOf.map((x: J) => gen(x, mode, v, depth + 1)));
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  switch (type) {
    case 'string': return str(s, v);
    case 'integer': case 'number': return num(s, v);
    case 'boolean': return v % 2 === 0;
    case 'null': return null;
    case 'array': {
      const min = s.minItems ?? (mode === 'full' ? 1 : 0);
      const n = Math.min(Math.max(min, mode === 'full' ? Math.min(enumSize(s.items), 14) : 0), s.maxItems ?? 1e9);
      const out: any[] = [];
      for (let k = 0; k < n; k++) { const x = gen(s.items, mode, k, depth + 1); if (x !== undefined) out.push(x); }
      return out;
    }
    case 'object': default: {
      if (!s.properties && !s.additionalProperties && type !== 'object') return 'x';
      const out: Record<string, any> = {};
      const req = new Set<string>(s.required ?? []);
      for (const [k, sub] of Object.entries<J>(s.properties ?? {})) {
        if (mode === 'min' && !req.has(k)) continue;
        const x = gen(sub, mode, v, depth + 1);
        if (x !== undefined) out[k] = x;
      }
      if (s.additionalProperties && typeof s.additionalProperties === 'object' && (mode === 'full' || (s.minProperties ?? 0) > 0)) {
        const keySchema = s.propertyNames;
        const key = keySchema ? str(keySchema, 0) : 'k1';
        const x = gen(s.additionalProperties, mode, v, depth + 1);
        if (x !== undefined) out[key] = x;
      }
      return out;
    }
  }
}
