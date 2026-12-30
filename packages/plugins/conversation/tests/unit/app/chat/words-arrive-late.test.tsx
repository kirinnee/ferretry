/**
 * WORDS THAT COME LATE NEVER UNDRAW A MESSAGE: a chat whose words arrive after its first paint, and a message that has just ended, keep their last
 * drawing until the new reading is there. Never the plain text for a moment, so the list does not jump.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { PENDING_PROSE_ATTRIBUTE, type ProseTerm } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { inShell } from '../hypermedia/surface-fixture.tsx';

ensureDom();

const WORDS: readonly ProseTerm[] = [{ term: 'cache', meaning: 'work kept for later', from: 'From the project' }];
const TEXT = 'The cache is warm.\n\nA second paragraph stands below it.';

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

/** Draws `first`, waits until it stands, then draws `next` and looks at the page at every step until the word is dotted. */
const lateWords = async (first: { arriving: boolean; terms?: readonly ProseTerm[] }, next: { arriving: boolean }) => {
  const mounted = await mount(
    inShell(
      <HypermediaProse
        arriving={first.arriving}
        text={TEXT}
        {...(first.terms === undefined ? {} : { terms: first.terms })}
      />,
    ) as never,
  );
  view = mounted;
  await settleUntil(() => mounted.container.querySelector('.dh-doc') !== null, 'the message stands', interact);
  const undrawn: string[] = [];
  const look = (step: string): void => {
    const plain = mounted.container.querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`) !== null;
    if (mounted.container.querySelector('.dh-doc') === null || plain) undrawn.push(step);
  };
  await mounted.render(inShell(<HypermediaProse arriving={next.arriving} terms={WORDS} text={TEXT} />) as never);
  look('after the new words');
  for (let turn = 0; turn < 200 && mounted.container.querySelector('button.glossary-term') === null; turn += 1) {
    await interact(() => new Promise(done => setTimeout(done, 5)));
    look(`while reading ${String(turn)}`);
  }
  return { undrawn, dotted: mounted.container.querySelector('button.glossary-term') !== null };
};

describe('words that come late', () => {
  it('a chat whose words come after its first paint keeps its drawing until the new reading is there', async () => {
    const result = await lateWords({ arriving: false }, { arriving: false });
    expect(result).toEqual({ undrawn: [], dotted: true });
  });

  it('a message that has just ended, with its words, keeps its drawing too', async () => {
    const result = await lateWords({ arriving: true }, { arriving: false });
    expect(result).toEqual({ undrawn: [], dotted: true });
  });
});
