import { afterEach, expect, it } from 'bun:test';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import type { DurianReader, Reading } from '../../../../app/hypermedia/durian-reader.ts';
import { DurianReaderContext } from '../../../../app/hypermedia/use-durian-reading.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

/** A reader whose every answer is `reading`. */
const answering = (reading: Reading): DurianReader =>
  ({
    slot: () => ({}),
    snapshot: () => reading,
    warm: () => {},
    want: () => {},
    release: () => {},
    subscribe: () => () => {},
  }) as unknown as DurianReader;

const plainOf = async (reading: Reading): Promise<Element | null> => {
  view = await mount(
    <DurianReaderContext.Provider value={answering(reading)}>
      <HypermediaProse arriving text="The folder holds" />
    </DurianReaderContext.Provider>,
  );
  return view.container.querySelector('pre.fy-hm-plain');
};

/** The first words of a live reply are on screen a frame or two before their document: in its type, or the reader sees the face change. */
it('draws the words of a message still being read in the type of its document', async () => {
  const words = await plainOf({ kind: 'pending' });
  expect(words?.textContent).toBe('The folder holds');
  expect(words?.classList.contains('fy-hm-awaited')).toBe(true);
});

it('draws a message that stays plain text as it was', async () => {
  const words = await plainOf({ kind: 'plain', reason: 'capped' } as Reading);
  expect(words?.textContent).toBe('The folder holds');
  expect(words?.classList.contains('fy-hm-awaited')).toBe(false);
});
