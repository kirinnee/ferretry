import { beforeEach, describe, expect, it } from 'bun:test';
import { MESSAGE_BOX_SLOT, type MessageBoxSlotProps, type ChosenFerretAccount } from '@ferretry/core-ferrets/contract';
import { WithSlotPanels } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { run, runAsync } from '../support/react.ts';
import { page, type Harness } from './page-support.tsx';

const MiB = 1024 * 1024;
const holder: { props?: MessageBoxSlotProps } = {};
const box = (): MessageBoxSlotProps => {
  if (holder.props === undefined) throw new Error('the box was not drawn');
  return holder.props;
};
/** A stand-in for Conversation's box: it keeps the props the page handed it and draws a marker. */
const stub = (props: Record<string, unknown>): ReactNode => {
  holder.props = props as unknown as MessageBoxSlotProps;
  return <section data-stub-box="" />;
};
const wrapped =
  (view: (props: Record<string, unknown>) => ReactNode = stub) =>
  (tree: ReactNode): ReactNode => (
    <WithSlotPanels slots={{ [MESSAGE_BOX_SLOT]: [{ plugin: 'conversation', id: 'message-box', view }] }}>
      {tree}
    </WithSlotPanels>
  );

beforeEach(() => {
  holder.props = undefined;
});

const A: ChosenFerretAccount = {
  wrapper: 'claude-a',
  displayName: 'Claude A',
  kind: 'claude-code',
  defaultModel: 'opus',
  models: [{ id: 'opus', available: true }],
};
const host = (view: Harness['view'], id: string): ReactTestInstance | undefined =>
  view.root.findAll(node => typeof node.type === 'string' && node.props.id === id).at(0);
const change = (h: Harness, id: string, value: string): void => {
  const found = host(h.view, id);
  if (found === undefined) throw new Error(`missing element ${id}`);
  run(() => found.props.onChange({ target: { value } }));
};
const ready = (h: Harness): void => {
  run(() => h.slot()?.onValueChange(A.wrapper));
  run(() => h.slot()?.onChosen(A));
  change(h, 'fy-new-ferret-folder', '/work/ferretry');
};
const open = (extra: Partial<Parameters<typeof page>[0]> = {}): Harness => page({ wrap: wrapped(), ...extra });
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise(done => setTimeout(done, 0));
};
const file = (name: string, content: string, type = 'text/plain') => ({
  name,
  type,
  blob: new Blob([content], { type }),
});
const posts = (h: Harness) => h.calls.filter(call => call.route === 'POST /v1/ferrets');
const lost = () => new TypeError('fetch failed');

describe('the New ferret page and the message box slot', () => {
  it('draws the shared box in place of its textarea and its own Start, handing it the words, the limits and the label', () => {
    const h = open();
    expect(host(h.view, 'fy-new-ferret-prompt')).toBeUndefined();
    expect(
      h.view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Start ferret'),
    ).toHaveLength(0);
    expect(box().words).toBe('');
    expect(box().sendLabel).toBe('Start ferret');
    expect(box().files).toEqual({ max: 16, maxTotalBytes: 20 * MiB });
    expect(box().labelledBy).toBe('fy-new-ferret-prompt-label');
    run(() => box().onWords('Port the page'));
    expect(box().words).toBe('Port the page');
  });

  it('draws today’s textarea and Start when nothing contributes a box', () => {
    const h = page();
    expect(host(h.view, 'fy-new-ferret-prompt')).toBeDefined();
    expect(
      h.view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Start ferret'),
    ).toHaveLength(1);
  });

  it('says why it cannot start yet, and the sentence leaves when it can', () => {
    const h = open();
    expect(box().blocked).toBe('Choose a runtime first.');
    ready(h);
    expect(box().blocked).toBeUndefined();
  });

  it('starts with the files it is handed, as inline attachments, and goes to the ferret', async () => {
    const h = open();
    ready(h);
    run(() => box().onWords('Look at these'));
    await runAsync(async () => await box().onSend([file('a.txt', 'abc')]));
    expect(posts(h)).toHaveLength(1);
    const body = posts(h)[0]?.body as { initialAttachments?: unknown };
    expect(body.initialAttachments).toEqual([{ filename: 'a.txt', mime: 'text/plain', base64: 'YWJj' }]);
    expect(h.navigated.at(-1)).toContain('new-ferret');
  });

  it('a start whose answer is lost rejects with its sentence and keeps the words; a second press with the same files is the SAME request', async () => {
    let tries = 0;
    const h = open({
      start: () => {
        tries += 1;
        return tries === 1 ? lost() : { id: 'new-ferret' };
      },
    });
    ready(h);
    run(() => box().onWords('Look at these'));
    let failure: unknown;
    await runAsync(async () => {
      failure = await box()
        .onSend([file('a.txt', 'abc')])
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
    });
    expect(failure).toBeInstanceOf(Error);
    expect(box().words).toBe('Look at these');
    await runAsync(async () => await box().onSend([file('a.txt', 'abc')]));
    expect(posts(h)).toHaveLength(2);
    expect(posts(h)[1]?.headers?.['x-fy-request-id']).toBe(posts(h)[0]?.headers?.['x-fy-request-id']);
    expect(h.navigated.at(-1)).toContain('new-ferret');
  });

  it('blocks files with no words, and the words clear it', () => {
    const h = open();
    ready(h);
    run(() => box().onFiles?.([{ name: 'a.txt', size: 3 }]));
    expect(box().blocked).toBe('Say what it should do with the files first.');
    run(() => box().onWords('See a.txt'));
    expect(box().blocked).toBeUndefined();
  });

  it('keeps a start with files over a reload as its digest only, and Start waits until the files are added again', async () => {
    const first = open();
    ready(first);
    run(() => box().onWords('Look at these'));
    // The daemon never answers: the start is on its way when the page is reloaded.
    void box().onSend([file('big.bin', 'x'.repeat(2000))]);
    await runAsync(turns);
    const store = JSON.stringify(Object.fromEntries(Object.entries(globalThis.localStorage ?? {})));
    expect(store).toMatch(/[0-9a-f]{64}/u);
    expect(store).not.toContain('initialAttachments');
    expect(store).not.toContain('eHh4eHh4');
    first.view.unmount();
    holder.props = undefined;
    const again = page({ reloaded: true, wrap: wrapped(), props: { entry: 'e1' } });
    await runAsync(turns);
    expect(box().blocked).toContain('Add the files again');
    run(() => box().onFiles?.([{ name: 'big.bin', size: 2000 }]));
    expect(box().blocked ?? '').not.toContain('Add the files again');
    expect(again).toBeDefined();
  });

  it('goes on without the files when the person says so', async () => {
    const first = open();
    ready(first);
    run(() => box().onWords('Look at these'));
    void box().onSend([file('big.bin', 'x'.repeat(2000))]);
    await runAsync(turns);
    first.view.unmount();
    holder.props = undefined;
    const again = page({ reloaded: true, wrap: wrapped(), props: { entry: 'e1' } });
    await runAsync(turns);
    expect(box().blocked).toContain('Add the files again');
    const without = again.view.root.findAll(node => node.props['data-new-ferret-without-files'] !== undefined).at(0);
    run(() => without?.props.onClick());
    expect(box().blocked ?? '').not.toContain('Add the files again');
  });

  it('goes back to its textarea, with the words, when the box throws', async () => {
    const throwing = (): ReactNode => {
      throw new Error('the box broke');
    };
    const h = page({ wrap: wrapped(throwing), props: { initialPrompt: 'Words I kept' } });
    await runAsync(turns);
    expect(host(h.view, 'fy-new-ferret-prompt')?.props.value).toBe('Words I kept');
  });
});
