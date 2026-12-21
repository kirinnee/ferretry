import { expect, test } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import { raiseFastHeld } from '../../../../daemon/features/fast-hold.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';

/** The one notice both holders of a ferret's fast-on ask raise: about the ferret, standing, one item per ferret. */
test('tells the owner through Asks: a standing notice about the ferret, naming the command that allows it', async () => {
  const sent: Array<{ notice: { title: string; howToResolve: string; about?: unknown }; options: unknown }> = [];
  const f = {
    needs: { asks: { notify: async (notice: never, options: never) => void sent.push({ notice, options }) } },
    kernel: { identity: { binaries: { client: 'fy' } } },
  } as unknown as FerretsContext;
  await raiseFastHeld(f, 'f1' as FerretId, 'f3' as FerretId);
  expect(sent.length).toBe(1);
  expect(sent[0]?.notice.howToResolve).toBe('To allow it, run: fy ferret fast on --ferret f1');
  expect(sent[0]?.notice.about).toEqual({ kind: 'ferret', ref: 'f1' });
  expect(sent[0]?.options).toMatchObject({ raiseKey: 'ferret-settings.fast:f1', mode: 'standing' });
});
