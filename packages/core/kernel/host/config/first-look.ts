import { z } from 'zod';
import { defineState, judgeLoosening, type LooseningPlace } from '../../contract/define.ts';
import type { Log, StatePort } from '../../contract/ports.ts';
import { StoreDamagedError } from '../state/errors.ts';
import type { AnyConfigDef } from './claims.ts';
import type { DiskState } from './evaluate.ts';

/**
 * Whether this home was looked through once for files an earlier build put into effect without a word
 * (`state/kernel/config-first-look.json`). It says only that; an older build ignores it.
 */
export const configFirstLookFile = defineState({
  name: 'config-first-look',
  path: 'config-first-look.json',
  store: 'json',
  format: 1,
  maxBytes: 1_024,
  schema: z.strictObject({ looked: z.literal(true) }),
  onDamaged: { narrower: 'the owner is asked once more about a first file on the name of something already in effect' },
});

/**
 * THE ONE LOOK BACK. Earlier builds judged a first file against nothing, so one on the name of something in effect without a file (the
 * runtime Ferretry makes for a login) was accepted unasked, and an accepted record cannot say whether the owner was. The first load
 * of a home that was never looked through takes such a record for none: the file is judged as the first file it was, and waits.
 *
 * Only while the disk holds a text that would be asked about itself, that very one or an edit of it (its profile, say). A file put
 * right or removed since has its own question open against that record, or takes effect against it, and a text that does not check needs it as its last good version: the record stays then, and for a text that does
 * not check no note is made, so the next start looks again.
 *
 * Only what the file's PLACE adds to the judgement counts ({@link LooseningPlace}), so no other file of an old home is ever asked.
 * Once per start at the most, so a yes given while the daemon runs holds; if the note cannot be read or kept, the next start asks
 * again (never a silent yes), says why in one line, and the daemon goes on.
 */
export function configFirstLook(state: StatePort, log: Pick<Log, 'warn'>) {
  let over = false;
  /** A record this look could not judge, for its file on the disk does not check. */
  let undecided = false;
  const sayAgain = (what: string, error: unknown): void =>
    log.warn(
      `config: ${what}, so a first file on the name of something already in effect is asked about again at the next start (${error instanceof Error ? error.message : String(error)})`,
    );
  return {
    /** Whether the load that begins now looks. */
    async begins(): Promise<boolean> {
      if (over) return false;
      const read = await state.read(configFirstLookFile);
      if (!read.ok) sayAgain('the note that this home was looked through cannot be read', read.error.reason);
      else if (read.value !== undefined) over = true;
      return !over;
    },
    /** Whether the record of a file taken unasked is dropped, so that the file is asked about; `asked`: whether the disk's text would be, `undefined` when it does not check. */
    drops(disk: DiskState, asked: (text: string) => boolean | undefined): boolean {
      if (disk.kind === 'absent') return false;
      const now = disk.kind === 'text' ? asked(disk.text) : undefined;
      if (now === undefined) undecided = true;
      return now === true;
    },
    /** The load that looked is done. */
    async ends(): Promise<void> {
      if (over) return;
      over = true;
      if (undecided) return sayAgain('a file that was taken without a question does not check now', 'fix it first');
      const note = async () => await state.write(configFirstLookFile, { looked: true });
      try {
        await note().catch(async (error: unknown) => {
          if (!(error instanceof StoreDamagedError)) throw error;
          await state.remove(configFirstLookFile);
          await note();
        });
      } catch (error) {
        sayAgain('the note that this home was looked through cannot be written', error);
      }
    },
  };
}

/** Whether a file in effect would have been asked about for its place alone, had it been judged as the first file it was. */
export function takenUnasked(def: AnyConfigDef, value: unknown, place: LooseningPlace): boolean {
  const without = judgeLoosening(def, undefined, value);
  return judgeLoosening(def, undefined, value, place).some(sentence => !without.includes(sentence));
}
