/**
 * THE PERSON'S OWN SAVE OF A SETTINGS PAGE (`ConfigPort.writeAsOwner`, and the `writeAsCaller` of a form they filled in).
 *
 * - IT ASKS FOR THE PASSKEY BEFORE IT WRITES. A save that loosens from a paired device needs a passkey proved for that act; an
 *   unlock is not one. Without it the writer used to write the change and let it WAIT, and the person had to find and allow
 *   their own press a second time. Now the writer stops before the disk is touched with the same `403 grant_step_up_required`
 *   (`loosen-config`) `POST /v1/config/confirm` answers: the app shows its passkey prompt and sends the same save again. It is
 *   asked where the writer finds that THIS save loosens, so one that only tightens asks nothing. A caller Gate would not ask
 *   (a ferret, a job, a device without the grant, somebody at the machine) is held or let through exactly as before.
 * - IT IS CLAIMED AS THE PERSON'S (`./held-requests.ts`), so a save that has to wait is never "made by nobody known". Only
 *   the call the kernel carries is read for that, never anything a plugin passes; a job, a ferret and a warden claim nothing.
 */
import type { ConfigPort, ConfigWriteOutcome } from '../../contract/index.ts';
import type { Admission, ConfigAccessVerdict, ConfigWriteJudgement } from '../../contract/bound.ts';
import { NoEffectError } from '../../contract/http.ts';
import { currentActor, currentStanding } from '../call-scope.ts';
import { type AnyConfigDef, CONFIG_EXTENSION, claimOf } from './claims.ts';
import type { HeldRequests } from './held-requests.ts';

/** The code of Gate's "prove it with a passkey" answer; the shell reads the same one. */
const STEP_UP_REQUIRED = 'grant_step_up_required';

/** Thrown by the writer's judge before anything is written: the one throw the writer lets through instead of holding. */
export class PasskeyAsked extends NoEffectError {}

/**
 * Gate's answer to "may this call confirm it?", when that answer is to ask for a passkey; `undefined` for any other. The
 * sentence is what a page shows when no passkey was given: nothing waits then, so a device that has none is told the way at
 * the computer, which needs no passkey.
 */
function passkeyAsked(verdict: ConfigAccessVerdict | undefined, path: string): PasskeyAsked | undefined {
  if (verdict === undefined || verdict.allowed) return undefined;
  const { status, body } = verdict.response;
  const said = JSON.parse(body) as Readonly<Record<string, unknown>>;
  if (said.code !== STEP_UP_REQUIRED) return undefined;
  const { error, code: _code, ...extra } = said;
  const way = `Nothing was saved. On a device with no passkey, change it on the computer: fy config show ${path}, then fy config write ${path}`;
  return new PasskeyAsked(status, `${String(error)}. ${way}`, STEP_UP_REQUIRED, undefined, extra);
}

/**
 * Gate's judge of a plugin's own loosening write, as the config service asks it, with the call in progress. An absent or
 * throwing judge holds. For the person's own save (`ownSave`) that would only have to wait for a passkey, it THROWS the
 * request for one: Gate's answer to a confirm says whether a passkey is all that is missing.
 */
export function configWriteJudge(
  admission: () => Pick<Admission, 'judgeConfigWrite' | 'judgeConfigAccess'> | undefined,
): (input: Omit<ConfigWriteJudgement, 'actor' | 'standing'> & { readonly ownSave?: true }) => boolean {
  return ({ ownSave, ...input }) => {
    const caller = { actor: currentActor(), standing: currentStanding() };
    const { plugin, path } = input;
    let asked: PasskeyAsked | undefined;
    try {
      const gate = admission();
      if (gate?.judgeConfigWrite?.({ ...input, ...caller }) === 'apply') return true;
      if (ownSave === true)
        asked = passkeyAsked(gate?.judgeConfigAccess?.({ plugin, path, act: 'confirm', ...caller }), path);
    } catch {
      return false;
    }
    if (asked !== undefined) throw asked;
    return false;
  };
}

/** The path a plugin's def and item name under `config/`. */
const pathOfSave = (def: AnyConfigDef, name: string | undefined): string =>
  def.shape === 'file' || name === undefined ? claimOf(def) : `${claimOf(def)}/${name}${CONFIG_EXTENSION}`;

/** Whether the call in progress is a person's: a job has no standing, a ferret and a warden say so. */
const personIsCalling = (): boolean =>
  currentStanding() !== undefined && currentActor() !== 'ferret' && currentActor() !== 'warden';

/**
 * The version that waits after a save. Also when only an EARLIER edit still waits: the save is in that version too, so it is
 * a new one, and not nobody's.
 */
function waitingAfter(outcome: ConfigWriteOutcome | undefined): string | undefined {
  if (outcome?.kind === 'held') return outcome.etag;
  return outcome?.kind === 'written' && outcome.stillHeld !== undefined ? outcome.etag : undefined;
}

/** A plugin's config port whose own saves claim themselves as the person's while they run. */
export function claimedOwnSaves(port: ConfigPort, held: Pick<HeldRequests, 'writing'>): ConfigPort {
  const claimed = async (path: string, save: () => Promise<ConfigWriteOutcome>): Promise<ConfigWriteOutcome> => {
    if (!personIsCalling()) return await save();
    // Before the write, because the file's state moves inside it.
    const settle = held.writing({ owner: true }, path);
    let outcome: ConfigWriteOutcome | undefined;
    try {
      outcome = await save();
      return outcome;
    } finally {
      settle(waitingAfter(outcome));
    }
  };
  return {
    ...port,
    writeAsOwner: async (def, name, edit, options) =>
      await claimed(pathOfSave(def, name), async () => await port.writeAsOwner(def, name, edit, options)),
    writeAsCaller: async (def, name, edit, options) =>
      await claimed(pathOfSave(def, name), async () => await port.writeAsCaller(def, name, edit, options)),
  };
}
