import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { useKeptNames } from '../../../app/features/time/use-kept-names.ts';

function Probe({
  read,
  keep,
}: {
  readonly read: readonly string[];
  readonly keep: (n: readonly string[], p?: readonly string[]) => readonly string[];
}) {
  const kept = useKeptNames(read, keep);
  return <p data-kept>{kept.join(',')}</p>;
}

describe('the read with a zoomed name kept on it', () => {
  it('compares each read with the one before it, as it came out, and starts with nothing before it', async () => {
    const seen: (readonly string[] | undefined)[] = [];
    const keep = (next: readonly string[], previous?: readonly string[]) => {
      seen.push(previous);
      return previous === undefined || next.includes('b') ? next : [...next, 'b'];
    };
    const view = await mount(<Probe keep={keep} read={['a', 'b']} />);
    expect(view.container.querySelector('[data-kept]')?.textContent).toBe('a,b');
    await view.render(<Probe keep={keep} read={['a']} />);
    expect(view.container.querySelector('[data-kept]')?.textContent).toBe('a,b');
    expect(seen[0]).toBeUndefined();
    expect(seen.at(-1)).toEqual(['a', 'b']);
    await view.unmount();
  });
});
