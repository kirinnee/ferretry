import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { watchAskKey } from '../../../contract/ask-keys.ts';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { DIGEST, fakeClient, flush, OTHER_DIGEST, press, refused, typeIntoInput, watchRow } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const WATCH = 'GET /v1/watches/:task';
const APPROVE = 'POST /v1/watches/:task/approve';
const STOP = 'POST /v1/watches/:task/stop';

const draw = async (client: ReturnType<typeof fakeClient>['client'], digest = DIGEST, on = true) => {
  const Card = loopsAskRenderer(client, { watchApprovalOn: on });
  mounted = await mount(<Card value={{ raiseKey: watchAskKey('F12', digest), subject: 'A watch waits', ask: 'A5' }} />);
  await flush();
  return mounted.container;
};

describe('the watch card of ask:loops', () => {
  test('draws the live watch whole: command, folder, how often, limit, end in Pacific, what wakes, who is woken', async () => {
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
      'Dec 24, 10:00 AM Pacific',
      'Dec 23, 10:00 AM Pacific',
      'Started',
      'written by the ferret',
      'the command exits with an error',
      ':maple',
      'mvudnuly-ec442385',
    ])
      expect(text).toContain(part);
    expect(root.querySelector('[data-ask-approve]')).not.toBeNull();
    expect(root.querySelector('[data-ask-reject]')).not.toBeNull();
  });

  test('with the agenda approval switched OFF (the default) the card shows what runs and the command, and offers no Approve and no Reject', async () => {
    const { client, sent } = fakeClient({ [WATCH]: () => watchRow() });
    const root = await draw(client, DIGEST, false);
    expect(root.querySelector('[data-ask-approve]')).toBeNull();
    expect(root.querySelector('[data-ask-reject]')).toBeNull();
    const off = root.querySelector('[data-approval-off]')?.textContent ?? '';
    expect(off).toContain('switched off for now');
    expect(off).toContain(`fy watch approve F12 --digest ${DIGEST}`);
    expect(sent(APPROVE).length + sent(STOP).length).toBe(0);
    expect(root.querySelector('[data-watch-target]')?.textContent).toBe('./check-oak.sh --quiet');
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
    expect(sent(APPROVE).map(call => call.init)).toEqual([
      { params: { task: 'F12' }, body: { digest: DIGEST, maxWakesPerDay: 24 } },
    ]);
    expect(sent(WATCH).length).toBe(2);
    expect(root.querySelector('[data-settled="approved"]')).not.toBeNull();
    expect(root.querySelector('[data-ask-approve]')).toBeNull();
  });

  test('a row with another digest than the item names is shown as it is now, and its digest is the one sent', async () => {
    const { client, sent } = fakeClient({ [WATCH]: () => watchRow({ digest: OTHER_DIGEST }), [APPROVE]: () => ({}) });
    const root = await draw(client, DIGEST);
    expect(root.querySelector('[data-changed]')).not.toBeNull();
    await press(root, '[data-ask-approve]');
    expect(sent(APPROVE)[0]?.init?.body).toEqual({ digest: OTHER_DIGEST, maxWakesPerDay: 24 });
  });

  test('the cost line follows the number in the field, and Approve sends exactly that number', async () => {
    const { client, sent } = fakeClient({ [WATCH]: () => watchRow({}), [APPROVE]: () => ({}) });
    const root = await draw(client);
    await typeIntoInput(root, '[data-watch-limit] input', '50');
    expect(root.querySelector('[data-watch-cost]')?.textContent).toContain('at most 50 times a day');
    await press(root, '[data-ask-approve]');
    expect(sent(APPROVE)[0]?.init?.body).toEqual({ digest: DIGEST, maxWakesPerDay: 50 });
  });

  test('a number that is not one ("abc") shows one line why, no cost line, and Approve is off: there is no silent fallback', async () => {
    const { client, sent } = fakeClient({ [WATCH]: () => watchRow({}), [APPROVE]: () => ({}) });
    const root = await draw(client);
    await typeIntoInput(root, '[data-watch-limit] input', 'abc');
    expect(root.querySelector('[data-watch-limit-invalid]')).not.toBeNull();
    expect(root.querySelector('[data-watch-cost]')).toBeNull();
    expect((root.querySelector('[data-ask-approve]') as HTMLButtonElement | null)?.disabled).toBe(true);
    expect(sent(APPROVE)).toHaveLength(0);
  });

  test('a refusal is said in words, the row is read again, and the new digest is shown, not sent', async () => {
    const { client, sent } = fakeClient({
      [WATCH]: (_init, n) => watchRow(n === 1 ? {} : { digest: OTHER_DIGEST }),
      [APPROVE]: () => {
        throw refused(409, 'the watch changed after you read it');
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-approve]');
    expect(root.querySelector('[data-refused]')?.textContent).toContain('the watch changed after you read it');
    expect(sent(WATCH).length).toBe(2);
    expect(root.querySelector('[data-ask-card="watch"]')?.getAttribute('data-digest')).toBe(OTHER_DIGEST);
    // The old digest went once; the new one is only shown until the owner presses again.
    expect(sent(APPROVE).length).toBe(1);
    expect(root.querySelector('[data-ask-approve]')).not.toBeNull();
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

  test('Reject calls the stop route', async () => {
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

  test('Reject names the instance shown: after a refusal the new digest is shown and not sent', async () => {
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
    expect(root.querySelector('[data-ask-card="watch"]')?.getAttribute('data-digest')).toBe(OTHER_DIGEST);
  });

  test('a folder that cannot be read is said so, with no Approve and a reason, and Reject stays', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({ folder: undefined }) });
    const root = await draw(client);
    const text = root.textContent ?? '';
    expect(text).toContain('Not readable: the lead’s folder cannot be read now');
    expect(text).not.toContain('own folder');
    expect(root.querySelector('[data-ask-approve]')).toBeNull();
    expect(root.querySelector('[data-no-approve]')?.textContent).toContain('no Approve here');
    expect(root.querySelector('[data-ask-reject]')).not.toBeNull();
  });

  test('an approved watch whose folder cannot be read says nothing runs, never "running", with no Approve and Reject kept', async () => {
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
