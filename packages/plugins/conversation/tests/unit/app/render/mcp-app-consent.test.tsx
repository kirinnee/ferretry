/**
 * The consent sheet's click-timing rules: a yes-button is disabled for a moment after the sheet appears and again after
 * any layout change, and a pointer activation counts only when its press began after the buttons were enabled. These
 * are the unit half of "an app cannot time a click into consent"; the browser half is `mcp-app.security.test.ts`.
 */
import { afterEach, describe, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { ensureDom, render as mountTree, run, runAsync } from '@ferretry/app/testing';

ensureDom();
import {
  CONSENT_ARM_MS,
  McpAppSheetLayer,
  McpAppSheetView,
  type McpAppSheet,
} from '../../../../app/render/mcp-app-consent.tsx';
import type { McpAppConsent } from '../../../../app/render/mcp-app-bridge.ts';
import { escapeUnsafe } from '../../../../app/render/mcp-app-wire.ts';

const ARM = 40;
const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length > 0) {
    try {
      run(() => mounted.pop()?.unmount());
    } catch {
      // Already unmounted.
    }
  }
});

const wait = (ms: number) =>
  runAsync(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });

interface Calls {
  readonly answers: McpAppConsent[];
  readonly links: boolean[];
}

const callSheet = (calls: Calls, over: { tool?: string; canRemember?: boolean; args?: Record<string, unknown> } = {}) =>
  ({
    answer: (answer: McpAppConsent) => void calls.answers.push(answer),
    canRemember: over.canRemember ?? true,
    kind: 'call',
    request: { arguments: over.args ?? { a: 1 }, server: 'chart', tool: over.tool ?? 'refresh' },
  }) satisfies McpAppSheet;

const view = (sheet: McpAppSheet): ReactElement => <McpAppSheetView appName="Chart" armMs={ARM} sheet={sheet} />;

const mountView = (el: ReactElement): ReactTestRenderer => {
  const tree = mountTree(el, {
    createNodeMock: () => ({ addEventListener() {}, focus() {}, removeEventListener() {} }),
  });
  mounted.push(tree);
  return tree;
};

const button = (tree: ReactTestRenderer, name: 'once' | 'tool'): ReactTestInstance =>
  tree.root.findByProps({ 'data-mcp-app-allow': name, type: 'button' });
const deny = (tree: ReactTestRenderer): ReactTestInstance =>
  tree.root.findAllByType('button').find(b => String(b.children.join('')) === 'Deny') as ReactTestInstance;
const press = (b: ReactTestInstance): void => run(() => b.props.onPointerDown({}));
const click = (b: ReactTestInstance, detail = 1): void => run(() => b.props.onClick({ detail }));

describe('McpAppSheetView click timing', () => {
  test('should default to a delay a person cannot beat by accident', () => {
    should(CONSENT_ARM_MS).equal(750);
  });

  test('should disable both Allow buttons at mount, keep Deny live, and enable after the delay', async () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    should(button(tree, 'once').props.disabled).be.true();
    should(button(tree, 'tool').props.disabled).be.true();
    should(deny(tree).props.disabled).not.be.true();
    await wait(ARM + 40);
    should(button(tree, 'once').props.disabled).be.false();
    should(button(tree, 'tool').props.disabled).be.false();
  });

  test('should refuse an activation that arrives before the buttons are enabled, even a scripted one', () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    press(button(tree, 'tool'));
    click(button(tree, 'tool'));
    click(button(tree, 'once'), 0);
    should(calls.answers).eql([]);
  });

  test('should accept a press that began after the buttons were enabled', async () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    await wait(ARM + 40);
    press(button(tree, 'once'));
    click(button(tree, 'once'));
    should(calls.answers).eql(['once']);
  });

  test('should refuse a click whose pointerdown was before the buttons were enabled', async () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    press(button(tree, 'tool'));
    await wait(ARM + 40);
    click(button(tree, 'tool'));
    should(calls.answers).eql([]);
    // A click with no pointerdown at all (a press that began elsewhere) is refused too.
    click(button(tree, 'tool'));
    should(calls.answers).eql([]);
  });

  test('should accept a keyboard activation once enabled', async () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    await wait(ARM + 40);
    click(button(tree, 'tool'), 0);
    should(calls.answers).eql(['tool']);
  });

  test('should disable again on a layout change, and refuse a press that began before it', async () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    await wait(ARM + 40);
    press(button(tree, 'tool'));
    run(() => {
      window.dispatchEvent(new window.Event('resize'));
    });
    should(button(tree, 'tool').props.disabled).be.true();
    should(button(tree, 'once').props.disabled).be.true();
    click(button(tree, 'tool'));
    should(calls.answers).eql([]);
    await wait(ARM + 40);
    should(button(tree, 'tool').props.disabled).be.false();
    click(button(tree, 'tool'));
    should(calls.answers).eql([]);
    press(button(tree, 'tool'));
    click(button(tree, 'tool'));
    should(calls.answers).eql(['tool']);
  });

  test('should disarm when a NEW sheet replaces this one', async () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    await wait(ARM + 40);
    should(button(tree, 'once').props.disabled).be.false();
    run(() => tree.update(view(callSheet(calls, { tool: 'second' }))));
    should(button(tree, 'once').props.disabled).be.true();
  });

  test('should guard the link sheet’s Open the same way and never guard Deny', async () => {
    const answers: boolean[] = [];
    const tree = mountView(view({ answer: yes => void answers.push(yes), kind: 'link', url: 'https://example.com/' }));
    const open = tree.root.findByProps({ 'data-mcp-app-open': '', type: 'button' });
    should(open.props.disabled).be.true();
    press(open);
    click(open);
    should(answers).eql([]);
    const dont = tree.root.findAllByType('button').find(b => String(b.children.join('')) === 'Don’t open');
    run(() => dont?.props.onClick({ detail: 1 }));
    should(answers).eql([false]);
    await wait(ARM + 40);
    press(open);
    click(open);
    should(answers).eql([false, true]);
  });

  test('should deny at once on Deny, with no delay', () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls)));
    run(() => deny(tree).props.onClick({ detail: 1 }));
    should(calls.answers).eql(['deny']);
  });
});

describe('McpAppSheetView what it shows', () => {
  test('should not offer "this tool" when it cannot be scoped', () => {
    const calls: Calls = { answers: [], links: [] };
    const tree = mountView(view(callSheet(calls, { canRemember: false })));
    should(tree.root.findAllByProps({ 'data-mcp-app-allow': 'tool' }).length).equal(0);
    should(button(tree, 'once')).be.ok();
  });

  test('should show the argument size and write out bidi and control characters in the tool name and arguments', () => {
    const calls: Calls = { answers: [], links: [] };
    const tool = 'safe\u202egnp.exe\u0007';
    const tree = mountView(view(callSheet(calls, { args: { note: 'a\u202eb\u200bc' }, tool })));
    const name = String(tree.root.findByProps({ 'data-mcp-app-tool': '' }).children.join(''));
    should(name).equal('safe\\u202egnp.exe\\u0007');
    const shown = String(tree.root.findByProps({ 'data-mcp-app-arguments': '' }).children.join(''));
    should(shown).not.match(/[\u202e\u200b]/);
    should(shown).match(/\\u202e/);
    should(JSON.parse(shown)).eql({ note: 'a\u202eb\u200bc' });
    should(String(tree.root.findByProps({ 'data-mcp-app-size': '' }).children.join(''))).match(/\d+ bytes, all shown/);
  });
});

describe('McpAppSheetView layout watching and the layer', () => {
  test('should disarm when the sheet itself resizes, but not for the observer’s first report; Escape denies', async () => {
    const real = globalThis.ResizeObserver;
    const reports: (() => void)[] = [];
    class FakeObserver {
      constructor(callback: () => void) {
        reports.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    }
    (globalThis as { ResizeObserver: unknown }).ResizeObserver = FakeObserver;
    try {
      const calls: Calls = { answers: [], links: [] };
      const tree = mountView(view(callSheet(calls)));
      await wait(ARM + 40);
      should(button(tree, 'once').props.disabled).be.false();
      run(() => reports[0]?.());
      should(button(tree, 'once').props.disabled).be.false();
      run(() => reports[0]?.());
      should(button(tree, 'once').props.disabled).be.true();
      run(() => tree.root.findByProps({ role: 'alertdialog' }).props.onKeyDown({ key: 'Enter' }));
      should(calls.answers).eql([]);
      run(() => tree.root.findByProps({ role: 'alertdialog' }).props.onKeyDown({ key: 'Escape' }));
      should(calls.answers).eql(['deny']);
    } finally {
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = real;
    }
  });

  test('should still arm by time alone where there is no ResizeObserver', async () => {
    const real = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver = undefined;
    try {
      const tree = mountView(view(callSheet({ answers: [], links: [] })));
      should(button(tree, 'once').props.disabled).be.true();
      await wait(ARM + 40);
      should(button(tree, 'once').props.disabled).be.false();
    } finally {
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = real;
    }
  });

  test('should draw the layer as a direct child of the document body, outside whatever mounts it', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const calls: Calls = { answers: [], links: [] };
    try {
      await act(async () => {
        root.render(<McpAppSheetLayer appName="Chart" armMs={ARM} sheet={callSheet(calls)} />);
      });
      const found = document.body.querySelector('[data-mcp-app-sheet="call"]');
      should(found).be.ok();
      should(found?.parentElement).equal(document.body);
      should(host.querySelector('[data-mcp-app-sheet]')).be.null();
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

describe('McpAppSheetView re-arming on a change of context', () => {
  const visibility = (state: 'hidden' | 'visible'): void => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  };

  test('should disarm when the window regains focus', async () => {
    const tree = mountView(view(callSheet({ answers: [], links: [] })));
    await wait(ARM + 40);
    should(button(tree, 'once').props.disabled).be.false();
    run(() => {
      window.dispatchEvent(new window.Event('focus'));
    });
    should(button(tree, 'once').props.disabled).be.true();
    await wait(ARM + 40);
    should(button(tree, 'once').props.disabled).be.false();
  });

  test('should disarm when the tab becomes visible, and ignore it becoming hidden', async () => {
    const tree = mountView(view(callSheet({ answers: [], links: [] })));
    await wait(ARM + 40);
    try {
      visibility('hidden');
      run(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      should(button(tree, 'once').props.disabled).be.false();
      visibility('visible');
      run(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      should(button(tree, 'once').props.disabled).be.true();
    } finally {
      visibility('visible');
    }
  });

  test('should write out the app name too', () => {
    const tree = mountView(
      <McpAppSheetView appName={'Chart\u202egnp\u00ad'} armMs={ARM} sheet={callSheet({ answers: [], links: [] })} />,
    );
    should(String(tree.root.findByType('strong').children.join(''))).equal('Chart\\u202egnp\\u00ad');
  });
});

describe('escapeUnsafe', () => {
  test('should write out every character that draws as nothing or reorders text', () => {
    const cases: [string, string][] = [
      ['\u00ad', '\\u00ad'],
      ['\u034f', '\\u034f'],
      ['\u115f', '\\u115f'],
      ['\u1160', '\\u1160'],
      ['\u3164', '\\u3164'],
      ['\u180e', '\\u180e'],
      ['\ufff9', '\\ufff9'],
      ['\ufffa', '\\ufffa'],
      ['\ufffb', '\\ufffb'],
      [String.fromCodePoint(0xe0000), '\\u{e0000}'],
      [String.fromCodePoint(0xe0041), '\\u{e0041}'],
      [String.fromCodePoint(0xe007f), '\\u{e007f}'],
      ['\u202e', '\\u202e'],
      ['\u0007', '\\u0007'],
      // The Unicode classes also take the unassigned slots reserved among the ignorables, the separators and C1.
      ['\ufff8', '\\ufff8'],
      [String.fromCodePoint(0xe0080), '\\u{e0080}'],
      ['\ufe0f', '\\ufe0f'],
      ['\u2028', '\\u2028'],
      ['\u2029', '\\u2029'],
      ['\u0085', '\\u0085'],
    ];
    for (const [raw, shown] of cases) should(escapeUnsafe(`a${raw}b`)).equal(`a${shown}b`);
  });

  test('should leave visible text, emoji and the characters just outside each range alone', () => {
    for (const text of ['plain', 'héllo ✓ 😀', '¬®', '͎͐', 'ᅞᅡ', 'ㅣㅥ', '￼', String.fromCodePoint(0xdffff)])
      should(escapeUnsafe(text)).equal(text);
  });
});

describe('McpAppSheetLayer: one view per sheet', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  test('should remount the view for a new sheet so nothing of the old one carries over', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const calls: Calls = { answers: [], links: [] };
    const first = callSheet(calls, { tool: 'first_tool' });
    const second = callSheet(calls, { tool: 'second_tool' });
    await act(async () => {
      root.render(<McpAppSheetLayer appName="Chart" armMs={ARM} sheet={first} />);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ARM + 40));
    });
    const before = document.body.querySelector('[data-mcp-app-sheet]');
    should(before?.getAttribute('data-mcp-app-armed')).equal('true');
    // The same sheet again keeps its view.
    await act(async () => {
      root.render(<McpAppSheetLayer appName="Chart" armMs={ARM} sheet={first} />);
    });
    should(document.body.querySelector('[data-mcp-app-sheet]')).equal(before);
    await act(async () => {
      root.render(<McpAppSheetLayer appName="Chart" armMs={ARM} sheet={second} />);
    });
    const after = document.body.querySelector('[data-mcp-app-sheet]');
    should(after === before).be.false();
    should(after?.getAttribute('data-mcp-app-armed')).equal('false');
    should(document.body.querySelector('[data-mcp-app-tool]')?.textContent).equal('second_tool');
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});

describe('McpAppSheetLayer: one sheet per document', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  interface Mount {
    readonly root: ReturnType<typeof createRoot>;
    readonly host: HTMLElement;
    readonly calls: Calls;
  }
  const hosts: Mount[] = [];
  afterEach(async () => {
    while (hosts.length > 0) {
      const one = hosts.pop();
      if (one === undefined) break;
      await act(async () => {
        one.root.unmount();
      });
      one.host.remove();
    }
  });

  const mountLayer = async (tool: string): Promise<Mount> => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const calls: Calls = { answers: [], links: [] };
    const one = { calls, host, root };
    hosts.push(one);
    await act(async () => {
      root.render(<McpAppSheetLayer appName="Chart" armMs={ARM} sheet={callSheet(calls, { tool })} />);
    });
    return one;
  };
  const close = async (one: Mount): Promise<void> => {
    hosts.splice(hosts.indexOf(one), 1);
    await act(async () => {
      one.root.unmount();
    });
    one.host.remove();
  };
  const sheets = (): Element[] => [...document.body.querySelectorAll('[data-mcp-app-sheet]')];
  const idle = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms));
    });
  };
  const allowTool = (): HTMLButtonElement | null => document.body.querySelector('[data-mcp-app-allow="tool"]');

  test('should draw one sheet at a time, the next only after the first closes, and disarmed afresh', async () => {
    const first = await mountLayer('first_tool');
    const second = await mountLayer('second_tool');
    should(sheets().length).equal(1);
    should(document.body.querySelector('[data-mcp-app-tool]')?.textContent).equal('first_tool');
    // The first sheet is armed by now; the second is still waiting its turn and has nothing in the DOM to click.
    await idle(ARM + 40);
    should(sheets()[0]?.getAttribute('data-mcp-app-armed')).equal('true');
    await close(first);
    // The second appears, and starts disarmed whatever the time since it was asked.
    should(sheets().length).equal(1);
    should(document.body.querySelector('[data-mcp-app-tool]')?.textContent).equal('second_tool');
    should(sheets()[0]?.getAttribute('data-mcp-app-armed')).equal('false');
    should(allowTool()?.disabled).be.true();
    await idle(ARM + 40);
    should(sheets()[0]?.getAttribute('data-mcp-app-armed')).equal('true');
    await close(second);
    should(sheets().length).equal(0);
  });

  test('should ignore the second click of a double-click that dismissed the first sheet', async () => {
    const first = await mountLayer('first_tool');
    const second = await mountLayer('second_tool');
    await idle(ARM + 40);
    const dismiss = document.body.querySelector('button');
    should(dismiss?.textContent).equal('Deny');
    await act(async () => {
      dismiss?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    // The person's first click answered the first sheet, which the host then closes.
    should(first.calls.answers).eql(['deny']);
    await close(first);
    // Their second click lands on the new sheet: disabled, and in any case its pointerdown began before it existed.
    await act(async () => {
      allowTool()?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    should(second.calls.answers).eql([]);
    await idle(ARM + 40);
    // Even armed, a click with no pointerdown after it was shown never answers.
    await act(async () => {
      allowTool()?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    should(second.calls.answers).eql([]);
  });

  test('should keep first-come order across three, and survive a waiter leaving before its turn', async () => {
    const one = await mountLayer('one');
    const two = await mountLayer('two');
    const three = await mountLayer('three');
    await close(two);
    should(document.body.querySelector('[data-mcp-app-tool]')?.textContent).equal('one');
    await close(one);
    should(document.body.querySelector('[data-mcp-app-tool]')?.textContent).equal('three');
    await close(three);
    should(sheets().length).equal(0);
  });
});
