import { beforeEach, describe, expect, it } from 'bun:test';
import { MESSAGE_BOX_SLOT, type MessageBoxSlotProps, type ChosenFerretAccount } from '@ferretry/core-ferrets/contract';
import { ensureDom, WithSlotPanels } from '@ferretry/app/testing';
import { type ReactElement, type ReactNode, useEffect, useRef } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { run, runAsync } from '../support/react.ts';
import { page, type Harness, type PageOptions } from './page-support.tsx';

const MiB = 1024 * 1024;
const holder: { props?: MessageBoxSlotProps } = {};
const box = (): MessageBoxSlotProps => {
  if (holder.props === undefined) throw new Error('the box was not drawn');
  return holder.props;
};
/** A stand-in for Conversation's box: it keeps the props the page handed it, tells its files once it stands and draws a marker. */
const stub = (props: Record<string, unknown>): ReactNode => {
  const given = props as unknown as MessageBoxSlotProps;
  holder.props = given;
  const told = useRef(given.onFiles);
  useEffect(() => told.current?.([]), []);
  return <section data-stub-box="" />;
};
const wrapped =
  (view: (props: Record<string, unknown>) => ReactNode = stub) =>
  (tree: ReactElement): ReactElement => (
    <WithSlotPanels slots={{ [MESSAGE_BOX_SLOT]: [{ plugin: 'conversation', id: 'message-box', view }] }}>
      {tree}
    </WithSlotPanels>
  );

beforeEach(() => {
  // The page keeps a form in the browser's localStorage: a DOM must stand even when no neighbour file registered one (this file alone).
  ensureDom();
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
  run(() => box().onWords('Look at these'));
};
const open = (extra: Partial<PageOptions> = {}): Harness => page({ wrap: wrapped(), ...extra });
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise(done => setTimeout(done, 0));
};
/** Waits (real time, up to 5 s) until something that happens off the main thread has happened: a digest, an answer. A fixed count of turns is not enough on a full machine. */
const until = async (done: () => boolean): Promise<void> => {
  const ok = (): boolean => {
    try {
      return done();
    } catch {
      return false;
    }
  };
  for (let waited = 0; waited < 500 && !ok(); waited += 1) {
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 10)));
  }
};
const file = (name: string, content: string, type = 'text/plain') => ({
  name,
  type,
  blob: new Blob([content], { type }),
});
const posts = (h: Harness) => h.calls.filter(call => call.route === 'POST /v1/ferrets');
const lost = () => new TypeError('fetch failed');
const startButton = (h: Harness): ReactTestInstance | undefined =>
  h.view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Start ferret').at(0);
const rejection = async (files: ReturnType<typeof file>[]): Promise<unknown> => {
  let failure: unknown;
  await runAsync(async () => {
    failure = await box()
      .onSend(files)
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );
  });
  return failure;
};

describe('the New ferret page and the message box slot', () => {
  it('draws the shared box in place of its textarea, with the page’s own Start (the box carries none), the words, the limits and the key of its form', () => {
    const h = open();
    expect(host(h.view, 'fy-new-ferret-prompt')).toBeUndefined();
    expect(startButton(h)).toBeDefined();
    expect(box().words).toBe('');
    expect(box().sendFromHost).toBe(0);
    expect(box().files).toEqual({ max: 16, maxTotalBytes: 20 * MiB });
    expect(box().labelledBy).toBe('fy-new-ferret-prompt-label');
    expect(box().formKey.length).toBeGreaterThan(0);
    run(() => box().onWords('Port the page'));
    expect(box().words).toBe('Port the page');
  });

  it('the page’s Start raises the box’s counter instead of sending the words itself', () => {
    const h = open();
    ready(h);
    run(() => startButton(h)?.props.onClick());
    expect(box().sendFromHost).toBe(1);
    expect(posts(h)).toHaveLength(0);
  });

  it('a press while the box is still on its way is kept, and reaches the box once it stands', () => {
    // Its code is not here yet: the slot is there and the box draws nothing.
    const h = page({
      wrap: wrapped(props => {
        holder.props = props as unknown as MessageBoxSlotProps;
        return null;
      }),
    });
    ready(h);
    run(() => startButton(h)?.props.onClick());
    // What a box that comes now sees first is no press; the press follows when it says that it stands.
    expect(box().sendFromHost).toBe(0);
    run(() => box().onFiles?.([]));
    expect(box().sendFromHost).toBe(1);
    expect(posts(h)).toHaveLength(0);
  });

  it('draws today’s textarea and Start when nothing contributes a box, and Start sends the words itself', async () => {
    const h = page();
    expect(host(h.view, 'fy-new-ferret-prompt')).toBeDefined();
    expect(startButton(h)).toBeDefined();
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
    await runAsync(async () => await box().onSend([file('a.txt', 'abc')]));
    expect(posts(h)).toHaveLength(1);
    const body = posts(h)[0]?.body as { initialAttachments?: unknown };
    expect(body.initialAttachments).toEqual([{ filename: 'a.txt', mime: 'text/plain', base64: 'YWJj' }]);
    expect(h.navigated.at(-1)).toContain('new-ferret');
  });

  it('a start whose answer is lost rejects and keeps the words; a second press with the same files is the SAME request', async () => {
    let tries = 0;
    const h = open({
      start: () => {
        tries += 1;
        // The call itself is tried once more inside one start, so the first press loses both.
        return tries <= 2 ? lost() : { id: 'new-ferret' };
      },
    });
    ready(h);
    expect(await rejection([file('a.txt', 'abc')])).toBeInstanceOf(Error);
    expect(box().words).toBe('Look at these');
    await runAsync(async () => await box().onSend([file('a.txt', 'abc')]));
    const ids = posts(h).map(call => call.headers?.['x-fy-request-id']);
    expect(new Set(ids).size).toBe(1);
    expect(h.navigated.at(-1)).toContain('new-ferret');
  });

  it('a start whose id the daemon says is over goes once more under ANOTHER request id, with its file', async () => {
    const failed = new Set<string>();
    const h = open({
      start: (init?: { readonly headers?: Readonly<Record<string, string>> }) => {
        const id = init?.headers?.['x-fy-request-id'] ?? '';
        if (failed.has(id))
          throw Object.assign(new Error('use a new request id'), { status: 503, code: 'start_never_ran' });
        if (failed.size === 0) {
          failed.add(id);
          throw Object.assign(new Error('failed'), { status: 503, code: 'failed' });
        }
        return { id: 'new-ferret' };
      },
    });
    ready(h);
    expect(await rejection([file('a.txt', 'abc')])).toBeInstanceOf(Error);
    await runAsync(async () => await box().onSend([file('a.txt', 'abc')]));
    const ids = posts(h).map(call => call.headers?.['x-fy-request-id']);
    expect(ids).toHaveLength(3);
    expect(ids[2]).not.toBe(ids[0]);
    expect(h.navigated.at(-1)).toContain('new-ferret');
  });

  it('a refusal is said by the page beside Start, and a refusal about the folder also at Folder', async () => {
    const refused = Object.assign(new Error('That folder cannot hold a ferret.'), { status: 400, code: 'folder' });
    const h = open({ start: refused });
    ready(h);
    await rejection([]);
    expect(JSON.stringify(h.view.toJSON())).toContain('That folder cannot hold a ferret.');
    expect(h.view.root.findAll(node => node.props['data-new-ferret-folder-error'] !== undefined)).toHaveLength(1);
  });

  it('blocks files with no words (interactive), and the words clear it', () => {
    const h = open();
    ready(h);
    run(() => box().onWords(''));
    // An interactive ferret needs no words; the files then say they need some.
    const mode = h.view.root.find(
      node =>
        typeof node.type !== 'string' && node.props.id === 'fy-new-ferret-mode' && Array.isArray(node.props.options),
    );
    run(() => mode.props.onChange('interactive'));
    run(() => box().onFiles?.([{ name: 'a.txt', size: 3 }]));
    expect(box().blocked).toBe('Say what it should do with the files first.');
    run(() => box().onWords('See a.txt'));
    expect(box().blocked).toBeUndefined();
  });

  const cutOff = async (): Promise<Harness> => {
    const first = open({ start: () => new Promise(() => undefined) });
    ready(first);
    // The daemon never answers: the start is on its way when the page is reloaded.
    void box().onSend([file('big.bin', 'x'.repeat(2000))]);
    // The files are digested off the main thread: wait for the kept form to hold the digest, not for a count of turns.
    await until(() =>
      /[0-9a-f]{64}/u.test(JSON.stringify(Object.fromEntries(Object.entries(globalThis.localStorage ?? {})))),
    );
    first.view.unmount();
    holder.props = undefined;
    return first;
  };

  it('keeps a start with files over a reload as its digest only, and Start waits until the files are added again', async () => {
    await cutOff();
    const store = JSON.stringify(Object.fromEntries(Object.entries(globalThis.localStorage ?? {})));
    expect(store).toMatch(/[0-9a-f]{64}/u);
    expect(store).not.toContain('initialAttachments');
    expect(store).not.toContain('eHh4eHh4');
    page({ reloaded: true, wrap: wrapped(), props: { entry: 'e1' } });
    await runAsync(turns);
    await until(() => box().blocked?.includes('Add the files again') === true);
    expect(box().blocked).toContain('Add the files again');
    run(() => box().onFiles?.([{ name: 'big.bin', size: 2000 }]));
    expect(box().blocked ?? '').not.toContain('Add the files again');
  });

  it('the SAME files again after a reload take the SAME request id (never a second ferret)', async () => {
    const before = await cutOff();
    const firstId = posts(before)[0]?.headers?.['x-fy-request-id'];
    const again = page({
      reloaded: true,
      wrap: wrapped(),
      props: { entry: 'e1' },
      // The ferret is still starting: the question says nothing yet.
      start: { id: 'new-ferret' },
    });
    await runAsync(turns);
    await until(() => box().blocked?.includes('Add the files again') === true);
    run(() => box().onFiles?.([{ name: 'big.bin', size: 2000 }]));
    await runAsync(async () => await box().onSend([file('big.bin', 'x'.repeat(2000))]));
    expect(posts(again)[0]?.headers?.['x-fy-request-id']).toBe(firstId);
  });

  it('"Start without them" while the daemon knows the cut-off start (still starting) opens that ferret and starts no second one', async () => {
    await cutOff();
    const again = page({
      reloaded: true,
      wrap: wrapped(),
      props: { entry: 'e1' },
      routes: { 'GET /v1/ferrets/by-request/:requestId': { id: 'F-known', state: 'starting' } },
    });
    await runAsync(turns);
    await until(
      () => again.view.root.findAll(node => node.props['data-new-ferret-without-files'] !== undefined).length > 0,
    );
    const without = again.view.root.findAll(node => node.props['data-new-ferret-without-files'] !== undefined).at(0);
    run(() => without?.props.onClick());
    ready(again);
    await runAsync(async () => await box().onSend([]));
    expect(posts(again)).toHaveLength(0);
    expect(again.navigated.at(-1)).toContain('F-known');
  });

  it('NEW words with a known ferret are never thrown away: no start goes out, words and files stay, the link to the first ferret stands', async () => {
    await cutOff();
    const again = page({
      reloaded: true,
      wrap: wrapped(),
      props: { entry: 'e1' },
      routes: { 'GET /v1/ferrets/by-request/:requestId': { id: 'F-known', state: 'starting' } },
    });
    await runAsync(turns);
    await until(() => again.calls.some(call => call.route === 'GET /v1/ferrets/by-request/:requestId'));
    await runAsync(turns);
    run(() => box().onWords('A longer, different message for the next ferret'));
    run(() => box().onFiles?.([{ name: 'other.bin', size: 5 }]));
    const failure = await rejection([file('other.bin', 'other')]);
    expect(failure).toBeInstanceOf(Error);
    expect(posts(again)).toHaveLength(0);
    expect(box().words).toBe('A longer, different message for the next ferret');
    expect(again.navigated).toEqual([]);
    expect(again.view.root.findAll(node => node.props['data-new-ferret-went-through'] !== undefined)).toHaveLength(1);
    // It is no error: the line says it, no red box repeats it.
    expect(again.view.root.findAll(node => node.props.role === 'alert')).toHaveLength(0);
    // The kept start is out: after a reload (the ferret is up by now) the NEW words are still there and nothing old is kept.
    expect(JSON.stringify(Object.fromEntries(Object.entries(globalThis.localStorage ?? {})))).not.toContain('"digest"');
    again.view.unmount();
    holder.props = undefined;
    const third = page({
      reloaded: true,
      wrap: wrapped(),
      props: { entry: 'e1' },
      routes: { 'GET /v1/ferrets/by-request/:requestId': { id: 'F-known', state: 'running' } },
    });
    await runAsync(turns);
    expect(box().words).toBe('A longer, different message for the next ferret');
    expect(posts(third)).toHaveLength(0);
  });

  it('files in the box when it goes away block Start with the sentence (never a start without the photo)', async () => {
    const throwing = (props: Record<string, unknown>): ReactNode => {
      holder.props = props as unknown as MessageBoxSlotProps;
      if (holder.props.words === 'break') throw new Error('the box broke');
      return <section data-stub-box="" />;
    };
    const h = page({ wrap: wrapped(throwing) });
    ready(h);
    run(() => box().onFiles?.([{ name: 'a.txt', size: 3 }]));
    run(() => box().onWords('break'));
    await runAsync(turns);
    expect(host(h.view, 'fy-new-ferret-prompt')).toBeDefined();
    expect(JSON.stringify(h.view.toJSON())).toContain('Add the files again');
    const start = startButton(h);
    expect(start?.props.disabled).toBe(true);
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
