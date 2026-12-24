/**
 * `show sign-in [login or tool]`: reads the logins, checks the name, and says in one sentence what the ferret's chat now shows.
 * It writes nothing and starts nothing. The card is the app's: it is drawn for this very command, from its words alone.
 */
import { loginNeed, type LoginView, signInAsked } from '../../contract/index.ts';
import type { VerbBody } from './commands.ts';
import { LoginsCommandError } from './ports.ts';

const names = (logins: readonly LoginView[]): string => logins.map(login => login.id).join(', ');

const sentenceFor = (login: LoginView): string => {
  const need = loginNeed(login);
  if (need === 'key') return `This chat now shows where to add the key of ${login.id}.`;
  if (login.store === 'environment') return `${login.id} is a key, not a sign-in, and it works.`;
  if (!login.signIn.available) return `${login.id} can not be signed in to here. ${login.signIn.reason}`;
  return need === undefined
    ? `${login.id} is signed in. This chat now shows where to sign it in again.`
    : `This chat now shows where to sign in to ${login.id}.`;
};

export const showSignIn: VerbBody = async (deps, invocation) => {
  const named = invocation.args.join(' ');
  const { logins } = await deps.gateway.logins();
  const asked = signInAsked(named, logins);
  switch (asked.kind) {
    case 'none':
      deps.out.report('No login needs a sign-in.');
      return;
    case 'unknown':
      throw new LoginsCommandError(
        `No login or tool here is called ${JSON.stringify(named)}. ${logins.length === 0 ? 'There is no login yet.' : `The logins are: ${names(logins)}.`}`,
      );
    case 'logins': {
      const [first, ...more] = asked.logins;
      if (first !== undefined && more.length === 0) deps.out.report(sentenceFor(first));
      else
        deps.out.report(
          `This chat now shows ${String(asked.logins.length)} logins to sign in to: ${names(asked.logins)}.`,
        );
    }
  }
};
