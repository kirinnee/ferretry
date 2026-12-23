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
});
