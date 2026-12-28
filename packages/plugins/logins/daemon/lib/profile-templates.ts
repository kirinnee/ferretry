/**
 * The environment logins' variable templates, as Runtimes reads them (`LoginsApi.environmentTemplates`).
 *
 * Pure: it takes the login files in effect and keeps, for each environment login, ONLY the fields that say what the login
 * gives a harness: its variables as templates (plain values and `${secret:NAME}` references as written), its preset, its
 * cloud credential reference and its Codex provider. Nothing else of the file travels: not its budget, not its label, not
 * its text. A login that is not an environment login has no template.
 *
 * The VERSION IN EFFECT decides, never the file's own state: `files` holds, for each login, the version in effect (a
 * broken file keeps its last good one, a loosening edit that waits for the owner keeps the tighter one), so a login in either
 * state goes on giving that version, and one bad file never takes a launch, a change or a publish of its runtimes away. A login
 * file that was taken away and whose REMOVAL waits for the owner is `held` too: the login gives its last version until the yes. A login
 * with NO version in effect is not in `files` at all. A login whose version in effect has a variable that holds something that
 * looks like a raw secret, or whose file is `absent`, is WITHHELD: its name and the NAMES of its variables, never a value, so
 * a value that should not be read is not reachable through this method whatever state the file is in.
 */
import { type EnvironmentLoginTemplate, EnvironmentLoginTemplateSchema, type LoginFile } from '../../contract/index.ts';
import { withRestingKeysTakenOut } from '../../contract/resting-halves.ts';
import { looksLikeRawSecret, looksSecret } from '../../contract/secret-shape.ts';
import { secretReferencesIn } from '@ferretry/core-vault/contract';

type FileState = 'absent' | 'valid' | 'invalid' | 'held';

/** Every variable of a login across its halves, by name. */
function variablesOf(file: LoginFile): Readonly<Record<string, string>> {
  return { ...file.env, ...file.claude?.env, ...file.codex?.env, ...file.copilot?.env, ...file.opencode?.env };
}

/** Whether a variable holds a value that is neither plain text nor a reference: it looks like a raw secret. */
const rawSecretIn = (name: string, value: string): boolean =>
  secretReferencesIn(value).length === 0 && (looksSecret(name, value) || looksLikeRawSecret(name, value));

export function environmentTemplates(
  files: ReadonlyMap<string, LoginFile>,
  stateOf: (id: string) => FileState,
): readonly EnvironmentLoginTemplate[] {
  const templates: EnvironmentLoginTemplate[] = [];
  for (const [id, written] of [...files].toSorted(([left], [right]) => left.localeCompare(right))) {
    if (written.store !== 'environment') continue;
    // A half that rests travels without its key, so no wrapper and no model list is made with it.
    const file = withRestingKeysTakenOut(written);
    const variables = variablesOf(file);
    const clean =
      stateOf(id) !== 'absent' && !Object.entries(variables).some(([name, value]) => rawSecretIn(name, value));
    templates.push(
      EnvironmentLoginTemplateSchema.parse(
        clean
          ? {
              kind: 'templates',
              id,
              harness: file.harness,
              ...(file.env === undefined ? {} : { env: file.env }),
              ...(file.preset === undefined ? {} : { preset: file.preset }),
              ...(file.cloudCredential === undefined ? {} : { cloudCredential: file.cloudCredential }),
              ...(file.codexProvider === undefined ? {} : { codexProvider: file.codexProvider }),
              ...(file.claude === undefined ? {} : { claude: file.claude }),
              ...(file.codex === undefined ? {} : { codex: file.codex }),
              ...(file.copilot === undefined ? {} : { copilot: file.copilot }),
              ...(file.opencode === undefined ? {} : { opencode: file.opencode }),
            }
          : { kind: 'withheld', id, harness: file.harness, variables: Object.keys(variables).toSorted() },
      ),
    );
  }
  return templates;
}
