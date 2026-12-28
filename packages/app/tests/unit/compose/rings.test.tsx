import { describe, expect, test } from 'bun:test';
import { interact, mount, render } from '@ferretry/app/testing';
import {
  ContextRingFallback,
  ComposerRingsProvider,
  RingsGroup,
  ringNumber,
  ringTone,
  useComposerRings,
} from '../../../src/compose/rings.tsx';

const ctxUsage = { usedTokens: 100_000, windowTokens: 200_000, percent: 50, at: '2026-12-26T20:00:00.000Z' };

function Claimer() {
  useComposerRings();
  return null;
}

describe('rings', () => {
  test('tones and numbers', () => {
    expect(ringTone(69.4)).toBe('ok');
    expect(ringTone(70)).toBe('warn');
    expect(ringTone(90)).toBe('err');
    expect(ringTone(undefined)).toBe('ok');
    expect(ringNumber(undefined)).toBe('unknown');
    expect(ringNumber(34.4)).toBe('34%');
  });

  test('the composer draws its own context ring until a panel claims the place', () => {
    const alone = render(
      <ComposerRingsProvider context={ctxUsage}>
        <ContextRingFallback />
      </ComposerRingsProvider>,
    );
    expect(alone.root.findAllByProps({ 'data-context-ring': '' }).length).toBeGreaterThan(0);
    const claimed = render(
      <ComposerRingsProvider context={ctxUsage}>
        <Claimer />
        <ContextRingFallback />
      </ComposerRingsProvider>,
    );
    expect(claimed.root.findAllByProps({ 'data-context-ring': '' })).toHaveLength(0);
  });

  test('a press opens one sheet with a line for every ring, Escape closes it', async () => {
    const mounted = await mount(
      <RingsGroup
        note="work login · read 2 min ago"
        rings={[
          { key: '5h', word: '5h', short: '5h', percent: 34 },
          { key: 'week', word: '1w', short: '1w' },
        ]}
      />,
    );
    expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
    await interact(() => (mounted.container.querySelector('button') as HTMLButtonElement).click());
    expect(mounted.container.querySelectorAll('.fy-rings-sheet__line')).toHaveLength(2);
    expect(mounted.container.textContent).toContain('read 2 min ago');
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
    await mounted.unmount();
  });
});

describe('rings: compacting', () => {
  test('no context ring is drawn while the context has no live number; one arrives, it stands', () => {
    const seen = (context: typeof ctxUsage | undefined): boolean => {
      function Row() {
        const { context: spec } = useComposerRings();
        return <RingsGroup rings={spec === undefined ? [] : [spec]} />;
      }
      const tree = render(
        <ComposerRingsProvider {...(context === undefined ? {} : { context })}>
          <Row />
        </ComposerRingsProvider>,
      );
      return tree.root.findAllByProps({ 'data-ring': 'context' }).length > 0;
    };
    expect(seen(undefined)).toBe(false);
    expect(seen(ctxUsage)).toBe(true);
  });

  test('the context ring turns and says so while the harness compacts', () => {
    function Probe() {
      const { context } = useComposerRings();
      return <RingsGroup rings={context === undefined ? [] : [context]} />;
    }
    const tree = render(
      <ComposerRingsProvider compacting context={ctxUsage}>
        <Probe />
      </ComposerRingsProvider>,
    );
    const ring = tree.root.findByProps({ 'data-ring': 'context' });
    expect(ring.props['aria-label']).toBe('Compacting context…');
    expect(ring.props['data-compacting']).toBe('');
  });
});

describe('rings: the sheet’s middle column', () => {
  test('stays empty for a window nobody measured, and says unknown for a measured one with no time', async () => {
    const mounted = await mount(
      <RingsGroup
        rings={[
          { key: '5h', word: '5h', short: '5h' },
          { key: 'week', word: '1w', short: '1w', percent: 40 },
        ]}
      />,
    );
    await interact(() => (mounted.container.querySelector('button') as HTMLButtonElement).click());
    const line = (key: string) => mounted.container.querySelector(`.fy-rings-sheet__line[data-ring="${key}"]`);
    expect(line('5h')?.querySelector('.fy-rings-sheet__free')?.textContent).toBe('');
    expect(line('5h')?.querySelector('.fy-rings-sheet__number')?.textContent).toBe('unknown');
    expect(line('week')?.querySelector('.fy-rings-sheet__free')?.textContent).toBe('unknown');
    expect(line('week')?.querySelector('.fy-rings-sheet__number')?.textContent).toBe('40%');
    await mounted.unmount();
  });
});
