import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { OwnSecret, type Log } from '@ferretry/kernel/contract';
import type { RemoteOpen, RemoteProcess } from '@ferretry/plugin-remotes/contract';
import type { MachineSwitch, ProxyResolution } from '../../../contract/index.ts';
import { WorkerSwitchPusher } from '../../../daemon/lib/worker-switch.ts';

const WORKER = `fy_device_id_${'m'.repeat(22)}`;
const ENTRY = {
  url: 'http://proxy.example:8080',
  username: '${secret:PROXY_US1_USER}',
  password: '${secret:PROXY_US1_PASS}',
};
const approval = { worker: WORKER, workerName: 'Mac mini', proxy: 'us1', signIn: ENTRY };
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

const usable = (credentials = true): ProxyResolution => ({
  ok: true,
  proxy: {
    name: 'us1',
    scheme: 'http',
    url: 'http://proxy.example:8080',
    ...(credentials
      ? {
          credentials: {
            username: new OwnSecret('PROXY_US1_USER', 'carol'),
            password: new OwnSecret('PROXY_US1_PASS', 'hunter2-value'),
          },
        }
      : {}),
  },
});

function rig(
  options: {
    machine?: MachineSwitch;
    resolution?: ProxyResolution | undefined;
    audit?: boolean;
    refuse?: boolean;
    beforeAudit?: (machine: MachineSwitch) => void;
    duringAudit?: (machine: MachineSwitch) => void;
    retire?: () => Promise<void>;
    beforeResolve?: () => Promise<void>;
  } = {},
) {
  const state = {
    entry: { ...ENTRY },
    machine: options.machine ?? {
      via: 'us1',
      onDown: 'stop' as const,
      scope: ['ferrets' as const],
      workerApprovals: [approval],
    },
    resolution: 'resolution' in options ? options.resolution : usable(),
  };
  const opened: { text: string; byId: boolean; process: RemoteProcess; closed: boolean; end: () => void }[] = [];
  const audits: AuditDraft[] = [];
  const warnings: string[] = [];
  const log: Log = { ...quiet, warn: line => void warnings.push(line) };
  let linked: { id: string; capabilities: readonly string[] }[] = [{ id: WORKER, capabilities: ['browser', 'proxy'] }];
  const pusher = new WorkerSwitchPusher({
    remotes: () => ({
      ...(options.retire === undefined ? {} : { retireProxy: options.retire }),
      linked: () => linked as never,
      open: async (_machine, _kind, text, openOptions): Promise<RemoteOpen> => {
        if (options.refuse === true) return { ok: false, sentence: 'The machine did not answer in time.' };
        options.beforeAudit?.(state.machine);
        await openOptions?.before?.(WORKER);
        if (openOptions?.current?.() === false) return { ok: false, sentence: 'approval changed' };
        let end!: () => void;
        const ended = new Promise<{ code: number | null; sentence: string }>(resolve => {
          end = () => resolve({ code: 0, sentence: 'ended' });
        });
        const entry = {
          text,
          byId: openOptions?.byId === true,
          closed: false,
          end,
          process: {
            output: new ReadableStream<Uint8Array>(),
            write: () => undefined,
            close: () => {
              entry.closed = true;
            },
            ended,
          } satisfies RemoteProcess,
        };
        opened.push(entry);
        return { ok: true, process: entry.process };
      },
    }),
    entry: () => state.entry,
    machine: () => state.machine,
    resolve: async () => {
      await options.beforeResolve?.();
      return state.resolution;
    },
    audit: () =>
      options.audit === false
        ? undefined
        : async draft => {
            audits.push(draft);
            options.duringAudit?.(state.machine);
          },
    log,
  });
  return { pusher, state, opened, audits, warnings, setLinked: (next: typeof linked) => (linked = next) };
}

const sent = (text: string | undefined) => JSON.parse(text ?? 'null') as Record<string, unknown>;

describe('the worker proxy switch, daemon side', () => {
  test('consent identifies this sign-in: another proxy, address or either secret reference is unapproved immediately', async () => {
    const r = rig();
    await r.pusher.syncAll();
    for (const change of [
      { url: 'http://other.example:8080' },
      { username: '${secret:PROXY_OTHER_USER}' },
      { password: '${secret:PROXY_OTHER_PASS}' },
    ]) {
      r.state.entry = { ...ENTRY, ...change };
      await r.pusher.syncAll();
      expect(sent(r.opened.at(-1)?.text).state).toBe('not-approved');
      expect(r.opened[0]?.closed).toBe(true);
      expect(r.opened.at(-1)?.text).not.toContain('hunter2');
    }
    r.state.entry = ENTRY;
    r.state.machine = { ...r.state.machine, via: 'us2' };
    await r.pusher.syncAll();
    expect(sent(r.opened.at(-1)?.text).state).toBe('not-approved');
    expect(r.audits).toHaveLength(1);
  });
  test('approval removed while the remote open waits is rejected before any audit or send', async () => {
    const r = rig({
      beforeAudit: machine => {
        machine.workerApprovals = [];
      },
    });
    await r.pusher.syncAll();
    expect(r.audits).toEqual([]);
    expect(r.opened).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });

  test('the machine switch approves nobody by itself, including a worker linked later', async () => {
    const r = rig({ machine: { via: 'us1', onDown: 'direct', scope: ['ferrets'] } });
    await r.pusher.syncAll();
    expect(r.audits).toEqual([]);
    expect(r.opened[0]?.text).not.toContain('hunter2');
    expect(sent(r.opened[0]?.text).blocked).toContain('not approved');
    await r.pusher.sync({ id: `fy_device_id_${'n'.repeat(22)}`, name: 'new machine', capabilities: ['proxy'] });
    expect(r.opened.at(-1)?.text).not.toContain('hunter2');
  });

  test('revocation during the audit never sends the sign-in, and a later removal closes its old channel', async () => {
    const r = rig({
      duringAudit: machine => {
        machine.workerApprovals = [];
      },
    });
    await r.pusher.syncAll();
    expect(r.opened).toEqual([]);
    expect(r.audits[0]?.detail).toEqual({ worker: WORKER, proxy: 'us1' });
    const later = rig();
    await later.pusher.syncAll();
    later.state.machine = { ...later.state.machine, workerApprovals: [] };
    await later.pusher.syncAll();
    expect(later.opened[0]?.closed).toBe(true);
    expect(later.opened.at(-1)?.text).not.toContain('hunter2');
  });
  test('pushes the proxy and its sign-in to a worker that offers proxy, by device id, after recording that it was sent', async () => {
    const r = rig();
    await r.pusher.syncAll();
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]?.byId).toBe(true);
    expect(sent(r.opened[0]?.text)).toEqual({
      v: 2,
      state: 'configured',
      generation: 1,
      name: 'us1',
      url: 'http://proxy.example:8080',
      onDown: 'stop',
      scope: ['browsers'],
      credentials: { username: 'carol', password: 'hunter2-value' },
    });
    expect(r.audits).toHaveLength(1);
    expect(JSON.stringify(r.audits[0])).toContain(WORKER);
    expect(JSON.stringify(r.audits[0])).not.toContain('hunter2');
  });

  test('a worker that does not offer proxy is left alone; the same switch is not pushed twice', async () => {
    const r = rig();
    await r.pusher.sync({ id: 'fy_device_id_phone', capabilities: ['android'] });
    expect(r.opened).toEqual([]);
    await r.pusher.syncAll();
    await r.pusher.syncAll();
    expect(r.opened).toHaveLength(1);
  });

  test('a proxy with no sign-in needs no record', async () => {
    const r = rig({ resolution: usable(false) });
    await r.pusher.syncAll();
    expect(r.opened).toHaveLength(1);
    expect(r.audits).toEqual([]);
  });

  test('a changed switch closes its old channel; off publishes an explicit off policy', async () => {
    const r = rig();
    await r.pusher.syncAll();
    r.state.machine = { via: 'us1', onDown: 'direct', scope: ['ferrets'], workerApprovals: [approval] };
    await r.pusher.syncAll();
    expect(r.opened).toHaveLength(2);
    expect(r.opened[0]?.closed).toBe(true);
    expect(r.opened[1]?.closed).toBe(false);
    r.state.machine = { via: 'off', onDown: 'stop', scope: ['ferrets'], workerApprovals: [approval] };
    await r.pusher.syncAll();
    expect(r.opened[1]?.closed).toBe(true);
    expect(r.opened).toHaveLength(3);
    expect(sent(r.opened[2]?.text).state).toBe('off');
  });

  test('a proxy the daemon cannot hand over is pushed as blocked, so a worker never goes direct by accident', async () => {
    const missing = rig({
      resolution: {
        ok: false,
        unusable: { name: 'us1', scheme: 'http', url: 'http://p:1', secret: 'PROXY_US1_PASS', why: 'unknown' },
      },
    });
    await missing.pusher.syncAll();
    expect(sent(missing.opened[0]?.text)).toMatchObject({ name: 'us1', scope: ['browsers'] });
    expect(String(sent(missing.opened[0]?.text).blocked)).toContain('PROXY_US1_PASS');
    const gone = rig({ resolution: undefined });
    await gone.pusher.syncAll();
    expect(String(sent(gone.opened[0]?.text).blocked)).toContain('not in the pool');
    const unrecorded = rig({ audit: false });
    await unrecorded.pusher.syncAll();
    expect(String(sent(unrecorded.opened[0]?.text).blocked)).toContain('cannot be recorded');
    expect(unrecorded.opened[0]?.text).not.toContain('hunter2');
  });

  test('with onDown direct, an unresolved proxy still blocks: a failed credential delivery never authorizes direct', async () => {
    const r = rig({
      machine: { via: 'us1', onDown: 'direct', scope: ['ferrets'], workerApprovals: [approval] },
      resolution: undefined,
    });
    await r.pusher.syncAll();
    expect(sent(r.opened[0]?.text).state).toBe('blocked');
  });

  test('a link that drops or a worker that closes the channel is pushed to again on the next sync', async () => {
    const r = rig();
    await r.pusher.syncAll();
    r.opened[0]?.end();
    await new Promise(resolve => setTimeout(resolve, 0));
    await r.pusher.sync({ id: WORKER, capabilities: ['proxy'] });
    expect(r.opened).toHaveLength(2);
  });

  test('a worker that refuses is logged and the rest go on; a worker gone from the list lets its channel go', async () => {
    const refused = rig({ refuse: true });
    await refused.pusher.syncAll();
    expect(refused.warnings).toEqual(['a worker would not take the proxy switch']);
    const r = rig();
    await r.pusher.syncAll();
    r.setLinked([]);
    await r.pusher.syncAll();
    expect(r.opened[0]?.closed).toBe(true);
  });

  test('a push that was overtaken by a newer one takes nothing; closing lets everything go; no remotes is quiet', async () => {
    const r = rig();
    const first = r.pusher.sync({ id: WORKER, capabilities: ['proxy'] });
    const second = r.pusher.sync({ id: WORKER, capabilities: ['proxy'] });
    await Promise.all([first, second]);
    expect(r.opened.filter(entry => !entry.closed)).toHaveLength(1);
    r.pusher.close();
    expect(r.opened.every(entry => entry.closed)).toBe(true);
    const none = new WorkerSwitchPusher({
      remotes: () => undefined,
      entry: () => ENTRY,
      machine: () => ({ via: 'us1', onDown: 'stop', scope: ['ferrets'], workerApprovals: [approval] }),
      resolve: async () => usable(),
      audit: () => undefined,
      log: quiet,
    });
    await none.syncAll();
    await none.sync({ id: WORKER, capabilities: ['proxy'] });
  });

  test('a push overtaken while its worker was still answering closes what it opened and keeps the newer one', async () => {
    const closed: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let calls = 0;
    let machine: MachineSwitch = { via: 'us1', onDown: 'stop', scope: ['ferrets'], workerApprovals: [approval] };
    const pusher = new WorkerSwitchPusher({
      remotes: () => ({
        linked: () => [],
        open: async (_machine, _kind, text): Promise<RemoteOpen> => {
          calls += 1;
          if (calls === 1) await gate;
          return {
            ok: true,
            process: {
              output: new ReadableStream<Uint8Array>(),
              write: () => undefined,
              close: () => void closed.push(text),
              ended: new Promise(() => undefined),
            },
          };
        },
      }),
      entry: () => ENTRY,
      machine: () => machine,
      resolve: async () => usable(false),
      audit: () => undefined,
      log: quiet,
    });
    const first = pusher.sync({ id: WORKER, capabilities: ['proxy'] });
    await new Promise(resolve => setTimeout(resolve, 0));
    machine = { via: 'us1', onDown: 'direct', scope: ['ferrets'], workerApprovals: [approval] };
    const second = pusher.sync({ id: WORKER, capabilities: ['proxy'] });
    await second;
    release();
    await first;
    expect(closed).toHaveLength(1);
    expect(sent(closed[0]).onDown).toBe('stop');
  });

  test('a push that throws is logged by its kind, never by its message', async () => {
    const warnings: string[] = [];
    const pusher = new WorkerSwitchPusher({
      remotes: () => undefined,
      entry: () => ENTRY,
      machine: () => ({ via: 'us1', onDown: 'stop', scope: ['ferrets'], workerApprovals: [approval] }),
      resolve: async () => {
        throw new TypeError('hunter2-value');
      },
      audit: () => undefined,
      log: { ...quiet, warn: (line, fields) => void warnings.push(`${line} ${JSON.stringify(fields)}`) },
    });
    await pusher.sync({ id: WORKER, capabilities: ['proxy'] });
    expect(warnings[0]).toContain('TypeError');
    expect(warnings[0]).not.toContain('hunter2');
  });
});

test('off to on closes the old policy and waits for worker retirement before resolving or auditing its replacement', async () => {
  const ended = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let replacing = false;
  let resolving = false;
  const r = rig({
    machine: { via: 'off', onDown: 'stop', scope: ['ferrets'], workerApprovals: [approval] },
    retire: () => (replacing ? ended.promise : Promise.resolve()),
    beforeResolve: () => {
      resolving = true;
      return ready.promise;
    },
  });
  await r.pusher.syncAll();
  replacing = true;
  r.state.machine = { ...r.state.machine, via: 'us1' };
  const update = r.pusher.syncAll();
  expect(r.opened[0]?.closed).toBe(true);
  for (let n = 0; n < 8; n++) await Promise.resolve();
  expect(resolving).toBe(false);
  expect(r.audits).toEqual([]);
  ended.resolve();
  for (let n = 0; n < 8; n++) await Promise.resolve();
  expect(resolving).toBe(true);
  expect(r.audits).toEqual([]);
  ready.resolve();
  await update;
  expect(r.audits).toHaveLength(1);
  expect(sent(r.opened.at(-1)?.text).state).toBe('configured');
});
