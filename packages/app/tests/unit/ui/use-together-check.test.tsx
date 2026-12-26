/** `useTogetherCheck`: nothing runs by itself, a second press while one runs does nothing, and the words stand per kind. */
import { describe, expect, test } from 'bun:test';
import { type TogetherCheck, useTogetherCheck } from '../../../src/ui/index.ts';
import { interact, mount } from '../../support/dom.ts';

const gate = () => {
  let open: () => void = () => {};
  const done = new Promise<void>(resolve => {
    open = resolve;
  });
  return { done, open };
};

function Probe({
  run,
  seen,
}: {
  readonly run: (kind: string) => Promise<{ said?: string }>;
  readonly seen: TogetherCheck[];
}) {
  const check = useTogetherCheck(run);
  seen.push(check);
  return null;
}
const last = (seen: TogetherCheck[]): TogetherCheck => {
  const at = seen[seen.length - 1];
  if (at === undefined) throw new Error('nothing drawn');
  return at;
};

describe('useTogetherCheck', () => {
  test('runs nothing on mount, runs once per press, and a second press while it runs does nothing', async () => {
    const asked: string[] = [];
    const wait = gate();
    const seen: TogetherCheck[] = [];
    const view = await mount(
      <Probe
        run={async kind => {
          asked.push(kind);
          await wait.done;
          return {};
        }}
        seen={seen}
      />,
    );
    expect(asked).toEqual([]);
    await interact(() => last(seen).onCheck('claude'));
    await interact(() => last(seen).onCheck('claude'));
    await interact(() => last(seen).onCheck('chatgpt'));
    expect(asked).toEqual(['claude']);
    expect(last(seen).running).toBe('claude');
    await interact(async () => {
      wait.open();
      await wait.done;
    });
    expect(last(seen).running).toBeUndefined();
    await view.unmount();
  });

  test('keeps the words of a kind until its next press clears them', async () => {
    const seen: TogetherCheck[] = [];
    const view = await mount(<Probe run={async kind => ({ said: `no number for ${kind}` })} seen={seen} />);
    await interact(() => last(seen).onCheck('claude'));
    expect(last(seen).said).toEqual({ claude: 'no number for claude' });
    await interact(() => last(seen).onCheck('chatgpt'));
    expect(last(seen).said).toEqual({ claude: 'no number for claude', chatgpt: 'no number for chatgpt' });
    await view.unmount();
  });

  test('says a run that threw, and frees the button', async () => {
    const seen: TogetherCheck[] = [];
    const view = await mount(
      <Probe
        run={async () => {
          throw new Error('The computer did not answer.');
        }}
        seen={seen}
      />,
    );
    await interact(() => last(seen).onCheck('claude'));
    expect(last(seen).said).toEqual({ claude: 'The computer did not answer.' });
    expect(last(seen).running).toBeUndefined();
    await view.unmount();
  });
});
