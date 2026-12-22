import '@ferretry/app/testing';
import { describe, expect, it } from 'bun:test';
import type {
  CloseFinishedTerminalsResponse,
  TerminalHolder,
  TerminalHoldersView,
} from '../../../../../contract/index.ts';
import type { TerminalsApi } from '../../../../../app/lib/plugin-client.ts';
import { TerminalSlotsSettings } from '../../../../../app/features/settings/terminal-slots-settings.tsx';
import { daemonConnection } from '../../../../../app/shell.ts';
import { interact, mount, must, ensureDom } from '@ferretry/app/testing';
import { runAsync } from '@ferretry/app/testing';
import { settleUntil } from '@ferretry/app/testing';

// These suites read the document directly; register one before any hook or test runs.
ensureDom();

/** The shape these scripted machines answer in: one request per path, the pressed flag riding along. */
interface TerminalSlotsClient {
  readonly request: (
    path: string,
    schema: unknown,
    init?: { readonly method?: string; readonly pressed?: boolean },
  ) => Promise<unknown>;
}

/** The two Settings calls as the table's functions, over a scripted machine. */
const through =
  (make: () => Promise<TerminalSlotsClient>) => async (): Promise<Pick<TerminalsApi, 'holders' | 'closeFinished'>> => {
    const client = await make();
    return {
      holders: async init =>
        (await client.request(
          '/v1/terminals',
          undefined,
          init?.quiet === false ? { pressed: true } : undefined,
        )) as TerminalHoldersView,
      closeFinished: async () =>
        (await client.request('/v1/terminals/close-finished', undefined, {
          method: 'POST',
        })) as CloseFinishedTerminalsResponse,
    };
  };

const alpha = daemonConnection('alpha');
const beta = daemonConnection('beta');

const finished: TerminalHolder = {
  sessionId: 's-1',
  label: 'fitzgerald',
  standing: 'finished',
  status: 'stopped',
  count: 6,
};
const live: TerminalHolder = { sessionId: 's-2', label: 'wren', standing: 'live', status: 'running', count: 1 };

/** A machine whose reads answer from the list in turn, and whose close answers `closed`. */
const machine = (reads: (TerminalHoldersView | Error)[], closed: CloseFinishedTerminalsResponse | Error) => {
  const calls: string[] = [];
  const createClient = async (): Promise<TerminalSlotsClient> =>
    ({
      request: async (path: string, _schema: unknown, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${path}`);
        const next = init?.method === 'POST' ? closed : reads.shift();
        if (next === undefined) throw new Error('no read scripted');
        if (next instanceof Error) throw next;
        return next;
      },
    }) satisfies TerminalSlotsClient;
  return { calls, createClient };
};

const settled = async (container: HTMLElement, selector: string): Promise<void> => {
  await settleUntil(() => container.querySelector(selector) !== null, selector, runAsync);
};

describe('TerminalSlotsSettings', () => {
  it('a cancelled passkey prompt shows "Confirm it’s you to see this" (never "Reading…" or data), and pressing it reads again as the owner’s own read', async () => {
    const reads: boolean[] = [];
    let refused = true;
    const createClient = async (): Promise<TerminalSlotsClient> =>
      ({
        request: async (_path: string, _schema: unknown, init?: { readonly pressed?: boolean }) => {
          reads.push(init?.pressed === true);
          if (refused)
            throw Object.assign(new Error('needs a passkey confirmation'), {
              status: 403,
              code: 'grant_step_up_required',
            });
          return { limit: 24, open: 1, holders: [live] };
        },
      }) satisfies TerminalSlotsClient;
    const shown = await mount(<TerminalSlotsSettings connection={alpha} createClient={through(createClient)} />);
    await settled(shown.container, '[data-confirm-to-see]');
    expect(shown.container.textContent).toContain('Confirm it’s you to see this');
    expect(shown.container.textContent).not.toContain('Reading');
    expect(shown.container.querySelector('[data-terminal-slots]')).toBeNull();
    refused = false;
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-confirm-to-see] button'), 'confirm').click(),
    );
    await settled(shown.container, '[data-terminal-slots]');
    expect(reads).toEqual([false, true]);
    await shown.unmount();
  });

  it('lists who holds the slots, closes the finished ferrets’ terminals, and shows what is left', async () => {
    // Arrange
    const daemon = machine(
      [
        { limit: 24, open: 7, holders: [finished, live] },
        { limit: 24, open: 1, holders: [live] },
      ],
      { closed: 6, failed: 0, holders: [live] },
    );
    const shown = await mount(<TerminalSlotsSettings connection={alpha} createClient={through(daemon.createClient)} />);
    await settled(shown.container, '[data-terminal-slots]');

    // Act
    const before = shown.container.querySelector('[data-terminal-slots-summary]')?.textContent;
    const rows = [...shown.container.querySelectorAll('[data-terminal-holder]')].map(row => row.textContent);
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-terminal-slots-close]'), 'close').click(),
    );
    await settled(shown.container, '[data-terminal-slots-closed]');

    // Assert
    expect(before).toContain('7 terminals open of 24.');
    expect(rows).toEqual(['fitzgeraldstopped6 terminals', 'wrenrunning1 terminal']);
    expect(shown.container.querySelector('[data-terminal-slots-closed]')?.textContent).toBe('Closed 6 terminals.');
    expect(shown.container.querySelectorAll('[data-terminal-holder]').length).toBe(1);
    expect(
      must(shown.container.querySelector<HTMLButtonElement>('[data-terminal-slots-close]'), 'close').disabled,
    ).toBe(true);
    expect(daemon.calls).toEqual(['GET /v1/terminals', 'POST /v1/terminals/close-finished', 'GET /v1/terminals']);
    await shown.unmount();
  });

  it('offers nothing to close when only live ferrets hold terminals, and says nothing is open when none is', async () => {
    // Arrange
    const live1 = machine([{ limit: 24, open: 1, holders: [live] }], new Error('unreachable'));
    const none = machine([{ limit: 24, open: 0, holders: [] }], new Error('unreachable'));

    // Act
    const withLive = await mount(
      <TerminalSlotsSettings connection={alpha} createClient={through(live1.createClient)} />,
    );
    await settled(withLive.container, '[data-terminal-slots]');
    const empty = await mount(<TerminalSlotsSettings connection={alpha} createClient={through(none.createClient)} />);
    await settled(empty.container, '[data-terminal-slots]');

    // Assert
    expect(
      must(withLive.container.querySelector<HTMLButtonElement>('[data-terminal-slots-close]'), 'close').disabled,
    ).toBe(true);
    expect(withLive.container.querySelector('[data-terminal-slots-summary]')?.textContent).toBe(
      '1 terminal open of 24.',
    );
    expect(empty.container.querySelector('[data-terminal-holder]')).toBeNull();
    await withLive.unmount();
    await empty.unmount();
  });

  it('says so when the terminals could not be read, with the machine’s reason or a plain one', async () => {
    // Arrange
    const refused = machine([new Error('Not allowed from this device.')], new Error('unreachable'));
    const silent = machine([new Error('')], new Error('unreachable'));

    // Act
    const first = await mount(
      <TerminalSlotsSettings connection={alpha} createClient={through(refused.createClient)} />,
    );
    await settled(first.container, '[data-terminal-slots-failed]');
    const second = await mount(
      <TerminalSlotsSettings connection={alpha} createClient={through(silent.createClient)} />,
    );
    await settled(second.container, '[data-terminal-slots-failed]');

    // Assert
    expect(first.container.textContent).toContain('Not allowed from this device.');
    expect(second.container.textContent).toContain('This machine did not say why.');
    await first.unmount();
    await second.unmount();
  });

  it('says an unreadable answer in one plain sentence (no schema dump) and reads again on Try again', async () => {
    // Arrange: the first read fails the way a schema parse does, the second answers.
    const dump = '[ { "expected": "number", "code": "invalid_type", "path": [ "limit" ] } ]';
    const flaky = machine([new Error(dump), { limit: 24, open: 1, holders: [live] }], new Error('unreachable'));

    // Act
    const shown = await mount(<TerminalSlotsSettings connection={alpha} createClient={through(flaky.createClient)} />);
    await settled(shown.container, '[data-terminal-slots-failed]');
    const sentence = shown.container.textContent ?? '';
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-terminal-slots-retry]'), 'retry').click(),
    );
    await settled(shown.container, '[data-terminal-slots]');

    // Assert
    expect(sentence).toContain('could not read');
    expect(sentence).not.toContain('invalid_type');
    expect(sentence).not.toContain('"code"');
    expect(flaky.calls).toEqual(['GET /v1/terminals', 'GET /v1/terminals']);
    await shown.unmount();
  });

  it('says so when a non-error is thrown, and when closing fails', async () => {
    // Arrange
    const closing = machine([{ limit: 24, open: 6, holders: [finished] }], new Error('tmux is gone'));
    const thrown = {
      createClient: async (): Promise<TerminalSlotsClient> =>
        ({
          request: async () => {
            throw 'plain';
          },
        }) satisfies TerminalSlotsClient,
    };

    // Act
    const failing = await mount(
      <TerminalSlotsSettings connection={alpha} createClient={through(closing.createClient)} />,
    );
    await settled(failing.container, '[data-terminal-slots]');
    await interact(() =>
      must(failing.container.querySelector<HTMLButtonElement>('[data-terminal-slots-close]'), 'close').click(),
    );
    await settled(failing.container, '[data-terminal-slots-failed]');
    const plain = await mount(<TerminalSlotsSettings connection={alpha} createClient={through(thrown.createClient)} />);
    await settled(plain.container, '[data-terminal-slots-failed]');

    // Assert
    expect(failing.container.textContent).toContain('tmux is gone');
    expect(plain.container.textContent).toContain('This machine did not say why.');
    await failing.unmount();
    await plain.unmount();
  });

  it('never shows one machine’s terminals under another', async () => {
    // Arrange
    const first = machine([{ limit: 24, open: 7, holders: [finished] }], new Error('unreachable'));
    const shown = await mount(<TerminalSlotsSettings connection={alpha} createClient={through(first.createClient)} />);
    await settled(shown.container, '[data-terminal-slots]');

    // Act — switch machine: the old list goes at once, the new machine's replaces it.
    const second = machine([{ limit: 8, open: 1, holders: [live] }], new Error('unreachable'));
    await shown.render(<TerminalSlotsSettings connection={beta} createClient={through(second.createClient)} />);
    await settleUntil(
      () => shown.container.querySelector('[data-terminal-slots-summary]')?.textContent?.includes('of 8') === true,
      'beta list',
      runAsync,
    );

    // Assert
    expect(shown.container.querySelector('[data-terminal-holder="s-1"]')).toBeNull();
    expect(shown.container.querySelector('[data-terminal-holder="s-2"]')).not.toBeNull();
    await shown.unmount();
  });
});
