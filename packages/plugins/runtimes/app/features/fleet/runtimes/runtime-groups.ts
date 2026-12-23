/**
 * THE RUNTIMES SCREEN, ONE CARD PER LOGIN (owner, 2026-12-22: "if its just a login, put in login, if its just a runtime, put in
 * runtime"). A login is what pays; under it are the tools it runs ferrets in. The cards that work come first, then those that need
 * one thing from the person, then those switched off.
 *
 * Pure. Whether a runtime can start is the daemon's answer (`runtimeUnavailableReason`, the fact a start is judged by); this only
 * says it in plain words and names the ONE thing that helps.
 */

import { loginWords } from '../../../lib/login-words.ts';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { isSupportedHarnessKey } from '../../../../contract/harness-words.ts';
import {
  type MachineView,
  type RuntimeView,
  isMachineMadeRuntimeName,
  profileDisplayName,
  runtimeToolName,
} from '../../../../contract/index.ts';
import { runtimeUnavailableReason } from '../../../lib/account-picker-catalog.ts';
import { madeByFerretry, notChosen } from '../../../lib/chosen-runtimes.ts';
import { isDefaultRuntime } from './default-runtime-model.ts';
import { harnessInstalled } from './runtimes-model.ts';

/** What a runtime is missing: `help` is the one button that is offered for it. */
export interface MissingThing {
  readonly help: 'sign-in' | 'install' | 'look';
  readonly sentence: string;
}

/** What stands between this runtime and a start, or `null` when it can start. A switched-off runtime is not asked. */
export const missingThing = (runtime: RuntimeView, machine: MachineView | null): MissingThing | null => {
  // A tool nobody can run here has nothing to install: its own sentence stands.
  if (
    (runtime.discovery !== undefined || isSupportedHarnessKey(runtime.harness)) &&
    !harnessInstalled(machine, runtime.harness)
  )
    return { help: 'install', sentence: 'Not installed' };
  if (runtime.credential.status === 'needs_sign_in') return { help: 'sign-in', sentence: 'Signed out' };
  const reason = runtimeUnavailableReason(runtime);
  return reason === null ? null : { help: 'look', sentence: reason };
};

/** One tool under a login. */
export interface LoginTool {
  readonly runtime: RuntimeView;
  /** The tool, and what tells it from another runtime of the same tool on this login. */
  readonly title: string;
  readonly missing: MissingThing | null;
}

export interface LoginCard {
  readonly id: string;
  readonly name: string;
  readonly tools: readonly LoginTool[];
  /** Ferretry chose the tool, and the login could run in another: said in words, never passed off as the person's choice. */
  readonly chosenForYou: boolean;
  /** It can run in a tool that is not on the card. */
  readonly more: boolean;
  /** Whose account it is, when the login says. */
  readonly who?: string;
  /** The whole login needs a sign-in: said once on the card, never again on each of its tools. */
  readonly signedOut: boolean;
}

export interface LoginCards {
  readonly ready: readonly LoginCard[];
  readonly needs: readonly LoginCard[];
  readonly off: readonly LoginCard[];
}

const isOff = ({ runtime }: LoginTool): boolean => runtime.disabled !== undefined;

const toolTitle = (runtime: RuntimeView, onLogin: readonly RuntimeView[]): string => {
  const tool = runtimeToolName(runtime);
  if (!isMachineMadeRuntimeName(runtime) && runtime.namedByOwner === true) return `${tool} · ${runtime.name}`;
  const twins = onLogin.filter(other => runtimeToolName(other) === tool);
  if (twins.length < 2) return tool;
  const profile = profileDisplayName(runtime.profile);
  // Two on one profile have nothing but their names to tell them apart.
  return `${tool} · ${twins.filter(other => other.profile === runtime.profile).length > 1 ? runtime.name : profile}`;
};

/** Every runtime once, under its login. The default leads its card and its card leads; else the daemon's own order. */
export const loginCards = (
  runtimes: readonly RuntimeView[],
  logins: readonly LoginView[],
  machine: MachineView | null,
): LoginCards => {
  const names = loginWords(runtimes, logins);
  const made = madeByFerretry(logins);
  const unasked = notChosen(runtimes, logins, machine?.defaultRuntime);
  const shown = runtimes.filter(runtime => !unasked.has(runtime.name));
  const cards = [...Map.groupBy(shown, runtime => runtime.credential.id)].map(([id, onLogin]): LoginCard => {
    const tools = onLogin.map(
      (runtime): LoginTool => ({
        runtime,
        title: toolTitle(runtime, onLogin),
        missing: runtime.disabled === undefined ? missingThing(runtime, machine) : null,
      }),
    );
    const place = (tool: LoginTool): number =>
      isDefaultRuntime(machine, tool.runtime) ? 0 : isOff(tool) ? 3 : tool.missing === null ? 1 : 2;
    const login = logins.find(each => each.id === id);
    return {
      id,
      name: names.get(id)?.name ?? id,
      chosenForYou: (login?.harnesses.length ?? 1) > 1 && onLogin.every(runtime => made.has(runtime.name)),
      more: login?.harnesses.some(key => onLogin.every(runtime => runtime.harness !== key)) === true,
      ...(login?.email === undefined ? {} : { who: login.email }),
      tools: tools.toSorted((left, right) => place(left) - place(right)),
      signedOut: onLogin.some(runtime => runtime.credential.status === 'needs_sign_in'),
    };
  });
  const holdsDefault = (card: LoginCard): boolean => card.tools.some(tool => isDefaultRuntime(machine, tool.runtime));
  const ordered = cards.toSorted((left, right) => Number(holdsDefault(right)) - Number(holdsDefault(left)));
  const works = (card: LoginCard): boolean => card.tools.some(tool => !isOff(tool) && tool.missing === null);
  const allOff = (card: LoginCard): boolean => card.tools.every(isOff);
  return {
    ready: ordered.filter(works),
    needs: ordered.filter(card => !works(card) && !allOff(card)),
    off: ordered.filter(allOff),
  };
};
