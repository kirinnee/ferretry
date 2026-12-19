import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import {
  GIT_ACCOUNT_CODES,
  GITHUB_NEW_TOKEN_URL,
  GITHUB_TOKENS_URL,
  TOKEN_DISCONNECT_WORDS,
  TOKEN_SAML_WORDS,
  type GitAccount,
  type GitAccountRemoved,
  type GitDeviceFlow,
  type GitDeviceFlowStatus,
  type GitTokenConnected,
} from '../contract/index.ts';
import { seconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { ghVerbs } from './gh.ts';
import { gitSshVerb } from './git-ssh.ts';
import { mergeVerbs } from './merge.ts';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

const wantsJson = (invocation: VerbInvocation): boolean => invocation.options.json === true;

/** A switch, whether or not the shell read the word after it as its value. */
const switched = (invocation: VerbInvocation, name: string): boolean => {
  const value = invocation.options[name];
  return value !== undefined && value !== false;
};

/** What a failed call says: its own sentence, which never repeats the typed token. */
const sentenceOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

function describe(account: GitAccount): string {
  const keys = account.keys.signing === undefined ? '' : 'gpg signing';
  return `${account.id}  ${account.login}${account.name === undefined ? '' : ` (${account.name})`}  keys: ${keys || 'none'}`;
}

/**
 * Git accounts (cli half): `fy git account add|ls|rm`. Every answer is names and ids; no route behind these returns a
 * token. `add` shows the code and polls the flow until GitHub answers.
 */
/** GitHub is the only provider with a sign-in today. */
const flowProvider = 'github';

export default implementCli(manifest, {
  build: context => {
    const { client, io, sleep, promptHidden } = context;

    /** The token is typed at a hidden prompt: never an argument, never the environment, never echoed. */
    const connectWithToken = async (invocation: VerbInvocation): Promise<number> => {
      if (promptHidden === undefined) {
        io.err('a token is typed at a terminal, hidden; run this in a terminal');
        return FAILED;
      }
      io.err(`Make a classic token here (the scopes are filled in): ${GITHUB_NEW_TOKEN_URL}\n${TOKEN_SAML_WORDS}`);
      const typed = await promptHidden('GitHub token (hidden; press Enter when done): ');
      if (typed === undefined || typed === '') {
        io.err('no token typed, so nothing was connected');
        return FAILED;
      }
      try {
        const connected = await client.call<GitTokenConnected>('POST /v1/git-accounts/:provider/token', {
          params: { provider: flowProvider },
          body: { token: typed, replace: switched(invocation, 'replace') },
        });
        if (wantsJson(invocation)) io.out(JSON.stringify({ result: { ...connected } }));
        else io.out(`Connected ${connected.login} (${connected.accountId}) with a token.`);
        return OK;
      } catch (cause) {
        io.err(sentenceOf(cause));
        if (
          typeof cause === 'object' &&
          cause !== null &&
          'code' in cause &&
          cause.code === GIT_ACCOUNT_CODES.alreadyConnected
        )
          io.err('Run it again with --replace to use this token instead.');
        return FAILED;
      }
    };
    return {
      verbs: {
        ...ghVerbs(context),
        ...mergeVerbs(context),
        'git-ssh': gitSshVerb(context),
        'git account add': async invocation => {
          if (switched(invocation, 'token')) return await connectWithToken(invocation);
          const flow = await client.call<GitDeviceFlow>('POST /v1/git-accounts/:provider/device', {
            params: { provider: flowProvider },
          });
          if (wantsJson(invocation)) io.out(JSON.stringify({ flow }));
          else
            io.out(`Open ${flow.verificationUri} and type:  ${flow.userCode}\nWaiting for you to authorize Ferretry…`);
          let interval = flow.interval;
          for (;;) {
            if (sleep === undefined) {
              io.err('this shell cannot wait; run the command again after you have authorized');
              return FAILED;
            }
            await sleep(seconds(interval));
            const status = await client.call<GitDeviceFlowStatus>('GET /v1/git-accounts/:provider/device/:flowId', {
              params: { provider: flowProvider, flowId: flow.flowId },
            });
            if (status.status === 'pending' || status.status === 'slow_down') {
              interval = status.interval;
              continue;
            }
            if (wantsJson(invocation)) io.out(JSON.stringify({ result: status }));
            if (status.status === 'done') {
              if (!wantsJson(invocation)) io.out(`Connected ${status.login} (${status.accountId}).`);
              return OK;
            }
            io.err(
              status.status === 'denied' ? 'The sign-in was denied on GitHub.' : 'The code expired; run it again.',
            );
            return FAILED;
          }
        },

        'git account ls': async invocation => {
          const accounts = await client.call<readonly GitAccount[]>('GET /v1/git-accounts');
          if (wantsJson(invocation)) io.out(JSON.stringify(accounts, null, 2));
          else io.out(accounts.length === 0 ? 'No Git accounts connected.' : accounts.map(describe).join('\n'));
          return OK;
        },

        'git account rm': async invocation => {
          const wanted = invocation.args[0]?.trim() ?? '';
          if (wanted === '') {
            io.err('name the account: its id (github-…) or its login');
            return USAGE;
          }
          const accounts = await client.call<readonly GitAccount[]>('GET /v1/git-accounts');
          const found = accounts.find(
            account => account.id === wanted || account.login.toLowerCase() === wanted.toLowerCase(),
          );
          if (found === undefined) {
            io.err(`no Git account ${wanted}; \`fy git account ls\` lists them`);
            return FAILED;
          }
          const removed = await client.call<GitAccountRemoved>('DELETE /v1/git-accounts/:id', {
            params: { id: found.id },
          });
          if (wantsJson(invocation)) io.out(JSON.stringify(removed, null, 2));
          else {
            io.out(`Disconnected ${found.login}.`);
            if (removed.keysLeftOnProvider.length > 0)
              io.out(
                `These keys or webhooks could not be removed on GitHub; delete them there (keys: github.com/settings/keys): ${removed.keysLeftOnProvider.join(', ')}`,
              );
            if (removed.gpgUploadsToCheck.length > 0)
              io.out(
                `These GPG uploads have unknown outcomes. Compare these public fingerprints at github.com/settings/keys and confirm who registered each key before taking any action: ${removed.gpgUploadsToCheck.join(', ')}`,
              );
            if (removed.connectedBy === 'token') io.out(`${TOKEN_DISCONNECT_WORDS} Delete it at ${GITHUB_TOKENS_URL}`);
            else io.out(`To fully revoke Ferretry's access, open ${removed.revokeAt}`);
          }
          return OK;
        },
      },
    };
  },
});
