/**
 * A start that names a runtime by the name the owner gave it (`fy start --agent "GLM work"`): the label is read as a
 * runtime name only when no runtime has that STORED name (a stored name always wins), ignoring case. Nothing else about
 * the start changes, and a label nobody has (or two runtimes share, which a change refuses but a hand edit can make) is left
 * as typed so the answer's refusal names what the person typed.
 *
 * THE NAME OF A LOGIN'S OWN RUNTIME IS NO LABEL FOR ANOTHER LOGIN. Ferretry's runtime for a login is named after it and goes away once
 * the login has one of its own; a label with that name on another login would then take over everything set to start on it, past the
 * first login's budget, and no file held it for the owner. So such a name is read as a label only of a runtime on that very login.
 *
 * Pure apart from the lists it is handed.
 */
import type { RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { loginOfRuntimeName } from '../../../contract/derived-name.ts';
import { RuntimeIdSchema } from '../../../contract/index.ts';

interface Listed {
  readonly id: string;
  readonly label?: string | undefined;
  readonly login?: string | undefined;
}
type List = () => Promise<readonly Listed[]>;
/** The id of every login here; `undefined` when they cannot be read. */
type Logins = () => Promise<readonly string[] | undefined>;

/** The stored name a typed name stands for: itself, or the one runtime whose label it is. */
const storedNameOf =
  (list: List, logins: Logins) =>
  async (name: string): Promise<string> => {
    const rows = await list().catch(() => undefined);
    if (rows === undefined || rows.some(row => row.id === name)) return name;
    const wanted = name.toLowerCase();
    const named = rows.filter(row => row.label?.toLowerCase() === wanted);
    const [found] = named;
    if (found === undefined || named.length > 1) return name;
    // A runtime of another login has this very name in small letters: a label never takes a start away from it.
    if (rows.some(row => row.id === wanted && row.login !== found.login)) return name;
    // A name no runtime can have is no login's either ("GLM work").
    if (!RuntimeIdSchema.safeParse(wanted).success) return found.id;
    const ids = await logins().catch(() => undefined);
    if (ids === undefined) return name;
    const owner = loginOfRuntimeName(wanted, ids);
    return owner === undefined || owner === found.login ? found.id : name;
  };

export function startByLabel(source: RuntimeStartSource, list: List, logins: Logins): RuntimeStartSource {
  const stored = storedNameOf(list, logins);
  return {
    ...source,
    // The answer says which one it is, so a start is recorded under it and everything after asks by the stored name alone.
    resolve: async (runtime, harness, mode) => {
      const id = await stored(runtime);
      const answer = await source.resolve(id, harness, mode);
      return answer.ok && id !== runtime ? { ...answer, runtime: id } : answer;
    },
  };
}
