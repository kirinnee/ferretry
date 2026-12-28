import { describe, expect, it } from 'bun:test';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import { useSilentFor } from '../../../app/features/project-page/use-silent.ts';

function Probe({ ms }: { readonly ms: number }) {
  return <span data-silent={String(useSilentFor(ms))} />;
}

const says = (container: HTMLElement): string | null =>
  container.querySelector('[data-silent]')?.getAttribute('data-silent') ?? null;

describe('useSilentFor', () => {
  it('is false when it has just mounted, and stays false while the time is far off', async () => {
    const mounted = await mount(<Probe ms={60_000} />);
    expect(says(mounted.container)).toBe('false');
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
    expect(says(mounted.container)).toBe('false');
    await mounted.unmount();
  });

  it('becomes true once the time has passed', async () => {
    const mounted = await mount(<Probe ms={30} />);
    await settleUntil(() => says(mounted.container) === 'true', 'silent after the time', interact);
    await mounted.unmount();
  });
});
