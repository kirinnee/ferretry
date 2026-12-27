import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, test } from 'bun:test';
import { OlderCopies } from '../../../app/views/older-copies.tsx';
import { copiesWords, copyDate, keptWords, olderCopies, sizeOf } from '../../../contract/copies.ts';
import type { UpdateCopiesView } from '../../../contract/index.ts';

ensureDom();
const GB = 1024 * 1024;
const copy = (day: number, older: boolean) => ({ stamp: `202612${String(day)}-121100`, kilobytes: GB, older });
const five: UpdateCopiesView = {
  copies: [copy(27, false), copy(26, false), copy(25, false), copy(24, true), copy(23, true)],
  back: '20261227-121100',
  unfinishedKilobytes: 0,
  deleting: false,
  failed: false,
};
const three: UpdateCopiesView = { ...five, copies: five.copies.slice(0, 3) };

/** A computer whose answers are given one after the other; the last one stays. */
function computer(reads: readonly unknown[], deletion: () => unknown = () => ({ ...three, deleting: true })) {
  const calls: { readonly key: string; readonly body?: unknown }[] = [];
  let read = 0;
  const client = {
    call: async (key: string, options?: { readonly body?: unknown }) => {
      calls.push({ key, ...(options?.body === undefined ? {} : { body: options.body }) });
      if (key.startsWith('POST')) return deletion();
      const answer = reads[Math.min(read, reads.length - 1)];
      read += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as PluginClient;
  return { client, calls };
}
const settle = async (): Promise<void> => await interact(async () => await Bun.sleep(0));
const press = async (root: ParentNode, name: string): Promise<void> => {
  const button = [...root.querySelectorAll('button')].find(each => each.textContent?.startsWith(name));
  if (button === undefined) throw new Error(`no button ${name}`);
  await interact(() => button.click());
  await settle();
};

describe('the words of the copies', () => {
  test('how many, how big, and that nothing deletes them by itself', () => {
    expect(copiesWords(five)).toBe(
      '5 copies, 5.0 GB together. Every update keeps one, so you can go back. Nothing deletes them by itself.',
    );
    expect(copiesWords({ ...five, copies: [copy(27, false)] })).toStartWith('1 copy, 1.0 GB. ');
    expect([sizeOf(1), sizeOf(5 * 1024)]).toEqual(['1 MB', '5 MB']);
    expect([copyDate('20261201-090500'), copyDate('20261301-090500')]).toEqual(['Dec 1, 09:05', '13 1, 09:05']);
    expect(olderCopies({ ...five, unfinishedKilobytes: GB })).toEqual({
      stamps: ['20261224-121100', '20261223-121100'],
      kilobytes: 3 * GB,
    });
  });
  test('what stays, and which one Ferretry can go back to', () => {
    expect(keptWords(five)).toBe('The newest three stay, and Ferretry can go back to the one of Dec 27, 12:11.');
    const old = {
      ...five,
      back: '20261224-121100',
      copies: five.copies.map((each, at) => ({ ...each, older: at > 3 })),
    };
    expect(keptWords(old)).toBe('The newest three stay, and also the one Ferretry can go back to (Dec 24, 12:11).');
    const none = 'None of these copies has its old version beside it, so none can be gone back to by itself.';
    expect(keptWords({ ...five, back: null })).toBe(`The newest three stay. ${none}`);
    expect(keptWords({ ...five, back: null, copies: five.copies.slice(0, 2) })).toBe(`The newest two stay. ${none}`);
    expect(keptWords({ ...five, back: null, copies: five.copies.slice(0, 1) })).toBe(`The newest one stays. ${none}`);
  });
});

describe('Settings › Updates › copies of your data', () => {
  test('the first press only asks, and says what goes and what stays; "Keep them" deletes nothing', async () => {
    const { client, calls } = computer([five]);
    const v = await mount(<OlderCopies client={client} />);
    await settle();
    await press(v.container, 'Delete older copies, 2.0 GB');
    expect(v.container.textContent).toContain(
      'This deletes 2 copies, from Dec 23, 12:11 to Dec 24, 12:11, 2.0 GB. It cannot be undone. The newest three stay, and Ferretry can go back to the one of Dec 27, 12:11. A copy you want to keep for good: move it to another folder first.',
    );
    await press(v.container, 'Keep them');
    expect(v.container.textContent).toContain('Delete older copies');
    expect(calls.map(each => each.key)).toEqual(['GET /v1/daemon/update/copies']);
    await v.unmount();
  });

  test('the second press deletes exactly what was shown, and the page follows it to its end', async () => {
    const { client, calls } = computer([five, three]);
    const v = await mount(<OlderCopies client={client} />);
    await settle();
    await press(v.container, 'Delete older copies');
    await press(v.container, 'Delete for good');
    expect(calls[1]).toEqual({
      key: 'POST /v1/daemon/update/copies/delete',
      body: { stamps: ['20261224-121100', '20261223-121100'] },
    });
    expect(v.container.textContent).toContain('Deleting the older copies…');
    expect(v.container.querySelector('button')).toBeNull();
    await v.unmount();
  });

  test('what could not be deleted is said, with where it is', async () => {
    const v = await mount(
      <OlderCopies client={computer([{ ...three, unfinishedKilobytes: GB, failed: true }]).client} />,
    );
    await settle();
    expect(v.container.textContent).toContain('Not everything could be deleted.');
    await v.unmount();
  });

  test('a refusal is said, and the list is read again', async () => {
    const { client, calls } = computer([five], () => {
      throw new Error('the copies have changed since this page showed them. Nothing was deleted: look again');
    });
    const v = await mount(<OlderCopies client={client} />);
    await settle();
    await press(v.container, 'Delete older copies');
    await press(v.container, 'Delete for good');
    expect(v.container.textContent).toContain('Nothing was deleted: look again');
    expect(calls.filter(each => each.key.startsWith('GET')).length).toBe(2);
    await v.unmount();
  });

  test('nothing to delete draws no button; what an earlier deletion left can go alone', async () => {
    const none = await mount(<OlderCopies client={computer([three]).client} />);
    await settle();
    expect(none.container.textContent).toContain('3 copies, 3.0 GB together');
    expect(none.container.querySelector('button')).toBeNull();
    await none.unmount();
    const left = await mount(<OlderCopies client={computer([{ ...three, unfinishedKilobytes: GB }]).client} />);
    await settle();
    await press(left.container, 'Delete older copies, 1.0 GB');
    expect(left.container.textContent).toContain('This deletes what an earlier deletion left.');
    await left.unmount();
  });

  test('a computer that cannot list them, and one without a copy, draw no row', async () => {
    for (const answer of [new Error('no such route'), { ...three, copies: [] }]) {
      const v = await mount(<OlderCopies client={computer([answer]).client} />);
      await settle();
      expect(v.container.textContent).toBe('');
      await v.unmount();
    }
  });
});
