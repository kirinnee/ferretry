/**
 * rp-proxy.ts — a look-through on the daemon's own unix socket. run/fyd.sock is renamed run/fyd-real.sock and this program listens on run/fyd.sock, passes every byte on,
 * and writes down time, method, path, the report kind and the answer's status — NEVER the Authorization line (only a one-way short hash of the bearer, so a report can be tied to
 * its ferret). mute(true): the proxy takes the request and never answers ("the daemon is there and says nothing"). What stood between: the daemon's own children and the `fy`
 * verbs reach the daemon by this socket name, so they pass through the proxy too (their requests are passed on and not logged unless they are hook reports).
 */
import { createHash } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export type Seen = { at: number; method: string; path: string; kind: string; tok: string; status: number | undefined; answeredAt: number | undefined; muted: boolean };
type Conn = { up: { write(d: Uint8Array | string): number; end(): void } | undefined; pre: Buffer[]; reqs: { hook: boolean; entry: Seen | undefined }[]; open: Seen | undefined; closed: boolean };

export const tokHash = (token: string): string => createHash('sha256').update(token).digest('hex').slice(0, 8);

export const proxyStats = { conns: 0, unparsedFirst: 0, nonHook: 0 };
export function startProxy(home: string): { seen: Seen[]; mute(on: boolean): void; stop(): void } {
  const front = join(home, 'run/fyd.sock');
  const real = join(home, 'run/fyd-real.sock');
  if (existsSync(real)) throw new Error('fyd-real.sock exists already');
  renameSync(front, real);
  const seen: Seen[] = [];
  let muted = false;
  const server = Bun.listen<Conn>({
    unix: front,
    socket: {
      open(s) {
        proxyStats.conns++;
        const c: Conn = { up: undefined, pre: [], reqs: [], open: undefined, closed: false };
        s.data = c;
        void Bun.connect<undefined>({
          unix: real,
          socket: {
            data(_u, d) {
              const text = Buffer.from(d).toString('latin1');
              for (const m of text.matchAll(/(?:^|\r\n)HTTP\/1\.[01] (\d{3})/g)) {
                const r = c.reqs.shift();
                if (r?.entry !== undefined) { r.entry.status = Number(m[1]); r.entry.answeredAt = Date.now(); }
              }
              if (!muted) s.write(d);
            },
            close() { if (!c.closed) s.end(); },
            error() { if (!c.closed) s.end(); },
          },
        }).then(u => {
          c.up = u;
          for (const b of c.pre) u.write(b);
          c.pre = [];
        }, () => s.end());
      },
      data(s, d) {
        const c = s.data;
        const text = Buffer.from(d).toString('latin1');
        const first = /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS) (\S+) HTTP\/1\.[01]/.exec(text);
        if (first === null && c.reqs.length === 0) proxyStats.unparsedFirst++;
        if (first !== null) {
          const path = first[2] ?? '';
          const hook = path.startsWith('/v1/ferrets/hook-event');
          let entry: Seen | undefined;
          if (hook) {
            const tok = /authorization:\s*bearer\s+(\S+)/i.exec(text)?.[1];
            entry = { at: Date.now(), method: first[1] ?? '', path: path.split('?')[0] ?? path, kind: '?', tok: tok === undefined ? 'none' : tokHash(tok), status: undefined, answeredAt: undefined, muted };
            seen.push(entry);
            c.open = entry;
          }
          if (!hook) proxyStats.nonHook++;
          c.reqs.push({ hook, entry });
        }
        if (c.open !== undefined && c.open.kind === '?') {
          const k = /"kind"\s*:\s*"([^"]+)"/.exec(text)?.[1];
          if (k !== undefined) { c.open.kind = k; c.open = undefined; }
        }
        if (muted) return;
        if (c.up === undefined) c.pre.push(Buffer.from(d));
        else c.up.write(d);
      },
      close(s) { s.data.closed = true; s.data.up?.end(); },
      error(s) { s.data.closed = true; s.data.up?.end(); },
    },
  });
  return {
    seen,
    mute(on) { muted = on; },
    stop() {
      server.stop(true);
      try { rmSync(front, { force: true }); } catch { /* gone */ }
      if (existsSync(real)) renameSync(real, front);
    },
  };
}
