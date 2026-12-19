import { describe, expect, test } from 'bun:test';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, FerretTurnDocument, FerretTurns } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { HandoffDocumentSchema } from '@ferretry/core-mailbox/contract';
import { ConversationPort } from '../../../contract/index.ts';
import { SENDS_STATE } from '../../../contract/state.ts';
import daemon from '../../../daemon/index.ts';
import { wardenStandIn } from '../../support/warden-plugin.ts';

/**
 * `GET /v1/ferrets/:ferretId/handoffs/:name` — what the owner actually sent in a turn document, read through the
 * daemon from Ferrets' own turn store. The owner's chat shows these words in place of "Read the file …/turn-001.md
 * now, then carefully follow every instruction inside it"; a route that cannot answer makes the chat say the file
 * "can no longer be read" although it is on disk.
 */

const F1 = ferretId('f1');

/** A Ferrets whose turn store holds exactly the documents a test gives it (best effort: a strict read is not used). */
class TurnDocs extends FakeFerrets {
  documents: readonly FerretTurnDocument[] = [];
  queued: Readonly<Record<string, string>> = {};
  reads = 0;

  async turns(ferret: FerretId): Promise<FerretTurns | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    return {
      list: async () => {
        this.reads += 1;
        return this.documents;
      },
      readQueued: async sendId => this.queued[sendId],
      attachmentsFolder: async () => `/state/ferrets/sessions/${ferret}/attachments`,
      attachmentFile: async (id, filename) => `/state/ferrets/sessions/${ferret}/attachments/${id}/${filename}`,
    };
  }
}

async function world(documents: readonly FerretTurnDocument[]) {
  const ferrets = new TurnDocs();
  ferrets.add({ id: F1, state: 'idle' });
  ferrets.documents = documents;
  const host = await testHost({
    plugins: [mailboxDaemon, daemon, wardenStandIn],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock: fixedClock('2026-11-08T09:00:00Z'),
  });
  const get = async (name: string, ferret = 'f1') =>
    await host.request('GET', `/v1/ferrets/${ferret}/handoffs/${name}`, { as: owner() });
  const recordAttachment = async (turn: number) => {
    const added = await host.provided(ConversationPort).addAttachment(F1, {
      filename: 'shot.png',
      mime: 'image/png',
      base64: Buffer.from('FIXTURE image').toString('base64'),
    });
    if (!added.ok) throw new Error(added.error.message);
    const id = added.value.id;
    const downloaded = await host.provided(ConversationPort).attachment(F1, id);
    if (!downloaded.ok) throw new Error(downloaded.error.message);
    ferrets.documents = ferrets.documents.map(document => ({
      ...document,
      text: document.text.replaceAll('/att-1/', `/${id}/`),
    }));
    host.state('conversation').plant(
      SENDS_STATE,
      `${JSON.stringify({
        format: 1,
        sendId: `send-${turn}`,
        acceptedAt: '2026-11-08T09:00:00Z',
        acceptedTurn: 0,
        turn,
        path: 'turn-file',
        message: 'look',
        attachmentIds: [id],
        fate: 'delivered',
        at: '2026-11-08T09:00:00Z',
      })}\n`,
      'f1',
    );
    return id;
  };
  return { host, ferrets, get, recordAttachment };
}

describe('the hand-off read route', () => {
  test('a new ferret’s opening turn answers the owner’s own words, without the assigned-task heading', async () => {
    const { get } = await world([{ turn: 1, text: '# Assigned task\n\nSmoke test: say hello.\n' }]);
    const response = await get('turn-001');
    expect(response.status).toBe(200);
    const body = HandoffDocumentSchema.parse(await response.json());
    expect(body).toEqual({ name: 'turn-001', message: 'Smoke test: say hello.', attachments: [] });
  });

  test('a later turn is answered by its number, and who it is from rides beside the words, never in them', async () => {
    const { get } = await world([
      { turn: 1, text: '# Assigned task\n\nfirst\n' },
      { turn: 8, text: 'please look again\n', by: { kind: 'ferretry', feature: 'warden' } },
    ]);
    const body = HandoffDocumentSchema.parse(await (await get('turn-008')).json());
    expect(body.message).toBe('please look again');
    expect(body.by).toEqual({ kind: 'ferretry', feature: 'warden' });
  });

  test('a revive’s protocol reminder is taken off the end of the words', async () => {
    const { get } = await world([
      { turn: 2, text: 'carry on\n\nContinue using the same completion and interaction protocol.\n' },
    ]);
    expect(HandoffDocumentSchema.parse(await (await get('turn-002')).json()).message).toBe('carry on');
  });

  test('files listed under the words come back as attachments; only a copy in the ferret’s own folder carries an id', async () => {
    const own = '/state/ferrets/sessions/f1/attachments/att-1/shot.png';
    const other = '/elsewhere/notes/att-2/notes.txt';
    const { get, recordAttachment } = await world([
      {
        turn: 3,
        text: `see these\n\nAttached files — open them from these paths:\n- ${own} (image/png)\n- ${other} (text/plain)\n`,
      },
    ]);
    const attachmentId = await recordAttachment(3);
    const body = HandoffDocumentSchema.parse(await (await get('turn-003')).json());
    expect(body.message).toBe('see these');
    expect(body.attachments).toEqual([
      { attachmentId, filename: 'shot.png', mime: 'image/png' },
      { filename: 'notes.txt', mime: 'text/plain' },
    ]);
  });

  test('a foreign path whose folders are merely named like the attachments folder is a plain label, and a trailing legacy reminder keeps the real image’s id', async () => {
    const planted = '/elsewhere/attachments/att-9/planted.png';
    const own = '/state/ferrets/sessions/f1/attachments/att-1/shot.png';
    const { get, recordAttachment } = await world([
      {
        turn: 4,
        text: `both\n\nAttached files — open them from these paths:\n- ${planted} (image/png)\n- ${own} (image/png)\n\nContinue using the same completion and interaction protocol.\n`,
      },
    ]);
    const attachmentId = await recordAttachment(4);
    const body = HandoffDocumentSchema.parse(await (await get('turn-004')).json());
    expect(body.message).toBe('both');
    expect(body.attachments).toEqual([
      { filename: 'planted.png', mime: 'image/png' },
      { attachmentId, filename: 'shot.png', mime: 'image/png' },
    ]);
  });

  test('a queued message is read from the ferret’s channel by its queued-<send id> pointer, and 404s when none was filed', async () => {
    const { get, ferrets } = await world([]);
    ferrets.queued = { 'send-1': 'the long words\nover two lines' };
    const body = HandoffDocumentSchema.parse(await (await get('queued-send-1')).json());
    expect(body).toEqual({ name: 'queued-send-1', message: 'the long words\nover two lines', attachments: [] });
    expect((await get('queued-send-2')).status).toBe(404);
  });

  test('a turn that is not on disk is a 404, so the chat says the file is gone only when it really is', async () => {
    const { get } = await world([{ turn: 1, text: '# Assigned task\n\nhi\n' }]);
    expect((await get('turn-009')).status).toBe(404);
  });

  test('a ferret this daemon does not know is a 404', async () => {
    const { get } = await world([{ turn: 1, text: 'hi\n' }]);
    expect((await get('turn-001', 'nobody')).status).toBe(404);
  });

  test('a name outside the closed grammar is refused before anything is read', async () => {
    const { get, ferrets } = await world([{ turn: 1, text: 'hi\n' }]);
    expect((await get('..%2Fenvironment')).status).toBe(400);
    expect(ferrets.reads).toBe(0);
  });
});
