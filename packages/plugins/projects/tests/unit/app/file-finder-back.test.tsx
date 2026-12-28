/**
 * THE COMPUTER COMES BACK, AND THE FILE FINDER ASKS ONCE MORE for the words in its box when nothing answered them: typed while the link was
 * down, or in the very moment it came up. Once, and never for words that were answered, refused, or are no longer in the box.
 */
import type { ViewPlace } from '@ferretry/app';
import { interact, type Mounted, mount, must, settleUntil, WithViewPlace } from '@ferretry/app/testing';
import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { FileFinder } from '../../../app/features/file-finder/file-finder.tsx';
import { type Call, PROJECT, refusal, scripted, typeInto } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';

const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});

const lost = () => new Error('The connection to this machine was lost before it answered.');
const never = () => new Promise<never>(() => undefined);

/** A finder whose first list has been read, with the link under the test's hand. `search` answers each read that has words. */
const opened = async (search: (call: Call, nth: number) => unknown) => {
  const calls: Call[] = [];
  const asked = (): Call[] => calls.filter(call => call.query?.q !== undefined);
  let setOnline: (online: boolean) => void = () => undefined;
  const client = scripted(
    {
      [FILES]: (call: Call) =>
        call.query?.q === undefined ? answerFor(summaryOf(), undefined, 50) : search(call, asked().length),
    },
    calls,
  );
  function Page() {
    const [online, set] = useState(true);
    setOnline = set;
    return (
      <WithViewPlace place={place(online)}>
        <FileFinder client={client} project={PROJECT} timings={{ debounceMs: 5, pollMs: 5 }} />
      </WithViewPlace>
    );
  }
  const view: Mounted = await mount(<Page />);
  const turn = (work: () => unknown = () => undefined): Promise<void> =>
    interact(async () => {
      await work();
      await new Promise<void>(resolve => setTimeout(resolve, 2));
    });
  const until = async (ready: () => boolean, what: string): Promise<void> => await settleUntil(ready, what, turn);
  const box = (): HTMLInputElement =>
    must(view.container.querySelector<HTMLInputElement>('[data-finder-input]'), 'the box');
  const rows = (): number => view.container.querySelectorAll('[data-finder-row]').length;
  // The first list is read twice (at once, and once more when it has come): both are over before a test begins.
  await until(() => calls.length === 2 && rows() > 1, 'the first list');
  return {
    view,
    asked,
    until,
    rows,
    link: (online: boolean) => turn(() => setOnline(online)),
    type: (words: string) => turn(() => typeInto(box(), words)),
    /** Long enough for any further read to have been sent (the typing pause is 5 ms here). */
    quiet: () => turn(() => new Promise<void>(resolve => setTimeout(resolve, 40))),
    error: () => view.container.querySelector('[data-finder-error]')?.textContent ?? null,
  };
};
const found = (call: Call) => answerFor(summaryOf(), call.query?.q, 50);

describe('the finder when the computer comes back', () => {
  it('asks once more for words whose read never came back, and opens no passkey prompt for it', async () => {
    const page = await opened((call, nth) => (nth === 1 ? never() : found(call)));
    await page.link(false);
    await page.type('scan');
    await page.until(() => page.asked().length === 1, 'the read while the link is down');
    await page.link(true);
    await page.until(() => page.rows() === 1, 'the file');
    await page.quiet();
    expect(page.asked().map(call => [call.query?.q, call.quiet])).toEqual([
      ['scan', undefined],
      ['scan', true],
    ]);
    await page.view.unmount();
  });

  it('asks once more for words whose read failed, and takes the line that said so away', async () => {
    const page = await opened((call, nth) => (nth === 1 ? lost() : found(call)));
    await page.link(false);
    await page.type('scan');
    await page.until(() => page.error() !== null, 'the line that says it failed');
    await page.link(true);
    await page.until(() => page.rows() === 1, 'the file');
    expect(page.error()).toBeNull();
    expect(page.asked()).toHaveLength(2);
    await page.view.unmount();
  });

  it('words typed in the moment it is back, and lost: once more by itself, and the second loss is said', async () => {
    const page = await opened(lost);
    await page.link(false);
    await page.link(true);
    await page.type('scan');
    await page.until(() => page.error() !== null, 'the line that says it failed');
    await page.quiet();
    expect(page.asked()).toHaveLength(2);
    expect(page.error()).toBe(
      'Could not refresh: The connection to this machine was lost before it answered. Showing the last answer.',
    );
    await page.view.unmount();
  });

  it('asks only for the words the box holds now', async () => {
    const page = await opened((call, nth) => (nth <= 2 ? never() : found(call)));
    await page.link(false);
    await page.type('scan');
    await page.until(() => page.asked().length === 1, 'the first words');
    await page.type('README');
    await page.until(() => page.asked().length === 2, 'the next words');
    await page.link(true);
    await page.until(() => page.rows() === 1, 'the file');
    await page.quiet();
    expect(page.asked().map(call => call.query?.q)).toEqual(['scan', 'README', 'README']);
    await page.view.unmount();
  });

  it('leaves words alone that were answered, or refused, and a read that was sent once it was back', async () => {
    for (const answer of [found, () => refusal(403, 'this device may not read files here')]) {
      const page = await opened(answer);
      await page.type('scan');
      await page.until(() => page.rows() === 1 || page.error() !== null, 'the answer');
      await page.link(false);
      await page.link(true);
      await page.quiet();
      expect(page.asked()).toHaveLength(1);
      await page.type('README');
      await page.quiet();
      expect(page.asked()).toHaveLength(2);
      await page.view.unmount();
    }
  });
});
