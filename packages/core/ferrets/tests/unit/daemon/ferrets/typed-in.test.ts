/** WHOSE CALL IT IS THAT WAS TYPED IN A TERMINAL: that ferret's, a person's, or refused where nobody can say for whom. */
import { describe, expect, test } from 'bun:test';
import { type CallContext, NoEffectError, TERMINAL_QUERY } from '@ferretry/kernel/contract';
import { commandNameOf, type TerminalHand, terminalNameOf } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { typedIn } from '../../../../daemon/lib/ferrets/typed-in.ts';

const HERE = 'this-daemon';
const WREN = ferretId('wren');
const FINCH = ferretId('finch');
/** A terminal that stands under wren. */
const SHED = terminalNameOf({ daemon: HERE, owner: WREN, id: 'shed', job: false });
const ADMIN = { credential: { kind: 'authenticated', tokenClass: 'admin' }, actor: 'admin-cli' };

/** A call as Gate stamped it, typed in the terminal of this name. */
const call = (terminal: string | undefined, standing: object = ADMIN): CallContext =>
  ({
    ...standing,
    request: { query: new Map(terminal === undefined ? [] : [[TERMINAL_QUERY, [terminal]]]) },
  }) as unknown as CallContext;

/** Whose it is, and the names that were looked up for it. */
const typed = async (given: CallContext, hand?: TerminalHand) => {
  const looked: string[] = [];
  const handOf = async (name: string) => {
    looked.push(name);
    return hand;
  };
  return { ferret: await typedIn(given, { daemonId: HERE, handOf }), looked };
};
const refusal = async (handOf: (name: string) => Promise<TerminalHand | undefined>): Promise<unknown> =>
  await typedIn(call(SHED), { daemonId: HERE, handOf }).then(
    ferret => ({ ferret }),
    (error: unknown) => error,
  );

describe('whose call it is that was typed in a terminal', () => {
  test('should be the ferret in whose hand the terminal is, whoever it stands under', async () => {
    expect(await typed(call(SHED), { by: 'ferret', ferret: FINCH })).toEqual({ ferret: FINCH, looked: [SHED] });
  });

  test('should be a person’s in a terminal a person holds', async () => {
    expect(await typed(call(SHED), { by: 'person' })).toEqual({ ferret: undefined, looked: [SHED] });
  });

  test('should be the ferret a command runs for, with nothing looked up', async () => {
    expect(await typed(call(commandNameOf(HERE, WREN)))).toEqual({ ferret: WREN, looked: [] });
  });

  test.each([
    ['no name', undefined],
    ['a name nobody can read', 'not a name'],
    [
      'the name of another Ferretry’s terminal',
      terminalNameOf({ daemon: 'other', owner: WREN, id: 'shed', job: false }),
    ],
  ])('should be a person’s with %s, with nothing looked up', async (_what, name) => {
    expect(await typed(call(name), { by: 'ferret', ferret: FINCH })).toEqual({ ferret: undefined, looked: [] });
  });

  test.each([
    [
      'a ferret',
      { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: WREN }, actor: `ferret:${WREN}` },
    ],
    ['a device', { credential: { kind: 'authenticated', tokenClass: 'device' }, actor: 'device:phone' }],
    ['the Warden', { credential: { kind: 'authenticated', tokenClass: 'warden' }, actor: 'warden' }],
    ['a caller with no credential', { actor: 'admin-ui' }],
  ])('should not read the word of %s', async (_who, standing) => {
    expect(await typed(call(SHED, standing), { by: 'ferret', ferret: FINCH })).toEqual({
      ferret: undefined,
      looked: [],
    });
  });

  test('should be a person’s while nothing runs terminals', async () => {
    expect(await typedIn(call(SHED), { daemonId: HERE, handOf: undefined })).toBeUndefined();
  });

  test('should do nothing where the terminal could not be looked up', async () => {
    const refused = await refusal(async () => {
      throw new Error('the terminals are away');
    });
    expect(refused).toBeInstanceOf(NoEffectError);
    expect(refused).toMatchObject({ status: 409, code: 'terminal_unread' });
  });

  test('should do nothing where nobody knows the terminal any more', async () => {
    const refused = await refusal(async () => undefined);
    expect(refused).toBeInstanceOf(NoEffectError);
    expect(refused).toMatchObject({ status: 409, code: 'terminal_unknown' });
  });
});
