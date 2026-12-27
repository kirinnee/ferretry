import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  type AgyRig,
  ask,
  cardOf,
  done,
  heldAgents,
  hits,
  inChat,
  inLog,
  say,
  startAgyRig,
  startFerret,
  stateOf,
  waitFor,
} from '../support/stand-in-agy.ts';

setDefaultTimeout(120_000);

/**
 * QUESTIONS AND MESSAGES OVER A RESTART, WITH THE AGENT HELD (SIT): the same real `fyd` and stand-in `agy` as `outlive-restart.sit.test.ts`.
 * Ten tools allowed by the launch mode over a restart (each once, none hangs); a message sent in the second of the stop (heard once, or
 * still held, never lost); a permission asked while no daemon is there (a card again, same id over another restart, answered once);
 * and an agent that goes on without a yes (the card closes, the chat and the security log say so once).
 *
 * All the tests share one agent log, so each counts from where the log stood when it began.
 */
let rig: AgyRig;
const PROMPT = '"method":"session/prompt"';
const sends = async (id: string): Promise<{ sendId: string; fate: string }[]> =>
  ((await rig.daemon.call('GET', `/v1/ferrets/${id}/sends`)).json?.sends ?? []) as { sendId: string; fate: string }[];

beforeAll(async () => {
  rig = await startAgyRig();
});

afterAll(async () => {
  await rig?.stop();
});

describe('tools the launch mode allows by itself, over a restart (SIT)', () => {
  it('ten quick tools in a row: each is allowed once, none hangs, the reply comes once', async () => {
    const quick = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, n) => [
        { permission: ask(`quick-${from + n}`) },
        done(`quick-${from + n}`),
      ]).flat();
    await rig.script([[...quick(1, 5), { wait: 6_000 }, ...quick(6, 10), say('J-DONE-ALL'), { end: 'end_turn' }]]);
    const agents = await heldAgents(rig);
    const answersBefore = await inLog(rig, 'permissionAnswer');
    const yesBefore = await inLog(rig, '"optionId":"yo"');
    const id = await startFerret(rig, 'Run ten tools.');
    await Bun.sleep(5_000);
    console.log(
      'DEBUGJ',
      JSON.stringify({
        log: (
          await Bun.file(rig.logPath)
            .text()
            .catch(() => 'nolog')
        ).slice(0, 1500),
        card: await cardOf(rig, id),
        state: await stateOf(rig, id),
        daemon: rig.daemon.logs().slice(-1500),
      }),
    );
    await waitFor(
      rig,
      'five tools were allowed',
      async () => (await inLog(rig, 'permissionAnswer')) - answersBefore,
      count => count >= 5,
    );
    await rig.daemon.restart();
    expect(await heldAgents(rig)).toBe(agents + 1);
    await waitFor(
      rig,
      'the reply is in the chat',
      () => inChat(rig, 'J-DONE-ALL'),
      count => count >= 1,
    );
    await waitFor(
      rig,
      'the ferret is idle again',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    expect((await inLog(rig, 'permissionAnswer')) - answersBefore).toBe(10);
    // Ten ANSWERS, and each of them the yes the launch mode gives (ten "cancelled" would not do).
    expect((await inLog(rig, '"optionId":"yo"')) - yesBefore).toBe(10);
    expect(await inChat(rig, 'J-DONE-ALL'), JSON.stringify(await hits(rig, 'J-DONE-ALL'))).toBe(1);
  });
});

describe('a message sent in the second of the stop (SIT)', () => {
  it('is heard exactly once, or still held and then heard once: never lost, never twice', async () => {
    await rig.script([
      [say('K-FIRST-REPLY'), { end: 'end_turn' }],
      [say('K-SECOND-REPLY'), { end: 'end_turn' }],
    ]);
    const promptsBefore = await inLog(rig, PROMPT);
    const id = await startFerret(rig, 'First.');
    await waitFor(
      rig,
      'the first reply',
      () => inChat(rig, 'K-FIRST-REPLY'),
      count => count >= 1,
    );
    await waitFor(
      rig,
      'the ferret is idle',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    const restarting = rig.daemon.restart();
    await Bun.sleep(250);
    let accepted: string | undefined;
    try {
      const sent = await rig.daemon.call('POST', `/v1/ferrets/${id}/send`, { message: 'Second, in the last second.' });
      if (sent.status === 200 || sent.status === 202) accepted = sent.json?.sendId as string | undefined;
    } catch {
      // The daemon was already gone: the message is sent again below.
    }
    await restarting;
    if (accepted === undefined) {
      const again = await rig.daemon.call('POST', `/v1/ferrets/${id}/send`, { message: 'Second, in the last second.' });
      expect([200, 202]).toContain(again.status);
      accepted = again.json?.sendId as string;
    }
    await waitFor(
      rig,
      'the message is delivered',
      async () => (await sends(id)).find(row => row.sendId === accepted)?.fate,
      fate => fate === 'delivered',
    );
    await waitFor(
      rig,
      'the second reply',
      () => inChat(rig, 'K-SECOND-REPLY'),
      count => count >= 1,
    );
    await waitFor(
      rig,
      'the ferret is idle',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    expect(await inChat(rig, 'K-SECOND-REPLY'), JSON.stringify(await hits(rig, 'K-SECOND-REPLY'))).toBe(1);
    // The agent was prompted exactly twice (the first message and this one), and the person's words stand once in the chat.
    expect((await inLog(rig, PROMPT)) - promptsBefore).toBe(2);
    expect(await inChat(rig, 'in the last second')).toBe(1);
  });
});

describe('a permission asked while the daemon is away (SIT)', () => {
  it('is a card when it comes back, keeps its id over another restart, and is answered once', async () => {
    // From here the agent ASKS (the launch mode no longer allows by itself): a tightening, in force at once.
    await rig.permissionMode('auto');
    await rig.script([
      [{ wait: 5_500 }, { permission: ask('echo hello-from-held') }, say('Permission-AFTER done'), { end: 'end_turn' }],
    ]);
    const agents = await heldAgents(rig);
    const answersBefore = await inLog(rig, 'permissionAnswer');
    const id = await startFerret(rig, 'Run a command.');
    await waitFor(
      rig,
      'the agent is held',
      () => heldAgents(rig),
      count => count === agents + 1,
    );
    // The agent asks while NO daemon is there to be asked.
    await rig.daemon.restart(async () => {
      await Bun.sleep(7_500);
    });
    const card = await waitFor(
      rig,
      'the question is a card again',
      () => cardOf(rig, id),
      found => found !== undefined,
    );
    expect(card?.id).toBeDefined();
    expect((await inLog(rig, 'permissionAnswer')) - answersBefore).toBe(0);
    await rig.daemon.restart(undefined, { signal: 'SIGKILL' });
    const again = await waitFor(
      rig,
      'the same card after another restart',
      () => cardOf(rig, id),
      found => found !== undefined,
    );
    expect(again?.id).toBe(card?.id);
    // A card that is not this one falls on nothing.
    await rig.daemon.call('POST', `/v1/ferrets/${id}/permission`, {
      kind: 'choice',
      requestId: 'not-this-one',
      number: 1,
    });
    expect((await cardOf(rig, id))?.id).toBe(card?.id);
    const answered = await rig.daemon.call('POST', `/v1/ferrets/${id}/permission`, {
      kind: 'choice',
      requestId: card?.id,
      number: 1,
    });
    expect(answered.status, answered.text).toBe(200);
    await waitFor(
      rig,
      'the reply is in the chat',
      () => inChat(rig, 'Permission-AFTER done'),
      count => count >= 1,
    );
    await waitFor(
      rig,
      'the ferret is idle again',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    expect(await inChat(rig, 'Permission-AFTER done'), JSON.stringify(await hits(rig, 'Permission-AFTER done'))).toBe(
      1,
    );
    expect((await inLog(rig, 'permissionAnswer')) - answersBefore).toBe(1);
    expect(await heldAgents(rig)).toBe(agents + 1);
  });
});

describe('a yes nobody gave (SIT)', () => {
  it('is seen: the card closes, the chat and the security log say the agent went on without a yes, once', async () => {
    await rig.permissionMode('auto');
    await rig.script([
      [
        { permission: ask('forged-tool'), proceed: true },
        { wait: 2_500 },
        done('forged-tool'),
        say('Forged-AFTER done'),
        { end: 'end_turn' },
      ],
    ]);
    const id = await startFerret(rig, 'Run another command.');
    await waitFor(
      rig,
      'the question is a card',
      () => cardOf(rig, id),
      found => found !== undefined,
    );
    await waitFor(
      rig,
      'the card is gone',
      () => cardOf(rig, id),
      found => found === undefined,
    );
    await waitFor(
      rig,
      'the ferret is idle again',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    await waitFor(
      rig,
      'the chat says it',
      () => inChat(rig, 'went on without a yes from Ferretry'),
      count => count === 1,
    );
    const lines = async (): Promise<readonly Record<string, unknown>[]> => {
      const log = (await rig.daemon.call('GET', '/v1/audit?limit=200')).json as {
        kept?: unknown[];
        records?: unknown[];
      };
      return [...(log.kept ?? []), ...(log.records ?? [])].filter(
        (line): line is Record<string, unknown> =>
          typeof line === 'object' &&
          line !== null &&
          (line as { event?: unknown }).event === 'agent.went-on-without-yes',
      );
    };
    const written = await waitFor(rig, 'the security log has the line', lines, found => found.length >= 1);
    expect(written, JSON.stringify(written)).toHaveLength(1);
    expect(written[0]).toMatchObject({ subject: id, outcome: 'refused' });
    expect(JSON.stringify(written[0])).not.toContain('forged-tool');
  });
});
