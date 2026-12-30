import { afterEach, describe, expect, test } from 'bun:test';
import { RequestBody, type RequestCard, viewerMoment } from '@ferretry/app';
import {
  ensureDom,
  allInSight,
  installManualClock,
  interact,
  mount,
  type Mounted,
  unseenFoot,
} from '@ferretry/app/testing';
import { useState } from 'react';
import { watchAskKey } from '../../../contract/ask-keys.ts';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { DIGEST, fakeClient, flush, OTHER_DIGEST, press, refused, watchRow } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const WATCH = 'GET /v1/watches/:task';
const APPROVE = 'POST /v1/watches/:task/approve';
const STOP = 'POST /v1/watches/:task/stop';

const draw = async (client: ReturnType<typeof fakeClient>['client'], digest = DIGEST) => {
  const Card = loopsAskRenderer(client);
  mounted = await mount(
    <Card value={{ raiseKey: watchAskKey('F12', digest), subject: 'Approve a watch: The oak stands', ask: 'A5' }} />,
  );
  await flush();
  return mounted.container;
};

describe('the watch card of ask:loops', () => {
  test('draws the live watch whole: command, folder, how often, limit, its end, what wakes, who is woken', async () => {
    const long = `./check-oak.sh ${'--flag-with-a-long-name '.repeat(20)}--last`;
    const { client, sent } = fakeClient({ [WATCH]: () => watchRow({}, long) });
    const root = await draw(client);
    expect(sent(WATCH)[0]?.init?.params).toEqual({ task: 'F12' });
    expect(root.querySelector('[data-watch-target]')?.textContent).toBe(long);
    const text = root.textContent ?? '';
    for (const part of [
      '/work/pine-ridge',
      'every 5 minutes',
      'up to 20 seconds',
      viewerMoment('2026-12-24T18:00:00Z'),
      viewerMoment('2026-12-23T18:00:00Z'),
      'Started',
      'written by the ferret',
      'the command exits with an error',
      ':maple',
      'mvudnuly-ec442385',
    ])
      expect(text).toContain(part);
    expect(root.querySelector('[data-ask-approve]')).not.toBeNull();
    expect(root.querySelector('[data-ask-reject]')).not.toBeNull();
    expect(root.querySelector('h3')?.textContent).toBe('Approve the watch “The oak stands”');
    // What matters for the yes stands open; where, since when and who is woken is one press away.
    const more = root.querySelector('details[data-watch-more]');
    expect(more?.querySelector('summary')?.textContent).toBe('More about this watch');
    expect((more as HTMLDetailsElement).open).toBe(false);
    // What the yes is for stands in sight without a press: the whole command, and the folder it runs in.
    expect(root.querySelector('[data-watch-target]')?.closest('details')).toBeNull();
    expect(root.querySelector('[data-watch-folder]')?.closest('details')).toBeNull();
    const labels = (at: ParentNode | null) => [...(at?.querySelectorAll('dt') ?? [])].map(each => each.textContent);
    expect(labels(root.querySelector('dl'))).toEqual(['How often', 'Speaks when', 'Until', 'Messages']);
    expect(labels(more)).toEqual(['Time limit', 'Started', 'Woken (name written by the ferret)', 'Lead']);
    expect(root.querySelector('[data-watch-target] + [data-watch-folder]')?.textContent).toBe(
      'In folder: /work/pine-ridge',
    );
  });

  test('the lead is named only when somebody else is woken, and an item without the task’s title says "this watch"', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({ lead: 'maple' }) });
    const Card = loopsAskRenderer(client);
    mounted = await mount(<Card value={{ raiseKey: watchAskKey('F12', DIGEST), ask: 'A5' }} />);
    await flush();
    expect(mounted.container.querySelector('h3')?.textContent).toBe('Approve this watch');
    expect([...mounted.container.querySelectorAll('dt')].map(each => each.textContent)).not.toContain('Lead');
  });

  test('says what to look at before a yes, for each kind of target, and how many messages it may send', async () => {
    const said: string[] = [];
    for (const [kind, target] of [
      ['command', './check-oak.sh'],
      ['http', 'https://pine.example.test/up'],
      ['file', 'logs/oak.txt'],
      ['github', 'pine/ridge#4'],
    ] as const) {
      const row = watchRow({}, target);
      const spec = { ...row.spec, probe: { ...row.spec.probe, kind }, rules: [{ kind: 'changed' as const }] };
      const { client } = fakeClient({ [WATCH]: () => ({ ...row, spec }) });
      const root = await draw(client);
      said.push(root.querySelector('[data-look-first]')?.textContent ?? '');
      // A command or a file is looked for in a folder, so it stands open under it; an address needs none.
      const inSight = kind === 'command' || kind === 'file';
      expect(root.querySelector('[data-watch-folder]') !== null).toBe(inSight);
      expect(root.querySelector('[data-watch-more]')?.textContent?.includes('Folder')).toBe(!inSight);
      expect(root.textContent).toContain('At most 10 a day.');
      expect(root.querySelector('[data-ask-reject]')?.textContent).toBe('Not needed');
      await mounted?.unmount();
      mounted = null;
    }
    expect(said).toEqual([
      'Look at the command: it should only look, and change nothing.',
      'It only asks this address.',
      'It only reads this file.',
      'It only reads this on GitHub.',
    ]);
    const { client } = fakeClient({ [WATCH]: () => watchRow({ approval: 'approved', messagesToday: 10 }) });
    expect((await draw(client)).textContent).toContain('10 of 10 messages today: what it finds next waits in the Log.');
  });

  test('the line over the buttons says what a yes allows: a command runs here, a GitHub watch reads through the account', async () => {
    const lines: string[] = [];
    for (const [kind, target] of [
      ['command', './check-oak.sh'],
      ['github', 'pine/ridge#4'],
    ] as const) {
      const row = watchRow({}, target);
      const spec = { ...row.spec, probe: { ...row.spec.probe, kind }, rules: [{ kind: 'changed' as const }] };
      const { client } = fakeClient({ [WATCH]: () => ({ ...row, spec }) });
      lines.push((await draw(client)).querySelector('.fy-ask-card__line')?.textContent ?? '');
      await mounted?.unmount();
      mounted = null;
    }
    expect(lines).toEqual([
      'Once approved, it runs this on this machine every time it is due, with no further ask.',
      'Once approved, it reads this on GitHub through your account every time it is due, with no further ask.',
    ]);
  });

  test('makes hidden characters visible as escapes and never shows the raw character', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({}, 'echo safe\u202e dliub') });
    const root = await draw(client);
    const target = root.querySelector('[data-watch-target]');
    expect(target?.textContent).toBe('echo safe\\u202e dliub');
    expect(target?.textContent).not.toContain('\u202e');
    expect(target?.querySelector('[data-escape]')?.textContent).toBe('\\u202e');
    expect(root.querySelector('[data-hidden-note]')).not.toBeNull();
  });

  test('Approve sends the digest of the row that was shown, then reads the watch again', async () => {
    let approved = false;
    const { client, sent } = fakeClient({
      [WATCH]: () => watchRow(approved ? { approval: 'approved' } : {}),
      [APPROVE]: () => {
        approved = true;
        return watchRow({ approval: 'approved' });
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-approve]');
    expect(sent(APPROVE).map(call => call.init)).toEqual([{ params: { task: 'F12' }, body: { digest: DIGEST } }]);
    expect(sent(WATCH).length).toBe(2);
    expect(root.querySelector('[data-settled="approved"]')).not.toBeNull();
    expect(root.querySelector('[data-ask-approve]')).toBeNull();
  });

  test('a row with another digest than the item names is shown as it is now, and its digest is the one sent', async () => {
    const { client, sent } = fakeClient({ [WATCH]: () => watchRow({ digest: OTHER_DIGEST }), [APPROVE]: () => ({}) });
    const root = await draw(client, DIGEST);
    expect(root.querySelector('[data-changed]')).not.toBeNull();
    await press(root, '[data-ask-approve]');
    expect(sent(APPROVE)[0]?.init?.body).toEqual({ digest: OTHER_DIGEST });
  });

  test('another command under an open card: no Approve stands under it until a press asks for the new one, and nothing was approved', async () => {
    const { client, sent } = fakeClient({
      [WATCH]: (_init, n) => (n === 1 ? watchRow() : watchRow({ digest: OTHER_DIGEST }, './burn-oak.sh')),
      [APPROVE]: (_init, n) => {
        if (n === 1) throw refused(409, 'the watch changed after you read it');
        return {};
      },
    });
    const root = await draw(client);
    const target = () => root.querySelector('[data-watch-target]')?.textContent;
    await press(root, '[data-ask-approve]');
    expect(root.querySelector('[data-refused]')?.textContent).toContain('the watch changed after you read it');
    expect(sent(WATCH).length).toBe(2);
    // What was read still stands there, with nothing to press but the way to the new one.
    expect(target()).toBe('./check-oak.sh --quiet');
    expect(root.querySelector('[data-changed-now]')?.textContent).toContain('This watch changed.');
    expect([...root.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Show the new one']);
    expect(sent(APPROVE).map(call => call.init?.body)).toEqual([{ digest: DIGEST }]);
    await press(root, '[data-show-new]');
    expect(target()).toBe('./burn-oak.sh');
    expect(root.querySelector('[data-refused]')).toBeNull();
    expect(sent(APPROVE).length).toBe(1);
    await press(root, '[data-ask-approve]');
    expect(sent(APPROVE).at(-1)?.init?.body).toEqual({ digest: OTHER_DIGEST });
  });

  test('a device that may not approve is told so, and the watch is read again', async () => {
    const { client, sent } = fakeClient({
      [WATCH]: () => watchRow(),
      [APPROVE]: () => {
        throw refused(403, 'this device has no terminal grant');
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-approve]');
    expect(root.querySelector('[data-refused]')?.textContent).toContain('this device has no terminal grant');
    expect(sent(WATCH).length).toBe(2);
  });

  test('an open card notices the other command by itself, says nothing of a limit its daemon does not have, and stops reading once settled', async () => {
    const clock = installManualClock();
    try {
      let now = watchRow({ messagesToday: undefined });
      const { client, sent } = fakeClient({ [WATCH]: () => now });
      const root = await draw(client);
      expect(root.textContent).not.toContain('a day.');
      expect(root.querySelector('[data-ask-approve]')).not.toBeNull();
      now = watchRow({ digest: OTHER_DIGEST }, './burn-oak.sh');
      await interact(() => clock.advance(10_000));
      await flush();
      expect(root.querySelector('[data-ask-approve]')).toBeNull();
      expect(root.querySelector('[data-changed-now]')).not.toBeNull();
      expect(root.querySelector('[data-watch-target]')?.textContent).toBe('./check-oak.sh --quiet');
      await press(root, '[data-show-new]');
      now = watchRow({ digest: OTHER_DIGEST, approval: 'approved' }, './burn-oak.sh');
      await interact(() => clock.advance(10_000));
      await flush();
      expect(root.querySelector('[data-settled="approved"]')).not.toBeNull();
      const reads = sent(WATCH).length;
      await interact(() => clock.advance(60_000));
      expect(sent(WATCH).length).toBe(reads);
    } finally {
      clock.restore();
    }
  });

  test('Not needed calls the stop route', async () => {
    let stopped = false;
    const { client, sent } = fakeClient({
      [WATCH]: () => watchRow(stopped ? { state: 'stopped' } : {}),
      [STOP]: () => {
        stopped = true;
        return watchRow({ state: 'stopped' });
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-reject]');
    expect(sent(STOP).map(call => call.init)).toEqual([{ params: { task: 'F12' }, body: { digest: DIGEST } }]);
    expect(sent(APPROVE).length).toBe(0);
    expect(root.querySelector('[data-settled="stopped"]')).not.toBeNull();
  });

  test('as a request it leaves frame and title to the place, keeps Approve back until it was seen, and tells only of an act that went through', async () => {
    let turn: 'refuse' | 'take' = 'refuse';
    const { client, sent } = fakeClient({
      [WATCH]: () => watchRow(),
      [APPROVE]: () => {
        if (turn === 'refuse') throw refused(409, 'the watch changed since you read it');
        return watchRow({ approval: 'approved' });
      },
    });
    const Card = loopsAskRenderer(client);
    let done = 0;
    const card: RequestCard = {
      key: 'A5',
      ask: 'A5',
      anywhere: true,
      pending: true,
      raisedAt: '2026-12-23T18:00:00.000Z',
      title: 'Approve a watch: The oak stands',
      render: ({ onDone }) => (
        <Card value={{ raiseKey: watchAskKey('F12', DIGEST), subject: 'The oak stands', onAnswered: onDone }} />
      ),
    };
    // Unseen: the way to it and the answer that allows nothing.
    expect(await unseenFoot(card)).toEqual({ look: true, atOnce: ['Not needed'], other: [] });
    const clock = installManualClock();
    const unsee = allInSight();
    try {
      const answered = () => {
        done += 1;
      };
      mounted = await mount(<RequestBody card={card} onDone={answered} onRefresh={() => undefined} surface="chat" />);
      await flush();
      const root = mounted.container;
      expect([root.querySelector('h3'), root.querySelector('.kt-panel')]).toEqual([null, null]);
      const approve = async () => {
        // It comes once the whole was in sight, and then it stands for a second.
        for (let part = 0; part < 3; part += 1) await interact(() => clock.advance(1_000));
        await press(root, '[data-ask-approve]');
      };
      await approve();
      expect(root.querySelector('[data-refused]')?.textContent).toContain('the watch changed since you read it');
      expect(done).toBe(0);
      turn = 'take';
      await approve();
      expect([sent(APPROVE).length, done]).toEqual([2, 1]);
    } finally {
      unsee();
      clock.restore();
    }
  });

  test('at the foot of an item a watch that changed after its end was seen can not be approved; the question about the new one is seen anew', async () => {
    let now = watchRow();
    const { client, sent } = fakeClient({ [WATCH]: () => now });
    const Card = loopsAskRenderer(client);
    const cardOf = (ask: string, digest: string): RequestCard => ({
      key: ask,
      ask,
      anywhere: true,
      pending: true,
      raisedAt: '2026-12-23T18:00:00.000Z',
      title: 'Approve a watch: The oak stands',
      render: () => <Card value={{ raiseKey: watchAskKey('F12', digest), subject: 'The oak stands' }} />,
    });
    /** The item: the card in its text, the answers at its foot. */
    const Item = ({ card }: { readonly card: RequestCard }) => {
      const [foot, setFoot] = useState<HTMLElement | null>(null);
      return (
        <>
          <RequestBody
            buttonsAt={foot}
            card={card}
            key={card.key}
            onDone={() => undefined}
            onRefresh={() => undefined}
            surface="item"
          />
          <footer ref={setFoot} />
        </>
      );
    };
    const Real = globalThis.IntersectionObserver;
    const watched = new Set<(seen: readonly object[]) => void>();
    let isInSight = true;
    const tell = (hear: (seen: readonly object[]) => void): void =>
      hear([
        {
          isIntersecting: isInSight,
          intersectionRatio: isInSight ? 1 : 0,
          intersectionRect: { height: isInSight ? 1 : 0 },
          rootBounds: { height: 800 },
        },
      ]);
    globalThis.IntersectionObserver = class {
      constructor(private readonly hear: (seen: readonly object[]) => void) {}
      observe(): void {
        watched.add(this.hear);
        queueMicrotask(() => tell(this.hear));
      }
      disconnect(): void {
        watched.delete(this.hear);
      }
    } as unknown as typeof IntersectionObserver;
    const clock = installManualClock();
    try {
      mounted = await mount(<Item card={cardOf('A5', DIGEST)} />);
      const root = mounted.container;
      const wait = async (ms: number) => {
        await flush();
        await interact(() => clock.advance(ms));
        await flush();
      };
      const atFoot = () => [...root.querySelectorAll('footer button')].map(each => each.textContent);
      await wait(1_000);
      await wait(1_000);
      expect(atFoot()).toEqual(['Approve', 'Not needed']);
      // Another, long command takes its place, and its end lies below the screen.
      now = watchRow({ digest: OTHER_DIGEST }, './burn-oak.sh');
      await wait(10_000);
      const show = root.querySelector<HTMLElement>('[data-show-new]');
      isInSight = false;
      if (show !== null) {
        await wait(1_000);
        await press(root, '[data-show-new]');
      }
      await interact(() => [...watched].forEach(tell));
      await wait(1_000);
      expect(atFoot()).toEqual([]);
      expect(root.querySelector('button')).toBeNull();
      expect(root.querySelector('[data-watch-target]')?.textContent).toBe('./check-oak.sh --quiet');
      expect(root.querySelector('[data-changed-now]')?.textContent).toContain('you are asked again');
      // The new one comes as a question of its own: nothing of what was seen before counts for it.
      await mounted.render(<Item card={cardOf('A6', OTHER_DIGEST)} />);
      await wait(1_000);
      await wait(1_000);
      expect(root.querySelector('[data-watch-target]')?.textContent).toBe('./burn-oak.sh');
      expect(atFoot()).toEqual(['See the request', 'Not needed']);
      expect(sent(APPROVE)).toEqual([]);
    } finally {
      clock.restore();
      globalThis.IntersectionObserver = Real;
    }
  });

  test('Not needed names the start that was shown: after a refusal the new one is not sent', async () => {
    const { client, sent } = fakeClient({
      [WATCH]: (_init, n) => watchRow(n === 1 ? {} : { digest: OTHER_DIGEST }),
      [STOP]: () => {
        throw refused(409, 'the watch changed since you read it');
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-reject]');
    expect(root.querySelector('[data-refused]')?.textContent).toContain('the watch changed since you read it');
    expect(sent(STOP).map(call => call.init?.body)).toEqual([{ digest: DIGEST }]);
    expect(sent(WATCH).length).toBe(2);
    expect(root.querySelector('[data-show-new]')).not.toBeNull();
    expect(root.querySelector('[data-ask-reject]')).toBeNull();
  });

  test('a folder that cannot be read is said so, with no Approve and a reason, and Not needed stays', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({ folder: undefined }) });
    const root = await draw(client);
    const text = root.textContent ?? '';
    expect(text).toContain('Not readable: the lead’s folder cannot be read now');
    expect(text).not.toContain('own folder');
    expect(root.querySelector('[data-ask-approve]')).toBeNull();
    expect(root.querySelector('[data-no-approve]')?.textContent).toContain('no Approve here');
    expect(root.querySelector('[data-ask-reject]')).not.toBeNull();
  });

  test('an approved watch whose folder cannot be read says nothing runs, never "running", with no Approve and Not needed kept', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({ approval: 'approved', folder: undefined }) });
    const root = await draw(client);
    const text = root.textContent ?? '';
    expect(text).toContain('Approved, but the folder cannot be read now: nothing runs until it can.');
    expect(text).not.toMatch(/running/iu);
    expect(root.querySelector('[data-ask-approve]')).toBeNull();
    expect(root.querySelector('[data-ask-reject]')).not.toBeNull();
  });

  test('a watch already approved, stopped or ended shows that state and no buttons', async () => {
    for (const [extra, settled] of [
      [{ approval: 'approved' }, 'approved'],
      [{ state: 'stopped' }, 'stopped'],
      [{ state: 'ended' }, 'ended'],
    ] as const) {
      const { client } = fakeClient({ [WATCH]: () => watchRow(extra) });
      const root = await draw(client);
      expect(root.querySelector(`[data-settled="${settled}"]`)).not.toBeNull();
      expect(root.querySelector('button')).toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('a read that fails says so and shows the commands to type, never an empty card', async () => {
    const { client } = fakeClient({
      [WATCH]: () => {
        throw refused(500, 'the daemon is busy');
      },
    });
    const root = await draw(client);
    const card = root.querySelector('[data-watch-state="unreadable"]');
    expect(card?.textContent).toContain('could not be read');
    expect(card?.textContent).toContain('the daemon is busy');
    expect(card?.textContent).toContain('fy watch show F12');
    expect(card?.textContent).toContain('fy watch show F12');
    expect(card?.textContent).toContain('fy watch approve F12 --digest <digest>');
    expect(card?.textContent).toContain('fy watch stop F12');
    expect(root.querySelector('button')).toBeNull();
  });
});
