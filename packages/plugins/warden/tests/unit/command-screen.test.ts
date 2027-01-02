import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  type DialogEpisodes,
  type DialogNotice,
  WardenDialogWatch,
  type WardenFleetSession,
} from '../../daemon/lib/index.ts';
import { watchableDialogs } from '../../daemon/login-ended-dialog.ts';

/** What Ferrets records of a ferret that stands on `/model`. */
const MODEL = {
  id: 'aaaaaaaaaaaaaaaa',
  harness: 'claude',
  kind: 'other',
  title: 'Select model',
  options: [],
  escape: 'cancel',
};
const ROW = { number: 1, label: 'Claude account with subscription', grantsTrust: false };

/** The notices the Warden's own look raises in 30 and in 90 seconds, a look every 10, while `dialog` stands. */
async function noticesFor(dialog: object, mode: 'auto' | 'interactive' = 'interactive'): Promise<readonly number[]> {
  const fleet = async (): Promise<readonly WardenFleetSession[]> => [
    { config: { id: 'f0', mode, harness: 'claude' }, state: { status: 'running' } } as unknown as WardenFleetSession,
  ];
  const ferrets = { prompt: async () => ({ dialog }) } as unknown as Pick<FerretsApi, 'prompt'>;
  const raised: DialogNotice[] = [];
  let memory: DialogEpisodes = {};
  const watch = new WardenDialogWatch({
    dialogs: async () => await watchableDialogs(ferrets, fleet),
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    notices: {
      raise: async notice => {
        raised.push(notice);
        return 'created';
      },
      clear: async () => undefined,
    },
    record: () => undefined,
  });
  const counts: number[] = [];
  for (let second = 0; second <= 90; second += 10) {
    await watch.look(true);
    if (second === 30 || second === 90) counts.push(raised.length);
  }
  return counts;
}

describe('a screen that a command of the harness opened', () => {
  it('should be no notice of the Warden, after 30 seconds or 90, whoever drives the ferret', async () => {
    should(await noticesFor(MODEL)).deepEqual([0, 0]);
    should(await noticesFor(MODEL, 'auto')).deepEqual([0, 0]);
  });

  it('should leave every other screen its one notice: one with rows, one with text to read, one of a known kind', async () => {
    should(await noticesFor({ ...MODEL, title: 'Login', options: [ROW] })).deepEqual([1, 1]);
    should(await noticesFor({ ...MODEL, title: 'Claude in Chrome', body: 'Works with your browser.' })).deepEqual([
      1, 1,
    ]);
    should(await noticesFor({ ...MODEL, kind: 'hooks-list' })).deepEqual([1, 1]);
  });
});
