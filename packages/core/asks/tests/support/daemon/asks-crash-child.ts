/**
 * A process that works through a long list of acts on a real `asks.sqlite` and reports each one it finished on stdout, so
 * the parent can SIGKILL it mid-list. Usage: `asks-crash-child <home> <scenario> <count> [log-dir]`.
 *
 *   raise   raises asks 1..count (request id r<i>, raise key k<i>)
 *   answer  answers asks A1..A<count> as the owner (request id a<i>); `apply` appends the answer id to <log-dir>/applied.log
 *   close   closes asks A1..A<count> as the owner (request id c<i>)
 *   tell    tells ferrets (send id s<i>)
 *   drain   drains the outbox; the delivery appends each send id to <log-dir>/sent.log
 *   deliver one ferret's ask, raised, answered by the owner, delivered, killing ITSELF (SIGKILL) at the named point <kill-at>:
 *             after-ask     the ask is written, nothing answered yet
 *             after-outbox  the answer, its act and its outbox row are committed, nothing delivered
 *             in-delivery   the outbox row is claimed (lease held) and the send is under way, before it reached the ferret
 *             after-send    the ferret has the text; the effect is not yet completed
 *         Usage: `asks-crash-child <home> deliver 1 <log-dir> <kill-at>`; the delivery appends each send id to <log-dir>/sent.log
 */
import { appendFileSync } from 'node:fs';
import type { AskRef } from '../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../daemon/lib/drainer.ts';
import { asksRig } from './asks-db-rig.ts';

const [home, scenario, countText, logDir, killAt] = process.argv.slice(2);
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
} else if (scenario === 'deliver') {
  const die = (point: string): void => {
    if (point === killAt) process.kill(process.pid, 'SIGKILL');
  };
  const own = service.view('s1');
  const ref = await own.raise(
    { kind: 'yesno', title: 'Ask', why: 'why', raisedBy: 'agent', from: 's1' },
    { requestId: 'r1' },
  );
  die('after-ask');
  await owner.answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
  die('after-outbox');
  const real = rig.store();
  const guarded = Object.create(real) as typeof real;
  Object.defineProperty(guarded, 'db', {
    value: {
      claim: (n: number, leaseMs: number) => real.db.claim(n, leaseMs),
      release: (id: string, attempts: number, at: number) => real.db.release(id, attempts, at),
      complete: (id: string, attempts: number) => {
        die('after-send');
        return real.db.complete(id, attempts);
      },
    },
  });
  await new OutboxDrainer({
    store: guarded,
    nowMs: () => Date.now(),
    warn: () => undefined,
    delivery: () => ({
      send: async (_ferret, _text, sendId) => {
        die('in-delivery');
        appendFileSync(`${logDir}/sent.log`, `${sendId}\n`);
      },
    }),
  }).drain();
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
