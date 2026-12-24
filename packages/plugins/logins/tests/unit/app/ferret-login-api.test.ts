import { describe, expect, it } from 'bun:test';
import {
  readFerretFacts,
  readRestartWaits,
  readToolSaysEnded,
  restartFerret,
} from '../../../app/lib/ferret-login-api.ts';
import { scripted } from './support/client.ts';

const RESTART = 'POST /v1/restarts';
const none = { restarted: [], queued: [], failed: [] };

describe('the calls behind the sign-in card of a chat', () => {
  it('guess nothing when the computer does not answer', async () => {
    const away = scripted({});
    expect(await readFerretFacts(away, 'f1')).toBeUndefined();
    expect(await readToolSaysEnded(away, 'f1')).toBe(false);
    expect(await readRestartWaits(away, 'f1')).toBeUndefined();
  });

  it('know this ferret’s restart from another one’s', async () => {
    const queue = { 'GET /v1/restarts': { queued: [{ id: 'f2' }] } };
    expect(await readRestartWaits(scripted(queue), 'f1')).toBe(false);
    expect(await readRestartWaits(scripted(queue), 'f2')).toBe(true);
  });

  it('say how asking for a restart ended', async () => {
    const asked = async (answer: object) =>
      await restartFerret(scripted({ [RESTART]: { ...none, ...answer } }), 'f1', 'r');
    expect(await asked({ restarted: [{ id: 'f1' }] })).toEqual({ kind: 'restarted' });
    expect(await asked({ queued: [{ id: 'f1', reason: 'blocked' }] })).toEqual({ kind: 'waits' });
    expect(await asked({ failed: [{ id: 'f1', reason: 'No room.' }] })).toEqual({
      kind: 'refused',
      sentence: 'No room.',
    });
    expect(await asked({ restarted: [{ id: 'f2' }] })).toEqual({
      kind: 'refused',
      sentence: 'It could not be restarted, because it is not running any more.',
    });
  });
});
