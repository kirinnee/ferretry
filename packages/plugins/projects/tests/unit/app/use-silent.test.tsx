import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { useSilentFor } from '../../../app/features/project-page/use-silent.ts';

function Probe({ ms }: { readonly ms: number }) {
  return <span data-silent={String(useSilentFor(ms))} />;
}

const says = (container: HTMLElement): string | null =>
  container.querySelector('[data-silent]')?.getAttribute('data-silent') ?? null;

describe('useSilentFor', () => {
  it('is false at first, true once the time has passed', async () => {
    const mounted = await mount(<Probe ms={60} />);
    expect(says(mounted.container)).toBe('false');
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 40)));
    expect(says(mounted.container)).toBe('false');
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 80)));
    expect(says(mounted.container)).toBe('true');
    await mounted.unmount();
  });
});
