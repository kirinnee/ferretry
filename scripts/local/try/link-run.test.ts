import { describe, expect, test } from 'bun:test';
import { type LinkDeps, type LinkRequest, runLink } from './link-run.ts';
import { REAL_LOGIN_LINK_SENTENCE, type SlotRecord } from './lib.ts';

// FIXED FAKES: no test holds a real pairing code or link.
const FAKE_CODE = '2222-3333';
const LINK = 'https://try-pr-3100.ferretry-try.pages.dev/pair#v1;url=x;code=2222-3333;fp=y';
const screen = (expires: string): string =>
  `PAIRING CODE\n    ${FAKE_CODE}\n    aloud: two two\nOr open this link — copy the complete line below:\n${LINK}\nExpires in ${expires}; the code works once.`;

const tryRecord: SlotRecord = { pr: 3100, slot: 1, created: 'c', logins: 'try' };
const realRecord: SlotRecord = { pr: 3100, slot: 0, created: 'c', logins: 'real' };
const legacyRecord: SlotRecord = { pr: 3100, slot: 0, created: 'c' };

interface World {
  readonly deps: LinkDeps;
  readonly said: string[];
  readonly writes: { file: string; line: string; replace: boolean }[];
  readonly forgot: string[];
  readonly mints: number[];
  clock: number;
  paired: number;
  stop: ((signal: string, code: number) => void) | undefined;
}

function world(options: {
  record?: SlotRecord | undefined;
  expires?: string | (() => string);
  mintCode?: number;
  running?: () => boolean;
  lock?: string | undefined;
  write?: () => string | undefined;
  mintOut?: string;
}): World {
  const state: World = {
    said: [],
    writes: [],
    forgot: [],
    mints: [],
    clock: 1_000_000,
    paired: 0,
    stop: undefined,
    deps: undefined as unknown as LinkDeps,
  };
  const deps: LinkDeps = {
    record: () => options.record,
    running: options.running ?? (() => true),
    mint: () => {
      state.mints.push(state.clock);
      const expires = typeof options.expires === 'function' ? options.expires() : (options.expires ?? '59:58');
      return { code: options.mintCode ?? 0, out: options.mintOut ?? screen(expires), err: `stderr holds ${FAKE_CODE}` };
    },
    devices: () => ({ devices: Array.from({ length: state.paired }) }),
    write: (file, line, replace) => {
      state.writes.push({ file, line, replace });
      return options.write?.();
    },
    forget: file => {
      state.forgot.push(file);
      return undefined;
    },
    lock: () => options.lock,
    say: line => state.said.push(line),
    now: () => state.clock,
    sleep: async ms => {
      state.clock += ms;
    },
    onStop: stop => {
      state.stop = stop;
    },
  };
  return Object.assign(state, { deps });
}
const request = (extra: Partial<LinkRequest> = {}): LinkRequest => ({
  pr: 3100,
  out: '/d/link.txt',
  replace: false,
  rollMinutes: undefined,
  ...extra,
});
/** Everything the run said, as one string: the thing that must never hold a link or a code. */
const spoken = (w: World, outcome?: unknown): string => `${w.said.join('\n')}\n${JSON.stringify(outcome ?? '')}`;

describe('fy-try link: a try-login instance', () => {
  test('writes ONLY the link to the file and says a 60-minute link was written, printing nothing secret', async () => {
    const w = world({ record: tryRecord });
    const outcome = await runLink(w.deps, request());
    expect(outcome).toEqual({ ok: true, exitCode: 0 });
    expect(w.writes).toEqual([{ file: '/d/link.txt', line: LINK, replace: false }]);
    expect(w.said).toEqual(['wrote a 60-minute single-use link for PR 3100 to /d/link.txt']);
    expect(spoken(w, outcome)).not.toContain(FAKE_CODE);
    expect(spoken(w, outcome)).not.toContain('pair#v1');
    expect(spoken(w, outcome)).not.toContain('https://');
  });

  test('--replace is passed to the writer; the first plain write is exclusive', async () => {
    const w = world({ record: tryRecord });
    await runLink(w.deps, request({ replace: true }));
    expect(w.writes[0]?.replace).toBe(true);
  });

  test('a daemon built before hour links minted 2 minutes: the link is written and the line says so', async () => {
    const w = world({ record: tryRecord, expires: '1:59' });
    await runLink(w.deps, request());
    expect(w.said[0]).toBe('wrote a 2-minute single-use link for PR 3100 to /d/link.txt');
    expect(w.said[1]).toContain('rebuild');
  });
});

describe('fy-try link: a real-login instance never gets a long link', () => {
  for (const [name, record] of [
    ['mode real', realRecord],
    ['a legacy record with no field', legacyRecord],
  ] as const) {
    test(`${name}: the normal 2-minute code, and one plain line why`, async () => {
      const w = world({ record, expires: '1:59' });
      const outcome = await runLink(w.deps, request());
      expect(outcome).toEqual({ ok: true, exitCode: 0 });
      expect(w.said).toEqual(['wrote a 2-minute single-use link for PR 3100 to /d/link.txt', REAL_LOGIN_LINK_SENTENCE]);
      expect(w.writes).toHaveLength(1);
    });

    test(`${name}: if the daemon minted an hour anyway, nothing is written`, async () => {
      const w = world({ record, expires: '59:58' });
      const outcome = await runLink(w.deps, request());
      expect(outcome.ok).toBe(false);
      expect(w.writes).toEqual([]);
      expect(spoken(w, outcome)).not.toContain(FAKE_CODE);
    });
  }
});

describe('fy-try link: refusals say nothing secret', () => {
  test('no instance, a stopped container, a held lock', async () => {
    expect(await runLink(world({ record: undefined }).deps, request())).toMatchObject({ ok: false });
    expect(await runLink(world({ record: tryRecord, running: () => false }).deps, request())).toMatchObject({
      ok: false,
    });
    const held = world({ record: tryRecord, lock: 'another fy-try link or pair is minting codes' });
    const outcome = await runLink(held.deps, request());
    expect(outcome).toMatchObject({ ok: false, sentence: 'another fy-try link or pair is minting codes' });
    expect(held.mints).toEqual([]);
  });

  test('a failed mint reports only the exit status: the screen and stderr (which may hold a code) are never repeated', async () => {
    const w = world({ record: tryRecord, mintCode: 1, mintOut: screen('59:58') });
    const outcome = await runLink(w.deps, request());
    expect(outcome).toEqual({ ok: false, sentence: 'the instance could not mint a code (fy pair exited 1)' });
    expect(spoken(w, outcome)).not.toContain(FAKE_CODE);
    expect(w.writes).toEqual([]);
  });

  test('a screen with no link for this PR writes nothing', async () => {
    const w = world({ record: tryRecord, mintOut: `no link here\nExpires in 59:58; ${FAKE_CODE}` });
    const outcome = await runLink(w.deps, request());
    expect(outcome.ok).toBe(false);
    expect(spoken(w, outcome)).not.toContain(FAKE_CODE);
    expect(w.writes).toEqual([]);
  });

  test('a writer that refuses (file exists, bad folder, a link in the way) is the answer, with no link in it', async () => {
    const w = world({ record: tryRecord, write: () => 'that file already exists; use a new name, or --replace' });
    const outcome = await runLink(w.deps, request());
    expect(outcome).toEqual({ ok: false, sentence: 'that file already exists; use a new name, or --replace' });
    expect(spoken(w, outcome)).not.toContain('pair#v1');
  });
});

describe('fy-try link --roll', () => {
  test('keeps a live link in the file by replacing it, stops when a device pairs, then deletes the file', async () => {
    const w = world({ record: realRecord, expires: '1:59' });
    const base = w.clock;
    const originalSleep = w.deps.sleep;
    (w.deps as { sleep: LinkDeps['sleep'] }).sleep = async ms => {
      await originalSleep(ms);
      if (w.clock - base >= 250_000) w.paired = 1;
    };
    const outcome = await runLink(w.deps, request({ rollMinutes: 10 }));
    expect(outcome).toEqual({ ok: true, exitCode: 0 });
    // minted at the start, then again every 100 s: three mints before the device pairs after ~250 s
    expect(w.mints.length).toBe(3);
    expect(w.writes[0]?.replace).toBe(false);
    expect(w.writes.slice(1).every(write => write.replace)).toBe(true);
    expect(w.forgot).toEqual(['/d/link.txt']);
    expect(w.said.at(-1)).toBe('a device paired; deleted /d/link.txt');
    expect(spoken(w, outcome)).not.toContain(FAKE_CODE);
    expect(spoken(w, outcome)).not.toContain('pair#v1');
  });

  test('stops at the time limit with no pairing, deletes the file and exits non-zero', async () => {
    const w = world({ record: tryRecord });
    const outcome = await runLink(w.deps, request({ rollMinutes: 1 }));
    expect(outcome).toEqual({ ok: true, exitCode: 1 });
    expect(w.forgot).toEqual(['/d/link.txt']);
    expect(w.said.at(-1)).toBe('no device paired in 1 minutes; deleted /d/link.txt');
    // an hour code is not minted again inside one minute
    expect(w.mints.length).toBe(1);
  });

  test('Ctrl-C or SIGTERM deletes the file', async () => {
    const w = world({ record: tryRecord });
    const originalSleep = w.deps.sleep;
    (w.deps as { sleep: LinkDeps['sleep'] }).sleep = async ms => {
      await originalSleep(ms);
      w.stop?.('SIGINT', 130);
    };
    const outcome = await runLink(w.deps, request({ rollMinutes: 5 }));
    expect(outcome).toEqual({ ok: true, exitCode: 130 });
    expect(w.forgot).toEqual(['/d/link.txt']);
    expect(w.said.at(-1)).toBe('SIGINT: stopped; deleted /d/link.txt');
  });

  test('a container that stops deletes the file', async () => {
    let calls = 0;
    const w = world({ record: tryRecord, running: () => (calls += 1) < 3 });
    const outcome = await runLink(w.deps, request({ rollMinutes: 5 }));
    expect(outcome).toEqual({ ok: true, exitCode: 1 });
    expect(w.forgot).toEqual(['/d/link.txt']);
  });

  test('a re-mint that comes back long on a real-login instance stops the roll and deletes the file', async () => {
    let n = 0;
    const w = world({ record: realRecord, expires: () => ((n += 1) === 1 ? '1:59' : '59:58') });
    const outcome = await runLink(w.deps, request({ rollMinutes: 10 }));
    expect(outcome).toEqual({ ok: true, exitCode: 1 });
    expect(w.forgot).toEqual(['/d/link.txt']);
    expect(w.writes).toHaveLength(1);
  });
});
