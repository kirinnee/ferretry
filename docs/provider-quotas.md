# Provider quotas for environment logins

An [environment login](provider-presets.md) shows its real quota or spend in the same places a Claude or
Codex sign-in does: the composer's quota chip, Info › Usage, the logins list, and the usage feed the
Warden and Warden autoMigrate read. This page is the contract for how that number is found.

The code is `packages/daemon/src/lib/usage/provider-quota/`.

## One shape

Every provider maps to one reading (`ProviderQuotaReadingSchema` in `@ferretry/protocol`):

- **windows** — `5h`, `week`, `month`, `key` (an API key's own spending limit) or `tools` (a separate
  tool-call allowance), each with `used`, `limit`, `usedPercent` and `resetsAt` **only when the provider
  said so**, and the `unit` they count (`prompts`, `requests`, `tokens`, `usd`);
- **balance** — money left, `{ amount, currency }`, where that is how the provider bills;
- **spend** — what this machine's own sessions on the login cost this month, from the transcripts;
- **exhausted** — the provider said this login can do no more work now;
- **unverified** — the endpoint or its fields come from community sources, not the provider's docs.

**Missing is unknown, never 0.** A window with no `usedPercent` draws no bar and reads "not measured"; a
login with no reading at all says "usage unknown" and why.

The reading rides on the credential row as `usage.provider`, fills that row's 5-hour and weekly windows
when nothing else measured them, and lays itself over the usage feed's row for every runtime on the login
(`fiveHourPercent`, `weeklyPercent`, `atLimit`, `balance`, `spendUsd`). Failover and the Warden read that row.

## When it is read

When somebody is watching, when a login is new, and on one steady round. Never inference:

- **Watchers**: `GET /v1/fleet/credentials` (the logins list on screen), `GET /v1/usage` (the PWA polls it
  while a quota chip or Info › Usage is showing), the Warden's sweep and auto-migrate. Each asks the
  reader first; the reader reads every environment login whose last attempt is **60 s** old or more, and
  concurrent watchers share one read.
- **Not watchers**: the daemon's unattended usage refresh timer, `GET /usage` and `GET /metrics` (both opt-in, `publicUsageFeed`;
  scraped on someone else's timer). They read the cached readings and ask no provider anything
  (`WatchedUsageFeed.unattended`).
- **A login that was just added or signed in** (`logins.changed` with `added`, and the end of a sign-in): that one login is
  read once, at once, so what is left is known before anybody looks or works. A Claude or Codex sign-in gets its one free
  usage read then. A secret that changes asks the logins whose last reading failed for want of a good key. An edit asks nobody.
- **A login that is switched off is not asked**, whoever looks and whatever round runs: its last number stays. Only a person's own
  press (**Check now**, or **Test** for a login with a key) still asks it.
- **A sign-in shared with the person's terminal** (`store: host`): when a person presses **Check now** or finishes a sign-in, and
  when its login file appears (owner decision 2026-12-23: that token for this read, "only for that"). A ferret cannot press
  Check now here, but it can write a file, so files ask at most once in 10 minutes for each tool, whatever they are called.
  Never by a list, a timer or a start, never a refresh, and an expired sign-in sends nothing. The number is kept by tool, not by login (every
  such login is that one sign-in), each window is shown until it resets, and a read that brings none drops it. GAP: after the
  terminal is signed in to another account, the old account's number stands until the next Check now or its
  reset, and at 100% it holds the login back in `fy recommend`, the runtime picker and the Warden's moves that long. No number comes from a Mac's keychain, a moved home (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), an
  expired sign-in or a company that does not answer, and the row says so.
- **The steady round** (`usage-steady-reads`): with the Warden running, every login with a key is read every 15 s while a
  ferret works on it and hourly while none does. It asks nothing for a Claude or Codex sign-in: those have the round below.
- **The quota clock** (the last group of `logins.health`, every minute): every Claude and Codex sign-in Ferretry holds is read again when its
  number is **15 minutes** old, also while nobody works on it. The oldest number goes first, one login at a time, one free read each, through the
  same door as Check now and the Warden (one request in half a minute for each login; let through are a Check now
  right after a read that brought nothing, and a move, which only another move's read holds, for a minute). A ferret at work brings its
  login's number itself, so that login is not asked. Not the terminal's own sign-in and not a login that is switched off. A maker that
  answers "too often" (429) is left alone as long as its `Retry-After` says in seconds, and at least 15, 30, then 60 minutes.
  **It never renews a key**, so it never starts a harness: a **Claude** login nobody has used since its access key ran out is not asked about,
  its last number stays with its time, and a read comes back by itself once a ferret has used it. Codex is renewed ahead by the
  refresher, so a resting Codex login stays fresh. GAP: how long a Claude access key lives is the maker's to say; Ferretry knows only when the one
  it holds ends.
- **One meaning of a number everywhere** (`quotaNow`, Usage's contract, on Logins' `quotaMeaning`): the side bar, the composer, Info, New ferret,
  the move page and `/metrics` read the usage feed, and the feed reads the login's one record. A window whose refill time has passed shows
  **no number** (not its old percent and not "100% left", since nobody has read it since) and says it has refilled; **at limit ends with the
  window it came from**, so a login that was full and has refilled can be picked for a new ferret and for a move, with the age of its
  reading said. A limit read from a ferret's own screen still adds "at limit" until the time it names.
- **Status says an old number's age on its own row** once it is over an hour old (`Read 3 h ago`), and offers Check now for it. Where the
  key has run out it offers none, since a press could bring nothing: the row says `Read 1 day ago, read again when a ferret uses it`. A login
  that is used up says `Used up, refills …`, and its age is not the page's "Read … ago". An open page (Status, the list of logins,
  a login's own page, Home's Status card) reads its list again when a login changes and, by one rule for all of them (`useListOfNow`), when the list is two minutes
  old, as the side bar does (it asks no maker, the computer answers from its one record); a read that fails is tried again a minute later, and at once when the computer comes back or the tab is shown again. Such a read
  brings numbers and never touches what a person is typing, and the ages on the page go on by themselves.
- **A new number is told once, and every open page reads at that word** (`NumbersTold`, in Logins). A working Claude ferret's status line writes
  its number from another program, so the computer does not see it come. The word therefore goes out where numbers are handed out: the first
  list that carries a number nobody was told of (another whole percent, or another refill time) publishes `logins.changed` with `status`, and
  the side bar, the composer, Info, New ferret, the move page, Status, Logins and Home read again together. The quota clock makes that list
  itself right after a read. The fleet is not planned again at it, and no maker is asked again with a key it
  refused because another login has a new number. A page that is hidden reads when it is shown. The two minutes above stay for a word that was lost. GAP: a
  provider's money (a balance, this month's spend) is not told; it follows with the next read.
- A quota, balance or key-info endpoint answers about the account. Nothing here sends a prompt.

## In which order

1. **The provider's endpoint**, through the outbound holder ([secrets.md](secrets.md)) — the key is put on
   that one request and never handed to the reader.
2. **Transcript × pricing** — the analytics index's equivalent cost of the sessions on the login's runtimes
   since the start of this UTC month. A session with no price is counted as unpriced, so the amount is a
   floor when any were.
3. **Usage unknown**, with the reason: no endpoint and nothing priced, the key refused, the login not allowed
   to read its usage, the key not in the store, a key changed since the last refusal, or the endpoint not answering.

A blip (a timeout, a 5xx, an unreadable reply) keeps the last endpoint reading, with its own `at`; a
refused key, a 403 or a missing key replaces it.

**Refused** is a 401, or the provider's own code for a bad key. The app then says "Key refused" and offers to change
the key. A 403 is not a refusal: the key may be good but not allowed to read usage, or a wall in front of the
provider answered, so it only gets its own quiet reason.

**After a key changes.** When a secret or a login changes, a login that failed for want of a good key is asked again
at the next look, before its 60 seconds or its longer wait after failures are over: at most once in ten seconds for one
login, however many secrets change. Until the provider answers, an older refusal no longer counts as one. A refusal
saved before a restart is treated the same.

**Declared gap — passive headers.** Rate-limit headers on the requests a ferret makes would sit between 1
and 2, but the CLI talks to its provider directly, so the daemon never sees them. There is no proxy.

## Where the key goes

The preset names a source from a closed set; the endpoint, header and reader of each are fixed in code, so
a preset file can only pick one, never name an address. The key is the variable the preset's Test sends,
else the Codex provider's, else the login's only whole `${secret:NAME}`. The endpoint's host must be one the
login already sends its key to, or that host's sibling under the same parent domain — unless the preset is
built in, whose pairing of source and key Ferretry ships.

## The adapters, verified 2026-10-16

| Source               | Endpoint                                                 | Maps to                                                                                    | Docs |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---- |
| `zai-coding-plan`    | `GET api.z.ai/api/monitor/usage/quota/limit`, bare key   | `TOKENS_LIMIT` entries → `5h` (sooner reset) and `week`; `TIME_LIMIT` → `tools`            | M    |
| `minimax-token-plan` | `GET www.minimax.io/v1/token_plan/remains`, Bearer       | `general` model: 5 h and week; `*_usage_count` is what **remains**, so used = total − it   | M    |
| `deepseek-balance`   | `GET api.deepseek.com/user/balance`                      | balance (USD when present, else the first currency); `is_available: false` → exhausted     | H    |
| `moonshot-balance`   | `GET api.moonshot.ai/v1/users/me/balance` (`.cn` in CNY) | `available_balance`                                                                        | H    |
| `openrouter-key`     | `GET openrouter.ai/api/v1/key`                           | `key` window from `usage`/`limit`, `month` from `usage_monthly`, balance `limit_remaining` | H    |
| `litellm-key-info`   | `GET <proxy>/key/info`                                   | `key` window from `spend`/`max_budget`, resets `budget_reset_at`                           | M    |
| `vercel-credits`     | `GET ai-gateway.vercel.sh/v1/credits`                    | balance                                                                                    | M    |
| `transcript-pricing` | —                                                        | spend this month                                                                           | —    |
| `none`               | —                                                        | "A local model has no quota and no bill."                                                  | —    |

**H** the provider's own documentation; **M** community sources only, shown as unverified in the app. The
MiniMax path is the one MiniMax-AI/MiniMax-M2#99 settled on (`api.minimax.io` answers the same route).
