import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { enrolment, PRELOAD, pushes } from './support/one-phone.ts';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * WHO BUZZES THE PHONE FOR AN ASK, end to end and offline (O8-14 P1): the real `fy` process, a real `fyd` (every real
 * plugin, the real Asks engine and Access) on a temp FY_HOME, ONE test enrolment (a paired device with one push
 * subscription, planted as state), and the push captured at the process boundary (`push-capture-preload.ts`: a request to a
 * push service host is answered and counted, nothing leaves the machine).
 *
 * The same journeys run with Agenda OFF (`work` absent, the default) and ON (`work: on`), and must buzz the same: a `--buzz` notice exactly
 * once, a quiet notice and an ordinary `fy agenda add` not at all (while the Agenda is off that verb only says so). A card's own ask buzzes through the same subscriber (the
 * host-level `ask-buzz.test.ts` in Access); a card's ask cannot be raised by a verb, so it is not repeated here.
 */

setDefaultTimeout(180_000);

const disposers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const dispose of disposers) await dispose();
});

describe.each([
  ['Agenda OFF (the default: work is off)', false],
  ['Agenda ON (work: on)', true],
] as const)('the phone buzz with %s', (_name, workOn) => {
  const booted = (async () => {
    const daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], await enrolment(), { preload: PRELOAD, workOn });
    disposers.push(daemon.dispose);
    return daemon;
  })();

  it('buzzes exactly once for `fy notify --buzz`, however often it is read', async () => {
    const daemon = await booted;
    const before = await pushes(daemon);
    const ran = await daemon.fy('f1', ['notify', 'Relay is down', '--buzz', '--ferret', 'f1']);
    expect(ran.code).toBe(0);
    // The push is sent after the answer, off the request: waited for (a loaded runner sent it later than a fixed 1.5 s),
    // then a settle, so a second send of the same buzz would show.
    for (let waited = 0; waited < 20_000 && (await pushes(daemon)) < before + 1; waited += 250) await Bun.sleep(250);
    await Bun.sleep(500);
    expect(await pushes(daemon)).toBe(before + 1);
    const again = await daemon.call('GET', '/v1/ferrets/f1/agenda');
    expect(again.status, again.text).toBe(200);
    expect(again.text).toContain('Relay is down');
    await Bun.sleep(500);
    expect(await pushes(daemon)).toBe(before + 1);
    expect(await readFile(join(daemon.home, 'state/access/ask-buzzes.jsonl'), 'utf8')).toContain('"kind":"notice"');
  });

  it('buzzes nothing for a quiet notice, and nothing for an ordinary `fy agenda add`', async () => {
    const daemon = await booted;
    const before = await pushes(daemon);
    expect((await daemon.fy('f1', ['notify', 'FYI only', '--ferret', 'f1'])).code).toBe(0);
    const item = join(daemon.home, 'region.yaml');
    await writeFile(
      item,
      `type: choice
newTopic: Relay
title: Region
overview:
  - {label: You wanted, text: "Region"}
now: |
  The relay carries the calls of the shop. It moves on Friday, and two regions are near the phones that use it.

  Pick a region.
options: [{label: East}, {label: West}]
recommended: East
why: It is nearer.
tabs: not-needed
after: I move it there.
`,
    );
    const added = await daemon.fy('f1', ['agenda', 'add', '--file', item]);
    if (workOn) expect([added.err, added.code]).toEqual(['', 0]);
    else expect([added.err, added.code]).toEqual([expect.stringContaining('Agenda is turned off'), 69]);
    await Bun.sleep(1_500);
    expect(await pushes(daemon)).toBe(before);
  });
});
