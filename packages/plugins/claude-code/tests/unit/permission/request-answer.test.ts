import { describe, expect, test } from 'bun:test';
import type { RunnerRequestOutcome } from '@ferretry/core-ferrets/contract';
import type { PermissionAnswerRequest } from '../../../contract/index.ts';
import {
  type FerretPane,
  PermissionAnswerError,
  PermissionAnswerService,
} from '../../../daemon/lib/permission/service.ts';

/**
 * A request the ferret's RUNNER holds (an ACP agent's permission, no pane): the route's one service hands it to the runner and
 * answers from what the runner says. A ferret whose prompts are pane prompts is `unsupported` and goes the key-pressing way.
 */
const ID = '0123456789abcdef';

class Pane implements FerretPane {
  captures = 0;
  readonly keys: string[] = [];
  readonly asked: PermissionAnswerRequest[] = [];
  readonly fromDevice: (boolean | undefined)[] = [];
  constructor(private readonly outcome: RunnerRequestOutcome | 'unsupported') {}
  async capture(): Promise<string> {
    this.captures += 1;
    return '❯ \n  ? for shortcuts';
  }
  async key(_ferret: string, key: string): Promise<void> {
    this.keys.push(key);
  }
  async answerRequest(_ferret: string, answer: PermissionAnswerRequest, fromDevice?: boolean) {
    this.asked.push(answer);
    this.fromDevice.push(fromDevice);
    return this.outcome;
  }
}

const service = (pane: Pane) => new PermissionAnswerService(pane, async () => undefined);
const choice: PermissionAnswerRequest = { kind: 'choice', requestId: ID, number: 1 };

describe('answering a request the runner holds', () => {
  test('an answered request is cleared, and no pane is read and no key is pressed', async () => {
    const pane = new Pane('answered');
    expect(await service(pane).answer('f-1', choice)).toEqual({ requestId: ID, cleared: true });
    expect(pane.asked).toEqual([choice]);
    expect(pane.captures).toBe(0);
    expect(pane.keys).toEqual([]);
  });

  test('the runner is told whether a paired device pressed it, and no by default', async () => {
    const pane = new Pane('answered');
    await service(pane).answer('f-1', choice, true);
    await service(pane).answer('f-1', choice);
    expect(pane.fromDevice).toEqual([true, false]);
  });

  test('a deny reaches the runner as a deny', async () => {
    const pane = new Pane('answered');
    await service(pane).answer('f-1', { kind: 'deny', requestId: ID });
    expect(pane.asked).toEqual([{ kind: 'deny', requestId: ID }]);
  });

  test("a request that is gone is the route's gone refusal, with nothing sent", async () => {
    const pane = new Pane('gone');
    const refused = await service(pane)
      .answer('f-1', choice)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PermissionAnswerError);
    expect((refused as PermissionAnswerError).refusal).toBe('gone');
    expect(pane.keys).toEqual([]);
  });

  test('a row the card never showed is an invalid choice', async () => {
    const pane = new Pane('invalid_choice');
    const refused = await service(pane)
      .answer('f-1', choice)
      .catch((error: unknown) => error);
    expect((refused as PermissionAnswerError).refusal).toBe('invalid_choice');
  });

  test("a ferret whose prompts are pane prompts is answered the pane's way: the pane is read", async () => {
    const pane = new Pane('unsupported');
    const refused = await service(pane)
      .answer('f-1', choice)
      .catch((error: unknown) => error);
    // The pane shows no prompt, so the request is gone — and it was the PANE that said so.
    expect((refused as PermissionAnswerError).refusal).toBe('gone');
    expect(pane.captures).toBe(1);
  });
});
