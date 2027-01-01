/** A start typed in a terminal is the start of whoever holds that terminal (docs/pack-mode.md): what the start door answers for each hand. */
import { describe, expect, it } from 'bun:test';
import type { ApiError } from '@ferretry/kernel/contract';
import type { TerminalHand } from '../../../../contract/index.ts';
import { refuseFerretsTerminal } from '../../../../daemon/lib/ferrets/terminal-start.ts';

const answer = async (
  hand: TerminalHand | undefined | Error,
  over: { readonly topLevel?: boolean; readonly name?: string; readonly off?: true } = {},
): Promise<ApiError | undefined> => {
  const name = over.name ?? 'wren-1/0123456789ab';
  const query = new Map(name === '' ? [] : [['terminal', [name]]]);
  return await refuseFerretsTerminal({ request: { query } } as never, over.topLevel === true, {
    handOf:
      over.off === true
        ? undefined
        : async () => {
            if (hand instanceof Error) throw hand;
            return hand;
          },
    nameOf: id => (id === 'kai-1' ? 'kai' : undefined),
  }).then(
    () => undefined,
    (error: unknown) => error as ApiError,
  );
};

describe('a start that names the terminal it was typed in', () => {
  it('should go on as it is from a person’s terminal, without a name, and while nothing runs terminals', async () => {
    expect(await answer({ by: 'person' })).toBeUndefined();
    expect(await answer({ by: 'ferret', ferret: 'kai-1' }, { name: '' })).toBeUndefined();
    expect(await answer({ by: 'ferret', ferret: 'kai-1' }, { off: true })).toBeUndefined();
  });

  it('should start nothing from a ferret’s terminal and name the ferret, so the start is made as it', async () => {
    const refused = await answer({ by: 'ferret', ferret: 'kai-1' });
    expect(refused).toMatchObject({ status: 409, code: 'terminal_of_ferret', extra: { ferret: 'kai-1' } });
    expect(refused?.message).toContain("what starts here is kai's helper");
  });

  it('should refuse a top-level start there for good: a terminal holds nothing the owner could be asked with', async () => {
    const refused = await answer({ by: 'ferret', ferret: 'kai-1' }, { topLevel: true });
    expect(refused).toMatchObject({ status: 403, code: 'terminal_top_level' });
    expect(refused?.extra).toBeUndefined();
    expect(refused?.message).toContain("kai's");
    expect(refused?.message).toContain("the owner's yes");
    expect(refused?.message).toContain('from its own shell, not from a terminal: fy new --top-level --why');
    expect(await answer({ by: 'person' }, { topLevel: true })).toBeUndefined();
  });

  it('should start nothing where nobody knows whose terminal it is, and say how to go on', async () => {
    for (const unknown of [undefined, { by: 'ferret', ferret: 'deleted-1' } as const, new Error('tmux is away')]) {
      const refused = await answer(unknown);
      expect(refused).toMatchObject({ status: 409, code: 'terminal_unknown' });
      expect(refused?.message).toContain('Open a new terminal');
    }
  });
});
