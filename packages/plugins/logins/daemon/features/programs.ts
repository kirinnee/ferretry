import { HarnessProgramSchema, LoginsHarnessPrograms } from '../../contract/index.ts';
import { harnessName } from '../../contract/harness-words.ts';
import { type HarnessKind, harnessKey } from '../lib/shared/harness.ts';
import { type LocatedProgram, programAbsent } from '../lib/shared/located-program.ts';
import type { LoginsContext } from './types.ts';

/** A harness's command name, declared in `permissions.spawn` (a path ending in that name is the same permission). */
export const PROGRAMS: Readonly<Record<HarnessKind, string>> = { claude: 'claude', codex: 'codex' };

/**
 * The program to run for a harness, asked afresh of the plugin that owns it ({@link LoginsHarnessPrograms}), so a tool
 * installed a moment ago is found with no restart. Nobody to ask (that plugin is off): the bare name on `PATH`.
 */
export function harnessProgram(hooks: Pick<LoginsContext['hooks'], 'provider'>) {
  return async (harness: HarnessKind): Promise<LocatedProgram> => {
    const source = hooks.provider(LoginsHarnessPrograms, harnessKey(harness));
    if (source === 'unavailable') return { found: true, path: PROGRAMS[harness] };
    const answer = HarnessProgramSchema.safeParse(await source.locate().catch(() => undefined));
    const name = harnessName(harnessKey(harness));
    if (!answer.success) return programAbsent(name);
    const toldTo = (path: string, wrong: string): LocatedProgram => ({
      found: false,
      reason: `Ferretry is told to run ${name} from ${path}, and ${wrong}.`,
      remedy: `Correct \`binary\` in config/harness-${harnessKey(harness)}.yaml, or remove it, then look again.`,
    });
    if (!answer.data.found)
      return answer.data.named === undefined ? programAbsent(name) : toldTo(answer.data.named, 'nothing there runs');
    // The spawn permission is a NAME: only a path somebody wrote down can end in another one, and the kernel refuses it.
    return answer.data.path.endsWith(`/${PROGRAMS[harness]}`)
      ? answer.data
      : toldTo(answer.data.path, `a sign-in can only run a file named ${PROGRAMS[harness]}`);
  };
}
