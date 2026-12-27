/** The logins themselves (today's fleet-credentials.ts): the list, Check now and the keyed Test, and the verbs that read them. */
import { appAction, route, verb } from '@ferretry/kernel/manifest';
import { audit, cap } from '@ferretry/core-gate/contract';
import { LOGINS_AUDIT } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    // The logins themselves (today's fleet-credentials.ts).
    route('GET /v1/logins', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: { skip: 'a read' },
      guard: {
        none: 'status words, usage windows and secret NAMES only, and the account email for the owner at the computer or a device holding fleet.configure (email-door.ts); no token or digest has a field',
      },
    }),
    route('POST /v1/logins/:loginId/check', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: { skip: 'not recorded today (docs/audit.md has no Check now row); it spends nothing' },
      guard: { none: 'status words and usage windows only; the account email as the list says it (email-door.ts)' },
      naturallyIdempotent: 'reads whether the login is signed in; repeating reads again and changes no setting',
    }),
    route('POST /v1/logins/:loginId/test', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.loginTest),
      guard: { none: 'one fixed sentence per code; a provider body is never returned' },
    }),
  ],
  cli: [
    verb('login ls', {
      summary: 'the logins on this machine, with whether each works and its usage',
      args: [],
      options: [{ flag: '--json', help: 'print the answer as JSON' }],
    }),
    verb('login add', {
      summary: 'add a sign-in for a tool, or build one for a provider from its list',
      args: [
        {
          name: 'tool-or-provider',
          help: 'a tool (see `fy runtime scan`) or a provider (see `fy login presets`)',
          optional: true,
        },
      ],
      options: [
        { flag: '--label <label>', help: 'a name to tell this login apart from another with the same email' },
        { flag: '--id <id>', help: 'the id to give it (default: made from the tool and the label)' },
        { flag: '--no-sign-in', help: 'add the login without signing in now' },
        { flag: '--preset <id>', help: 'an environment login from a provider preset (see `fy login presets`)' },
        {
          flag: '--env <NAME=VALUE>',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
          help: 'an environment login variable: a plain value, or ${secret:NAME} for a secret (repeat it) (default: {})',
        },
        { flag: '--cloud-credential <reference>', help: 'aws-profile:<name>, gcloud-adc[:<path>] or azure-cli' },
        {
          flag: '--for <tool>',
          help: 'which tool a provider that drives several is listed under first',
        },
        { flag: '--from-env', help: 'import from the variables already set in this shell, instead of typing one' },
        { flag: '--test', help: 'test the login once it is added, the same as `login test`' },
        { flag: '--dry-run', help: 'show what would change, and change nothing' },
        { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
        { flag: '--json', help: 'print the change and its outcome as JSON' },
      ],
    }),
    verb('login check', {
      summary: 'check now whether a sign-in still works (a refresh for Codex)',
      args: [{ name: 'id', help: 'the login' }],
      options: [{ flag: '--json', help: 'print the answer as JSON' }],
    }),
    verb('login test', {
      summary: 'test an environment sign-in with one call, the cheapest its provider allows',
      args: [{ name: 'id', help: 'the login' }],
      options: [
        {
          flag: '--allow-inference',
          help: 'agree to one message capped at one token, for a provider with no free check',
        },
        { flag: '--json', help: 'print the answer as JSON' },
      ],
    }),
  ],
  app: [appAction('login.check', { on: 'daemon', label: 'Check now', calls: 'POST /v1/logins/:loginId/check' })],
});
