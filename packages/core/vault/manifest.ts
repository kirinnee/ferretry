import { AskAnsweredV2, AsksChangedV2, AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { CAPABILITIES, GatePort } from '@ferretry/core-gate/contract';
import { audit, cap } from '@ferretry/core-gate/contract';
import type { ConfigDef } from '@ferretry/kernel/contract';
import { definePlugin, renderer, route, settingsTab, tool, verb } from '@ferretry/kernel/manifest';
import {
  ChildEnvironmentPort,
  EveryTerminalFile,
  HoldsChanged,
  InputAnswersCursorFile,
  InputHoldsPort,
  InputPhoneApprovals,
  InputSavedLogins,
  InputSecureCopies,
  InputRequestFiles,
  InputSetFiles,
  InputSignInFiles,
  ScriptRecordFile,
  InputTargets,
  OutputGuardPort,
  RedactionPort,
  RedactionSources,
  ProfileSecrets,
  SealedDocumentsPort,
  SecretResolverPort,
  SecretCloneParts,
  SecretScopes,
  SecretsChanged,
  InputsChanged,
  VaultConfigFile,
  MintsFile,
  VaultFile,
  VaultKeyFile,
  VaultLimitsFile,
  VaultPort,
} from './contract/index.ts';

// ─── inputs (vault-b): today's `runtime/mounts/input-requests.ts` descriptors, field for field ───────────────────
const INPUT_USE_TERMINAL = { capability: CAPABILITIES.terminal, axis: 'use' } as const;
const INPUT_USE_BROWSER = { capability: CAPABILITIES.browser, axis: 'use' } as const;
const INPUT_READ = { skip: 'a read: it changes nothing' } as const;
const INPUT_BY_SERVICE = {
  skip: 'the input service records input.* itself, with the request id and its outcome',
} as const;
const INPUT_GUARD = {
  none: 'requests, facts and states only: no value, length or digest, and the prompt line is replaced during a hold',
} as const;
const INPUT_PERSON = { minimum: 'operator', caller: 'person', noStore: true, guard: INPUT_GUARD } as const;

/**
 * Vault (§2.2): keeps secrets ferrets use but never see; types values the owner gives into a terminal or page; hides
 * them everywhere afterwards. Core. The secret routes are today's `lib/runtime/mounts/secrets.ts` vault half,
 * descriptors copied field for field (minimum, caller, capability, noStore); the audit kinds are today's
 * `lib/audit/routes.ts` rows for them. The input-request and hold routes are added by the input half (vault-b).
 *
 * NOTHING HERE RETURNS A VALUE (S6): there is no `GET /v1/secrets/:name` and there never will be.
 */
export default definePlugin({
  id: 'vault',
  title: 'Vault',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  words: [
    { word: 'secret', means: 'a value ferrets use by name and never see', insteadOf: ['credential', 'env var'] },
    { word: 'input', means: 'a box asking you to type a value', insteadOf: ['input request'] },
    {
      word: 'hold',
      means: 'a short time a terminal or page is closed to ferrets after you typed into it',
      insteadOf: ['quarantine', 'lock'],
    },
    { word: 'mask', means: 'hiding a secret in text', insteadOf: ['redact', 'scrub'] },
  ],
  /**
   * A run spawns the program the owner or a ferret named in a `${secret:NAME}` command, and an authorized fetch reaches
   * whichever host a secret's own allowlist names, so neither can be listed here. `'*'` is the kernel's to admit and it
   * admits it from a core piece alone: `effectivePermissions` drops it from any other manifest at run time.
   * `which` is for one thing: proving which file a secret's program limit is compared with (`kernel.paths.bindProgram`).
   */
  permissions: { spawn: ['*'], network: ['*'], which: true },
  doctor: ['vault-key'],
  needs: { gate: GatePort, asks: AsksPortV2 },
  actions: {
    routes: [
      route('GET /v1/input-requests', { ...INPUT_PERSON, capability: INPUT_USE_TERMINAL, audit: INPUT_READ }),
      route('GET /v1/ferrets/:ferretId/input-requests', {
        ...INPUT_PERSON,
        capability: INPUT_USE_TERMINAL,
        audit: INPUT_READ,
      }),
      route('GET /v1/ferrets/:ferretId/input-requests/:requestId/shot', {
        ...INPUT_PERSON,
        capability: INPUT_USE_BROWSER,
        audit: INPUT_READ,
      }),
      route('POST /v1/ferrets/:ferretId/input-requests/:requestId/observe', {
        naturallyIdempotent: 'it looks at the target again and changes only the held facts; a repeat is the same look',
        ...INPUT_PERSON,
        capability: INPUT_USE_TERMINAL,
        audit: INPUT_READ,
      }),
      route('POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form', {
        naturallyIdempotent:
          'a repeat finds no form waiting and is refused; the form it recorded stays seen, and nothing is typed twice (the fill is one guarded write)',
        ...INPUT_PERSON,
        capability: INPUT_USE_BROWSER,
        audit: INPUT_BY_SERVICE,
      }),
      route('POST /v1/ferrets/:ferretId/input-requests/:requestId/deliver', {
        naturallyIdempotent:
          "deliveries are keyed on the body's deliveryId: a repeat returns the first delivery and types nothing again",
        ...INPUT_PERSON,
        capability: INPUT_USE_TERMINAL,
        audit: INPUT_BY_SERVICE,
      }),
      route('POST /v1/ferrets/:ferretId/input-requests/:requestId/save', {
        naturallyIdempotent:
          'a second answer finds no question open and is refused; the typed values are kept at most once and are gone after the first',
        ...INPUT_PERSON,
        capability: INPUT_USE_TERMINAL,
        audit: INPUT_BY_SERVICE,
      }),
      route('POST /v1/ferrets/:ferretId/input-requests/:requestId/cancel', {
        naturallyIdempotent: 'a request that is already final is refused and changes nothing',
        ...INPUT_PERSON,
        capability: INPUT_USE_TERMINAL,
        audit: INPUT_BY_SERVICE,
      }),
      route('POST /v1/secrets/reveal', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure', { boundProof: true }),
        noStore: true,
        audit: { skip: 'the reveal service records names, scope and outcome only' },
        guard: {
          none: 'the governed owner receives one value after its subject-bound passkey; every other caller is refused',
        },
        naturallyIdempotent: 'every reveal requires a fresh one-use passkey; no response or receipt is retained',
      }),
      route('GET /v1/secrets', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('secrets', 'use'),
        noStore: true,
        audit: { skip: 'a listing of names and instants; not recorded today' },
        guard: { none: 'names, instants and configured references only; never a value or pane text' },
      }),
      route('POST /v1/secrets/use', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('secrets', 'use'),
        noStore: true,
        audit: audit('secrets.used'),
        guard: { none: "a use child's own output, masked with the values that use opened; never pane or page text" },
      }),
      route('POST /v1/secrets', {
        naturallyIdempotent: 'it sets the named secret to the value given; the same value again leaves the same secret',
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers a name and two instants; a value goes in and never comes back' },
      }),
      route('PUT /v1/secrets/:name/limits', {
        naturallyIdempotent: 'it sets the named lists to what is given; the same lists again leave the same limits',
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers host and program names and any widening held for the owner; never a value' },
      }),
      route('DELETE /v1/secrets/:name', {
        naturallyIdempotent: 'deleting a secret that is already gone is refused (unknown_secret) and changes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers the name it removed' },
      }),
      route('PUT /v1/secrets/:name/every-terminal', {
        naturallyIdempotent: 'it marks the named secret; marking one that is already marked leaves the same mark',
        minimum: 'operator',
        caller: 'person',
        // ON loosens: every ferret can read a marked secret, so the handler claims a passkey proved for this act from a governed device.
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers a name and a flag; a value is never carried' },
      }),
      route('DELETE /v1/secrets/:name/every-terminal', {
        naturallyIdempotent: 'it unmarks the named secret; unmarking one that is not marked leaves it unmarked',
        minimum: 'operator',
        caller: 'person',
        // OFF tightens, so it is free.
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers a name and a flag; a value is never carried' },
      }),
      route('POST /v1/secrets/:name/keep', {
        naturallyIdempotent: 'keeping a ferret secret that is already kept leaves it kept',
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers a name and a literal true; nothing is opened' },
      }),
      route('POST /v1/secrets/imports', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'a signed offer of public keys, an id and an expiry' },
      }),
      route('POST /v1/secrets/imports/:importId', {
        naturallyIdempotent:
          'an import is spent by its first attempt; a repeat is refused (import_spent) and files nothing',
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.changed'),
        guard: { none: 'answers the names filed and kept, never a value' },
      }),
      route('POST /v1/secrets/exports/:importId', {
        naturallyIdempotent:
          'it seals a copy of the chosen secrets to the named import and changes nothing on this machine',
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: audit('secrets.used'),
        guard: { none: 'ciphertext sealed to another machine, which no caller of this daemon can open' },
      }),
    ],
    agentTools: [
      tool('secret_request', {
        minimum: 'authenticated',
        caller: 'any',
        capability: INPUT_USE_TERMINAL,
        audit: { skip: 'it only raises a request for the owner; the request, its answer and every write are audited' },
        guard: 'secrets',
        summary:
          'ask the owner for several secrets (and a few ordinary answers) in ONE go: they type each, it goes straight to the Vault, you never see a value',
      }),
      tool('input_wait', {
        minimum: 'authenticated',
        caller: 'any',
        capability: INPUT_USE_TERMINAL,
        audit: { skip: 'a wait on the ferret’s own input: it changes nothing' },
        guard: 'secrets',
        summary:
          'wait for the owner to answer your input, or approve a sign-in on their phone (a pa_ id): where it stands, never the value or the number',
      }),
    ],
    /**
     * `fy secret set <name>` takes the value from stdin only, never from an argument (S1, S33). `ls` prints names and
     * instants, `rm` deletes one, and `use` runs a command with secrets in ITS environment: no verb prints a value.
     */
    cli: [
      verb('secret', {
        summary: 'daemon secrets agents can use without ever holding one (bare: `secret ls`)',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol document instead of the human listing' }],
      }),
      verb('secret set', {
        summary: 'save or replace a secret, reading its VALUE from stdin',
        args: [
          { name: 'name', help: 'the secret’s name (the value is read from stdin, never typed on the command line)' },
        ],
        options: [
          {
            flag: '--project <id>',
            help: 'apply it to this project only (ferrets started in it; the narrower value wins)',
          },
          { flag: '--ferret <id>', help: 'apply it to this one ferret only; it ends with the ferret unless kept' },
        ],
      }),
      verb('secret ls', {
        summary: 'list the secrets this daemon holds — names and when they changed, never values',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol document instead of the human listing' }],
      }),
      verb('secret rm', {
        summary: 'delete a secret',
        args: [{ name: 'name', help: 'the secret to delete' }],
        options: [
          { flag: '--project <id>', help: 'the project’s secret of that name, not the machine’s' },
          { flag: '--ferret <id>', help: 'the ferret’s secret of that name, not the machine’s' },
        ],
      }),
      verb('secret keep', {
        summary: 'keep a ferret’s secret after the ferret ends',
        args: [{ name: 'name', help: 'the secret to keep' }],
        options: [{ flag: '--ferret <id>', help: 'the ferret the secret belongs to', required: true }],
      }),
      verb('secret limits', {
        summary: 'show or set the hosts a secret may be sent to and the programs that may receive it (empty = any)',
        args: [{ name: 'name', help: 'the secret whose limits to show or set' }],
        options: [
          { flag: '--host <host>', help: 'a host it may be sent to; repeat for several; replaces the list' },
          {
            flag: '--program <program>',
            help: 'a program that may receive it (curl, or /usr/bin/curl); repeat for several; replaces the list',
          },
          { flag: '--any-host', help: 'clear the host limit to any (a widening: held for the owner)' },
          { flag: '--any-program', help: 'clear the program limit to any (a widening: held for the owner)' },
          { flag: '--json', help: 'print the protocol document instead of the sentence' },
        ],
      }),
      verb('secret use', {
        summary: 'run a command with secrets in ITS environment; output comes back masked',
        args: [{ name: 'command', help: 'the command to run, after `--`', variadic: true }],
        options: [
          {
            flag: '-w, --with <name...>',
            help: 'a secret to put in the command environment, by name (several names, or repeat the option; end the list with --)',
          },
          { flag: '--cwd <path>', help: 'where to run (defaults to the current directory)' },
          { flag: '--timeout <ms>', help: 'how long the command may take' },
          { flag: '--json', help: 'print the protocol result instead of relaying the streams' },
        ],
      }),
    ],
  },
  ui: {
    settings: [settingsTab('secrets', { icon: 'key-round', group: 'sites', label: 'Secrets', order: 42 })],
    renderers: [renderer('ask', { source: 'input' })],
  },
  provides: {
    vault: VaultPort,
    outputGuard: OutputGuardPort,
    inputHolds: InputHoldsPort,
    redaction: RedactionPort,
    childEnvironments: ChildEnvironmentPort,
    /** A daemon half's OWN sealed documents, scoped by its own state port (contract change C). Never a route. */
    sealedDocuments: SealedDocumentsPort,
    /**
     * The Vault's value for a secret NAME, for the KERNEL's own `${secret:NAME}` configuration references only
     * (`kernel.secrets`, lead decision J). Kernel-only: no route, tool or other plugin can hold it, and the kernel
     * asks it only after the plugin declared the name and its own configuration names it.
     */
    secretResolver: SecretResolverPort,
  },
  /** Never reached by a ferret, through any root: the sealed secrets and the key that opens them (`PrivacyDecl`). */
  privacy: {
    private: ['vault.key', 'vault.json', 'mints.json'],
  },
  data: {
    // biome-ignore lint/suspicious/noExplicitAny: the leaf cast Gate, Asks and Ferrets use for a typed config def
    config: [VaultConfigFile as ConfigDef<any>, VaultLimitsFile as ConfigDef<any>],
    state: [
      VaultFile,
      VaultKeyFile,
      MintsFile,
      EveryTerminalFile,
      InputRequestFiles,
      InputSetFiles,
      InputSignInFiles,
      InputAnswersCursorFile,
      ScriptRecordFile,
    ],
    publishes: [SecretsChanged, HoldsChanged, InputsChanged],
    subscribes: [AsksChangedV2, AskAnsweredV2, FerretsChanged],
  },
  hooks: {
    offers: [
      { hook: InputTargets },
      { hook: InputPhoneApprovals },
      { hook: InputSecureCopies },
      { hook: InputSavedLogins },
      { hook: RedactionSources },
      { hook: ProfileSecrets },
      { hook: SecretScopes },
      { hook: SecretCloneParts },
    ],
  },
});
