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
    const tool = 'safe‮gnp.exe\u0007';
    const tree = mountView(view(callSheet(calls, { args: { note: 'a‮b​c' }, tool })));
    const name = String(tree.root.findByProps({ 'data-mcp-app-tool': '' }).children.join(''));
    should(name).equal('safe\\u202egnp.exe\\u0007');
    const shown = String(tree.root.findByProps({ 'data-mcp-app-arguments': '' }).children.join(''));
    should(shown).not.match(/[‮​]/);
    should(shown).match(/\\u202e/);
    should(JSON.parse(shown)).eql({ note: 'a‮b​c' });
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
