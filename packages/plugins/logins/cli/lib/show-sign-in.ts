/**
 * `show sign-in [login or tool]`: reads the logins, checks the name, and says in one sentence what the ferret's chat now shows.
 * It writes nothing and starts nothing. The card is the app's: it is drawn for this very command, from its words alone.
 */
import { loginNeed, type LoginView, signInAsked } from '../../contract/index.ts';
import type { VerbBody } from './commands.ts';
import { LoginsCommandError } from './ports.ts';

const names = (logins: readonly LoginView[]): string => logins.map(login => login.id).join(', ');

/** A check hides whether a sign-in ended, so neither "signed in" nor "none needs it" is said during one. */
const checked = (login: LoginView): boolean => login.disabled === undefined && login.status.word === 'checking';
const stillChecking = (logins: readonly LoginView[]): string =>
  `Still checking ${names(logins)}. This chat shows it when a sign-in is needed.`;

const sentenceFor = (login: LoginView): string => {
  if (login.disabled !== undefined)
    return `${login.id} is switched off. The person can turn it on in Settings › Logins.`;
  const need = loginNeed(login);
  if (need === 'key') return `This chat now shows where to add the key of ${login.id}.`;
  if (login.store === 'environment') return `${login.id} is a key, not a sign-in, and it works.`;
  if (!login.signIn.available) return `${login.id} can not be signed in to here. ${login.signIn.reason}`;
  if (checked(login)) return stillChecking([login]);
  return need === undefined
    ? `${login.id} is signed in. This chat now shows where to sign it in again.`
    : `This chat now shows where to sign in to ${login.id}.`;
};

export const showSignIn: VerbBody = async (deps, invocation) => {
  const named = invocation.args.join(' ');
  const { logins } = await deps.gateway.logins();
  const asked = signInAsked(named, logins);
  switch (asked.kind) {
    case 'none': {
      const unsure = logins.filter(checked);
      deps.out.report(unsure.length === 0 ? 'No login needs a sign-in.' : stillChecking(unsure));
      return;
    }
    case 'unknown':
      // A ferret's list holds no email (`email-door.ts`), so an address it was given matches nothing here. The person's screen
      // holds the full list and finds the row; the words are passed on rather than refused.
      if (named.includes('@')) {
        deps.out.report(
          `Asked on the screen: this chat shows the person the login called ${JSON.stringify(named)}, if there is one.`,
        );
        return;
      }
      throw new LoginsCommandError(
        `No login or tool here is called ${JSON.stringify(named)}. ${logins.length === 0 ? 'There is no login yet.' : `The logins are: ${names(logins)}.`}`,
      );
    case 'logins': {
      // Several that fit are a list to sign in to only when they wait for it; else each one says how it stands.
      const waits = asked.logins.some(login => loginNeed(login) !== undefined);
      if (asked.logins.length === 1 || !waits) deps.out.report(asked.logins.map(sentenceFor).join(' '));
      else
        deps.out.report(
          `This chat now shows ${String(asked.logins.length)} logins to sign in to: ${names(asked.logins)}.`,
        );
    }
  }
};
