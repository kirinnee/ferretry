import { afterEach, describe, expect, it } from 'bun:test';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { InputAskRefSchema } from '@ferretry/core-vault/contract';
import {
  type AskDraft,
  type AskId,
  type AskSourceSpec,
  type EntryId,
  type SourceKey,
} from '../../../contract/index.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

const BOARD = 'POST /v1/ferrets/:ferretId/agenda';
const REQUEST = '0123456789abcdef0123456789abcdef';
const SECRET = 'hunter2-the-owners-password';
/** The `ask.sources:input` taker Vault registers (`vault/daemon/inputs.ts`), from Vault's own ref schema. */
const INPUT_SOURCE: AskSourceSpec = { schema: InputAskRefSchema, title: 'Input request {request}', form: false };

const halves: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(halves.splice(0).map(async half => await half.close()));
});
const world = async () => {
  const half = await asksHalf({ 'ask.sources:input': INPUT_SOURCE });
  halves.push(half);
  return half;
};
/** The draft Vault's `InputAsksAdapter.raise` hands Asks for a request: source `input`, entry = the request id. */
const inputCard = (requestId: string): AskDraft => ({
  source: 'input' as SourceKey,
  ref: { request: requestId },
  entry: requestId as EntryId,
  kind: 'input',
  subject: 'Type the value',
  why: 'Type the value',
  context: 'The agent says: Value:',
  howToResolve: 'Open the input and type the value in its form. Nothing is sent until you press Send.',
  raisedBy: { kind: 'daemon' },
  ferret: 'f1',
  blocking: true,
});

describe('a Vault input card through the real Asks port', () => {
  it('should raise the card, list it with its request id, and hold no secret value anywhere', async () => {
    // Arrange
    const half = await world();

    // Act
    const ref = await half.asks.raise(inputCard(REQUEST));
    const [snapshot] = await half.asks.snapshots({ ferret: 'f1' });

    // Assert
    expect(snapshot?.items).toHaveLength(1);
    expect(snapshot?.items[0]).toMatchObject({
      id: ref.id,
      kind: 'input',
      input: { requestId: REQUEST },
      blockingNow: true,
    });
    expect(JSON.stringify(snapshot)).not.toContain(SECRET);
    // The same request raised again is the same card: a restart finds it, it never doubles.
    expect(await half.asks.raise(inputCard(REQUEST))).toEqual(ref);
  });

  it('should end the request when the owner dismisses its card, and read the ask back as closed', async () => {
    // Arrange
    const half = await world();
    const ref = await half.asks.raise(inputCard(REQUEST));

    // Act: the owner dismisses it from the agenda, as the app's Dismiss does.
    const answered = await half.call(BOARD, { ferretId: 'f1' }, { action: 'dismiss', id: ref.id }, ownerStanding('ui'));

    // Assert: what Vault's `asks.changed` handler reads before it ends the request.
    expect(answered.status).toBe(200);
    expect(await half.asks.get({ ferret: 'f1', id: ref.id as AskId })).toMatchObject({
      source: 'input',
      state: 'closed',
      entry: REQUEST,
    });
    const [after] = await half.asks.snapshots({ ferret: 'f1' });
    expect(JSON.stringify(after)).not.toContain(SECRET);
  });

  it('should refuse an input card whose request id is not the 128-bit hex Vault mints', async () => {
    // Arrange
    const half = await world();

    // Act
    const raised = half.asks.raise(inputCard('request1'));

    // Assert
    await expect(raised).rejects.toThrow(/128-bit hex id/u);
  });
});
