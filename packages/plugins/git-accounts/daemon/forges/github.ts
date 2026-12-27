/** GitHub (github.com): every address and spelling Git accounts uses for it. */
import { z } from 'zod';
import {
  GITHUB_API_QUERY,
  GITHUB_API_RULES,
  GITHUB_REVOKE_URL,
  githubKnownHosts,
  githubScopes,
  missingGithubScopes,
  parseGrantedScopes,
  refuseTokenKind,
} from '../../contract/index.ts';
import type { Forge } from './forge.ts';

const UserAnswer = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  login: z.string().min(1).max(100),
  name: z.string().max(200).nullish(),
  avatar_url: z.url().max(500).nullish(),
});

export const GITHUB: Forge = {
  provider: 'github',
  label: 'GitHub',
  host: 'github.com',
  /** GitHub's user ids are positive integers (`UserAnswer`). */
  hostUserIdPattern: /^[1-9][0-9]{0,15}$/u,
  deviceCodeUrl: 'https://github.com/login/device/code',
  accessTokenUrl: 'https://github.com/login/oauth/access_token',
  verificationHost: 'github.com',
  userUrl: 'https://api.github.com/user',
  apiBase: 'https://api.github.com',
  apiRules: GITHUB_API_RULES,
  apiQuery: GITHUB_API_QUERY,
  keyPaths: { auth: '/user/keys', signing: '/user/ssh_signing_keys', gpg: '/user/gpg_keys' },
  revokeUrl: GITHUB_REVOKE_URL,
  clientId: config => config.providers.github.clientId,
  personalToken: {
    refuseKind: refuseTokenKind,
    missingScopes: missingGithubScopes,
    /** A classic token always answers the header (empty for no scope); a fine-grained one answers none. */
    grantedScopes: header => (header === undefined ? undefined : parseGrantedScopes(header)),
  },
  scopes: githubScopes,
  parseUser(body) {
    const user = UserAnswer.safeParse(body);
    if (!user.success) return undefined;
    return {
      hostUserId: String(user.data.id),
      login: user.data.login,
      ...(user.data.name ? { name: user.data.name } : {}),
      ...(user.data.avatar_url ? { avatarUrl: user.data.avatar_url } : {}),
    };
  },
  knownHosts: githubKnownHosts,
  /** GitHub counts `<id>+<login>@users.noreply.github.com` as a verified address of the account. */
  noreplyEmail: account => `${account.hostUserId}+${account.login}@users.noreply.github.com`,
  sshAddress: (owner, name) => `git@github.com:${owner}/${name}.git`,
  insteadOf: { ssh: 'git@github.com:', https: 'https://github.com/' },
};
