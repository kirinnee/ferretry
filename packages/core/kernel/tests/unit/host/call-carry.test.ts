/**
 * A callback that runs after its request has returned (a child's output, a timer) must act as the call that made it, or a
 * plugin's write on a person's behalf would count as a job's and wait. The sign-in flows carry the call with
 * `AsyncResource.bind`; this proves in the real runtime that the kernel's call scope survives exactly that, and that
 * without it a later callback is a ferret's (the held case).
 */
import { describe, expect, test } from 'bun:test';
import { AsyncResource } from 'node:async_hooks';
import { currentActor, currentStanding, runInCall } from '../../../host/call-scope.ts';

const later = (run: () => void): Promise<void> =>
  new Promise(done => {
    setTimeout(() => {
      run();
      done();
    }, 5);
  });

describe('a callback that outlives its request', () => {
  test('bound inside a person’s call, it runs as that person; unbound, it is a ferret’s (held)', async () => {
    let bound: (() => void) | undefined;
    const seen: { bound?: string; unbound?: string; standing?: unknown } = {};
    await runInCall({ actor: 'owner-viewer', standing: { kind: 'device' } as never }, async () => {
      bound = AsyncResource.bind(() => {
        seen.bound = currentActor();
        seen.standing = currentStanding();
      });
    });
    await later(() => bound?.());
    await later(() => {
      seen.unbound = currentActor();
    });
    expect(seen.bound).toBe('owner-viewer');
    expect(seen.standing).toEqual({ kind: 'device' });
    expect(seen.unbound).toBe('ferret');
  });

  test('bound inside a ferret’s call it stays a ferret’s: carrying the call never promotes anybody', async () => {
    let bound: (() => void) | undefined;
    let actor: string | undefined;
    await runInCall({ actor: 'ferret' }, async () => {
      bound = AsyncResource.bind(() => {
        actor = currentActor();
      });
    });
    await later(() => bound?.());
    expect(actor).toBe('ferret');
  });

  test('two flows interleaved: a ferret’s call started in the same moment never borrows the person’s standing, nor the other way', async () => {
    const order: string[] = [];
    const seen: Record<string, string | undefined> = {};
    const standings: Record<string, unknown> = {};
    const bindings: Record<string, () => void> = {};
    const start = (name: string, actor: 'owner-viewer' | 'ferret', standing?: unknown): Promise<void> =>
      runInCall({ actor, ...(standing === undefined ? {} : { standing: standing as never }) }, async () => {
        // Both requests are in flight together: each yields before and after binding.
        await Promise.resolve();
        order.push(`${name}:bind`);
        bindings[name] = AsyncResource.bind(() => {
          seen[name] = currentActor();
          standings[name] = currentStanding();
        });
        await new Promise(done => setTimeout(done, 1));
        order.push(`${name}:done`);
      });
    await Promise.all([start('person', 'owner-viewer', { kind: 'device' }), start('ferret', 'ferret')]);
    // Run the two callbacks in the opposite order, from outside any call, and nested inside each other's call.
    await later(() => bindings.ferret?.());
    await runInCall({ actor: 'owner-viewer', standing: { kind: 'device' } as never }, async () => {
      bindings.ferret?.();
      expect(currentActor()).toBe('owner-viewer');
    });
    await later(() => bindings.person?.());
    await runInCall({ actor: 'ferret' }, async () => {
      bindings.person?.();
      expect(currentActor()).toBe('ferret');
    });
    expect(seen.ferret).toBe('ferret');
    expect(standings.ferret).toBeUndefined();
    expect(seen.person).toBe('owner-viewer');
    expect(standings.person).toEqual({ kind: 'device' });
    expect(order).toContain('person:bind');
    expect(order).toContain('ferret:bind');
  });
});
