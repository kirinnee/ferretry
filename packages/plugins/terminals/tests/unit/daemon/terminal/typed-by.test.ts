/** Whose a job or a terminal is when it is opened from a terminal (docs/pack-mode.md). */
import { describe, expect, it } from 'bun:test';
import { commandNameOf, type TerminalHand, terminalNameOf } from '@ferretry/core-ferrets/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { typedByFerret } from '../../../../daemon/lib/terminal/typed-by.ts';

const HERE = 'fy_daemon_a';
const SHED = terminalNameOf({ daemon: HERE, owner: 'wren-1', id: '0123456789ab', job: false });

const typed = async (name: string | undefined, hand?: TerminalHand, ferret?: string, owner = 'wren-1') => {
  const asked: string[] = [];
  const call = {
    request: { query: new Map(name === undefined ? [] : [['terminal', [name]]]) },
    credential: ferret === undefined ? { tokenClass: 'admin' } : { tokenClass: 'ferret', ferret },
  } as unknown as CallContext;
  const by = await typedByFerret(call, owner, 'terminals', {
    daemonId: HERE,
    handOf: async given => {
      asked.push(given);
      return hand;
    },
  });
  return { by, asked };
};

describe('what is opened from a terminal', () => {
  it('should be the ferret’s whose terminal it is, and a person’s from a person’s', async () => {
    expect(await typed(SHED, { by: 'ferret', ferret: 'wren-1' })).toEqual({ by: 'wren-1', asked: [SHED] });
    expect(await typed(SHED, { by: 'person' })).toEqual({ by: undefined, asked: [SHED] });
  });

  it('should be the ferret’s for whom Ferretry runs the command, with nothing looked up', async () => {
    expect(await typed(commandNameOf(HERE, 'kai-1'), undefined, undefined, 'kai-1')).toEqual({
      by: 'kai-1',
      asked: [],
    });
  });

  it('should ask nobody where no name, no usable name, another Ferretry’s name or a ferret’s own call comes', async () => {
    expect(await typed(undefined)).toEqual({ by: undefined, asked: [] });
    expect(await typed('no name; at all')).toEqual({ by: undefined, asked: [] });
    expect(await typed(SHED.replace(HERE, 'fy_daemon_b'))).toEqual({ by: undefined, asked: [] });
    expect(await typed(SHED, { by: 'ferret', ferret: 'wren-1' }, 'kai-1')).toEqual({ by: undefined, asked: [] });
  });

  it('should reach the ferret’s own alone, as its own call does', async () => {
    await expect(typed(SHED, { by: 'ferret', ferret: 'kai-1' })).rejects.toMatchObject({
      status: 403,
      message: 'a ferret acts on its own terminals only',
    });
  });

  it('should do nothing where nobody knows the terminal any more', async () => {
    await expect(typed(SHED)).rejects.toMatchObject({ status: 409, code: 'terminal_unknown' });
  });
});
