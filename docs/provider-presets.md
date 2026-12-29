# Environment logins and provider presets

A **login** is either **sign-in based** (Claude's OAuth, Codex's device code) or **environment based**: a
named set of environment variables Ferretry puts into the CLI's process when it launches a ferret. That
is how Claude Code runs against Bedrock, Vertex, GLM or OpenRouter, how Codex runs against an OpenAI
API key or any Responses-compatible provider, how GitHub Copilot runs on your own provider key
([below](#github-copilot-on-your-own-provider)), and how OpenCode does ([below](#opencode-on-your-own-provider)). A provider that serves **both** CLIs is **one** login with
**one** secret that drives either. This page is the design note; the code is `@ferretry/fleet`'s
`account/environment.ts`, `account/halves.ts` and `presets/`, and the daemon's `lib/provider-probe/`.

## What an environment login holds

`logins/<id>.yaml` ([config-files.md](config-files.md)), for a provider that serves one CLI:

```yaml
harness: claude
store: environment
preset: zai-glm # display, Test and quota only
env:
  ANTHROPIC_BASE_URL: https://api.z.ai/api/anthropic # a plain value, shown
  ANTHROPIC_AUTH_TOKEN: ${secret:ZAI_API_KEY} # a secret, by NAME
cloudCredential: aws-profile:acme # optional: a credential this machine already has
```

`harness:` takes the harness's catalog-half word (`claude`, `codex`: what `harnessFacts(key).catalogHalf` publishes). Any other word is refused as "`<word>` is not supported here", naming the file, and the file's last good version stays in effect. **`copilot` is a half, not a `harness:` word**: GitHub Copilot is a _tool_ of a login (the way dsh is of a DeepSeek login), so a login names a `copilot:` half beside its `claude:` / `codex:` halves, and a login that is only that half keeps one of the two words as the CLI its file is written under — which is never what it is called or spent by ([below](#github-copilot-on-your-own-provider)).

and for one that serves both — one login, one secret, a **half** per CLI:

```yaml
harness: claude # the CLI listed first: a runtime runs it when nothing else says
store: environment
preset: deepseek
env: # optional: given to both halves
  API_TIMEOUT_MS: '600000'
claude: # what Claude Code is given
  env:
    ANTHROPIC_BASE_URL: https://api.deepseek.com/anthropic
    ANTHROPIC_AUTH_TOKEN: ${secret:DEEPSEEK_API_KEY}
codex: # what Codex is given
  env:
    DEEPSEEK_API_KEY: ${secret:DEEPSEEK_API_KEY}
  codexProvider: # the model provider it points Codex at
    id: deepseek
    name: DeepSeek
    baseUrl: https://api.deepseek.com/
    keyVariable: DEEPSEEK_API_KEY
```

With halves, the top-level `env` is shared by both and a half's own variable of the same name wins;
`codexProvider` lives in `codex:`; `harness` must name one of the halves. A one-CLI login keeps the flat
shape, with `codexProvider` at the top for Codex.

Each variable is one of three kinds:

| Kind      | Written as                                                                | Travels as                                                                                          |
| --------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Plain     | the value                                                                 | the value                                                                                           |
| Secret    | `${secret:NAME}`                                                          | the NAME and whether the store holds it ("set ✓"); the value is put into that one child at launch   |
| Reference | `cloudCredential: aws-profile:<name>`, `gcloud-adc[:<path>]`, `azure-cli` | the reference; Ferretry hands the CLI `AWS_PROFILE` or `GOOGLE_APPLICATION_CREDENTIALS`, or nothing |

A reference is never copied: the cloud SDK inside the CLI reads the credential where it already lives
(`~/.aws`, gcloud's application-default credentials, whoever `az login` signed in). A Codex provider is
given to the runtime as `-c model_providers.<id>.…` launch flags, so Ferretry never writes anybody's
`~/.codex`; its key is the variable `keyVariable` names (Codex's `env_key`), which is a secret like any
other. A `{VARIABLE}` in its base URL is filled from the login's plain values at launch. The provider's
`model` is the runtime's model only when the runtime's profile names none.

The provider's `queryParams` (extra query parameters such as `api-version` on an older Azure endpoint) travel as
`-c model_providers.<id>.query_params.<key>="<value>"` launch flags, which every local user can read in the process
list: **never put a key or token in `queryParams`** — give it as a login variable and name that variable in
`keyVariable`, so Codex sends it as a bearer token read from the environment, never from the command line.

Field names avoid `secret`, `key` and `envKey` on purpose: the raw-secret detector reads a long value
under a credential-shaped key as a pasted key, and `MOONSHOT_API_KEY` is a long value.

## GitHub Copilot on your own provider

GitHub Copilot's CLI takes its own model provider from four variables (GitHub's [Using your own LLM models in GitHub
Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-byok-models)): `COPILOT_PROVIDER_TYPE`
(`openai`, `azure` or `anthropic`), `COPILOT_PROVIDER_BASE_URL`, `COPILOT_PROVIDER_API_KEY` and `COPILOT_MODEL`. With a provider set,
Copilot needs **no GitHub sign-in or token**. A login keeps them in a `copilot:` half, beside the halves of the CLIs the same
provider serves:

```yaml
harness: claude
store: environment
preset: zai-glm
claude:
  env:
    ANTHROPIC_BASE_URL: https://api.z.ai/api/anthropic
    ANTHROPIC_AUTH_TOKEN: ${secret:ZAI_API_KEY}
copilot: # what GitHub Copilot is given
  env:
    COPILOT_PROVIDER_TYPE: anthropic
    COPILOT_PROVIDER_BASE_URL: https://api.z.ai/api/anthropic
    COPILOT_PROVIDER_API_KEY: ${secret:ZAI_API_KEY} # the SAME secret, by NAME
    COPILOT_MODEL: glm-5.4
```

- **The key is a reference, never a value.** `COPILOT_PROVIDER_API_KEY` is `${secret:NAME}`: the value goes into that one child's
  environment at launch and nowhere else — not the descriptor, not the argv, not a route, not a log ([secrets.md](secrets.md): use,
  never read). The launch also asks Copilot to redact it from the shell tools and MCP servers it starts (`--secret-env-vars`).
- **Four variables, judged by one rule.** The half sets `COPILOT_PROVIDER_TYPE`, `COPILOT_PROVIDER_BASE_URL`,
  `COPILOT_PROVIDER_API_KEY` and `COPILOT_MODEL` and **no other name** (not another `COPILOT_…` one: a bearer token, headers or a
  `providers.json` path would outrank the key). `COPILOT_PROVIDER_API_KEY` is exactly one `${secret:NAME}` and nothing around it (a
  literal such as `none` is refused); the other three are **plain** values, so a secret reference in `COPILOT_MODEL` is refused.
  The type is one of the three, the model a plain id (a provider/model id such as `acme/model-1` is fine) and the address HTTPS, or
  HTTP to this machine (`localhost`, `127.0.0.1`, `[::1]`), with no password in it. The half must set the address, and a
  `codexProvider` in it is refused. The rule lives once, in `contract/copilot-provider.ts` of Logins, and is read by the login file,
  by a preset file and by a login made from a preset (what the person typed). A file that breaks it is refused, naming it, and its
  last good version stays in effect.
- **Copilot is handed that half alone.** Nothing of the `claude:` or `codex:` half reaches it, and Claude Code and Codex never see a
  `COPILOT_…` variable. A login without the half is refused for Copilot (the GitHub token login,
  is the other way in and is unchanged: it hands Copilot `COPILOT_GITHUB_TOKEN` and nothing else).
- **Provider settings from anywhere else never get in.** Every variable Copilot 1.0.121 reads to pick a provider is the login's
  alone: Ferrets drops a value a launch part, a plugin's pane variable or a shell wrote for one (`Harness.loginOwnedEnv`), and the
  launch `env -u`-strips all of them — `COPILOT_PROVIDER_*` (including `…BEARER_TOKEN`, `…HEADERS`, `…API_KEY_COMMAND`,
  `…GHES_*`, `…WIRE_*`, `…MAX_*_TOKENS`), `COPILOT_PROVIDERS_CONFIG`, `COPILOT_ENABLE_ALT_PROVIDERS` and `COPILOT_MODEL` — except the
  four the login itself set.
- **Models.** The runtime lists the `copilot:` half of its preset's model catalog (z.ai's GLM models); a provider no preset knows
  offers the one model its login names in `COPILOT_MODEL`, and that model is the default when the list holds it.
- **A preset's `copilot:` half** has the same shape as its other halves (`env` with plain `value`s and `secretName`s, optional
  `docs`) with no `codexProvider`. Its key must be a secret **another half of the same preset spends** — a provider has one key — so
  the form asks for it once and the login carries it in both halves. A login made from the preset gets the half unless it is asked
  for fewer halves (the Claude Code or Codex panel) or for Copilot alone (`halves: ["copilot"]` in the change).
- **Who a login is named for.** A login for one tool is named for that tool: "Add a GitHub Copilot login …", never the CLI word its file
  is written under; a login with several is "Claude Code + GitHub Copilot".

The first preset is **GLM / Z.ai** (`zai-glm`): type `anthropic`, Z.ai's Anthropic-compatible address Claude Code already uses, the
same `ZAI_API_KEY`. It is listed under `unverified` until a live ferret has run on it.

## OpenCode on your own provider

OpenCode reads a provider's key from the environment variable [models.dev](https://models.dev) lists for that provider, and turns the
provider on by itself when it is set (OpenCode's [Providers](https://opencode.ai/docs/providers/)). For Z.ai that is `ZHIPU_API_KEY`
on the provider `zai-coding-plan` — the Coding Plan key the z.ai preset already holds, and a different provider from `zai` (pay as you
go). A login keeps what OpenCode is given in an `opencode:` half, beside the halves of the other tools the same provider serves:

```yaml
harness: claude
store: environment
preset: zai-glm
claude:
  env:
    ANTHROPIC_BASE_URL: https://api.z.ai/api/anthropic
    ANTHROPIC_AUTH_TOKEN: ${secret:ZAI_API_KEY}
opencode: # what OpenCode is given
  env:
    ZHIPU_API_KEY: ${secret:ZAI_API_KEY} # the SAME secret, by NAME
```

- **The key is a reference, never a value.** `ZHIPU_API_KEY` is `${secret:NAME}`: the value goes into that one child's environment at
  launch and nowhere else — not the descriptor, not the argv, not OpenCode's `opencode.json` (which holds the model, the
  instructions, the skills and the MCP servers, and **never a key** — the provider needs no entry there because the variable enables
  it), not a log ([secrets.md](secrets.md): use, never read).
- **Provider key variables only, judged by the same rule as the Copilot half.** `contract/opencode-provider.ts` reuses
  `copilot-provider.ts`'s key rule, so a login file, a preset file and a person's typed value get one verdict: the half sets provider
  KEY variables (a name shaped `…_API_KEY`, `…_AUTH_TOKEN` or `…_BEARER_TOKEN[_…]`; models.dev's list is too long and too changeable
  to be a list here) and each key is exactly one whole `${secret:NAME}`, never a literal or text around it. Any other name (`PATH`,
  `NODE_OPTIONS`, a region) and an `OPENCODE_…` name (those select OpenCode's configuration, server, database and home, and Ferretry
  sets or clears them for every launch) is refused, a half that sets nothing is refused, and so is a `codexProvider` in it. Otherwise
  the file is refused, naming it, and its last good version stays in effect.
- **The login's alone.** OpenCode reserves for the login the very names the half may set, and its own selectors
  (`Harness.loginOwnedEnv`): Ferrets drops a value a launch part, a plugin's pane variable or a shell wrote for one, so none can add,
  redirect or outrank the login's key — the child gets the login's value or none.
- **Logins carries it.** The projection Runtimes and OpenCode read (`LoginsApi.environmentTemplates`) carries the `opencode:` half as
  written (a reference, never a value); a raw secret in it withholds the whole login, naming only its variables.
- **OpenCode is handed that half alone.** Nothing of the `claude:`, `codex:` or `copilot:` half reaches it, and none of them ever sees
  the `opencode:` variables. A login **without** the half keeps handing OpenCode the shared variables it always did, plus — for a
  preset that says its Claude (or Codex) key and OpenCode's provider key are the same one (the rows of `PRESET_NATIVE_KEY` in `contract/opencode-provider.ts`: Z.ai, Qwen, Baseten, Fireworks, Novita, Synthetic, DeepSeek, MiniMax, Kimi, OpenRouter, Mistral) — that one
  key as the same whole `${secret:NAME}` reference the login already holds (`opencodeNativeEnv`). Nothing is mapped from a raw value,
  a partial reference or another preset; a login that holds no such reference gives OpenCode no key, and the model list then offers
  none of that provider's models, so a model listed is a model the launch can authenticate. The same function answers both, so the two
  never disagree. To give a login its own key, add the `opencode:` half to it.
  **At its maker's own address.** OpenCode's half carries no address, it always talks to the maker's own. A login is offered OpenCode, is
  mapped to its key, and gets an `opencode:` half from a preset only while EVERY plain address it holds — each `*_BASE_URL` of its
  environment and its Claude, Codex and Copilot halves, and the base of its Codex provider (inside the Codex half, or at the top of a
  login made for Codex alone) — is absent or the same whole origin (scheme, host and port; case and a trailing slash do not count) as the
  maker's own, each asked by itself, one pure function (`standsAtPresetAddress`); an address that cannot be read is another address. The
  makers and their own hosts are one table beside it (`contract/maker-hosts.ts`), and a test walks the presets so none is left out. For
  OpenCode "own" means the ONE host its shop really talks to (`opencodeHosts`, the `api` models.dev names): a maker's second host, such as
  Kimi's or MiniMax's China side with keys of its own, or Baseten's api host, is still taken by the other tools' halves but is another
  address for OpenCode; a test holds that every maker with an OpenCode half has exactly one such host. A login of no
  preset, or of a gateway preset, is not in it and is handed what it always was. The
  launch, the model list, the environment and the key rule read one answer (`opencodeKeyAnswer`: key / no key / other address), and a
  launch on another address says "OpenCode uses ‹maker›'s own address, this login uses another one. To use OpenCode anyway, give its part
  a key of its own." At another address an `opencode:` half counts only when it names a secret the login does NOT send to its other tools
  (a half a preset wrote carries the same one); the same key stored under two names therefore looks like such a choice. dsh works with
  DeepSeek alone and follows the same rule; it has no part of its own, so its sentence names a login at DeepSeek's own address instead.
  **The other tools' halves.** A preset writes the maker's address into every half it makes. When another address is typed for one tool, a
  new login gets that tool's half alone (a half asked for by name is refused with the sentence below). In a login that already has them,
  the Claude, Codex or Copilot half nobody typed an address for _rests_ (`restingHalves`, `contract/resting-halves.ts`): the file is not
  changed, the half is not started and no wrapper is made with its key, and the start, the login's page and `fy login` say "Codex uses
  ‹maker›'s own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own." A key of
  its own is a secret no other tool of the login sends. A half with no address written is judged at the address its tool then uses. An address counts by its
  name: at a maker only one that begins with a tool's word (`ANTHROPIC_`, `OPENAI_`, `COPILOT_`) or the maker's own (`DEEPSEEK_`) does, so
  a `DATABASE_URL` or a `JIRA_BASE_URL` beside the key, for the commands a ferret runs, changes nothing; the Test and the quota ask the
  same function (`holdsAddress`).
- **Set up a tool that gets no key** (`login.half`, `contract/half-setup.ts`): the login's page has one button for each such tool, with two choices
  and none chosen: the same key at an address typed there, or a key of its own at the maker. The sentence beside Save names the key and the
  host. The daemon writes the tool's part whole, address and key together, and judges the result by the rule above: the maker's own address
  with the shared key (said on the page as it is typed), or a key that already goes elsewhere, is refused with the same sentence. A pasted key goes with the apply alone; it is
  stored before the login is written, under the name of the key that tool shares with a number behind it (`DEEPSEEK_API_KEY_2`; a name the store
  holds is refused), and taken away again when the login was surely not written. Where that is not sure, or the change waits for the owner, the key
  stays and the answer says so: no login ever names a pasted key that is not there (a name typed over the API is only shown as "needs", as in Edit variables). After the save the Test asks that tool's address with that tool's key (`half` on the Test route), and asks first where a
  Test costs a token.
- **Both routes, one policy.** The pane and the `opencode acp` route are launched with the same login-owned environment (the half
  alone, never another half's), the same catalog-derived strip and the same `${secret:NAME}` references; the provider key is opaque on
  both (`ChildEnvironment` names only), never in the argv.
- **What is reserved and what is stripped: one policy.** The login owns every provider variable of its provider — the key AND the
  metadata beside it (an address, a model selector, a resource or account name) — and the pane and the ACP route use the SAME policy
  (`providerOwnership`) for both halves of it. _Stripped from the inherited environment_ (`env -u`): OpenCode's selectors, a built-in
  list of the common providers' key and metadata variables, and every `env` name models.dev lists (read for each launch, and again by
  the start decision so the reservation below knows it first), except the names the login gives itself. _Reserved for the login_
  (`Harness.loginOwnedEnv`, applied to launch parts, plugin pane variables and shells): the selectors, every name stripped by those
  lists, the last catalog read, and **every name shaped like a provider variable** (`…_API_KEY`, `…_AUTH_TOKEN`, `…_BEARER_TOKEN`,
  `…_BASE_URL`, `…_API_BASE`, `…_ENDPOINT`, `…_MODEL`, `…_ORG_ID`, `…_RESOURCE_NAME`, `…_API_VERSION`, `…_ACCOUNT_ID`; never a
  `FY_`, `FERRET…`, `GIT_`, `SSH_`, `GITHUB_` or `TMUX` name). With no catalog read the built-in lists, the selectors and the shape still
  hold, so an unreadable catalog only makes the policy more conservative. One declared residual: a name no list names and that has
  neither shape (a bare account id the catalog has not told us about) cannot be unset by name or recognised, and a shaped name on no
  list is reserved but cannot be unset by name. Reserving it means the child gets the login's value or none, whoever wrote it.
- **Models.** The runtime lists the `copilot:` half of its preset's model catalog (z.ai's GLM models); a provider no preset knows
  offers the one model its login names in `COPILOT_MODEL`, and that model is the default when the list holds it.
- **A preset's `copilot:` half** has the same shape as its other halves (`env` with plain `value`s and `secretName`s, optional
  `docs`) with no `codexProvider`. Its key must be a secret **another half of the same preset spends** — a provider has one key — so
  the form asks for it once and the login carries it in both halves. A login made from the preset gets the half unless it is asked
  for fewer halves (the Claude Code or Codex panel) or for Copilot alone (`halves: ["copilot"]` in the change).
- **Who a login is named for.** A login for one tool is named for that tool: "Add a GitHub Copilot login …", never the CLI word its file
  is written under; a login with several is "Claude Code + GitHub Copilot".

The first preset is **GLM / Z.ai** (`zai-glm`): type `anthropic`, Z.ai's Anthropic-compatible address Claude Code already uses, the
same `ZAI_API_KEY`. It is listed under `unverified` until a live ferret has run on it.

## OpenCode on your own provider

OpenCode reads a provider's key from the environment variable [models.dev](https://models.dev) lists for that provider, and turns the
provider on by itself when it is set (OpenCode's [Providers](https://opencode.ai/docs/providers/)). For Z.ai that is `ZHIPU_API_KEY`
on the provider `zai-coding-plan` — the Coding Plan key the z.ai preset already holds, and a different provider from `zai` (pay as you
go). A login keeps what OpenCode is given in an `opencode:` half, beside the halves of the other tools the same provider serves:

```yaml
harness: claude
store: environment
preset: zai-glm
claude:
  env:
    ANTHROPIC_BASE_URL: https://api.z.ai/api/anthropic
    ANTHROPIC_AUTH_TOKEN: ${secret:ZAI_API_KEY}
opencode: # what OpenCode is given
  env:
    ZHIPU_API_KEY: ${secret:ZAI_API_KEY} # the SAME secret, by NAME
```

- **The key is a reference, never a value.** `ZHIPU_API_KEY` is `${secret:NAME}`: the value goes into that one child's environment at
  launch and nowhere else — not the descriptor, not the argv, not OpenCode's `opencode.json` (which holds the model, the
  instructions, the skills and the MCP servers, and **never a key** — the provider needs no entry there because the variable enables
  it), not a log ([secrets.md](secrets.md): use, never read).
- **Provider key variables only, judged by the same rule as the Copilot half.** `contract/opencode-provider.ts` reuses
  `copilot-provider.ts`'s key rule, so a login file, a preset file and a person's typed value get one verdict: the half sets provider
  KEY variables (a name shaped `…_API_KEY`, `…_AUTH_TOKEN` or `…_BEARER_TOKEN[_…]`; models.dev's list is too long and too changeable
  to be a list here) and each key is exactly one whole `${secret:NAME}`, never a literal or text around it. Any other name (`PATH`,
  `NODE_OPTIONS`, a region) and an `OPENCODE_…` name (those select OpenCode's configuration, server, database and home, and Ferretry
  sets or clears them for every launch) is refused, a half that sets nothing is refused, and so is a `codexProvider` in it. Otherwise
  the file is refused, naming it, and its last good version stays in effect.
- **The login's alone.** OpenCode reserves for the login the very names the half may set, and its own selectors
  (`Harness.loginOwnedEnv`): Ferrets drops a value a launch part, a plugin's pane variable or a shell wrote for one, so none can add,
  redirect or outrank the login's key — the child gets the login's value or none.
- **Logins carries it.** The projection Runtimes and OpenCode read (`LoginsApi.environmentTemplates`) carries the `opencode:` half as
  written (a reference, never a value); a raw secret in it withholds the whole login, naming only its variables.
- **OpenCode is handed that half alone.** Nothing of the `claude:`, `codex:` or `copilot:` half reaches it, and none of them ever sees
  the `opencode:` variables. A login **without** the half keeps handing OpenCode the shared variables it always did, plus — for a
  preset that says its Claude (or Codex) key and OpenCode's provider key are the same one (the rows of `PRESET_NATIVE_KEY` in `contract/opencode-provider.ts`: Z.ai, Qwen, Baseten, Fireworks, Novita, Synthetic, DeepSeek, MiniMax, Kimi, OpenRouter, Mistral) — that one
  key as the same whole `${secret:NAME}` reference the login already holds (`opencodeNativeEnv`). Nothing is mapped from a raw value,
  a partial reference or another preset; a login that holds no such reference gives OpenCode no key, and the model list then offers
  none of that provider's models, so a model listed is a model the launch can authenticate. The same function answers both, so the two
  never disagree. To give a login its own key, add the `opencode:` half to it.
  **At its maker's own address.** The same rule as above applies here.
- **Both routes, one policy.** The pane and the `opencode acp` route are launched with the same login-owned environment (the half
  alone, never another half's), the same catalog-derived strip and the same `${secret:NAME}` references; the provider key is opaque on
  both (`ChildEnvironment` names only), never in the argv.
- **What is reserved and what is stripped.** _Reserved for the login_ (`Harness.loginOwnedEnv`, applied to launch parts, plugin pane
  variables and shells): OpenCode's `OPENCODE_…` selectors and every key-shaped provider name. _Stripped from the inherited
  environment_ (`env -u`): the selectors, a built-in list of the common provider keys (all key-shaped, so all reserved) and every `env`
  name models.dev lists (read from the same public catalog the model list uses; no Vault read), except the names the login gives
  itself. With no catalog read, the built-in list and the selectors still hold. Two declared residuals: a catalog name that is not
  key-shaped (an account id, a region) is stripped but a launch part may still set it, and an inherited key-shaped name on no list
  cannot be stripped by name.
- **Models.** The runtime lists the models of the provider the login's preset names (`zai-glm` → `zai-coding-plan`, not the pay-as-you-go
  `zai`); a login with no preset is matched by the variable names of its `opencode:` half when exactly one provider uses them.
  A model list needs the key of the SELECTED provider on every path: with discovery, a variable models.dev lists for that provider; with
  no discovery (the hosted catalog alone), one of the provider's key variables from a short table in `opencode/daemon/lib/models.ts`.
  A valid half that holds only another provider's key lists nothing, and a hosted provider the table does not name lists nothing.
- **A preset's `opencode:` half** has the same shape as its other halves (`env` with plain `value`s and `secretName`s, optional `docs`)
  with no `codexProvider`. Its key must be a secret **another half of the same preset spends** — a provider has one key — so the form
  asks for it once and the login carries it in every half. A login made from the preset gets the half unless it is asked for fewer
  halves; `halves: ["claude-code", "opencode"]` in the change asks for OpenCode beside a CLI.
- **Never alone.** An OpenCode login keeps a CLI half too: `halves: ["opencode"]` is refused in a sentence. (OpenCode is spent by any
  environment login already, so no login exists for it only.)

The first preset is **GLM / Z.ai** (`zai-glm`): `ZHIPU_API_KEY` from the same `ZAI_API_KEY`. It is listed under `unverified` until a
live ferret has run on it.

## One login, both CLIs

A runtime is one login plus one profile and runs **one** CLI. On a login with both halves it runs, in
this order:

1. the CLI the runtime names itself (`runtimes/<name>.yaml` `harness: codex`, `runtime.put.harness`);
2. else the CLI its profile is scoped to — a Codex-only profile runs Codex;
3. else the login's `harness`.

It is launched with that half only: Claude Code never sees the Codex half's variables, nor Codex the
Claude half's. The **profile scope rule** still holds — a Claude-only profile never runs on Codex — and a
dual login is compatible with both scopes, because the runtime picks the half the profile fits. Only a
runtime pinned to the other CLI is refused.

The login's **scope chip** says what it drives — **Claude only**, **Codex only** or **Claude + Codex**
(`FleetCredentialView.harnesses`). Every place that picks a LOGIN for one CLI (Add a runtime, Add a login
opened from a runtime) offers only logins with a half for it. The places that pick a RUNTIME — new
session, the model picker, Move to another login, the Warden's investigation login and failover list —
already pick something that runs one CLI, so a dual login appears there once per runtime on it.

## Presets

A preset is a template: the variables and which are secrets, the cloud credential kinds it takes, the
Codex provider, a cheap **Test**, the **quota source** the usage subsystem reads, the pricing table, the
provider's documentation, every fact that could not be confirmed there (`unverified`, shown in the app
before anyone relies on it), the `group` it is listed under in the app (`popular`, `cloud`, `self-hosted`), and the clues that **detect** it. A login made from one copies what it needs
into its own file, so a preset edited or removed later never changes what a login launches with.

A preset names its **model catalog** (`catalog: zai`): the models a login made from it offers, their
tiers and efforts, and the models Claude Code's tier slots are pinned to — [model-catalog.md](model-catalog.md).
A preset therefore no longer carries model ids or `ANTHROPIC_DEFAULT_*_MODEL` values of its own; a
machine's own preset file may still list `models`, which are shown when it names no catalog.

A provider that serves both CLIs has a `claude:` and a `codex:` half, each with its own `env`, `models`,
optional `docs` and — Codex — `codexProvider`; the Test, the quota source, the pricing and the detection
clues belong to the provider and sit beside them. A half that cannot be used says why in its own
`unavailable`, and the other half is still offered (GLM's Codex half). A preset for one CLI may keep the
older flat shape — `harness:` with `env`, `codexProvider` and `models` at the top — and a machine's own
file in that shape keeps working. A login from a two-half preset gets every offered half.

The built-in catalogue is `packages/fleet/presets/<id>.yaml`, shipped in the binary as text. A machine
adds its own — or replaces a built-in by its id — with a file of the same shape in
`$FY_HOME/config/presets/<id>.yaml`; it is a configuration file like any other (checked, last good wins,
`fy config schema preset`). To start from a built-in one, copy its file from the repository.

A preset that cannot be used here is listed with `unavailable: <why>` and the app shows the reason
instead of offering it.

## Detect

When a login is added from variables — pasted into Settings › Logins › Add login › **Paste variables**,
given as `fy login add --env NAME=VALUE`, or imported from the shell with `fy login add --from-env` — the
provider is detected by `detectProvider` (`@ferretry/fleet`, `presets/detect.ts`), a pure function whose
table is every preset's `detect:` block:

```yaml
detect:
  hosts: [api.deepseek.com] # a base URL on this host, or below it
  variables: [DEEPSEEK_*] # a variable only this provider uses; NAME_* for a family
  keyPrefixes: [sk-or-] # the documented start of its keys
```

A base URL's host (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, a Codex `model_providers.<id>.base_url`)
weighs most, a distinctive variable next, a key prefix least; the highest total wins and a tie is said
("or: …"). Nothing found is a **custom gateway**, with the variables that were recognised listed.

**No value leaves the detector.** It reports variable NAMES, the kind of clue, and — for a host — the
host as the PRESET wrote it, never the URL as the person did (a URL can carry a user and a password). A
key is only compared with a declared prefix. The browser runs the same function on a paste, so a pasted
block is never sent anywhere to be recognised; its secrets go to the secret store when the login is
added, like any other.

## One-click add

- **Settings › Logins › Add a login** shows them, under its two sign-in tiles, as a grid of compact provider tiles, one per preset,
  each with its name and scope chip, filed under the heading its preset's `group` names — **Popular**,
  **Cloud**, **Self-hosted**; a preset with no group (a machine's own file, Qwen, Vercel) is listed under
  **More providers**, after the clouds. Two tiles to a row on a phone, three or four on a desktop. More
  than eight tiles earn a search box, which matches every word against the name, the id and the summary.
  The summary is each tile's one line on what it is: shown on hover, keyboard focus or a long press, and
  always its accessible description. A tile that is not offered here stays focusable and a tap on it
  says why. Nothing is picked until somebody taps. One tap opens a minimal form, its key field first: only the secret(s) the preset needs — one field per
  secret NAME, however many variables carry it, "set ✓" when the store already has it — plus a required
  value the preset cannot know (an Azure resource, a gateway's address) and a cloud reference where one
  is taken. Everything else comes from the preset. **Add** stores each secret through `POST /v1/secrets`,
  adds the login as a reviewed change (and, from Add a login, its runtime when none runs that CLI —
  docs/design/account-model.md §4.6), then offers **Test**.
- **CLI:** `fy login add glm` (a preset id, or a word of one: `glm`, `kimi`, `deepseek`, `bedrock`…) asks
  for each missing secret with a hidden prompt, or reads it from stdin off a terminal — never from argv,
  so never from shell history — stores it, and adds the login. `--from-env` imports from the current
  shell, detecting the provider; a setting the shell declares (`AWS_REGION`, `CLOUD_ML_REGION`, a Foundry deployment
  name) replaces the preset's default, never a credential-named variable or one the preset leaves empty on purpose, and a
  `*_BASE_URL` on another host than the preset's is not taken (the preset's address stays, said by name; `--env` changes
  it). `--test` runs the Test afterwards.

## Test

`POST /v1/fleet/credentials/:id/test` (`fleet.configure`, a passkey step-up off the machine, audited as
`secrets.used`) sends **one** request, the cheapest the provider allows, and answers a code and a fixed
sentence — never the provider's reply:

- `request` — one authenticated read that costs nothing (a model list, a balance, a quota);
- `inference` — one message capped at one output token, for a provider with no free read. It is sent
  only when the request carries `allowInference: true`; without it the answer is `consent_required` and
  nothing is sent;
- `local` — one unauthenticated read of a server on this machine (Ollama);
- `none` — not offered, with the reason (a cloud that needs request signing Ferretry does not do).

The key is spent through the outbound holder ([secrets.md](secrets.md)), and **only where the login
already sends it, or where a built-in preset says**: the request's host must be the host of one of the
login's own `https://` values (or `http://` to this machine), or a host a built-in preset wrote
literally. A `{VARIABLE}` in a test's host takes one DNS label. A preset file of this machine's own can
never name a new host for a key. The Test reads the login's variables of every half, so a two-CLI
login's one key is found in whichever half carries it.

## Clone

Clone ([account-model.md](account-model.md)) copies an environment login as its file: plain values,
secret NAMES, its preset, its references, its Codex provider and its halves. The keys it names follow in ONE
sealed copy the source confirms with a passkey, so the cloned runtime works on arrival; the preview lists them
("Copy 1 API key with the logins: ZAI*API_KEY") and what the target still needs ("uses your AWS profile acme
on work-linux"). A signed-in login is **not** copied — owner decision 2026-10-20, "don't copy sign-in, copy env
var credentials only" ([secrets.md](secrets.md#sign-ins-are-not-copied-api-keys-are)) — and becomes an empty slot
marked "Sign in on \_machine*". A runtime keeps the CLI it names.

## The catalogue, verified 2026-10-16

Checked against each provider's current documentation. **H** read in the provider's own docs; **M**
community sources or search results only — and said so in the preset's `unverified`.

| Preset                        | CLIs                            | Secret (by its NAME in the store)               | Test                                 | Quota source                                             |
| ----------------------------- | ------------------------------- | ----------------------------------------------- | ------------------------------------ | -------------------------------------------------------- |
| Anthropic API key             | Claude                          | `ANTHROPIC_API_KEY` (x-api-key)                 | `GET /v1/models` (H)                 | transcript × pricing                                     |
| Amazon Bedrock (AWS profile)  | Claude                          | — (`aws-profile:`)                              | none: SigV4                          | transcript × pricing; Service Quotas are limits only (M) |
| Amazon Bedrock (API key)      | Claude                          | `AWS_BEARER_TOKEN_BEDROCK`                      | none: no free read documented        | transcript × pricing                                     |
| Bedrock Mantle (AWS profile)  | Claude                          | — (`aws-profile:`)                              | none: SigV4                          | transcript × pricing                                     |
| Google Vertex AI              | Claude                          | — (`gcloud-adc`)                                | none: needs a Google token           | transcript × pricing                                     |
| Microsoft Foundry (API key)   | Claude                          | `ANTHROPIC_FOUNDRY_API_KEY`                     | one-token message (no free read, H)  | transcript × pricing                                     |
| Microsoft Foundry (Azure CLI) | Claude                          | — (`azure-cli`)                                 | none: needs an Entra token           | transcript × pricing                                     |
| GLM / Z.ai                    | Claude (¹) + Copilot + OpenCode | `ZAI_API_KEY`                                   | quota read (M)                       | `zai-coding-plan` (M)                                    |
| Kimi / Moonshot               | Claude + Codex                  | `MOONSHOT_API_KEY`                              | `GET /v1/models` (H)                 | `moonshot-balance` (H)                                   |
| MiniMax (Token Plan)          | Claude + Codex                  | `MINIMAX_API_KEY` (x-api-key for Claude Code)   | `token_plan/remains` (H)             | `minimax-token-plan` — reports REMAINING (M)             |
| DeepSeek                      | Claude + Codex                  | `DEEPSEEK_API_KEY`                              | `GET /models` (H)                    | `deepseek-balance` (H)                                   |
| Qwen (Alibaba Coding Plan)    | Claude                          | `DASHSCOPE_API_KEY`                             | one-token message: messages only (H) | transcript × pricing                                     |
| OpenRouter                    | Claude + Codex                  | `OPENROUTER_API_KEY` (+ `ANTHROPIC_API_KEY=""`) | `GET /api/v1/key` (H)                | `openrouter-key` (H)                                     |
| Vercel AI Gateway             | Claude                          | `AI_GATEWAY_API_KEY` (+ `ANTHROPIC_API_KEY=""`) | `GET /v1/credits` (M)                | `vercel-credits` (M)                                     |
| LiteLLM proxy                 | Claude                          | `LITELLM_API_KEY`                               | `GET /v1/models` (M)                 | `litellm-key-info` (self-query M)                        |
| Custom gateway                | Claude                          | `GATEWAY_API_KEY` (+ `ANTHROPIC_API_KEY=""`)    | `GET /v1/models`                     | transcript × pricing                                     |
| OpenAI API key                | Codex                           | `OPENAI_API_KEY`                                | `GET /v1/models`                     | transcript × pricing                                     |
| Azure OpenAI                  | Codex                           | `AZURE_OPENAI_API_KEY`                          | `GET …/openai/v1/models` (M)         | transcript × pricing                                     |
| Mistral                       | Codex                           | `MISTRAL_API_KEY`                               | `GET /v1/models` (M)                 | transcript × pricing                                     |
| Ollama (local)                | Codex                           | —                                               | `GET localhost:11434/api/tags`       | none                                                     |

(¹) GLM's Codex half is in the preset but **not offered**: Codex runs GLM only with a
`model_catalog_json` file. Ferretry now writes one for every third-party Codex login
([model-catalog.md](model-catalog.md#codexs-own-picker)), but GLM's Codex models have not been verified, so a
GLM login drives Claude Code only.

Codex accepts only `wire_api = "responses"` (`chat` was removed on 2026-02-01). Every Codex half above
documents a Responses endpoint, so none is hidden for lacking one; GLM's is hidden until its Codex models are
verified.

## Declared gaps

- **No Groq preset.** Groq's Responses API refuses two fields Codex always sends: it lists `include` and
  `prompt_cache_key` as unsupported ([Groq's Responses API docs](https://console.groq.com/docs/responses-api#unsupported-features)),
  while Codex 0.170.0 sends `include: ["reasoning.encrypted_content"]` and a `prompt_cache_key` on its first request.
  No live call could prove it works, so Groq is not offered rather than shipped as a preset that likely fails on the
  first message. It returns only with a call that shows Codex running against Groq (no translating adapter).
- **No Cerebras preset.** Cerebras documents Chat Completions only (no Responses endpoint, no Anthropic-compatible
  one), so neither Codex nor Claude Code can use it directly; it waits for an owner decision on a translating gateway.
- **Cloud logins have no Test.** Bedrock and Mantle need SigV4, Vertex a Google access token and Foundry
  over Entra an Azure token; Ferretry signs none of them. The preset says which CLI command checks it.
- **No draft Test.** A login is tested once it is saved, so a key always goes where a saved login sends
  it; the app adds the login first, then offers Test.
- **Clone does not carry a `copilot:` or `opencode:` half yet.** The clone bundle's login descriptor knows `claude:` and `codex:` only, so a z.ai login cloned to another machine arrives without its Copilot and OpenCode halves (Claude Code is unaffected, and OpenCode falls back to the shared variables it always had, plus its preset's one mapped key); add the half there by editing the file or adding the login again. The clone preview does not yet name the omission (the source keeps its halves).
- **The edit view lists a tool half's variables apart.** A tool half (`copilot:`, `opencode:`) is shown and edited as a half of its own (`login.env` `tools`, each variable tagged with its tool), never merged by name with the shared ones, so two halves may name one variable with two secrets and an edit of one half never moves another. A change that names no tool half leaves every tool half as it is; a probe (Test, derived model list) still reads the CLI halves only, so a key a tool half holds is never paired with an address another half sets.
- **OpenCode on your own provider takes the provider's default address.** The half sets the key variable only: a provider models.dev does not know, or a different base URL for one it does, needs an OpenCode provider entry that Ferretry does not write yet (nothing writes a key or an address into `opencode.json`), so the `opencode:` half is offered for providers models.dev lists. The key variable names and the provider ids (`zai-coding-plan`, env `ZHIPU_API_KEY`) are read from models.dev (checked 2026-12-17); an earlier end-to-end OpenCode run reused another login's `ZHIPU_API_KEY`, and none has yet run through this half.
- **GitHub Copilot on your own provider is verified against GitHub's documentation, not a running CLI.** The four variable names and the three provider types (`openai`, `azure`, `anthropic`) are read from GitHub's "Using your own LLM models in GitHub Copilot CLI" and its CLI reference (checked 2026-12-17); Z.ai's preset says it has had no live ferret run. The Test of a z.ai login checks the key against Z.ai, not against Copilot.
- **Quota adapters are separate.** A preset names its quota source; reading it is the usage subsystem's —
  [provider-quotas.md](provider-quotas.md).
- **The retired `*-codex` presets are gone.** `deepseek-codex`, `kimi-codex`, `minimax-codex`,
  `openrouter-codex` and `zai-glm-codex` became the Codex halves of their providers' presets. A login
  that still names one shows "preset not on this machine" (no Test) until it is re-added; what it
  launches with is unchanged, because a login never reads its preset to launch.
- **A runtime with no CLI of its own follows its profile.** On a dual login, a runtime that names no
  `harness` runs the CLI its profile is scoped to, so re-scoping that profile moves the runtime to the
  other CLI at its next launch. Name the `harness` to pin it.
