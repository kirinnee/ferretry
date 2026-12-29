/**
 * HOW A TOOL GETS ITS LOGIN, in one plain line (pure: no React, no storage, no network).
 *
 * A **login** is how a tool proves who is paying: an account sign-in or an API key. A **tool** (Claude Code, Codex, OpenCode,
 * Antigravity…) is the program that spends one. Every tool row, wherever it is drawn, answers "how does this one get its login?" with the
 * words and the action below, so a person never has to know which tools take an account and which take a key.
 *
 * The facts are the tool's own, as the daemon's registry reports them: the login kinds it accepts, and whether its own program holds
 * the sign-in for the whole machine (`machine`). Nothing here names a tool, so a tool that arrives later reads right with no edit.
 */

/** What the person does for a tool, named once: sign in to an account, add a key, or sign in on the machine with the tool's own program. */
export type LoginAction = 'sign-in' | 'add-key' | 'machine';

export interface LoginWay {
  /** The ONE plain line. */
  readonly words: string;
  /** The action a row offers, with {@link LOGIN_ACTION_LABEL}'s words. */
  readonly action: LoginAction;
}

/** The words of each action's button. The same everywhere a row offers it. */
export const LOGIN_ACTION_LABEL: Readonly<Record<LoginAction, string>> = {
  'sign-in': 'Sign in',
  'add-key': 'Add key',
  machine: 'Sign in on this machine',
};

/** Which account a subscription kind is (`anthropic` is a Claude account, `openai` a ChatGPT account). */
const ACCOUNT_WORDS: Readonly<Record<string, string>> = { anthropic: 'Claude', openai: 'ChatGPT' };

/** The kinds that are an API key, a proxy or an endpoint: a login the person adds rather than signs in to. */
const KEY_KINDS: readonly string[] = ['api-key', 'proxy', 'endpoint'];

/**
 * The line and the action for a tool. `machine`: its own program holds the one sign-in for the whole machine. `accepts`: the login kinds
 * the tool says it can spend (absent: it has not said, so the line is the honest general one). `ownSignIn`: its own sign-in is made from
 * the app, and a key is the second way.
 */
export function loginWayOf(tool: {
  readonly machine?: boolean | undefined;
  readonly ownSignIn?: boolean | undefined;
  readonly accepts?: readonly string[] | undefined;
}): LoginWay {
  if (tool.ownSignIn === true)
    return { words: 'Signs in with your own account, or uses an API key', action: 'sign-in' };
  if (tool.machine === true) return { words: 'Signs in on this machine, with its own program', action: 'machine' };
  const accepts = tool.accepts ?? [];
  const accounts = [
    ...new Set(accepts.flatMap(kind => (ACCOUNT_WORDS[kind] === undefined ? [] : [ACCOUNT_WORDS[kind]]))),
  ];
  const takesKeys = accepts.some(kind => KEY_KINDS.includes(kind));
  if (accounts.length > 0)
    return {
      words: `Signs in with your ${accounts.join(' or ')} account${takesKeys ? ', or uses an API key' : ''}`,
      action: 'sign-in',
    };
  if (takesKeys) return { words: 'Uses an API key you add', action: 'add-key' };
  return { words: 'Needs an account', action: 'add-key' };
}

/** The one order tools are offered in, read with the login way (tool-order.ts owns it). */
export * from './tool-order.ts';
