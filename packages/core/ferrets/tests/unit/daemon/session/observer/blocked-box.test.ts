import { describe, it } from 'bun:test';
import should from 'should';
import {
  type ObservationStorage,
  recordTurnChange,
} from '../../../../../daemon/adapters/session/observer/session-observation-applier.ts';
import { BlockedBoxMemory } from '../../../../../daemon/lib/ferrets/blocked-box.ts';
import { promptOf } from '../../../../../daemon/lib/ferrets/prompt.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { StoredPermissionRequestSchema } from '../../../../../contract/view/session-permission.ts';

/**
 * A QUESTION HELD BACK BY TEXT IN THE MESSAGE BOX is MEMORY, never stored: the file and the journal get the ordinary request (so
 * state.json and its hash do not move, and an older daemon reads every file after a way back), and the prompt the daemon serves
 * adds `blockedBy` while the last recorded look said so.
 */
const AT = '2026-12-25T10:00:00.000Z';
const ID = parseSessionId('boxed-1');

const ORDINARY = {
  id: '0123456789abcdef',
  harness: 'claude-code',
  tool: 'Bash',
  action: 'run',
  what: 'git status',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'No', kind: 'deny' },
  ],
  selected: 1,
};
/** What the reader returns for the held-back screen: no cursor is drawn, and the reason. */
const { selected: _cursor, ...WITHOUT_CURSOR } = ORDINARY;
const HELD = { ...WITHOUT_CURSOR, id: 'fedcba9876543210', blockedBy: 'text-in-box' as const };

function stand(initial: Record<string, unknown>) {
  const held = { value: initial };
  const journal: Array<{ readonly kind: string; readonly payload: unknown }> = [];
  const storage = {
    async updateState(_id: unknown, update: (raw: unknown) => unknown) {
      held.value = update(held.value) as Record<string, unknown>;
      return held.value;
    },
    async append(_id: unknown, kind: string, payload: unknown) {
      journal.push({ kind, payload });
    },
  } as unknown as ObservationStorage;
  return { held, journal, storage };
}
const WORKING = { id: 'boxed-1', status: 'running', turn: 1, turnState: 'working' };

describe('recording a question held back by text in the box', () => {
  it('stores the ordinary request (row 1, no reason), journals the same, and remembers the reason', async () => {
    const { held, journal, storage } = stand(WORKING);
    const memory = new BlockedBoxMemory();

    const written = await recordTurnChange(
      storage,
      ID,
      { from: 'working', to: 'needs-input', confirmed: true, request: HELD } as never,
      AT,
      false,
      undefined,
      memory,
    );

    should(written).be.true();
    const { blockedBy: _reason, ...ordinary } = HELD;
    should(held.value.permissionRequest).eql({ ...ordinary, selected: 1 });
    should(Object.keys(held.value.permissionRequest as object)).not.containEql('blockedBy');
    should(StoredPermissionRequestSchema.safeParse(held.value.permissionRequest).success).be.true();
    should(journal.at(-1)?.payload).match({ permissionRequest: { ...ordinary, selected: 1 } });
    should(JSON.stringify(journal)).not.containEql('text-in-box');
    should(memory.held('boxed-1')).be.true();
  });

  it('the stored schema never takes the reason: a file that carried it would be damaged', () => {
    should(StoredPermissionRequestSchema.safeParse({ ...ORDINARY, blockedBy: 'text-in-box' }).success).be.false();
    should(StoredPermissionRequestSchema.safeParse(WITHOUT_CURSOR).success).be.false();
  });

  it('forgets it when the box is cleared (the ordinary question) and when the turn leaves needs-input', async () => {
    const { storage } = stand({ ...WORKING, turnState: 'needs-input', permissionRequest: ORDINARY });
    const memory = new BlockedBoxMemory();
    memory.note('boxed-1', HELD as never);
    should(memory.held('boxed-1')).be.true();

    await recordTurnChange(
      storage,
      ID,
      { from: 'needs-input', to: 'needs-input', confirmed: true, request: ORDINARY } as never,
      AT,
      false,
      undefined,
      memory,
    );
    should(memory.held('boxed-1')).be.false();

    memory.note('boxed-1', HELD as never);
    await recordTurnChange(storage, ID, { from: 'needs-input', to: 'working' } as never, AT, false, undefined, memory);
    should(memory.held('boxed-1')).be.false();
  });

  it('notes nothing when the write did not land (the turn moved on under it)', async () => {
    const { storage } = stand({ ...WORKING, turnState: 'your-turn' });
    const memory = new BlockedBoxMemory();
    const written = await recordTurnChange(
      storage,
      ID,
      { from: 'working', to: 'needs-input', confirmed: true, request: HELD } as never,
      AT,
      false,
      undefined,
      memory,
    );
    should(written).be.false();
    should(memory.held('boxed-1')).be.false();
  });

  it('writes the ordinary request as it is when no memory is handed in, a cursor and all', async () => {
    const { held, storage } = stand(WORKING);
    await recordTurnChange(
      storage,
      ID,
      { from: 'working', to: 'needs-input', confirmed: true, request: { ...ORDINARY, selected: 2 } } as never,
      AT,
    );
    should(held.value.permissionRequest).eql({ ...ORDINARY, selected: 2 });
  });
});

describe('the memory', () => {
  it('holds a ferret while its last look said held back, and none after a look that says otherwise or none', () => {
    const memory = new BlockedBoxMemory();
    should(memory.held('f1')).be.false();
    memory.note('f1', HELD as never);
    memory.note('f2', ORDINARY as never);
    should([memory.held('f1'), memory.held('f2')]).eql([true, false]);
    memory.note('f1', undefined);
    should(memory.held('f1')).be.false();
  });
});

describe('the prompt the daemon serves', () => {
  const stored = { turnState: 'needs-input' as const, permissionRequest: ORDINARY } as never;
  const said = (text: string) => text;

  it('adds the reason while the memory holds it, and never otherwise', () => {
    should(promptOf(stored, said, true).permissionRequest).eql({ ...ORDINARY, blockedBy: 'text-in-box' });
    should(promptOf(stored, said, false).permissionRequest).eql(ORDINARY);
    should(promptOf(stored, said).permissionRequest).eql(ORDINARY);
  });

  it('after a restart the memory is empty: the prompt is the ordinary one until the next look says otherwise', () => {
    const restarted = new BlockedBoxMemory();
    should(promptOf(stored, said, restarted.held('boxed-1')).permissionRequest).eql(ORDINARY);
  });

  it('names no request when the state records none, whatever the memory says', () => {
    should(promptOf({ turnState: 'working' } as never, said, true).permissionRequest).be.undefined();
  });
});
