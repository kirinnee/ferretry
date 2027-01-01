import { describe, expect, test } from 'bun:test';
import type { WatchRow } from '../../contract/index.ts';
import { ownerStanding, world } from '../support/world.ts';

const SPEC = {
  probe: { kind: 'command', target: 'tail -n 5 app.log', timeoutSec: 10 },
  everySec: 60,
  window: 'forever',
  rules: [{ kind: 'contains', text: 'ERROR' }],
  wake: 'fy-lead',
  decisionApi: false,
  modelFilter: false,
};

describe('start, approve, stop and show over the routes', () => {
  test("the owner's start is approved at once; a ferret's on a task that is not its own is refused in a sentence, and nothing waits", async () => {
    const w = await world();
    const owned = await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC });
    expect(owned.status).toBe(200);
    expect(owned.json.approval).toBe('approved');
    w.as(w.lead);
    const refused = await w.call<{ error: string }>('POST', '/v1/watches/F2', { spec: SPEC });
    expect(refused.status).toBe(403);
    expect(refused.json.error).toContain('cannot start a watch on it');
    expect(w.db.rows("SELECT task FROM watches WHERE task = 'F2'")).toEqual([]);
    await w.host.stop();
  });

  test('only the owner approves, and only the spec they read', async () => {
    const w = await world();
    w.as(holding(['fleet.use']));
    const pending = (await w.call<WatchRow>('POST', '/v1/watches/F2', { spec: SPEC })).json;
    // a ferret cannot approve a watch
    w.as(w.lead);
    const own = await w.call('POST', '/v1/watches/F2/approve', { digest: pending.digest });
    expect([401, 403]).toContain(own.status);
    w.as(ownerStanding());
    const stale = await w.call('POST', '/v1/watches/F2/approve', { digest: 'a'.repeat(64) });
    expect(stale.status).toBe(409);
    const ok = await w.call<WatchRow>('POST', '/v1/watches/F2/approve', { digest: pending.digest });
    expect(ok.json.approval).toBe('approved');
    await w.host.stop();
  });

  test('a second start on a running watch replaces it and says so; after a stop it can be started again clean', async () => {
    const w = await world();
    expect((await w.call('POST', '/v1/watches/F1', { spec: SPEC })).status).toBe(200);
    const second = await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC });
    expect(second.status).toBe(200);
    expect(second.json.note).toContain('replaced by this one');
    const stopped = await w.call<WatchRow>('POST', '/v1/watches/F1/stop', {});
    expect(stopped.json.state).toBe('stopped');
    expect(stopped.json.stats.stoppedAt).toBeDefined();
    expect(stopped.json.window.state).toBe('stopped');
    const again = await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC });
    expect(again.json.state).toBe('active');
    expect(again.json.stats.stoppedAt).toBeUndefined();
    expect(again.json.note).toBeUndefined();
    await w.host.stop();
  });

  test('another ferret may not stop a watch that is neither its own nor its to hear', async () => {
    const w = await world();
    await w.call('POST', '/v1/watches/F1', { spec: SPEC });
    w.as(w.other);
    expect((await w.call('POST', '/v1/watches/F1/stop', {})).status).toBe(403);
    w.as(w.lead);
    expect((await w.call('POST', '/v1/watches/F1/stop', {})).status).toBe(200);
    await w.host.stop();
  });

  test('only the lead it wakes, or the owner, says that a watch was heard; and nothing of the watch moves', async () => {
    const w = await world();
    const before = (await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC })).json;
    w.as(w.other);
    expect((await w.call('POST', '/v1/watches/F1/heard')).status).toBe(403);
    for (const who of [w.lead, ownerStanding()]) {
      w.as(who);
      const heard = await w.call<WatchRow>('POST', '/v1/watches/F1/heard');
      expect([heard.status, heard.json]).toEqual([200, before]);
    }
    expect((await w.call('POST', '/v1/watches/F9/heard')).status).toBe(404);
    await w.call('POST', '/v1/watches/F1/stop', {});
    expect((await w.call('POST', '/v1/watches/F1/heard')).status).toBe(409);
    await w.host.stop();
  });

  test('a spec is refused with its sentence: blank target, unknown wake, github before its reader exists, bad task id', async () => {
    const w = await world();
    const blank = await w.call('POST', '/v1/watches/F1', {
      spec: { ...SPEC, probe: { ...SPEC.probe, target: '   ' } },
    });
    expect(blank.status).toBe(400);
    const nobody = await w.call('POST', '/v1/watches/F1', { spec: { ...SPEC, wake: 'fy-nobody' } });
    expect(nobody.status).toBe(404);
    const github = await w.call('POST', '/v1/watches/F1', {
      spec: { ...SPEC, probe: { kind: 'github', target: 'kirinnee/ferretry#1', timeoutSec: 10 } },
    });
    expect(github.status).toBe(409);
    expect((await w.call('POST', '/v1/watches/not-a-task', { spec: SPEC })).status).toBe(400);
    expect((await w.call('GET', '/v1/watches/F9')).status).toBe(404);
    await w.host.stop();
  });
});

/** A caller as the boundary hands the handler: the credential's standing plus grants that allow only the named demands. */
const holding = (allowed: readonly string[], base = ownerStanding()) => ({
  ...base,
  governance: {
    governed: true,
    decide: (demand: { capability: string; axis: string }) =>
      allowed.includes(`${demand.capability}.${demand.axis}`)
        ? { allowed: true as const, refusal: 'granted' as const }
        : { allowed: false as const, refusal: 'device-not-granted' as const },
  },
});
const HTTP = { ...SPEC, probe: { kind: 'http', target: 'https://example.com/health', timeoutSec: 10 } };
const FILE = { ...SPEC, probe: { kind: 'file', target: 'logs/app.log', timeoutSec: 10 } };

describe('who may approve a watch is ONE question, asked at start and at /approve (rule a)', () => {
  test('a --limited device (fleet.use only) can start a watch, but it is stored waiting and never runs', async () => {
    const w = await world();
    w.as(holding(['fleet.use']));
    const started = await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC });
    expect(started.status).toBe(200);
    expect(started.json.approval).toBe('pending');
    expect(w.db.rows("SELECT approved_digest AS d FROM watches WHERE task = 'F1'")[0]).toEqual({ d: null });
    await w.host.stop();
  });

  test('a device with fleet.configure but not terminal.use starts a command or file watch waiting; an http one is approved', async () => {
    const w = await world();
    w.as(holding(['fleet.use', 'fleet.configure']));
    expect((await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC })).json.approval).toBe('pending');
    expect((await w.call<WatchRow>('POST', '/v1/watches/F2', { spec: FILE })).json.approval).toBe('pending');
    expect((await w.call<WatchRow>('POST', '/v1/watches/F3', { spec: HTTP })).json.approval).toBe('approved');
    await w.host.stop();
  });

  test('a device holding fleet.configure AND terminal.use starts approved', async () => {
    const w = await world();
    w.as(holding(['fleet.use', 'fleet.configure', 'terminal.use']));
    expect((await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC })).json.approval).toBe('approved');
    expect((await w.call<WatchRow>('POST', '/v1/watches/F2', { spec: FILE })).json.approval).toBe('approved');
    await w.host.stop();
  });

  test('a caller with no grants read at all is never approving (it fails closed)', async () => {
    const w = await world();
    w.as({ ...ownerStanding(), governance: undefined } as never);
    expect((await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC })).json.approval).toBe('pending');
    await w.host.stop();
  });

  test('/approve asks the same: no terminal.use means no approval of a command watch, and nothing changes', async () => {
    const w = await world();
    w.as(holding(['fleet.use']));
    const pending = (await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: SPEC })).json;
    w.as(holding(['fleet.use', 'fleet.configure']));
    const refused = await w.call<{ error: string }>('POST', '/v1/watches/F1/approve', { digest: pending.digest });
    expect(refused.status).toBe(403);
    expect(refused.json.error).toContain('terminal');
    expect((await w.call<WatchRow>('GET', '/v1/watches/F1')).json.approval).toBe('pending');
    w.as(holding(['fleet.use', 'fleet.configure', 'terminal.use']));
    const ok = await w.call<WatchRow>('POST', '/v1/watches/F1/approve', { digest: pending.digest });
    expect(ok.json.approval).toBe('approved');
    await w.host.stop();
  });

  test('a device without fleet.configure cannot approve even an http watch', async () => {
    const w = await world();
    w.as(holding(['fleet.use']));
    const pending = (await w.call<WatchRow>('POST', '/v1/watches/F1', { spec: HTTP })).json;
    expect(pending.approval).toBe('pending');
    const refused = await w.call('POST', '/v1/watches/F1/approve', { digest: pending.digest });
    expect(refused.status).toBe(403);
    await w.host.stop();
  });
});

describe('a spec that is not usable is a 400, never a 500', () => {
  test('an http target that is not a URL, and a target with hidden characters', async () => {
    const w = await world();
    for (const target of ['not a url', 'http://', 'https://a b']) {
      const got = await w.call('POST', '/v1/watches/F1', {
        spec: { ...SPEC, probe: { kind: 'http', target, timeoutSec: 10 } },
      });
      expect(got.status).toBe(400);
    }
    const hidden = await w.call('POST', '/v1/watches/F1', {
      spec: { ...SPEC, probe: { ...SPEC.probe, target: 'echo ok\r\u001b[2K' } },
    });
    expect(hidden.status).toBe(400);
    await w.host.stop();
  });
});

describe('a body that is not JSON', () => {
  test('is refused with its own sentence, before any spec is read', async () => {
    const w = await world();
    const refused = await w.call<{ error: string }>('POST', '/v1/watches/F1', '{"spec": not json');
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: 'invalid_json' });
    expect((await w.call('GET', '/v1/watches/F1')).status).toBe(404);
    await w.host.stop();
  });
});
