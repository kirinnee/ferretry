import { DaemonCallError } from '@ferretry/app';
import { daemonConnection, daemonSessionScope } from '../../../../../app/shell.ts';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { TerminalInputPort } from '../../../../../app/components/session-terminal-deck.tsx';
import { consoleKeyInput } from '../../../../../app/features/workspace/console-keys.ts';
import {
  CONSOLE_REFRESH_MIN_MS,
  ConsoleSurface,
  type ConsoleTyper,
} from '../../../../../app/features/workspace/console-surface.tsx';
import { installManualClock, interact, type ManualClock, mount, must, pressKey } from '@ferretry/app/testing';

/** A client that is never reached: every test here injects its reader, typer or stopper. */
const noClient = {
  call: async (): Promise<never> => {
    throw new Error('this test injects its own daemon calls');
  },
};

const daemon = daemonConnection('console-daemon');
const scope = daemonSessionScope(daemon, 'agent-session');

const press = (key: string, modifiers: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) =>
  consoleKeyInput({ key, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });

describe('what a Console key press sends', () => {
  it('translates the keys a text field would keep, as a terminal sends them', () => {
    expect(['Enter', 'Backspace', 'Tab', 'Escape'].map(key => press(key))).toEqual(['\r', '\x7f', '\t', '\x1b']);
    expect(['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].map(key => press(key))).toEqual([
      '\x1b[A',
      '\x1b[B',
      '\x1b[C',
      '\x1b[D',
    ]);
    expect(['Home', 'End', 'Delete', 'PageUp', 'PageDown'].map(key => press(key))).toEqual([
      '\x1b[H',
      '\x1b[F',
      '\x1b[3~',
      '\x1b[5~',
      '\x1b[6~',
    ]);
  });

  it('sends Ctrl+letter as its control character and Alt+key as ESC then the key', () => {
    expect(press('c', { ctrlKey: true })).toBe('\x03');
    expect(press('D', { ctrlKey: true })).toBe('\x04');
    expect(press('1', { ctrlKey: true })).toBeNull();
    expect(press('b', { altKey: true })).toBe('\x1bb');
    expect(press('Enter', { altKey: true })).toBe('\x1b\r');
  });

  it('leaves printable text, paste and the browser’s own shortcuts to the field', () => {
    expect(press('a')).toBeNull();
    expect(press('v', { ctrlKey: true })).toBeNull();
    expect(press('c', { metaKey: true })).toBeNull();
    expect(press('Shift')).toBeNull();
  });
});

describe('the Console surface', () => {
  const mounted: { unmount: () => Promise<void> }[] = [];
  let clock: ManualClock | null = null;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(async () => {
    for (const view of mounted.splice(0)) await view.unmount();
    clock?.restore();
    clock = null;
  });

  const setup = async (typer: ConsoleTyper, extra: { onInputPort?: (port: TerminalInputPort | null) => void } = {}) => {
    const reads: number[] = [];
    const view = await mount(
      <ConsoleSurface
        connection={daemon}
        client={noClient}
        interceptInput={data => (data === 'x' ? '\x18' : data)}
        readSnapshot={async () => {
          reads.push(reads.length);
          return `pane read ${reads.length}`;
        }}
        scope={scope}
        typeInto={typer}
        {...extra}
      />,
    );
    mounted.push(view);
    const field = must(view.container.querySelector<HTMLInputElement>('[data-console-input]'), 'the Console field');
    const settle = async () => {
      await interact(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
    };
    return { view, field, reads, settle };
  };

  const type = async (field: HTMLInputElement, text: string) => {
    await interact(() => {
      field.value = text;
      field.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    });
  };

  it('sends keys and typed text in order to the session’s own pane, then reads the pane again', async () => {
    const sent: [string, string, string][] = [];
    const { view, field, reads, settle } = await setup(async (connection, at, data) => {
      sent.push([connection.daemonId, at.sessionId, data]);
    });
    await settle();
    const before = reads.length;

    await type(field, 'ls');
    await interact(() => pressKey(field, 'Enter'));
    await interact(() => pressKey(field, 'a'));
    await type(field, 'x');
    await settle();

    expect(sent).toEqual([
      ['console-daemon', 'agent-session', 'ls'],
      ['console-daemon', 'agent-session', '\r'],
      // The phone key bar's sticky ctrl rewrites typed text before it is sent.
      ['console-daemon', 'agent-session', '\x18'],
    ]);
    // A field that is a keyboard, not a draft: it is empty after every write.
    expect(field.value).toBe('');
    expect(reads.length).toBeGreaterThan(before);
    expect(view.container.textContent).toContain('live · updated');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('re-reads the pane at most once a second however fast the keys come', async () => {
    const sent: string[] = [];
    const { field, reads, settle } = await setup(async (_connection, _at, data) => {
      sent.push(data);
    });
    await settle();
    const before = reads.length;

    // Three keys inside one window: the first reads at once, the others share one trailing read.
    await type(field, 'a');
    await type(field, 'b');
    await type(field, 'c');
    await settle();
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(reads.length).toBe(before + 1);

    await interact(async () => {
      clock?.advance(CONSOLE_REFRESH_MIN_MS + 200);
    });
    await settle();
    expect(reads.length).toBe(before + 2);
  });

  it('drops a pending trailing read when the Console goes away', async () => {
    const { view, field, reads, settle } = await setup(async () => undefined);
    await settle();
    await type(field, 'a');
    await type(field, 'b');
    await settle();
    const before = reads.length;
    await view.unmount();
    mounted.splice(0);
    clock?.advance(CONSOLE_REFRESH_MIN_MS + 200);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(reads.length).toBe(before);
  });

  it('waits for a composition to finish before it sends what was composed', async () => {
    const sent: string[] = [];
    const { field, settle } = await setup(async (_connection, _at, data) => {
      sent.push(data);
    });
    await interact(() => {
      field.value = 'に';
      field.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'に', isComposing: true }));
    });
    expect(sent).toEqual([]);
    await interact(() => {
      field.value = '日本';
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }));
    });
    await type(field, '');
    await settle();
    expect(sent).toEqual(['日本']);
  });

  it('shows a refusal in the grant’s own words, and clears it once a write lands', async () => {
    let refuse: unknown = new DaemonCallError(403, 'grant_not_granted', 'Turn terminal on from this machine.');
    const { view, field, settle } = await setup(async () => {
      if (refuse !== null) throw refuse;
    });

    await type(field, 'y');
    await settle();
    const alert = () => view.container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert()).toContain('Turn terminal on from this machine.');

    refuse = new DaemonCallError(403, 'grant_not_granted', '');
    await type(field, 'y');
    await settle();
    expect(alert()).not.toBe('');

    refuse = new Error('the pane is gone');
    await type(field, 'y');
    await settle();
    expect(alert()).toBe('the pane is gone');

    refuse = 'unexpected';
    await type(field, 'y');
    await settle();
    expect(alert()).toBe('unexpected');

    refuse = null;
    await type(field, 'y');
    await settle();
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('hands the host a port that types and focuses, and withdraws it on unmount', async () => {
    const sent: string[] = [];
    const ports: (TerminalInputPort | null)[] = [];
    const { view, field, settle } = await setup(
      async (_connection, _at, data) => {
        sent.push(data);
      },
      { onInputPort: port => ports.push(port) },
    );
    const port = must(ports.at(-1), 'the input port');
    await interact(() => port.write('\x1b[A'));
    await interact(() => port.write(''));
    await interact(() => port.focus());
    await settle();
    expect(sent).toEqual(['\x1b[A']);
    expect(document.activeElement).toBe(field);
    await view.unmount();
    mounted.splice(0);
    expect(ports.at(-1)).toBeNull();
  });

  it('names the agent whose pane it is, and speaks of "the agent" when it has no name', async () => {
    const named = await mount(
      <ConsoleSurface
        agentName="Hadi"
        connection={daemon}
        client={noClient}
        readSnapshot={async () => ''}
        scope={scope}
        typeInto={async () => undefined}
      />,
    );
    mounted.push(named);
    expect(named.container.textContent).toContain('Hadi’s own CLI pane, live.');
    expect(named.container.textContent).toContain('send Hadi a turn');
    const field = must(named.container.querySelector<HTMLInputElement>('[data-console-input]'), 'the field');
    expect(field.getAttribute('aria-label')).toBe('Type into Hadi’s Console');
    expect(field.placeholder).toContain('Keys go to Hadi’s pane');
    const unnamed = await mount(
      <ConsoleSurface
        connection={daemon}
        client={noClient}
        readSnapshot={async () => ''}
        scope={scope}
        typeInto={async () => undefined}
      />,
    );
    mounted.push(unnamed);
    expect(unnamed.container.textContent).toContain('The agent’s own CLI pane, live.');
    expect(unnamed.container.textContent).toContain('send the agent a turn');
  });

  it("reads and types through this half's client by route key when nothing is injected", async () => {
    const calls: { key: string; query?: Record<string, string> }[] = [];
    const client = {
      call: async (key: string, init?: { query?: Record<string, string> }): Promise<unknown> => {
        calls.push({ key, ...(init?.query === undefined ? {} : { query: init.query }) });
        return key.includes('console/input') ? { written: 1 } : 'the pane';
      },
    };
    const view = await mount(<ConsoleSurface client={client as never} connection={daemon} scope={scope} />);
    mounted.push(view);
    const field = must(view.container.querySelector<HTMLInputElement>('[data-console-input]'), 'the field');
    await type(field, 'q');
    await interact(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
    expect(calls.find(call => call.key === 'GET /v1/ferrets/:ferretId/snapshot')?.query?.live).toBe('true');
    // The Console reads the history, never `scope=screen`: the daemon takes no "a person has the Console open" lease from a screen
    // read (the chat page's activity line), so a Console that asked for one would be taken for a page that only shows the ferret.
    expect(calls.find(call => call.key === 'GET /v1/ferrets/:ferretId/snapshot')?.query?.scope).toBeUndefined();
    expect(calls.map(call => call.key)).toContain('POST /v1/ferrets/:ferretId/console/input');
  });
});
