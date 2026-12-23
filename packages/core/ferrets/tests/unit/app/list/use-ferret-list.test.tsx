/**
 * The list's live read. NEW (v4 had none: it read a store, not a route): read on mount, re-read on `ferrets.changed`
 * with at most one read in flight and one queued, a `gone` ferret dropped at once, a failed re-read keeping the rows.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import { STALE_LIST, useFerretList } from '../../../../app/features/list/use-ferret-list.ts';
import { WithViewPlace } from '@ferretry/app/testing';
import { usePolledList } from '../../../../app/features/list/use-polled-list.ts';
import { UNREADABLE_LIST } from '../../../../app/features/list/list-wire.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { ferretSummary } from '../header/support.ts';
import { type ListDaemon, listDaemon } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

function Probe({ daemon, on }: { readonly daemon: ListDaemon; readonly on?: (retry: () => void) => void }) {
  const { read, retry } = useFerretList(daemon.client);
  on?.(retry);
  return (
    <p
      data-held={read.kind === 'ready' && read.heldAt !== undefined ? '' : undefined}
      data-kind={read.kind}
      data-stale={read.kind === 'ready' && read.stale ? '' : undefined}
    >
      {read.kind === 'ready'
        ? read.ferrets.map(ferret => ferret.id).join(',')
        : read.kind === 'failed'
          ? read.sentence
          : ''}
    </p>
  );
}

const probe = async (daemon: ListDaemon, on?: (retry: () => void) => void): Promise<HTMLElement> => {
  mounted = await mount(<Probe daemon={daemon} on={on} />);
  await settle();
  return mounted.container.querySelector('p') as HTMLElement;
};

describe('the live ferret list', () => {
  it('reads again as the person’s own press for the Retry button (press), and unmarked for any other re-read (retry)', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    let hook: { retry: () => void; press: () => void } | undefined;
    function Hook() {
      const { retry, press } = useFerretList(daemon.client);
      hook = { retry, press };
      return null;
    }
    mounted = await mount(<Hook />);
    await settle();
    await interact(async () => hook?.press());
    await settle();
    await interact(async () => hook?.retry());
    await settle();
    expect(daemon.inits).toEqual([{}, { quiet: false }, {}]);
  });

  it('reads on mount and says it is loading until the answer arrives', async () => {
    const daemon = listDaemon([ferretSummary('a'), ferretSummary('b')]);
    let release = (): void => undefined;
    daemon.hold = new Promise<void>(resolve => (release = resolve));
    mounted = await mount(<Probe daemon={daemon} />);
    expect(mounted.container.querySelector('p')?.getAttribute('data-kind')).toBe('loading');
    release();
    await settle();
    expect(mounted.container.querySelector('p')?.textContent).toBe('a,b');
    expect(daemon.reads).toBe(1);
  });

  it('re-reads on ferrets.changed, at most one in flight, and drops a gone ferret at once', async () => {
    const daemon = listDaemon([ferretSummary('a'), ferretSummary('b')]);
    const line = await probe(daemon);
    expect(daemon.reads).toBe(1);

    // Five events while one read is held: one in flight and ONE queued, not five.
    let release = (): void => undefined;
    daemon.hold = new Promise<void>(resolve => (release = resolve));
    daemon.ferrets = [ferretSummary('a'), ferretSummary('b'), ferretSummary('c')];
    await interact(() => {
      for (let count = 0; count < 5; count += 1) daemon.announce('c');
    });
    expect(daemon.reads).toBe(2);
    daemon.hold = undefined;
    release();
    await settle();
    expect(daemon.reads).toBe(3);
    expect(line.textContent).toBe('a,b,c');

    // `gone` drops the row before the read answers.
    let finish = (): void => undefined;
    daemon.hold = new Promise<void>(resolve => (finish = resolve));
    daemon.ferrets = [ferretSummary('a'), ferretSummary('c')];
    await interact(() => daemon.announce('b', true));
    expect(line.textContent).toBe('a,c');
    expect(daemon.reads).toBe(4);
    daemon.hold = undefined;
    finish();
    await settle();
    expect(line.textContent).toBe('a,c');
  });

  it('an answer that was out while a change was heard says one more read follows it', async () => {
    const answers: ((rows: unknown) => void)[] = [];
    let heard: (change: unknown) => void = () => undefined;
    const client = {
      call: () => new Promise(resolve => void answers.push(resolve)),
      subscribe: (_event: unknown, run: (change: unknown) => void) => {
        heard = run;
        return () => undefined;
      },
    } as never;
    const seen: unknown[] = [];
    function Reads() {
      const { read } = usePolledList(client, true);
      seen.push(read.kind === 'ready' ? (read.behind ?? 'sure') : read.kind);
      return null;
    }
    const view = await mount(<Reads />);
    try {
      await settle();
      heard({ ferret: 'first' });
      answers[0]?.([]);
      await settle();
      expect(seen.at(-1)).toBe(true);
      expect(answers).toHaveLength(2);
      answers[1]?.([]);
      await settle();
      expect(seen.at(-1)).toBe('sure');
    } finally {
      await view.unmount();
    }
  });

  it('a failed re-read keeps the rows and says they may be stale; the next good read clears it', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    const line = await probe(daemon);
    daemon.failWith = new Error('the daemon is unreachable');
    await interact(() => daemon.announce('a'));
    await settle();
    expect(line.textContent).toBe('a');
    expect(line.hasAttribute('data-stale')).toBe(true);
    expect(STALE_LIST).toContain('may be out of date');
    daemon.failWith = undefined;
    await interact(() => daemon.announce('a'));
    await settle();
    expect(line.hasAttribute('data-stale')).toBe(false);
  });

  it('a read that fails before any rows arrived fails in words, and Retry reads again', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    daemon.failWith = new Error('the daemon is unreachable');
    let retry = (): void => undefined;
    const line = await probe(daemon, run => (retry = run));
    expect(line.getAttribute('data-kind')).toBe('failed');
    expect(line.textContent).toBe('the daemon is unreachable');
    daemon.failWith = undefined;
    await interact(() => retry());
    await settle();
    expect(line.getAttribute('data-kind')).toBe('ready');
    // A gone event before anything was read changes nothing on screen but still asks for a read.
    const waiting = listDaemon([ferretSummary('z')]);
    let release = (): void => undefined;
    waiting.hold = new Promise<void>(resolve => (release = resolve));
    await mounted?.unmount();
    mounted = await mount(<Probe daemon={waiting} />);
    await interact(() => waiting.announce('z', true));
    expect(mounted.container.querySelector('p')?.getAttribute('data-kind')).toBe('loading');
    waiting.hold = undefined;
    release();
    await settle();
    expect(mounted.container.querySelector('p')?.textContent).toBe('z');
    await mounted.unmount();
    const early = listDaemon([ferretSummary('z')]);
    early.failWith = 'not an error object' as never;
    const failed = await probe(early);
    expect(failed.textContent).toBe('not an error object');
  });

  it('an element that does not parse fails the read in words', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    daemon.ferrets = [{ id: 'broken' } as never];
    const line = await probe(daemon);
    expect(line.getAttribute('data-kind')).toBe('failed');
    expect(line.textContent).toBe(UNREADABLE_LIST);
  });

  it('S-0405 reads through the conditional route where the client has one, and a gone event reads unconditionally', async () => {
    const daemon = listDaemon([ferretSummary('a'), ferretSummary('b')], { conditional: true });
    const line = await probe(daemon);
    expect(line.textContent).toBe('a,b');
    daemon.ferrets = [ferretSummary('a')];
    await interact(() => daemon.announce('b', true));
    await settle();
    expect(line.textContent).toBe('a');
  });

  it('a reopened list shows the held rows before any read answers, and the live answer takes the mark off', async () => {
    const store = memoryHeldStore();
    await probe(listDaemon([ferretSummary('a'), ferretSummary('b')], { store }));
    await mounted?.unmount();
    mounted = undefined;

    const reopened = listDaemon([ferretSummary('a'), ferretSummary('b'), ferretSummary('c')], { store });
    let release = (): void => undefined;
    reopened.hold = new Promise<void>(resolve => (release = resolve));
    mounted = await mount(<Probe daemon={reopened} />);
    await settle();
    const line = mounted.container.querySelector('p') as HTMLElement;
    expect(line.getAttribute('data-kind')).toBe('ready');
    expect(line.textContent).toBe('a,b');
    expect(line.hasAttribute('data-held')).toBe(true);
    expect(reopened.reads).toBe(1);

    reopened.hold = undefined;
    release();
    await settle();
    expect(line.textContent).toBe('a,b,c');
    expect(line.hasAttribute('data-held')).toBe(false);
  });

  it('an unchanged list costs a 304 and keeps the rows on screen', async () => {
    const store = memoryHeldStore();
    await probe(listDaemon([ferretSummary('a')], { store }));
    await mounted?.unmount();
    mounted = undefined;
    const reopened = listDaemon([ferretSummary('a')], { store });
    const line = await probe(reopened);
    expect(reopened.reads).toBe(1);
    expect(line.textContent).toBe('a');
    expect(line.hasAttribute('data-held')).toBe(false);
    expect(line.hasAttribute('data-stale')).toBe(false);
  });

  it('held rows stay drawn, and say they may be stale, when the daemon cannot be reached', async () => {
    const store = memoryHeldStore();
    await probe(listDaemon([ferretSummary('a')], { store }));
    await mounted?.unmount();
    mounted = undefined;
    const offline = listDaemon([ferretSummary('a')], { store });
    offline.failWith = new Error('the daemon is unreachable');
    const line = await probe(offline);
    expect(line.getAttribute('data-kind')).toBe('ready');
    expect(line.textContent).toBe('a');
    expect(line.hasAttribute('data-stale')).toBe(true);
  });

  it('a first-ever open (nothing held) still says it is loading', async () => {
    const daemon = listDaemon([ferretSummary('a')], { store: memoryHeldStore() });
    daemon.hold = new Promise<void>(() => undefined);
    mounted = await mount(<Probe daemon={daemon} />);
    await settle();
    expect(mounted.container.querySelector('p')?.getAttribute('data-kind')).toBe('loading');
  });

  it('stops listening and ignores a read that lands after it was closed', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    let release = (): void => undefined;
    daemon.hold = new Promise<void>(resolve => (release = resolve));
    mounted = await mount(<Probe daemon={daemon} />);
    expect(daemon.listeners.size).toBe(1);
    await mounted.unmount();
    expect(daemon.listeners.size).toBe(0);
    release();
    await settle();
    // A failure after unmount is ignored too.
    const failing = listDaemon([ferretSummary('a')]);
    failing.failWith = new Error('late');
    let go = (): void => undefined;
    failing.hold = new Promise<void>(resolve => (go = resolve));
    mounted = await mount(<Probe daemon={failing} />);
    await mounted.unmount();
    go();
    await settle();
    expect(failing.reads).toBe(1);
  });

  it('a client with no event feed still reads once', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    const quiet = { call: daemon.client.call };
    function Quiet() {
      const { read } = useFerretList(quiet);
      return <p>{read.kind === 'ready' ? read.ferrets.length : read.kind}</p>;
    }
    mounted = await mount(<Quiet />);
    await settle();
    expect(mounted.container.textContent).toBe('1');
  });
});

describe('a grant refusal of the list', () => {
  const refusal = (code: string): Error => Object.assign(new Error(code), { status: 403, code });
  const reopened = async (failure: Error) => {
    const store = memoryHeldStore();
    await probe(listDaemon([ferretSummary('a')], { store }));
    await mounted?.unmount();
    mounted = undefined;
    const daemon = listDaemon([ferretSummary('a')], { store });
    daemon.failWith = failure;
    return { daemon, store, line: await probe(daemon) };
  };

  it('drops the held rows and fails in words, rather than keeping them stale; the next open holds nothing', async () => {
    const { daemon, line } = await reopened(refusal('grant_not_granted'));
    expect(line.getAttribute('data-kind')).toBe('failed');
    expect(line.textContent).toBe('grant_not_granted');
    await mounted?.unmount();
    mounted = undefined;
    daemon.hold = new Promise<void>(() => undefined);
    const again = await probe(daemon);
    expect(again.getAttribute('data-kind')).toBe('loading');
  });

  it('drops live rows too when the answer turns into a refusal', async () => {
    const daemon = listDaemon([ferretSummary('a')]);
    const line = await probe(daemon);
    daemon.failWith = refusal('grant_not_granted');
    await interact(() => daemon.announce('a'));
    await settle();
    expect(line.getAttribute('data-kind')).toBe('failed');
  });

  it('a step-up or unlock refusal still leaves the held rows drawn, stale', async () => {
    for (const code of ['grant_step_up_required', 'unlock_required']) {
      const { line } = await reopened(refusal(code));
      expect(line.getAttribute('data-kind')).toBe('ready');
      expect(line.hasAttribute('data-stale')).toBe(true);
      await mounted?.unmount();
      mounted = undefined;
    }
  });
});

describe('the event feed coming back', () => {
  function Inner({ daemon }: { readonly daemon: ListDaemon }) {
    const { read } = usePolledList(daemon.client, true);
    return <p>{read.kind === 'ready' ? read.ferrets.map(row => row.id).join(',') : read.kind}</p>;
  }
  function Probe({ daemon, online }: { readonly daemon: ListDaemon; readonly online: boolean }) {
    return (
      <WithViewPlace place={{ daemon: 'alpha', machine: 'Laptop', online } as never}>
        <Inner daemon={daemon} />
      </WithViewPlace>
    );
  }
  it('is one read, for what was missed while it was down', async () => {
    const daemon = listDaemon([ferretSummary('first', { state: 'working' })]);
    const view = await mount(<Probe daemon={daemon} online />);
    try {
      await settle();
      const reads = daemon.reads;
      await view.render(<Probe daemon={daemon} online={false} />);
      await settle();
      expect(daemon.reads).toBe(reads);
      await view.render(<Probe daemon={daemon} online />);
      await settle();
      expect(daemon.reads).toBe(reads + 1);
    } finally {
      await view.unmount();
    }
  });
});

describe('the rows belong to their client', () => {
  function Probe({ daemon }: { readonly daemon: ListDaemon }) {
    const { read } = usePolledList(daemon.client, true);
    return <p>{read.kind === 'ready' ? read.ferrets.map(row => row.id).join(',') : read.kind}</p>;
  }
  it('draws nothing of the last machine under another: a new client starts from nothing, and a failed read there is a failure', async () => {
    const first = listDaemon([ferretSummary('running', { state: 'working' })]);
    const second = listDaemon([]);
    second.failWith = new Error('Offline');
    const view = await mount(<Probe daemon={first} />);
    try {
      await settle();
      expect(view.container.textContent).toBe('running');
      await view.render(<Probe daemon={second} />);
      await settle();
      expect(view.container.textContent).toBe('failed');
    } finally {
      await view.unmount();
    }
  });
});
