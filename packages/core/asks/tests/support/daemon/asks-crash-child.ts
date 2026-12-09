/**
 * A process that works through a long list of acts on a real `asks.sqlite` and reports each one it finished on stdout, so
 * the parent can SIGKILL it mid-list. Usage: `asks-crash-child <home> <scenario> <count> [log-dir]`.
 *
 *   raise   raises asks 1..count (request id r<i>, raise key k<i>)
 *   answer  answers asks A1..A<count> as the owner (request id a<i>); `apply` appends the answer id to <log-dir>/applied.log
 *   close   closes asks A1..A<count> as the owner (request id c<i>)
 *   tell    tells ferrets (send id s<i>)
 *   drain   drains the outbox; the delivery appends each send id to <log-dir>/sent.log
 */
import { appendFileSync } from 'node:fs';
import type { AskRef } from '../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../daemon/lib/drainer.ts';
import { asksRig } from './asks-db-rig.ts';

const [home, scenario, countText, logDir] = process.argv.slice(2);
if (home === undefined || scenario === undefined || countText === undefined)
  throw new Error('usage: <home> <scenario> <count>');
const count = Number(countText);
const rig = await asksRig({ home });
const service = rig.service();
const plugin = service.view('plugin-a');
const owner = service.view('agenda');
const ask = (n: number) => `A${n}` as AskRef;

if (scenario === 'raise')
  for (let n = 1; n <= count; n += 1) {
    await plugin.raise(
      { kind: 'yesno', title: `Ask ${n}`, why: 'why', raisedBy: 'daemon' },
      { requestId: `r${n}`, raiseKey: `k${n}` },
    );
    console.log(`done ${n}`);
    await Bun.sleep(3);
  }
else if (scenario === 'answer') {
  plugin.registerSource({
    apply: async answer => {
      appendFileSync(`${logDir}/applied.log`, `${answer.answerId}\n`);
      return 'applied';
    },
  });
  for (let n = 1; n <= count; n += 1) {
    await owner.answer(ask(n), { effect: 'approve' }, { requestId: `a${n}`, by: 'host' });
    console.log(`done ${n}`);
    await Bun.sleep(3);
  }
} else if (scenario === 'close')
  for (let n = 1; n <= count; n += 1) {
    await owner.close(ask(n), { reason: 'dismissed' }, { requestId: `c${n}`, by: 'host' });
    console.log(`done ${n}`);
    await Bun.sleep(3);
  }
else if (scenario === 'tell') {
  const vault = service.view('vault');
  for (let n = 1; n <= count; n += 1) {
    await vault.tell?.(`f${n}`, `hello ${n}`, `s${n}`);
    console.log(`done ${n}`);
    await Bun.sleep(3);
  }
} else if (scenario === 'drain') {
  const drainer = new OutboxDrainer({
    store: rig.store(),
    nowMs: () => Date.now(),
    warn: () => undefined,
    delivery: () => ({
      send: async (_ferret, _text, sendId) => {
        appendFileSync(`${logDir}/sent.log`, `${sendId}\n`);
        console.log(`sent ${sendId}`);
        // Slow enough for the parent to kill this process between a send and its `complete`.
        await Bun.sleep(5);
      },
    }),
  });
  await drainer.drain();
}
console.log('finished');
// Wait to be killed (a finished child still holds the file open, as a daemon would).
await Bun.sleep(60_000);
