import { describe, expect, test } from 'bun:test';
import { ago, remoteVerbs, renderMachines } from '../../cli/machines.ts';
import { joinMachines } from '../../contract/index.ts';
import { devicesView, id, linked, NOW_MS, registered } from '../support/machines.ts';

function harness(over: { readonly ask?: ((message: string) => Promise<string>) | undefined } = {}) {
  const calls: { route: string; init?: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const devices = [
    registered('a', 'Mac mini'),
    registered('b', 'Android VM 1'),
    registered('c', 'Box'),
    registered('d', 'Box'),
  ];
  const verbs = remoteVerbs({
    client: {
      call: async <A>(route: string, init?: unknown) => {
        calls.push({ route, init });
        if (route === 'GET /v1/pair/devices') return devicesView(devices) as A;
        if (route === 'GET /v1/remotes') return { workers: [linked('a', 'Mac mini', ['ios', 'watchos'])] } as A;
        return {} as A;
      },
    },
    io: {
      out: t => out.push(t),
      err: t => err.push(t),
      isTty: true,
      ...(over.ask === undefined ? {} : { ask: over.ask }),
    },
    nowMs: () => NOW_MS,
  });
  const revokes = () => calls.filter(c => c.route.startsWith('DELETE'));
  return { verbs, out, err, revokes };
}
const run = (
  handler: (i: never) => Promise<number>,
  args: string[] = [],
  options: Record<string, string | boolean> = {},
) => handler({ args, options } as never);

describe('fy remote list', () => {
  test('prints a table: online first, what it can run, and when an offline machine was last seen', async () => {
    const { verbs, out } = harness();
    expect(await run(verbs['remote list'])).toBe(0);
    const lines = out.join('').trimEnd().split('\n');
    expect(lines[0]).toMatch(/^NAME\s+STATE\s+CAN RUN\s+ID$/u);
    expect(lines[1]).toMatch(/^Mac mini\s+online\s+iPhone and iPad, Watch\s+fy_device_id_a+$/u);
    expect(lines[2]).toMatch(/^Android VM 1\s+offline\s+last seen 1h ago\s+fy_device_id_b+$/u);
  });

  test('--json prints the joined machines, and an empty list says how to add one', async () => {
    const { verbs, out } = harness();
    await run(verbs['remote list'], [], { json: true });
    expect(JSON.parse(out.join(''))).toHaveLength(4);
    expect(renderMachines([], NOW_MS)).toContain('Add machine');
  });

  test('a shell with no clock prints the date as it is', () => {
    const [machine] = joinMachines([registered('b', 'VM')], []);
    expect(renderMachines(machine === undefined ? [] : [machine], undefined)).toContain(
      'last seen 2026-12-19T09:00:00.000Z',
    );
    expect(ago(NOW_MS - 30_000, NOW_MS)).toBe('just now');
    expect(ago(NOW_MS - 3 * 86_400_000, NOW_MS)).toBe('3d ago');
  });
});

describe('fy remote revoke', () => {
  test('asks first, and revokes only on the typed word', async () => {
    const asked: string[] = [];
    const yes = harness({ ask: async m => (asked.push(m), 'revoke') });
    expect(await run(yes.verbs['remote revoke'], ['Mac mini'])).toBe(0);
    expect(asked[0]).toContain('"Mac mini"');
    expect(yes.revokes()).toEqual([
      { route: 'DELETE /v1/pair/devices/:deviceId', init: { params: { deviceId: id('a') } } },
    ]);

    const no = harness({ ask: async () => 'nope' });
    expect(await run(no.verbs['remote revoke'], ['Mac mini'])).toBe(1);
    expect(no.revokes()).toEqual([]);
    expect(no.err.join('')).toContain('still registered');
  });

  test('off a terminal it refuses without --yes, and --yes skips the question', async () => {
    const quiet = harness();
    expect(await run(quiet.verbs['remote revoke'], ['Mac mini'])).toBe(1);
    expect(quiet.err.join('')).toContain('--yes');
    expect(quiet.revokes()).toEqual([]);
    expect(await run(quiet.verbs['remote revoke'], [id('b')], { yes: true })).toBe(0);
    expect(quiet.revokes()).toHaveLength(1);
  });

  test('an unknown or ambiguous machine revokes nothing and names the way out', async () => {
    const h = harness();
    expect(await run(h.verbs['remote revoke'], ['Nope'], { yes: true })).toBe(1);
    expect(h.err.join('')).toContain('fy remote list');
    expect(await run(h.verbs['remote revoke'], ['Box'], { yes: true })).toBe(1);
    expect(h.err.join('')).toContain('Use its id');
    expect(h.revokes()).toEqual([]);
  });
});
