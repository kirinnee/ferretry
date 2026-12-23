/**
 * What the ferret checks say of themselves (a computer's first page, the Warden's own words), worked out without a
 * browser, so every judgement about severity lives here where it can be proved rather than inside JSX.
 *
 * It speaks the Warden page's vocabulary (`warden-vocabulary.ts`): plain chips,
 * never raw flag codes, and the triage actually in effect.
 */

import type {
  WardenAccount,
  WardenCap,
  WardenFailoverAccountView,
  WardenLogin,
  WardenOpenNotice,
  WardenStatusView,
  WardenTriageReason,
} from '../../wire.ts';
import { layersLabel } from './warden-vocabulary.ts';

const NO_CREDENTIALS = /credentials rejected|no credentials/iu;

/**
 * Names the exhaustion the pack is in, if any.
 *
 * "No credentials" and "no usable account" fail identically but are fixed
 * completely differently — one is an auth problem, the other is a quota
 * problem — so the strip refuses to blur them into one message. Nothing is said
 * at all until failover actually reports itself exhausted.
 */
export const wardenExhaustionLabel = (failover: WardenStatusView['failover']): string | undefined => {
  if (failover === undefined || failover.exhaustedSince === undefined) return undefined;
  const noCredentials =
    failover.accounts.length > 0 &&
    failover.accounts.every(account => account.quota?.authOk === false || NO_CREDENTIALS.test(account.reason ?? ''));
  return noCredentials ? 'no warden credentials!' : 'no usable warden account!';
};

/**
 * What the daemon says of Warden's own sweep, when it is not running as it should: its sentence, and whether the owner has anything
 * to do (a late daemon is told, not alarmed). Nothing for a healthy sweep, and nothing from an older daemon that sends no field.
 */
export const wardenSelfWatchLine = (
  status: Pick<WardenStatusView, 'selfWatch'>,
): { readonly sentence: string; readonly alarming: boolean } | undefined => {
  const { selfWatch } = status;
  if (selfWatch === undefined || selfWatch.state === 'ok') return undefined;
  const alarming = selfWatch.state !== 'overloaded';
  return {
    alarming,
    sentence:
      selfWatch.sentence ??
      (alarming
        ? 'Warden is not sweeping as it should; restart the daemon if it stays.'
        : 'Warden is late because the daemon is overloaded.'),
  };
};

/** The open machine notices that wait on the owner: a day line only informs, so it is never a need on the strip. */
export const wardenWaitingNotices = (status: Pick<WardenStatusView, 'notices'>): readonly WardenOpenNotice[] =>
  (status.notices ?? []).filter(notice => notice.needsOwner);

/**
 * The account chip label: the login's name as the owner wrote it. A login is named by its owner, so no
 * prefix is noise — trimming one only ever fit somebody's own wrapper naming.
 */
export const wardenAccountLabel = (account: Pick<WardenFailoverAccountView, 'agent'>): string => account.agent;

/**
 * The investigation login in effect: the head of the daemon's failover status, which already resolved
 * the machine default when the owner chose none. A daemon without that status falls back to the stored
 * order.
 */
export const wardenInvestigationHead = (
  status: Pick<WardenStatusView, 'config' | 'failover'>,
): Pick<WardenAccount, 'agent' | 'model'> | undefined => status.failover?.accounts[0] ?? status.config.accounts[0];

/**
 * Why no investigation can run on this machine, in the owner's words — or null when one can. A login
 * the machine does not have is named, never swapped for another: the owner chooses.
 */
export const wardenLoginProblem = (
  login: WardenLogin | undefined,
  accounts: readonly Pick<WardenAccount, 'agent'>[],
): string | null => {
  if (login === undefined) return null;
  if (login.source === 'not_set') return 'No investigation login is set';
  const known = accounts.filter(account => !login.unknown.includes(account.agent));
  if (accounts.length === 0 || known.length > 0) return null;
  return `Unknown login '${accounts[0]?.agent}'`;
};

/**
 * The ferrets that wait on the owner, from the status alone: an action a verdict asked for that the
 * owner has not let the Warden take, and a flag nothing is investigating or has cleared. The Warden page
 * reads the full "who needs you" feed; the strip only has the status, so this is its honest subset.
 */
export const wardenNeedsYouFerrets = (status: WardenStatusView): readonly string[] => {
  const watched = new Set(status.investigations.filter(entry => entry.state !== 'done').map(entry => entry.target));
  const blessed = new Set(status.blessings.map(blessing => blessing.ferret));
  const ferrets = new Set(status.actions.filter(entry => entry.outcome === 'held').map(entry => entry.ferret));
  for (const flag of status.flags) if (!watched.has(flag.ferret) && !blessed.has(flag.ferret)) ferrets.add(flag.ferret);
  return [...ferrets];
};

/**
 * When a cap reached only for this hour is back, `07:00 UTC` — or undefined when the cap is not
 * paced (reached for the day, or not reached).
 */
export const wardenPacedUntil = (status: Pick<WardenStatusView, 'spend'>, cap: WardenCap): string | undefined => {
  const { spend } = status;
  if (spend === undefined || !(spend.capsPaced ?? []).includes(cap)) return undefined;
  return spend.pacedUntil === undefined ? 'the next hour' : `${spend.pacedUntil.slice(11, 16)} UTC`;
};

/** Why a layer the owner switched on is off right now, in a few words. */
const LAYER_OFF: Readonly<Record<Exclude<WardenTriageReason, 'configured' | 'disabled'>, string>> = {
  jev_cap: 'Jev cap hit',
  investigation_cap: 'LLM cap hit',
  no_login: 'no login',
};

/**
 * The same, for a view with NO amounts (a ferret's): it cannot tell the day's cap from this hour's share, so it says
 * only what is true of either — paused — and never that a cap is "hit".
 */
const LAYER_PAUSED: Readonly<Record<keyof typeof LAYER_OFF, string>> = {
  jev_cap: 'Jev paused',
  investigation_cap: 'full checks paused',
  no_login: 'no login',
};

/**
 * The layers in effect, and any the owner switched on that are off now and why: `Rules + Jev + LLM`,
 * `Rules + LLM (Jev cap hit)`, `Rules only (no login)`, `Off`.
 */
export const wardenTriageLabel = (status: WardenStatusView): string => {
  const { triage } = status;
  if (!status.config.enabled || triage.jev.reason === 'disabled' || triage.llm.reason === 'disabled') return 'Off';
  const label = layersLabel({ jev: triage.jev.active, llm: triage.llm.active });
  const paced = (reason: keyof typeof LAYER_OFF): string | undefined => {
    const cap = reason === 'jev_cap' ? 'jev' : reason === 'investigation_cap' ? 'investigation' : undefined;
    const until = cap === undefined ? undefined : wardenPacedUntil(status, cap);
    return until === undefined
      ? undefined
      : `${cap === 'jev' ? 'Jev' : 'full checks'} paused until ${until.replace(' UTC', '')}`;
  };
  const off = [triage.jev, triage.llm]
    .map(layer => layer.reason)
    .filter((reason): reason is keyof typeof LAYER_OFF => reason in LAYER_OFF)
    .map(reason => paced(reason) ?? (status.spend === undefined ? LAYER_PAUSED : LAYER_OFF)[reason]);
  return off.length === 0 ? label : `${label} (${off.join(', ')})`;
};
