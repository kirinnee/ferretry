## [4.298.1](https://github.com/kirinnee/ferretry/compare/v4.298.0...v4.298.1) (2026-12-29)

### Fixes

* **daemon:** look for a copied conversation by the mark Claude writes into it ([a5ed9c1](https://github.com/kirinnee/ferretry/commit/a5ed9c1e1fcd891793863f0a834f0f21a2716c84))
* **daemon:** refuse a move Claude Code would not go on with ([c4a89c3](https://github.com/kirinnee/ferretry/commit/c4a89c3863b603e67efca5ae8a223bfe8dfd1f3a))
* **warden:** say why a ferret out of quota was not moved, before its jobs are stopped ([cbc6b92](https://github.com/kirinnee/ferretry/commit/cbc6b922ea3126fe954ad31d6fa07339c8572943))

## [4.298.0](https://github.com/kirinnee/ferretry/compare/v4.297.4...v4.298.0) (2026-12-29)

### Features

* **models:** make Opus 5.6 the default Claude model ([c12b405](https://github.com/kirinnee/ferretry/commit/c12b405cd3eef8ea145c08571584ab7d30494c35))

### Fixes

* **daemon:** let messages through that stood stuck in a ferret's box ([863839a](https://github.com/kirinnee/ferretry/commit/863839a719a567af19caa535a1a20796d6eb55a2))
* **daemon:** read no start-up words in a session's own name or status line ([33afeee](https://github.com/kirinnee/ferretry/commit/33afeee7e1685862d7ac92afb816b1b5fcb5176a))
* **models:** keep Claude resellers in one routing family ([3346e50](https://github.com/kirinnee/ferretry/commit/3346e504997f10a0cd9c7b22e01a7a6b62b769dc))
* **onboarding:** give the Homebrew install line the full cask name, the short one is refused on a new Mac ([65c3638](https://github.com/kirinnee/ferretry/commit/65c36385116d50af16cb353250746b0f0ddd101b))
* **onboarding:** install tmux first in the Homebrew steps, a new Mac has none and Ferretry needs it ([ac86b6f](https://github.com/kirinnee/ferretry/commit/ac86b6fc39518014ccc8ce68aef3eb1c765ad699))
* **relay:** carry sixteen client sessions for one daemon ([9c73a3c](https://github.com/kirinnee/ferretry/commit/9c73a3c5afe49c2ddbe984c3e2e92d28cd971771))
* **relay:** carry sixteen client sessions for one daemon ([713544c](https://github.com/kirinnee/ferretry/commit/713544cd6663a3ab66d026e936dbccaa0f3afc91))
* **relay:** do not count a dial refused only for the count [skip ci] ([fae57bf](https://github.com/kirinnee/ferretry/commit/fae57bfe8dbb931babc54b177cc8880e0d7fa8e3))
* **relay:** do not count a dial that was refused only for the count ([2c7b865](https://github.com/kirinnee/ferretry/commit/2c7b8655ee91e7075fdaf50038e282f19a784602))

## [4.297.4](https://github.com/kirinnee/ferretry/compare/v4.297.3...v4.297.4) (2026-12-20)

### Fixes

* **statusline:** a loser whose claim vanished sees the fresh stamp, and adjacent-minute claims back off ([b829308](https://github.com/kirinnee/ferretry/commit/b82930870d3d5b09bca6eeef971bd8539b8cd4ee))
* **statusline:** claim a start by the stamp it replaces and validate every time before arithmetic ([d348dd0](https://github.com/kirinnee/ferretry/commit/d348dd0176b4c91c7dc4469264f1eb75ce10ba62))
* **statusline:** claim the start atomically and derive the window from usage.interval ([7164bfc](https://github.com/kirinnee/ferretry/commit/7164bfc7ff9d3239fa3a5f17b30b71a29fbe6b21))
* **statusline:** forward the usage interval, only the lock owner writes its time, recover malformed and future locks ([055da07](https://github.com/kirinnee/ferretry/commit/055da07fc43e257fe7bca99195c85de80bc09929))
* **statusline:** start fy statusline at most once a minute per credential ([eba84e4](https://github.com/kirinnee/ferretry/commit/eba84e4a52584929fa8664bcb74b5281faf3cb4e))

## [4.297.3](https://github.com/kirinnee/ferretry/compare/v4.297.2...v4.297.3) (2026-12-17)

### Fixes

* **daemon:** answer a ferret's MCP token without projecting its transcript ([#3543](https://github.com/kirinnee/ferretry/issues/3543)) ([0d4c87d](https://github.com/kirinnee/ferretry/commit/0d4c87d72611901e1188a6058f8fa3bcbd0533f2))

## [4.297.2](https://github.com/kirinnee/ferretry/compare/v4.297.1...v4.297.2) (2026-12-16)

### Fixes

* **daemon:** move the terminal server out of the daemon unit so a stop stops no pane ([#3501](https://github.com/kirinnee/ferretry/issues/3501)) ([ef75de5](https://github.com/kirinnee/ferretry/commit/ef75de571cbbcd880f8203902b372cdd79d8485d))
* **daemon:** stop the quadratic send-ledger look that starved fyd's event loop ([#3500](https://github.com/kirinnee/ferretry/issues/3500)) ([1fd1ef5](https://github.com/kirinnee/ferretry/commit/1fd1ef593508765079a60ec56ed1e5db88ab42a6))

## [4.297.1](https://github.com/kirinnee/ferretry/compare/v4.297.0...v4.297.1) (2026-12-16)

### Fixes

* **daemon:** never press Enter at an open structured-question form ([#3446](https://github.com/kirinnee/ferretry/issues/3446)) ([707512d](https://github.com/kirinnee/ferretry/commit/707512d4317c5478c105532b0195d4202b9fb30c))

## [4.297.0](https://github.com/kirinnee/ferretry/compare/v4.296.4...v4.297.0) (2026-12-12)

### Features

* **relay:** the hosted relay can refuse a daemon too old to hibernate ([1d2e6e1](https://github.com/kirinnee/ferretry/commit/1d2e6e1bab1a22a7133d2fe80117dfe434f994af))

## [4.296.4](https://github.com/kirinnee/ferretry/compare/v4.296.3...v4.296.4) (2026-12-12)

### Fixes

* **relay:** an orphaned rendezvous stops waking itself ([613553d](https://github.com/kirinnee/ferretry/commit/613553d72f94e40f4dc91b9e13803aad9f8bc9a2))
* **relay:** let an idle rendezvous hibernate and batch the hosted meter ([f79f158](https://github.com/kirinnee/ferretry/commit/f79f158dc3d10cd220a30b72e28fa971832dc827))
* **relay:** never move a pending alarm later, and retry a meter batch the control object could not take ([50d9f22](https://github.com/kirinnee/ferretry/commit/50d9f220a2fa80eac720642407317cc9324fcf0b))

## [4.296.3](https://github.com/kirinnee/ferretry/compare/v4.296.2...v4.296.3) (2026-12-11)

### Fixes

* **relay:** turn off Workers observability logs (cost) ([#3172](https://github.com/kirinnee/ferretry/issues/3172)) ([054f8e2](https://github.com/kirinnee/ferretry/commit/054f8e2bc4eeb97384e2311b77d0c511a3a76b92))

## [4.296.2](https://github.com/kirinnee/ferretry/compare/v4.296.1...v4.296.2) (2026-12-05)

### Fixes

* **daemon:** check the session inside its lane, guard the other stale-id writers, bound the failure log ([4e9a5e7](https://github.com/kirinnee/ferretry/commit/4e9a5e72fe902d4e81cb1499a6e7a1fdc1d7dcaa))
* **daemon:** no revive for a configless session, guard the agenda nudge, scrub paths from the failure log ([c25b59e](https://github.com/kirinnee/ferretry/commit/c25b59e143cfede6c760ed7332f6ad4cfcbe448a))
* **daemon:** stop the memory watcher re-creating gone sessions; one ghost can no longer fail every start ([acaa71d](https://github.com/kirinnee/ferretry/commit/acaa71d7316aa7d43eb92d4a6207254fc3b0f25b))
* **daemon:** the timer-driven send tracker's journal never creates a session ([eda29db](https://github.com/kirinnee/ferretry/commit/eda29db49cfa34a4d96d6e2075fa0bc48fe904d4))

## [4.296.1](https://github.com/kirinnee/ferretry/compare/v4.296.0...v4.296.1) (2026-12-05)

### Fixes

* **board:** seed a new PR link from the look that knows the release ([2c34f3a](https://github.com/kirinnee/ferretry/commit/2c34f3aa9991a90a792c4736ce8828d6aa45b1f7))
* **board:** stop rewriting merged and closed PR cards to refresh polledAt ([c037d81](https://github.com/kirinnee/ferretry/commit/c037d816565c2e159ad9d4a712bcd5f6280a7ee1))
* **fleet:** keep the credential walk asynchronous, as the daemon's IO rule requires ([178bea6](https://github.com/kirinnee/ferretry/commit/178bea6bd151bdf15c057ed051d13132f3571c01))
* **fleet:** read a reused credential listing again in full every minute ([ab45a9a](https://github.com/kirinnee/ferretry/commit/ab45a9af00ca8acaac87eb00e256076cb8152f78))
* **fleet:** reuse credential folder listings only under an unchanged mount table ([21bebcd](https://github.com/kirinnee/ferretry/commit/21bebcd902b9d7519e24fe93649da4c096b27b34))
* **fleet:** reuse unchanged credential folder listings in the source fence ([4308f08](https://github.com/kirinnee/ferretry/commit/4308f08c3ae40a72bf94b1109ab08c4de9991bb3))

### Performance

* **fleet:** stat a pinned credential tree synchronously ([189e5ae](https://github.com/kirinnee/ferretry/commit/189e5ae807014f8eb0a49365a8f2f7cf40e9ce4e))

## [4.296.0](https://github.com/kirinnee/ferretry/compare/v4.295.1...v4.296.0) (2026-12-05)

### Features

* **models:** add MiniMax-M4 to the MiniMax model list ([#2775](https://github.com/kirinnee/ferretry/issues/2775)) ([8475d49](https://github.com/kirinnee/ferretry/commit/8475d4925953ce60e3e9a1c814f24bcfe178ee5b))

## [4.295.1](https://github.com/kirinnee/ferretry/compare/v4.295.0...v4.295.1) (2026-11-28)

### Fixes

* **fleet:** close remote catalogue leaks and protect refused drafts ([30fcd1c](https://github.com/kirinnee/ferretry/commit/30fcd1cb8f05c957becba9b2c7a396978dd3f77c))
* **fleet:** discard unavailable edits and refuse remote empty overwrites ([144c30e](https://github.com/kirinnee/ferretry/commit/144c30e2ece2bb2c8473855ed7316d0744fbcdd3))
* **fleet:** mask complete vault keys before identifier exemptions ([5e4f86c](https://github.com/kirinnee/ferretry/commit/5e4f86ca09ba5640dee74135c75f7935468205d6))
* **fleet:** never serve a moved or out-of-root credential to remote devices ([4409cc6](https://github.com/kirinnee/ferretry/commit/4409cc6cabd96f8aae5ea98fa92a72492e3ee34c))
* **fleet:** preserve environment and versioned model paths ([be6d066](https://github.com/kirinnee/ferretry/commit/be6d066d702e4269f188990b40ac5793a378bd28))
* **fleet:** preserve public component references and boot construction order ([8619ba5](https://github.com/kirinnee/ferretry/commit/8619ba52dfa9c145db9388ab67f38ff39f4f8c34))
* **fleet:** preserve sealed field redaction in remote resolved values ([a45817b](https://github.com/kirinnee/ferretry/commit/a45817b5d30f593698ba819b0b171b96185ffd46))
* **fleet:** preserve whole-word masking before path scans ([4a53fd8](https://github.com/kirinnee/ferretry/commit/4a53fd8567e03b63efc60b5b608116b554666fec))
* **fleet:** redact remote fixed-layer override values ([0f6fd8e](https://github.com/kirinnee/ferretry/commit/0f6fd8ee1400741d4b28253d70eb57a47589b12f))
* **fleet:** refuse masked settings writeback and inline flag leaks ([951eb86](https://github.com/kirinnee/ferretry/commit/951eb86ed57a322ed162e72f187a70fdcb3b640e))
* **fleet:** scan encoded spans before image and path exemptions ([828f7d9](https://github.com/kirinnee/ferretry/commit/828f7d9267c668825451490f8381b3800c36e23a))
* **fleet:** scan secret material before preserving paths ([184ba76](https://github.com/kirinnee/ferretry/commit/184ba76fc73e5f42dce3a671efc6ae5f98b78be6))

## [4.295.0](https://github.com/kirinnee/ferretry/compare/v4.294.3...v4.295.0) (2026-11-25)

### Features

* **connector:** say how to connect again on every sign-in dead end ([080f56f](https://github.com/kirinnee/ferretry/commit/080f56f151df20ca0380d1db795548cd5e140983))

### Fixes

* **connector:** keep the unreachable-race throw on one line for the 100% gate ([b0b3fb8](https://github.com/kirinnee/ferretry/commit/b0b3fb855429134148f618db56e1f87df2aaf131))
* **connector:** one reconnect hint on every invalid_client, drop the off page ([bbf2f4c](https://github.com/kirinnee/ferretry/commit/bbf2f4c29843045d09226afa13f0640c102d4bf1))

## [4.294.3](https://github.com/kirinnee/ferretry/compare/v4.294.2...v4.294.3) (2026-11-25)

### Fixes

* **connector:** judge the client success budget after the reuse decision ([ff0f7be](https://github.com/kirinnee/ferretry/commit/ff0f7bebe2f9ef37abbdbf372feb3f7371ade704))
* **connector:** make the refresh-token retry window one-shot ([85a97a5](https://github.com/kirinnee/ferretry/commit/85a97a57a0e9c268e064cb78c62bf51d00b51f67))
* **connector:** remember the superseded pair and mark retryable rotations ([e37bec5](https://github.com/kirinnee/ferretry/commit/e37bec557b8e4201013c27db07256750fee6f49c))

## [4.294.2](https://github.com/kirinnee/ferretry/compare/v4.294.1...v4.294.2) (2026-11-25)

### Fixes

* **mcp:** fy mcp token presents only the ferret's own session credential ([376450d](https://github.com/kirinnee/ferretry/commit/376450d0268ba1ecf6d26f32ad10b5e98092660f))
* **mcp:** keep signed-in MCP tokens fresh in running Claude ferrets ([0eeff43](https://github.com/kirinnee/ferretry/commit/0eeff434eac975b527fa6a6e49a9f9775029ab83))
* **mcp:** token route needs the ferret's own session credential; renew only the asked-for server ([cf5502d](https://github.com/kirinnee/ferretry/commit/cf5502db1b4c6e8692a947ec23f2391a3eff09a5))

## [4.294.1](https://github.com/kirinnee/ferretry/compare/v4.294.0...v4.294.1) (2026-11-25)

### Fixes

* **daemon:** stop the Warden's pricing from stalling the event loop ([17245ba](https://github.com/kirinnee/ferretry/commit/17245baa81c8f1549771875386c685e9c6dbfc78))

## [4.294.0](https://github.com/kirinnee/ferretry/compare/v4.293.0...v4.294.0) (2026-11-25)

### Features

* **connector:** serve the connector over the built-in tunnel, switched on in the app ([593284e](https://github.com/kirinnee/ferretry/commit/593284ed1f71413fe12e9543a994bac1981958d6))

### Fixes

* **connector:** epoch-gate in-flight requests, keep grants revocable beside a damaged block ([f31ad94](https://github.com/kirinnee/ferretry/commit/f31ad9482c5cff348da7787751f1e2d29ff4dac4))
* **connector:** gate the connector on its switch, keep grants revocable while off ([ddad0d9](https://github.com/kirinnee/ferretry/commit/ddad0d90fd3f7bfcbbfc601a9166ac76e784deaf))

## [4.293.0](https://github.com/kirinnee/ferretry/compare/v4.292.0...v4.293.0) (2026-11-25)

### Features

* **connector:** read an agenda item in full and snooze it from Claude ([3a381a5](https://github.com/kirinnee/ferretry/commit/3a381a57ffebdb3aba5ea0e22e48ca1d72eef856))

### Fixes

* **connector:** clean before cutting, one open predicate, exact snooze titles, enforced read cap ([d66a6df](https://github.com/kirinnee/ferretry/commit/d66a6dfea4d6aa1e68796ba089b54848bb7f82f5))
* **connector:** say get_attention is the one long answer in the server instructions ([9295d98](https://github.com/kirinnee/ferretry/commit/9295d98a4b02c273824d2a7fdc9eb1a27c55dbdf))

## [4.292.0](https://github.com/kirinnee/ferretry/compare/v4.291.23...v4.292.0) (2026-11-24)

### Features

* **connector:** Claude connector panel in the app ([43724f9](https://github.com/kirinnee/ferretry/commit/43724f9670247afb437c769359d9a992fb728401))
* **connector:** implement owner-approved OAuth authority ([6e7446c](https://github.com/kirinnee/ferretry/commit/6e7446c39ea68d69d21a24bb73b2e71b8b792ff3))
* **connector:** listener surface, in-process dispatch, config block and connector actor ([78e2ccf](https://github.com/kirinnee/ferretry/commit/78e2ccf61e54a80d1dbdb7cf788756348d7cb24d))
* **connector:** owner routes, approve-connector step-up and fy connector ([e8a87a0](https://github.com/kirinnee/ferretry/commit/e8a87a013898f39cb6a337f10e7c37c1a792d662))
* **connector:** security-log events and the connected-app actor ([97813ee](https://github.com/kirinnee/ferretry/commit/97813ee34c4e11b441d4b15a784eecabd6659f6e))
* **connector:** serve /mcp on the connector listener, forwarding only the request id ([6b4c2a6](https://github.com/kirinnee/ferretry/commit/6b4c2a6983ce9f9bbd627b257d43b5eeaa776d96))
* **connector:** the /mcp endpoint and the nine tools ([c683a52](https://github.com/kirinnee/ferretry/commit/c683a52951b122ea1cb48860358cc0932da1fbd2))
* **connector:** wire the connector module, owner routes and listener into the daemon ([ee71147](https://github.com/kirinnee/ferretry/commit/ee71147212eec99bb38abf5e19326dc5501b3cd0))

### Fixes

* **connector:** attribute connector acts in the security log, mask live host tokens, say the truth about shell and restart ([2074b47](https://github.com/kirinnee/ferretry/commit/2074b47739af32e94a9b2ad391be81074f7a628c))
* **connector:** attribute fy connector acts to this computer's fy ([0639620](https://github.com/kirinnee/ferretry/commit/0639620dada415f45a1fbc3caea2c2d9ab291a92))
* **connector:** clamp an over-long output request to the cap instead of refusing it ([4f0a82b](https://github.com/kirinnee/ferretry/commit/4f0a82bf9fad84249cf18402d2f68d986f1d3b6d))
* **connector:** isolate OAuth abuse limits per source and keep public reads off the write queue ([70818d9](https://github.com/kirinnee/ferretry/commit/70818d94835dd99245e75f09ecbfd760687e0b3d))
* **connector:** keep global ceilings, bound refresh digests, allow a lost-response retry ([a05b82c](https://github.com/kirinnee/ferretry/commit/a05b82c8b59fbc959ac098d154d7b57bc829c975))
* **connector:** say the connector is on only once its listener is bound ([c353283](https://github.com/kirinnee/ferretry/commit/c3532835bc861823f5349c889151c9f72d711bd5))
* **connector:** the tools refuse owner-only items, honour a named ferret, find the same ferret on retry and record how a write ended ([22a39a2](https://github.com/kirinnee/ferretry/commit/22a39a279af6c996377d7420d3f1c330b0d6aee0))
* **connector:** tools arrive governed, so passkey-gated acts and grants apply at the boundary ([c4399aa](https://github.com/kirinnee/ferretry/commit/c4399aa23f6bd0d832288c7ad86797baab961e75))

## [4.291.23](https://github.com/kirinnee/ferretry/compare/v4.291.22...v4.291.23) (2026-11-24)

### Fixes

* **daemon:** refuse a Claude start effort Claude does not take before launch ([4ca17fb](https://github.com/kirinnee/ferretry/commit/4ca17fbf1c8820dec466e0a2c9db2aca20768c5c))
* **daemon:** start Claude at its effort via --effort instead of typing /effort ([8397b26](https://github.com/kirinnee/ferretry/commit/8397b264fb3b9f02a4a380978f05530d5290bc97))

## [4.291.22](https://github.com/kirinnee/ferretry/compare/v4.291.21...v4.291.22) (2026-11-23)

### Fixes

* **daemon:** count 'pin' only as a word of its own in password signals ([feadbbf](https://github.com/kirinnee/ferretry/commit/feadbbf7bb3fb8c99a5e8e80c761b6c18e147abe))
* **daemon:** count pin ending a name (userPIN, cardpin) as a password signal ([3a1163f](https://github.com/kirinnee/ferretry/commit/3a1163f13946a59dab88aa038c0ba3b345c1c228))
* **daemon:** keep PIN-like fields secret and mask reformatted card numbers ([6ed01b7](https://github.com/kirinnee/ferretry/commit/6ed01b708c6fa174cceb429c9c2463377764e2b8))
* **daemon:** password signals and requested secrets always win over one-time-code ([87a30e6](https://github.com/kirinnee/ferretry/commit/87a30e69550ae8a1a94cccd90f21376e8144cfb7))
* **input:** drop the dead lock engine, restore value-level tests, prompt back under its size budget ([4fe1d31](https://github.com/kirinnee/ferretry/commit/4fe1d31e17637e7b9e76694ca93fa1aaf5abc25b))
* **input:** journal-first outcomes, page evidence for codes, same-lineage re-find, no surface hold for grant cleanup, value-level picture protection ([3e80194](https://github.com/kirinnee/ferretry/commit/3e801944454a50efaed4c999c694bbac158a909e))
* **input:** no lock after typing, codes are codes, re-rendered fields typed at once ([512cb64](https://github.com/kirinnee/ferretry/commit/512cb6455922920ac00f2099cd088fbc4f23dea2))

## [4.291.21](https://github.com/kirinnee/ferretry/compare/v4.291.20...v4.291.21) (2026-11-23)

### Fixes

* **daemon:** re-read a damaged agenda when its history changes; bound said-failure trackers ([1dbc9d5](https://github.com/kirinnee/ferretry/commit/1dbc9d56200aa1e89f067bfc374b904a3a6d610c))
* **daemon:** remember a damaged agenda ledger by file identity and say it once ([6eeab86](https://github.com/kirinnee/ferretry/commit/6eeab86dd5469efd748a358cbfbe5979bf5e4cd5))

## [4.291.20](https://github.com/kirinnee/ferretry/compare/v4.291.19...v4.291.20) (2026-11-22)

### Fixes

* stop full-journal index rewrites and the chat's agenda read storm ([#2302](https://github.com/kirinnee/ferretry/issues/2302)) ([7b1f1fc](https://github.com/kirinnee/ferretry/commit/7b1f1fcd8d0cfb5f69c2a5095b151ced7a82624d))

## [4.291.19](https://github.com/kirinnee/ferretry/compare/v4.291.18...v4.291.19) (2026-11-16)

### Fixes

* **daemon:** parse a session's queue log once, and back off an unreadable screen ([#1673](https://github.com/kirinnee/ferretry/issues/1673)) ([877ed1f](https://github.com/kirinnee/ferretry/commit/877ed1fa5f7a0d1e34dd842d122a79089ec3e9a6))

## [4.291.18](https://github.com/kirinnee/ferretry/compare/v4.291.17...v4.291.18) (2026-11-14)

### Fixes

* **browser:** scope the pairing guard to pages that can reach each other ([#1598](https://github.com/kirinnee/ferretry/issues/1598)) ([46f12ed](https://github.com/kirinnee/ferretry/commit/46f12ed571a1f4a3fc98bf4c1f18b87587ec9a74))

## [4.291.17](https://github.com/kirinnee/ferretry/compare/v4.291.16...v4.291.17) (2026-11-14)

### Fixes

* **browser:** refuse agent reads of a screen showing a live pairing code ([#1597](https://github.com/kirinnee/ferretry/issues/1597)) ([547ac82](https://github.com/kirinnee/ferretry/commit/547ac82f6abcccb78df2ddb0f6706d1582ea1d82))

## [4.291.16](https://github.com/kirinnee/ferretry/compare/v4.291.15...v4.291.16) (2026-11-13)

### Fixes

* **browser:** hide pairing codes in every browser tool result ([#1596](https://github.com/kirinnee/ferretry/issues/1596)) ([9c6a33b](https://github.com/kirinnee/ferretry/commit/9c6a33b5ecf1e77676c0618e099d1f1b7f651822)), closes [#v1](https://github.com/kirinnee/ferretry/issues/v1) [#v1](https://github.com/kirinnee/ferretry/issues/v1)

## [4.291.15](https://github.com/kirinnee/ferretry/compare/v4.291.14...v4.291.15) (2026-11-13)

### Fixes

* **daemon:** retry the hosted relay lookup after a failed boot-time read ([#1595](https://github.com/kirinnee/ferretry/issues/1595)) ([21b469d](https://github.com/kirinnee/ferretry/commit/21b469d165870392634a17d07aabb1ddaea5f604))

## [4.291.14](https://github.com/kirinnee/ferretry/compare/v4.291.13...v4.291.14) (2026-11-13)

### Fixes

* **pwa:** serve every app route from /app/ so a first-time browser can pair ([#1594](https://github.com/kirinnee/ferretry/issues/1594)) ([8f1b478](https://github.com/kirinnee/ferretry/commit/8f1b4782f5d3a397c7646188c43082be4d350b17))

## [4.291.13](https://github.com/kirinnee/ferretry/compare/v4.291.12...v4.291.13) (2026-11-12)

### Fixes

* **daemon:** regenerate an unreadable fleet manifest instead of refusing every start ([#1593](https://github.com/kirinnee/ferretry/issues/1593)) ([dd9e63b](https://github.com/kirinnee/ferretry/commit/dd9e63b26082f475191e19d6625929035863d34a))

## [4.291.12](https://github.com/kirinnee/ferretry/compare/v4.291.11...v4.291.12) (2026-11-12)

### Fixes

* **fleet:** let project .claude settings win over a login's env again ([#1592](https://github.com/kirinnee/ferretry/issues/1592)) ([4ac1dcd](https://github.com/kirinnee/ferretry/commit/4ac1dcd8bac8f069c62e2fce3419a78db5cbc9c8))

## [4.291.11](https://github.com/kirinnee/ferretry/compare/v4.291.10...v4.291.11) (2026-11-12)

### Fixes

* **ci:** accept GoReleaser's multi-line conflicts_with in the cask contract ([#1591](https://github.com/kirinnee/ferretry/issues/1591)) ([c396402](https://github.com/kirinnee/ferretry/commit/c3964024794f8e2523ad4402ed38bfedf137d362))

## [4.291.10](https://github.com/kirinnee/ferretry/compare/v4.291.9...v4.291.10) (2026-11-12)

### Fixes

* **fleet:** pin only a login's claude.env so project settings win by default ([#1590](https://github.com/kirinnee/ferretry/issues/1590)) ([ac97c73](https://github.com/kirinnee/ferretry/commit/ac97c73c468e5e7bd1ee95bd15ad1adc6477f5e4))
* **update:** require migration before moving to a new major ([#1589](https://github.com/kirinnee/ferretry/issues/1589)) ([876764a](https://github.com/kirinnee/ferretry/commit/876764a0dec7bb8fb7933bf6a8c71cec0e87811b))

## [4.291.9](https://github.com/kirinnee/ferretry/compare/v4.291.8...v4.291.9) (2026-11-11)

### Fixes

* **fleet:** a profile's third-party model set applies; a move keeps only a picked model ([#1586](https://github.com/kirinnee/ferretry/issues/1586)) ([178624e](https://github.com/kirinnee/ferretry/commit/178624ecf7891b9ccacf35013ae01ee593c1a79d))
* **fleet:** pin a login's literal env so a repo's .claude settings cannot blank it ([#1587](https://github.com/kirinnee/ferretry/issues/1587)) ([afec015](https://github.com/kirinnee/ferretry/commit/afec015e344b4ff305dd65eb948f196258c5cd26))

## [4.291.8](https://github.com/kirinnee/ferretry/compare/v4.291.7...v4.291.8) (2026-11-11)

### Fixes

* **fleet:** make launcher guards parse under every POSIX shell ([#1585](https://github.com/kirinnee/ferretry/issues/1585)) ([b7c4566](https://github.com/kirinnee/ferretry/commit/b7c45665b849a7e852433a0d2f1c02bd88a61a86))

## [4.291.7](https://github.com/kirinnee/ferretry/compare/v4.291.6...v4.291.7) (2026-11-11)

### Fixes

* **daemon:** stop board reads thrashing the session document cache ([#1584](https://github.com/kirinnee/ferretry/issues/1584)) ([f9108fb](https://github.com/kirinnee/ferretry/commit/f9108fbf467b5dc3c6204d439028dfd6e180fd5b))

## [4.291.6](https://github.com/kirinnee/ferretry/compare/v4.291.5...v4.291.6) (2026-11-11)

### Fixes

* **daemon:** index the board once per GitHub watch tick ([#1582](https://github.com/kirinnee/ferretry/issues/1582)) ([58cd647](https://github.com/kirinnee/ferretry/commit/58cd647ae654b487e06dd7bba5113c4cfcfb46c8))
* **daemon:** stop a compaction from stranding sends and pinning the turn at working ([#1583](https://github.com/kirinnee/ferretry/issues/1583)) ([40fa77d](https://github.com/kirinnee/ferretry/commit/40fa77d712b430fe1e0d319f197b586c2e225709))

## [4.291.5](https://github.com/kirinnee/ferretry/compare/v4.291.4...v4.291.5) (2026-11-06)

### Performance

* **daemon,pwa:** page the session queue read and stop polling it every tick ([#1572](https://github.com/kirinnee/ferretry/issues/1572)) ([c78e04f](https://github.com/kirinnee/ferretry/commit/c78e04f6c5548d30b057909274d87db693f9118b))

## [4.291.4](https://github.com/kirinnee/ferretry/compare/v4.291.3...v4.291.4) (2026-11-06)

### Fixes

* **daemon:** finish sends left typed in a ferret's box (&B153) ([#1577](https://github.com/kirinnee/ferretry/issues/1577)) ([0784b06](https://github.com/kirinnee/ferretry/commit/0784b062cc238513455e2f6f20ebddff57b71063)), closes [#30](https://github.com/kirinnee/ferretry/issues/30) [#N](https://github.com/kirinnee/ferretry/issues/N)

## [4.291.3](https://github.com/kirinnee/ferretry/compare/v4.291.2...v4.291.3) (2026-11-06)

### Performance

* **agenda:** serve resolved list items as headers ([#1555](https://github.com/kirinnee/ferretry/issues/1555)) ([125635d](https://github.com/kirinnee/ferretry/commit/125635d45749e11e5868f05190035336386fd14f))

## [4.291.2](https://github.com/kirinnee/ferretry/compare/v4.291.1...v4.291.2) (2026-11-06)

### Fixes

* **daemon:** refuse machine agenda aliases on session routes ([#1559](https://github.com/kirinnee/ferretry/issues/1559)) ([f4036a2](https://github.com/kirinnee/ferretry/commit/f4036a2b574c76172a34fc0d3a45c6716fb805da))

## [4.291.1](https://github.com/kirinnee/ferretry/compare/v4.291.0...v4.291.1) (2026-11-06)

### Performance

* **pwa:** coalesce session and agenda list refetches ([#1549](https://github.com/kirinnee/ferretry/issues/1549)) ([84aa937](https://github.com/kirinnee/ferretry/commit/84aa9372870620b0ceb8cd838056f7cc80154fcd))

## [4.291.0](https://github.com/kirinnee/ferretry/compare/v4.290.2...v4.291.0) (2026-11-06)

### Features

* **daemon:** convert host/port/relay into carriers once at boot ([#1541](https://github.com/kirinnee/ferretry/issues/1541)) ([e045b23](https://github.com/kirinnee/ferretry/commit/e045b23ef305975fcbe8f13dbfcb0a2b27f03cae))

## [4.290.2](https://github.com/kirinnee/ferretry/compare/v4.290.1...v4.290.2) (2026-11-06)

### Performance

* **daemon:** count tunnel route bytes and avoid repeated answer encoding ([#1537](https://github.com/kirinnee/ferretry/issues/1537)) ([46c4329](https://github.com/kirinnee/ferretry/commit/46c432939242cba89e62b42a25fefbc086beb639))
* **session:** retire resolved transcript baselines ([#1538](https://github.com/kirinnee/ferretry/issues/1538)) ([3997f9c](https://github.com/kirinnee/ferretry/commit/3997f9c762dcbf24708f019499fd3631ddedd024))

## [4.290.1](https://github.com/kirinnee/ferretry/compare/v4.290.0...v4.290.1) (2026-11-06)

### Fixes

* **daemon:** show the CPU weights the kernel holds for the daemon and voice in status ([#1533](https://github.com/kirinnee/ferretry/issues/1533)) ([dfcd156](https://github.com/kirinnee/ferretry/commit/dfcd1563de8e91aa38720d385e9f921d6ac2d6ff))

## [4.290.0](https://github.com/kirinnee/ferretry/compare/v4.289.0...v4.290.0) (2026-11-06)

### Features

* **daemon:** archive finished autonomous sessions out of the live set ([#1523](https://github.com/kirinnee/ferretry/issues/1523)) ([3b7cc70](https://github.com/kirinnee/ferretry/commit/3b7cc7050fa8f4eb03fbf516a38bd6832522fe6d))

## [4.289.0](https://github.com/kirinnee/ferretry/compare/v4.288.0...v4.289.0) (2026-11-06)

### Features

* **board:** clashing work waits its turn (&I38) ([#1531](https://github.com/kirinnee/ferretry/issues/1531)) ([fb78a95](https://github.com/kirinnee/ferretry/commit/fb78a959f3537955f790ba068f129419cbe6724a))

## [4.288.0](https://github.com/kirinnee/ferretry/compare/v4.287.1...v4.288.0) (2026-11-06)

### Features

* **daemon:** limit ferrets by default, sized from what the user may spend ([#1517](https://github.com/kirinnee/ferretry/issues/1517)) ([e3b1d94](https://github.com/kirinnee/ferretry/commit/e3b1d941d76b1e281b0e7302d86246cce20f1515))

## [4.287.1](https://github.com/kirinnee/ferretry/compare/v4.287.0...v4.287.1) (2026-11-06)

### Fixes

* **daemon:** serve terminal rename as PATCH, the method the app sends ([#1526](https://github.com/kirinnee/ferretry/issues/1526)) ([8659e25](https://github.com/kirinnee/ferretry/commit/8659e25b75219955344a301def0320bcc4c11621))

## [4.287.0](https://github.com/kirinnee/ferretry/compare/v4.286.0...v4.287.0) (2026-11-06)

### Features

* **pwa:** hide waiting messages from the chat; show send times on the queue page (F955) ([#1493](https://github.com/kirinnee/ferretry/issues/1493)) ([82fb39c](https://github.com/kirinnee/ferretry/commit/82fb39c08fdcf4789673fe02d1b46227bc99088f)), closes [#1496](https://github.com/kirinnee/ferretry/issues/1496)

### Fixes

* **daemon:** keep the event loop off the disk and off whole-fleet renders ([#1516](https://github.com/kirinnee/ferretry/issues/1516)) ([d44379b](https://github.com/kirinnee/ferretry/commit/d44379b2472539a6484d97b2279fb974c5c9af33))

## [4.286.0](https://github.com/kirinnee/ferretry/compare/v4.285.1...v4.286.0) (2026-11-06)

### Features

* **pwa:** auto-read replies aloud when a turn ends (F137 slice 2) ([#1491](https://github.com/kirinnee/ferretry/issues/1491)) ([6884539](https://github.com/kirinnee/ferretry/commit/6884539157768a6050d08eb69804a6d47f22dc43))

## [4.285.1](https://github.com/kirinnee/ferretry/compare/v4.285.0...v4.285.1) (2026-11-06)

### Performance

* **cli:** load only the command group a long-lived fy needs ([#1520](https://github.com/kirinnee/ferretry/issues/1520)) ([fa27b1e](https://github.com/kirinnee/ferretry/commit/fa27b1edd87aee92266e6df978cff04ded259f67))

## [4.285.0](https://github.com/kirinnee/ferretry/compare/v4.284.0...v4.285.0) (2026-11-06)

### Features

* **daemon:** save svg and html pictures as daemon files (render store, F959 slice 2) ([#1485](https://github.com/kirinnee/ferretry/issues/1485)) ([5a6f295](https://github.com/kirinnee/ferretry/commit/5a6f295618cb272dcd2c9c7cb8d1a7337d557ce8))

### Fixes

* **board:** ferret jobs become owner cards; adopt orphaned cards ([#1490](https://github.com/kirinnee/ferretry/issues/1490)) ([36fe336](https://github.com/kirinnee/ferretry/commit/36fe336d6adbdc34ecf53246437da6d8b6d56217))
* **pwa:** make the Queue page readable ([#1496](https://github.com/kirinnee/ferretry/issues/1496)) ([f144c3f](https://github.com/kirinnee/ferretry/commit/f144c3f35c7e38497f68b96216dda3d7472fa944))
* **pwa:** open the Inbox quote menu at the selection ([#1468](https://github.com/kirinnee/ferretry/issues/1468)) ([6c83a04](https://github.com/kirinnee/ferretry/commit/6c83a043be72b60a9a07360f8c1f64b9628315ea))
* **send:** never stall a queue behind a hand-over that gave up before its first key ([#1444](https://github.com/kirinnee/ferretry/issues/1444)) ([b78323f](https://github.com/kirinnee/ferretry/commit/b78323fa3895e1973a2919a47421ca464745af91))

## [4.284.0](https://github.com/kirinnee/ferretry/compare/v4.283.1...v4.284.0) (2026-11-06)

### Features

* **daemon:** show how long a harness took to start ([#1504](https://github.com/kirinnee/ferretry/issues/1504)) ([0f03c35](https://github.com/kirinnee/ferretry/commit/0f03c35efedbf64e461e0f0d87cf72fb9ef0c6c6))
* **pwa:** read an assistant reply aloud (F137 slice 1) ([#1488](https://github.com/kirinnee/ferretry/issues/1488)) ([5cf56b1](https://github.com/kirinnee/ferretry/commit/5cf56b131950d1c2867da54b28273b3b34a923a9))
* **pwa:** update review sheet and screenshot harness for re-copy ([#1480](https://github.com/kirinnee/ferretry/issues/1480)) ([173f762](https://github.com/kirinnee/ferretry/commit/173f762d3189937db6c61744762dd62a7da8fd33)), closes [#1482](https://github.com/kirinnee/ferretry/issues/1482)

### Fixes

* **cli:** run the daemon on one GC marker so a worker thread cannot wedge ([#1509](https://github.com/kirinnee/ferretry/issues/1509)) ([f668ab4](https://github.com/kirinnee/ferretry/commit/f668ab4a82577b8f672ef64830d7b3ff97bc9f75))
* **pwa:** load map tiles in anonymous cors mode ([#1507](https://github.com/kirinnee/ferretry/issues/1507)) ([855d57b](https://github.com/kirinnee/ferretry/commit/855d57bedc2372f3f501a4d6ebc389a65606a0b7))

## [4.283.1](https://github.com/kirinnee/ferretry/compare/v4.283.0...v4.283.1) (2026-11-05)

### Fixes

* **daemon:** start Codex at its reasoning level instead of typing /model ([#1498](https://github.com/kirinnee/ferretry/issues/1498)) ([03afd43](https://github.com/kirinnee/ferretry/commit/03afd43e9f98fce933e2430d7f2d41066f8e21dd))

## [4.283.0](https://github.com/kirinnee/ferretry/compare/v4.282.0...v4.283.0) (2026-11-05)

### Features

* **pwa:** pick the fastest safe speech path per device, finish a take early, and measure it (F137 3b) ([#1495](https://github.com/kirinnee/ferretry/issues/1495)) ([444c44e](https://github.com/kirinnee/ferretry/commit/444c44e7d43aadb1662fd6234a7d658a9c8e3ca3))

## [4.282.0](https://github.com/kirinnee/ferretry/compare/v4.281.0...v4.282.0) (2026-11-05)

### Features

* **clone:** merge repeat-copy settings key by key ([#1482](https://github.com/kirinnee/ferretry/issues/1482)) ([9d01d27](https://github.com/kirinnee/ferretry/commit/9d01d27ce296099d79cfecff06e5776b0a6b6ce0))
* **fleet:** offer a newer API key from the source, replacing only what is named ([#1476](https://github.com/kirinnee/ferretry/issues/1476)) ([7d58a8f](https://github.com/kirinnee/ferretry/commit/7d58a8f461649b9bb775fe2541785c98d7ab027b))

## [4.281.0](https://github.com/kirinnee/ferretry/compare/v4.280.0...v4.281.0) (2026-11-05)

### Features

* **pwa:** voice turn endpointer, shared energy math and noise measurements (F137 s3) ([#1489](https://github.com/kirinnee/ferretry/issues/1489)) ([fef1b15](https://github.com/kirinnee/ferretry/commit/fef1b159c73d88eb59bbb387f7111e815326cfa5))

## [4.280.0](https://github.com/kirinnee/ferretry/compare/v4.279.0...v4.280.0) (2026-11-05)

### Features

* **cli:** fy machine clone updates by default, diff --dry-run, choice flags, --forget ([#1478](https://github.com/kirinnee/ferretry/issues/1478)) ([b3aa97f](https://github.com/kirinnee/ferretry/commit/b3aa97fa4b2556a334c0b76c242e345541d73b8f))
* **insights:** show a query as one result or as a trend over time ([#1475](https://github.com/kirinnee/ferretry/issues/1475)) ([7bf5987](https://github.com/kirinnee/ferretry/commit/7bf598770a91f8b88dd7ffcc0fcb02a0a443fa24))

## [4.279.0](https://github.com/kirinnee/ferretry/compare/v4.278.0...v4.279.0) (2026-11-05)

### Features

* **fleet:** three-way clone update planner, review route, clone.import update ([#1386](https://github.com/kirinnee/ferretry/issues/1386)) ([b4edfc0](https://github.com/kirinnee/ferretry/commit/b4edfc0abb6a862ce15a8fcebff0dff83e0a2366)), closes [#F544](https://github.com/kirinnee/ferretry/issues/F544) [#F544](https://github.com/kirinnee/ferretry/issues/F544) [#1383](https://github.com/kirinnee/ferretry/issues/1383) [#1383](https://github.com/kirinnee/ferretry/issues/1383)
* **insights:** count Insights days in a time zone the reader picks ([#1471](https://github.com/kirinnee/ferretry/issues/1471)) ([e0e361e](https://github.com/kirinnee/ferretry/commit/e0e361e6070dd8d49aeb95e155cd8003652d829a))

### Fixes

* **analytics:** name each machine and what to do when a fleet query fails (B149) ([#1487](https://github.com/kirinnee/ferretry/issues/1487)) ([c63a443](https://github.com/kirinnee/ferretry/commit/c63a4436afedfc7805812b48ece3b084a605fd1e))
* **daemon:** stop flagging restarted ferrets as out of date on hypermedia ([#1463](https://github.com/kirinnee/ferretry/issues/1463)) ([dec9e5b](https://github.com/kirinnee/ferretry/commit/dec9e5b90461c92ed12cfb93b79e1fd2e73acae5))
* **pwa:** open the queue page without crashing, and let Find answer Queue (B160) ([#1481](https://github.com/kirinnee/ferretry/issues/1481)) ([b0d806f](https://github.com/kirinnee/ferretry/commit/b0d806f4924f7618e7e17ff4e998dd6e6032b1e2))

## [4.278.0](https://github.com/kirinnee/ferretry/compare/v4.277.0...v4.278.0) (2026-11-05)

### Features

* **pwa:** compact Settings rows for Appearance and This device ([#1412](https://github.com/kirinnee/ferretry/issues/1412)) ([29e86c0](https://github.com/kirinnee/ferretry/commit/29e86c08dab04e06d6af7ef2b84cdee5370e9bfe))

### Fixes

* **analytics:** refuse an over-wide query with a typed, readable 400 ([#1464](https://github.com/kirinnee/ferretry/issues/1464)) ([1e25bb7](https://github.com/kirinnee/ferretry/commit/1e25bb7d873f0d2826e88b3d7498cefab102806a))
* **board:** a done card with an open PR waits in review until it merges ([#1462](https://github.com/kirinnee/ferretry/issues/1462)) ([e866312](https://github.com/kirinnee/ferretry/commit/e866312f083635a1c5e2f671297a87ffb00e8f6a))
* **pwa:** draw fy-render blocks authored with CRLF, trailing spaces or leading blank lines ([#1467](https://github.com/kirinnee/ferretry/issues/1467)) ([bd615d9](https://github.com/kirinnee/ferretry/commit/bd615d96fc34369662cd3bcf905f36a85b753791))
* **pwa:** let a hypermedia block go fullscreen inside the agenda swipe-deck card ([#1466](https://github.com/kirinnee/ferretry/issues/1466)) ([e794f27](https://github.com/kirinnee/ferretry/commit/e794f27a9bbb4d4188bc06e1382ac22b9f3a1ff6))
* **pwa:** make the Inbox step checkboxes clickable ([#1465](https://github.com/kirinnee/ferretry/issues/1465)) ([d02c49b](https://github.com/kirinnee/ferretry/commit/d02c49b30a47b6fb1bc2d9a23364c1d94f81b22a))

## [4.277.0](https://github.com/kirinnee/ferretry/compare/v4.276.0...v4.277.0) (2026-11-05)

### Features

* **agenda:** patch agenda items and cards as one YAML/JSON document ([#1458](https://github.com/kirinnee/ferretry/issues/1458)) ([3f5d2b5](https://github.com/kirinnee/ferretry/commit/3f5d2b5d8d06e37793f4aab48a1cc2be17ed4b0a))
* **pwa:** make hypermedia look native — theme kit in the html sandbox, no pop-in, no inner scroll ([#1460](https://github.com/kirinnee/ferretry/issues/1460)) ([e37ff5a](https://github.com/kirinnee/ferretry/commit/e37ff5ad3470a8a1080f5fe752b9e405df692386))
* **pwa:** make the board and card views read-only for the owner ([#1461](https://github.com/kirinnee/ferretry/issues/1461)) ([55d2be1](https://github.com/kirinnee/ferretry/commit/55d2be1261a6cd77ea6d055298167984a4903463))

## [4.276.0](https://github.com/kirinnee/ferretry/compare/v4.275.1...v4.276.0) (2026-11-04)

### Features

* self-running board, always-current agenda and a card Status section ([#1459](https://github.com/kirinnee/ferretry/issues/1459)) ([5814e5a](https://github.com/kirinnee/ferretry/commit/5814e5ab35f91a052e16a65dc7d8fdec7ae3e29f))

## [4.275.1](https://github.com/kirinnee/ferretry/compare/v4.275.0...v4.275.1) (2026-11-04)

### Fixes

* **chat:** draw a ferret's send once, and its card compact (B157, F949) ([#1456](https://github.com/kirinnee/ferretry/issues/1456)) ([94b0a53](https://github.com/kirinnee/ferretry/commit/94b0a536e346ac2bc53ffa0be2b3abd2b3047d41))

## [4.275.0](https://github.com/kirinnee/ferretry/compare/v4.274.0...v4.275.0) (2026-11-04)

### Features

* **agenda:** a horizontal tab row on a phone, and tabs split by content type (F946) ([#1454](https://github.com/kirinnee/ferretry/issues/1454)) ([4433463](https://github.com/kirinnee/ferretry/commit/443346374c4e49dc0b9367a4dfc6f46b4c9fc486))

## [4.274.0](https://github.com/kirinnee/ferretry/compare/v4.273.0...v4.274.0) (2026-11-04)

### Features

* **agenda:** the item's live document as tabs, the main tab first (F923) ([#1452](https://github.com/kirinnee/ferretry/issues/1452)) ([eed8f52](https://github.com/kirinnee/ferretry/commit/eed8f52c32c9da6487d7256b17a71e0dab91b2bb))
* **pwa:** compact agenda item head — one-line title, one ⋯ menu, folded terms and conversation (F920) ([#1448](https://github.com/kirinnee/ferretry/issues/1448)) ([75b15a7](https://github.com/kirinnee/ferretry/commit/75b15a7b29c91ecae80d7f589cde089726327a11))
* **pwa:** draw an agenda item's conversation with the chat's own rows and ticks (F921) ([#1449](https://github.com/kirinnee/ferretry/issues/1449)) ([3184d11](https://github.com/kirinnee/ferretry/commit/3184d11501787a4bb4cfe10314d5589c181b2566))

## [4.273.0](https://github.com/kirinnee/ferretry/compare/v4.272.0...v4.273.0) (2026-11-04)

### Features

* **agenda:** every form field and question is optional; one Send sends any subset (F922) ([#1450](https://github.com/kirinnee/ferretry/issues/1450)) ([4a26ebe](https://github.com/kirinnee/ferretry/commit/4a26ebecb1e7f46bd34b70fa0ab420ffb2009c9f))

### Fixes

* **pwa:** offer a plain "yes" reply as the card ask's answer (B155) ([#1453](https://github.com/kirinnee/ferretry/issues/1453)) ([e6ce6ee](https://github.com/kirinnee/ferretry/commit/e6ce6eedb8c751abecbd4c1f88f3a1ca7c7f8a2e))

## [4.272.0](https://github.com/kirinnee/ferretry/compare/v4.271.2...v4.272.0) (2026-11-04)

### Features

* **fleet:** teach that the owner's asks are public top-level cards ([#1451](https://github.com/kirinnee/ferretry/issues/1451)) ([71c3712](https://github.com/kirinnee/ferretry/commit/71c37125e5f47afd5cd278e626e3f1157f2f8a87))

## [4.271.2](https://github.com/kirinnee/ferretry/compare/v4.271.1...v4.271.2) (2026-11-04)

### Fixes

* **pwa:** draw a message once when Claude also writes an untimed copy (B157) ([#1447](https://github.com/kirinnee/ferretry/issues/1447)) ([ec07fdd](https://github.com/kirinnee/ferretry/commit/ec07fddabb620778808e110fc9812f99fbf83d9d))

## [4.271.1](https://github.com/kirinnee/ferretry/compare/v4.271.0...v4.271.1) (2026-11-04)

### Fixes

* **pwa:** draw a card ask's buttons on a thread of questions (B156) ([#1446](https://github.com/kirinnee/ferretry/issues/1446)) ([4ab69fe](https://github.com/kirinnee/ferretry/commit/4ab69fe9ffe8e254cee6e9ea7dc58b5f1fcc1159))

## [4.271.0](https://github.com/kirinnee/ferretry/compare/v4.270.0...v4.271.0) (2026-11-04)

### Features

* **warden:** flag a stuck inbox and re-check it safely (B148) ([#1445](https://github.com/kirinnee/ferretry/issues/1445)) ([2c92cb1](https://github.com/kirinnee/ferretry/commit/2c92cb135afa93dd855531ad4b16b225a57a032b))

## [4.270.0](https://github.com/kirinnee/ferretry/compare/v4.269.0...v4.270.0) (2026-11-04)

### Features

* **agenda:** item layout v2 — the body is the live document ([#1443](https://github.com/kirinnee/ferretry/issues/1443)) ([68af3ef](https://github.com/kirinnee/ferretry/commit/68af3efa299195f610ed4b020b26978f084248ec))

## [4.269.0](https://github.com/kirinnee/ferretry/compare/v4.268.0...v4.269.0) (2026-11-04)

### Features

* **pwa:** diff any two agenda versions, merge two agendas, show split links ([#1441](https://github.com/kirinnee/ferretry/issues/1441)) ([7c83aba](https://github.com/kirinnee/ferretry/commit/7c83aba8662cc208281d6fc01de5f7a6b56d53a5))

## [4.268.0](https://github.com/kirinnee/ferretry/compare/v4.267.0...v4.268.0) (2026-11-04)

### Features

* **pwa:** draw the agenda item view in the spec's nine parts ([#1439](https://github.com/kirinnee/ferretry/issues/1439)) ([e4647f9](https://github.com/kirinnee/ferretry/commit/e4647f97e1efef2d0bd4f3f6ed747f8b30c0b290))

## [4.267.0](https://github.com/kirinnee/ferretry/compare/v4.266.0...v4.267.0) (2026-11-03)

### Features

* **pwa:** add the side panel's Agenda tab and remove the card views ([#1437](https://github.com/kirinnee/ferretry/issues/1437)) ([4895275](https://github.com/kirinnee/ferretry/commit/489527523862558a8c9aec15b589c45fc3fbec5c))

## [4.266.0](https://github.com/kirinnee/ferretry/compare/v4.265.0...v4.266.0) (2026-11-03)

### Features

* **board:** a card's ask rides its agenda; cards stop waiting on the owner ([#1436](https://github.com/kirinnee/ferretry/issues/1436)) ([8a01838](https://github.com/kirinnee/ferretry/commit/8a0183821604e4f107b1bc6b38a3b8b9b790b751))

## [4.265.0](https://github.com/kirinnee/ferretry/compare/v4.264.0...v4.265.0) (2026-11-03)

### Features

* **agenda:** a plain meaning for every agenda link ([#1440](https://github.com/kirinnee/ferretry/issues/1440)) ([d346e43](https://github.com/kirinnee/ferretry/commit/d346e4386cce4b3dd605b6823434b57d271af1fe))

## [4.264.0](https://github.com/kirinnee/ferretry/compare/v4.263.0...v4.264.0) (2026-11-03)

### Features

* **agenda:** conversation on the item, log, versions, merge and split ([#1428](https://github.com/kirinnee/ferretry/issues/1428)) ([b5f40d5](https://github.com/kirinnee/ferretry/commit/b5f40d55d75dccedf1b30dfc409699728aeb3d5a))

## [4.263.0](https://github.com/kirinnee/ferretry/compare/v4.262.0...v4.263.0) (2026-11-03)

### Features

* **pwa:** show a live card or mini board inline with fy-render ([#1438](https://github.com/kirinnee/ferretry/issues/1438)) ([2621f62](https://github.com/kirinnee/ferretry/commit/2621f62fb88a10401be76b18d59a850d07a53677))

## [4.262.0](https://github.com/kirinnee/ferretry/compare/v4.261.0...v4.262.0) (2026-11-03)

### Features

* **agenda:** editable asks, one Needs-you queue and the silence nudge ([#1413](https://github.com/kirinnee/ferretry/issues/1413)) ([79d273d](https://github.com/kirinnee/ferretry/commit/79d273de4438bdee67a08ac8ec8c253cf0267f82))

## [4.261.0](https://github.com/kirinnee/ferretry/compare/v4.260.0...v4.261.0) (2026-11-03)

### Features

* **agenda:** rest an item on the owner's answer instead of closing it ([#1409](https://github.com/kirinnee/ferretry/issues/1409)) ([3b564ee](https://github.com/kirinnee/ferretry/commit/3b564eebc563a0f906805a3b09d261d207f98b74))

## [4.260.0](https://github.com/kirinnee/ferretry/compare/v4.259.0...v4.260.0) (2026-11-03)

### Features

* **push:** clear a handled agenda item's alerts on every device ([#1434](https://github.com/kirinnee/ferretry/issues/1434)) ([8f868b3](https://github.com/kirinnee/ferretry/commit/8f868b3069a3d325aaa3da4b156ada321e089242))

## [4.259.0](https://github.com/kirinnee/ferretry/compare/v4.258.0...v4.259.0) (2026-11-03)

### Features

* **board:** claim a card your lead holds; fy start --card ([#1435](https://github.com/kirinnee/ferretry/issues/1435)) ([c8bbaac](https://github.com/kirinnee/ferretry/commit/c8bbaaceb1a82b4016b74cc2f9c7adf2eda1abaa))

## [4.258.0](https://github.com/kirinnee/ferretry/compare/v4.257.3...v4.258.0) (2026-11-03)

### Features

* **status:** add fy status --subtree and the lead/child progress lines ([#1433](https://github.com/kirinnee/ferretry/issues/1433)) ([cb09a05](https://github.com/kirinnee/ferretry/commit/cb09a05ecfed07e75200882d1f948c2776af72d1))

## [4.257.3](https://github.com/kirinnee/ferretry/compare/v4.257.2...v4.257.3) (2026-11-03)

### Fixes

* **board:** never type a board alert into an interactive session ([#1430](https://github.com/kirinnee/ferretry/issues/1430)) ([536f3a6](https://github.com/kirinnee/ferretry/commit/536f3a63c63759ee27a7e0ec3ca2ed74be785880))

## [4.257.2](https://github.com/kirinnee/ferretry/compare/v4.257.1...v4.257.2) (2026-11-03)

### Fixes

* **agenda:** refuse an over-long body with the count and the remedy ([#1429](https://github.com/kirinnee/ferretry/issues/1429)) ([2b138b4](https://github.com/kirinnee/ferretry/commit/2b138b4d95757cdf2fbf2cb764872e82ee16c0dd)), closes [#1404](https://github.com/kirinnee/ferretry/issues/1404)
* **fleet:** accept compactAt in profile files ([#1432](https://github.com/kirinnee/ferretry/issues/1432)) ([03aa19d](https://github.com/kirinnee/ferretry/commit/03aa19d3cc577a951d317b51688df4027d0f63cb))

## [4.257.1](https://github.com/kirinnee/ferretry/compare/v4.257.0...v4.257.1) (2026-11-03)

### Fixes

* **send:** carry the session's harness into the send target ([#1431](https://github.com/kirinnee/ferretry/issues/1431)) ([c5bea75](https://github.com/kirinnee/ferretry/commit/c5bea75be224b2d16fa89fc00510a8a9ed0fea49)), closes [#1398](https://github.com/kirinnee/ferretry/issues/1398)

## [4.257.0](https://github.com/kirinnee/ferretry/compare/v4.256.1...v4.257.0) (2026-11-03)

### Features

* **queue:** message labels, action batching and the ferret FYI digest ([#1400](https://github.com/kirinnee/ferretry/issues/1400)) ([7a8082a](https://github.com/kirinnee/ferretry/commit/7a8082afee04122b45a83d8b34933ea0f5a9646d))

## [4.256.1](https://github.com/kirinnee/ferretry/compare/v4.256.0...v4.256.1) (2026-11-03)

### Fixes

* **daemon:** keep the board watch's git answers while the checkout is unchanged ([#1422](https://github.com/kirinnee/ferretry/issues/1422)) ([ea49938](https://github.com/kirinnee/ferretry/commit/ea4993887d5b4b1998a3368606e0a18a12de389b))
* **daemon:** size the session document cache to the fleet instead of 4,096 ([#1416](https://github.com/kirinnee/ferretry/issues/1416)) ([7d22107](https://github.com/kirinnee/ferretry/commit/7d22107c76af5661800e50e471c6962403d7f5b9))
* **daemon:** stop re-parsing and re-serialising an unchanged session list ([#1424](https://github.com/kirinnee/ferretry/issues/1424)) ([d0c3754](https://github.com/kirinnee/ferretry/commit/d0c3754a6528485a056684fdb821dcd55bf9751f))

## [4.256.0](https://github.com/kirinnee/ferretry/compare/v4.255.1...v4.256.0) (2026-11-03)

### Features

* **agenda:** teach the agenda-first model; search, check, then open ([#1404](https://github.com/kirinnee/ferretry/issues/1404)) ([fe23c54](https://github.com/kirinnee/ferretry/commit/fe23c54360c471871a2fd1b7437d8a01842cc89e))

## [4.255.1](https://github.com/kirinnee/ferretry/compare/v4.255.0...v4.255.1) (2026-11-03)

### Fixes

* **daemon:** resolve known session credentials by digest ([#1417](https://github.com/kirinnee/ferretry/issues/1417)) ([815eb40](https://github.com/kirinnee/ferretry/commit/815eb408710024d04212dda9acad3207cd468cf0))
* **pwa:** close an input card's agenda view when its request ends (#B147) ([#1419](https://github.com/kirinnee/ferretry/issues/1419)) ([4113241](https://github.com/kirinnee/ferretry/commit/4113241a1e2b4c96ed1c64d1807258aec9f97425)), closes [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147) [#B147](https://github.com/kirinnee/ferretry/issues/B147)

## [4.255.0](https://github.com/kirinnee/ferretry/compare/v4.254.1...v4.255.0) (2026-11-03)

### Features

* **board:** public and private cards; the board shows public by default ([#1401](https://github.com/kirinnee/ferretry/issues/1401)) ([efeb0bc](https://github.com/kirinnee/ferretry/commit/efeb0bc2e4d6b3348d850810e8c48bb8d4a901d8))
* **pwa:** give Settings a set width and a tighter rhythm ([#1406](https://github.com/kirinnee/ferretry/issues/1406)) ([cfaabf5](https://github.com/kirinnee/ferretry/commit/cfaabf56f046f4b7809d0b78652867418dd66fc1))

## [4.254.1](https://github.com/kirinnee/ferretry/compare/v4.254.0...v4.254.1) (2026-11-03)

### Fixes

* **pwa:** keep the owner's cards a lead filed in its own words ([#1402](https://github.com/kirinnee/ferretry/issues/1402)) ([007cde0](https://github.com/kirinnee/ferretry/commit/007cde0df9a2b0145afea46bacd402a80038800a))

## [4.254.0](https://github.com/kirinnee/ferretry/compare/v4.253.0...v4.254.0) (2026-11-03)

### Features

* **board:** finished helper cards go back to their lead ([#1399](https://github.com/kirinnee/ferretry/issues/1399)) ([1f833ec](https://github.com/kirinnee/ferretry/commit/1f833ec9b62d92fea349256a75005cbd1a84909a))
* **daemon:** move, change, refresh and revive download links (catalogs 3f-5) ([#1403](https://github.com/kirinnee/ferretry/issues/1403)) ([2957cad](https://github.com/kirinnee/ferretry/commit/2957cad991b0d59c7eb5cb1e15eb9b0a0954df66))

## [4.253.0](https://github.com/kirinnee/ferretry/compare/v4.252.1...v4.253.0) (2026-11-03)

### Features

* **relay:** bind the hosted link store behind the relay origin ([#1396](https://github.com/kirinnee/ferretry/issues/1396)) ([f59c89d](https://github.com/kirinnee/ferretry/commit/f59c89df398c395c6166349d2f7682ac0b90ee3e))
* **send:** paste short peer messages whole instead of a turn-file pointer ([#1398](https://github.com/kirinnee/ferretry/issues/1398)) ([e6cbe0f](https://github.com/kirinnee/ferretry/commit/e6cbe0f472fc7b5c3a7b78e03f22349c912a9e00))

## [4.252.1](https://github.com/kirinnee/ferretry/compare/v4.252.0...v4.252.1) (2026-11-03)

### Fixes

* **board:** keep each PR alert's old fallback when nobody is alive ([#1397](https://github.com/kirinnee/ferretry/issues/1397)) ([3be9b81](https://github.com/kirinnee/ferretry/commit/3be9b81343a761beee14def75335f84091d4e2c7))

## [4.252.0](https://github.com/kirinnee/ferretry/compare/v4.251.2...v4.252.0) (2026-11-03)

### Features

* per-ferret compaction trigger (compactAt) ([#1392](https://github.com/kirinnee/ferretry/issues/1392)) ([2bcbaff](https://github.com/kirinnee/ferretry/commit/2bcbaffff24abaadd18a9ecbc61f0e7a60658b7b))

### Fixes

* **board:** send stale, red-CI and closed-PR alerts to the card's working ferret first ([#1395](https://github.com/kirinnee/ferretry/issues/1395)) ([aec4b9c](https://github.com/kirinnee/ferretry/commit/aec4b9c99f5950e9b1c86048f0556bbadae5a10a))

## [4.251.2](https://github.com/kirinnee/ferretry/compare/v4.251.1...v4.251.2) (2026-11-02)

### Fixes

* **warden:** plain words and real buttons for the orphaned-card notice ([#1382](https://github.com/kirinnee/ferretry/issues/1382)) ([1f2cfae](https://github.com/kirinnee/ferretry/commit/1f2cfae9c21c037a0833ce38746ccec9e4b787ac))

## [4.251.1](https://github.com/kirinnee/ferretry/compare/v4.251.0...v4.251.1) (2026-11-02)

### Fixes

* **agenda:** keep a gate answer's receipt with the answered item ([#1393](https://github.com/kirinnee/ferretry/issues/1393)) ([c37ea9e](https://github.com/kirinnee/ferretry/commit/c37ea9eb728009f44ac093f5311bf093e9ee5a05))

## [4.251.0](https://github.com/kirinnee/ferretry/compare/v4.250.0...v4.251.0) (2026-11-02)

### Features

* **agenda:** attach files to a gate item's Not good ([#1390](https://github.com/kirinnee/ferretry/issues/1390)) ([da83030](https://github.com/kirinnee/ferretry/commit/da83030ac8722361c85ea57650f8504170913e9e))

## [4.250.0](https://github.com/kirinnee/ferretry/compare/v4.249.0...v4.250.0) (2026-11-02)

### Features

* **board:** sub-cards close themselves and hide from the board ([#1389](https://github.com/kirinnee/ferretry/issues/1389)) ([8a53b30](https://github.com/kirinnee/ferretry/commit/8a53b3018f7855bd997d9ecbe2b9d3724d49ddcc))
* **fleet:** reuse a login the target already has on clone ([#1369](https://github.com/kirinnee/ferretry/issues/1369)) ([5591fcd](https://github.com/kirinnee/ferretry/commit/5591fcdd8312602e902473e4e92bb76e9c0fe6d0))
* **pwa:** Add skills as a page with catalog grouping, filter and refresh ([#1372](https://github.com/kirinnee/ferretry/issues/1372)) ([2c8a165](https://github.com/kirinnee/ferretry/commit/2c8a165dfec2795833934c673a5e20226f4dcdbe))
* **pwa:** polish the This machine tabs after the regroup ([#1391](https://github.com/kirinnee/ferretry/issues/1391)) ([d0f3a40](https://github.com/kirinnee/ferretry/commit/d0f3a4024aff4d8ab8fdde87ef16d52f1b680277))
* **pwa:** regroup the This machine tabs by what a person looks for ([#1388](https://github.com/kirinnee/ferretry/issues/1388)) ([894e8b0](https://github.com/kirinnee/ferretry/commit/894e8b0cf61072acb3bea0f42c2009f8b4e50f58))
* **pwa:** the Inbox moves on at once after a reply, with Undo ([#1380](https://github.com/kirinnee/ferretry/issues/1380)) ([5aed8a8](https://github.com/kirinnee/ferretry/commit/5aed8a8d484951c3b0f97ebb497f81dd7315911c))

### Fixes

* **fleet:** keep clone links on edit and harden the last-copied record ([#1383](https://github.com/kirinnee/ferretry/issues/1383)) ([db92fe2](https://github.com/kirinnee/ferretry/commit/db92fe268b86079fa267a072326a015aae08ea52))
* **pwa:** agenda ask is a short bold line; headings demoted; reduced-motion title ends at a word ([#1374](https://github.com/kirinnee/ferretry/issues/1374)) ([9734497](https://github.com/kirinnee/ferretry/commit/97344979f1a4755a2dba3c71ed970c1f348635eb))

## [4.249.0](https://github.com/kirinnee/ferretry/compare/v4.248.0...v4.249.0) (2026-11-02)

### Features

* pinned agents at the top of the sidebar ([#1385](https://github.com/kirinnee/ferretry/issues/1385)) ([cb91750](https://github.com/kirinnee/ferretry/commit/cb91750ad2da2987fd890edad3aeb4b464f0c83b))
* **pwa:** Not good uses the chat's composer, as wide as its card ([#1378](https://github.com/kirinnee/ferretry/issues/1378)) ([f776ef2](https://github.com/kirinnee/ferretry/commit/f776ef229b6eb617fcaefc1b8f814623bbec5939))

### Fixes

* **send:** never leave a ferret stuck behind its own unsent message (B144) ([#1387](https://github.com/kirinnee/ferretry/issues/1387)) ([639c970](https://github.com/kirinnee/ferretry/commit/639c9705294339262d76eff7b41da0e0a51c60bd))

## [4.248.0](https://github.com/kirinnee/ferretry/compare/v4.247.0...v4.248.0) (2026-11-02)

### Features

* **pwa:** add skills from this machine (&B131 A4) ([#1363](https://github.com/kirinnee/ferretry/issues/1363)) ([0f27862](https://github.com/kirinnee/ferretry/commit/0f2786247f724d2b6d0ad487629e8a49c7f06cca))
* **pwa:** invite people by user ID, change user ID, join screens (&B131 B3) ([#1362](https://github.com/kirinnee/ferretry/issues/1362)) ([0f45c32](https://github.com/kirinnee/ferretry/commit/0f45c323dee42ed25731eea2585382c6f89cde0a))

### Fixes

* **pwa:** answer a form item from the chat, the Inbox's way ([#1376](https://github.com/kirinnee/ferretry/issues/1376)) ([989efae](https://github.com/kirinnee/ferretry/commit/989efae6c816f05d5f4e6099fe146a451be7f223))

## [4.247.0](https://github.com/kirinnee/ferretry/compare/v4.246.0...v4.247.0) (2026-11-02)

### Features

* **pwa:** default runtime as a compact select on the Runtimes tab ([#1381](https://github.com/kirinnee/ferretry/issues/1381)) ([16c309e](https://github.com/kirinnee/ferretry/commit/16c309e531d7d7072f57c69658b88ffdfe0fc0c2))

### Fixes

* **agenda:** a replied item stays off the owner's list until there is something new ([#1377](https://github.com/kirinnee/ferretry/issues/1377)) ([e16b697](https://github.com/kirinnee/ferretry/commit/e16b697ecdc8f0d89b2866d3b7b442a29301c973))
* **inbox:** give each Inbox card its own synced draft slot ([#1379](https://github.com/kirinnee/ferretry/issues/1379)) ([6e694ef](https://github.com/kirinnee/ferretry/commit/6e694ef1b7b0514f86b1a3f45db8285692ce81dc))

## [4.246.0](https://github.com/kirinnee/ferretry/compare/v4.245.0...v4.246.0) (2026-11-02)

### Features

* **daemon:** download links, owner side (catalogs 3f-4) ([#1359](https://github.com/kirinnee/ferretry/issues/1359)) ([fed21fa](https://github.com/kirinnee/ferretry/commit/fed21fa61d03cdde9a835dee30fb9b1995146944))

## [4.245.0](https://github.com/kirinnee/ferretry/compare/v4.244.0...v4.245.0) (2026-11-02)

### Features

* **daemon:** clone-base record, clonedFromKey stamping, GC (no UX change) ([#1371](https://github.com/kirinnee/ferretry/issues/1371)) ([ea7a4b9](https://github.com/kirinnee/ferretry/commit/ea7a4b90c5e8765af0e68fdbf35deeabe6227c66))

## [4.244.0](https://github.com/kirinnee/ferretry/compare/v4.243.0...v4.244.0) (2026-11-02)

### Features

* **agenda:** teach card formatting and bug-batch rules, lint headings ([#1373](https://github.com/kirinnee/ferretry/issues/1373)) ([941df2c](https://github.com/kirinnee/ferretry/commit/941df2cdb2812b2c304a4f5846c435b4050f66aa))
* **protocol:** item digest + clone bundle v2 (keys, daemon) ([#1370](https://github.com/kirinnee/ferretry/issues/1370)) ([9df91fa](https://github.com/kirinnee/ferretry/commit/9df91fa1f9bd16926664bd9ac859e60fc492400d))
* **pwa:** name agenda kind chips in plain words ([#1375](https://github.com/kirinnee/ferretry/issues/1375)) ([5f2a0ac](https://github.com/kirinnee/ferretry/commit/5f2a0ac2ad4e6d9bc395f318549857cdb3c1f6c6))

### Fixes

* **fleet:** move a clashing hooks folder on clone ([#1368](https://github.com/kirinnee/ferretry/issues/1368)) ([c49d7bf](https://github.com/kirinnee/ferretry/commit/c49d7bf5814d105331cb2b2f06c326764ffd8e05))

## [4.243.0](https://github.com/kirinnee/ferretry/compare/v4.242.0...v4.243.0) (2026-11-02)

### Features

* **agenda:** raise machine notices for ownerless ferrets and make the could-not-be-moved view runnable ([#1367](https://github.com/kirinnee/ferretry/issues/1367)) ([5e3a0c6](https://github.com/kirinnee/ferretry/commit/5e3a0c6e43e8e711ab87d62332aebb598cac807e))

## [4.242.0](https://github.com/kirinnee/ferretry/compare/v4.241.1...v4.242.0) (2026-11-02)

### Features

* **agenda:** one machine agenda, one item per Warden/budget cause ([#1355](https://github.com/kirinnee/ferretry/issues/1355)) ([c2fcdb4](https://github.com/kirinnee/ferretry/commit/c2fcdb4ef481729669ca7c4935bff7e976320847))

## [4.241.1](https://github.com/kirinnee/ferretry/compare/v4.241.0...v4.241.1) (2026-11-02)

### Fixes

* **agenda:** one-ask follow-ups — asking() throws on unreadable, link after insert, gate row order ([#1366](https://github.com/kirinnee/ferretry/issues/1366)) ([54ee033](https://github.com/kirinnee/ferretry/commit/54ee033dd720cedd55b7f05f8e9045e9c987e143))
* **daemon:** a session's parent can't be claimed outside the caller's own lineage ([#1364](https://github.com/kirinnee/ferretry/issues/1364)) ([e3cb67b](https://github.com/kirinnee/ferretry/commit/e3cb67bc32f85f88031f89f6392611d36ce9cb14))
* **pwa:** tidy Snoozed and Replied rows (small Unsnooze, no stuck underline) ([#1365](https://github.com/kirinnee/ferretry/issues/1365)) ([2a0ab73](https://github.com/kirinnee/ferretry/commit/2a0ab73d0ea37fee0aa54b4ec49e9ac057708511))

## [4.241.0](https://github.com/kirinnee/ferretry/compare/v4.240.0...v4.241.0) (2026-11-02)

### Features

* **agenda:** ask the owner once per thing (stacks on [#1351](https://github.com/kirinnee/ferretry/issues/1351)) ([#1357](https://github.com/kirinnee/ferretry/issues/1357)) ([86df44f](https://github.com/kirinnee/ferretry/commit/86df44fe0f84a276b06c4326a9b2c4778174a88f))

## [4.240.0](https://github.com/kirinnee/ferretry/compare/v4.239.1...v4.240.0) (2026-11-02)

### Features

* **inbox:** list every conversation's parked items, count what is listed, name the owner's thread ([#1356](https://github.com/kirinnee/ferretry/issues/1356)) ([b01b47d](https://github.com/kirinnee/ferretry/commit/b01b47dedec919d5f7708fdee46ac3b7b2b229df))

### Fixes

* **pwa:** a gate item swipes as the protocol lays it out (← Not good, → Done) ([#1360](https://github.com/kirinnee/ferretry/issues/1360)) ([9db934b](https://github.com/kirinnee/ferretry/commit/9db934b931a590ff1b5c2ab3c4dbb43b33929c9a))

## [4.239.1](https://github.com/kirinnee/ferretry/compare/v4.239.0...v4.239.1) (2026-11-02)

### Fixes

* **daemon:** refuse a token before a full stop and a PGP private key block ([#1361](https://github.com/kirinnee/ferretry/issues/1361)) ([5757de2](https://github.com/kirinnee/ferretry/commit/5757de2af8e13f1108c63631da9745c12df0cbb4))

## [4.239.0](https://github.com/kirinnee/ferretry/compare/v4.238.0...v4.239.0) (2026-11-02)

### Features

* **daemon:** copy a skill from this machine into a project or runtime ([#1342](https://github.com/kirinnee/ferretry/issues/1342)) ([7c37118](https://github.com/kirinnee/ferretry/commit/7c371186651bb254733c1fefe55a1607af50a1ac))
* **search:** find snoozed, replied, parked and old closed work, with the state shown ([#1343](https://github.com/kirinnee/ferretry/issues/1343)) ([0bc801e](https://github.com/kirinnee/ferretry/commit/0bc801eee43d59c55fb11a732434db489518e664))

## [4.238.0](https://github.com/kirinnee/ferretry/compare/v4.237.0...v4.238.0) (2026-11-02)

### Features

* **catalogs:** a later invite proves the person's passkey; owner-approved new passkey for a lost device ([#1346](https://github.com/kirinnee/ferretry/issues/1346)) ([77b84df](https://github.com/kirinnee/ferretry/commit/77b84dfee7942eba54d822c6c9f780506e56ab6b))
* **pwa:** installed version, Update, Stay, Skip and Move on store rows ([#1358](https://github.com/kirinnee/ferretry/issues/1358)) ([b367b7d](https://github.com/kirinnee/ferretry/commit/b367b7dc7192ded04032005240ab5dc39aca2282))

## [4.237.0](https://github.com/kirinnee/ferretry/compare/v4.236.0...v4.237.0) (2026-11-02)

### Features

* **daemon:** move an install to any offered version, with changes, keep or replace, stay or skip (catalogs 3d-3) ([#1328](https://github.com/kirinnee/ferretry/issues/1328)) ([b0ccbb1](https://github.com/kirinnee/ferretry/commit/b0ccbb14f88e4b07d4f09eac3658126d1cacb043))

## [4.236.0](https://github.com/kirinnee/ferretry/compare/v4.235.1...v4.236.0) (2026-11-02)

### Features

* **catalogs:** a member's name is their ID, unique on this machine ([#1339](https://github.com/kirinnee/ferretry/issues/1339)) ([2b8fd30](https://github.com/kirinnee/ferretry/commit/2b8fd3017fba9b6286cbacff766643cd2f2ea7b0))

## [4.235.1](https://github.com/kirinnee/ferretry/compare/v4.235.0...v4.235.1) (2026-11-02)

### Fixes

* **creds:** machine id in CLI links, owner Inbox card for factor add, removing a default needs no approval ([#1354](https://github.com/kirinnee/ferretry/issues/1354)) ([9515a3c](https://github.com/kirinnee/ferretry/commit/9515a3c31ee9193a66cb7921c2a9501ad977df74))

## [4.235.0](https://github.com/kirinnee/ferretry/compare/v4.234.0...v4.235.0) (2026-11-02)

### Features

* **agenda:** only the owner's own ferret's agenda asks the owner ([#1351](https://github.com/kirinnee/ferretry/issues/1351)) ([c884e97](https://github.com/kirinnee/ferretry/commit/c884e9725f3500bdfba9e401aa9849893bbfac34))

## [4.234.0](https://github.com/kirinnee/ferretry/compare/v4.233.0...v4.234.0) (2026-11-02)

### Features

* **relay:** the hosted link-store Worker and its Durable Objects (catalogs 3f-2) ([#1353](https://github.com/kirinnee/ferretry/issues/1353)) ([344f392](https://github.com/kirinnee/ferretry/commit/344f392ea9b2a47fcb62ec7cf7fd9d87c884aeea))

### Fixes

* **terminal:** close the terminals of finished ferrets and say who holds the slots ([#1349](https://github.com/kirinnee/ferretry/issues/1349)) ([fb06b0a](https://github.com/kirinnee/ferretry/commit/fb06b0ab4d27a1b72c039d275e8f83c2963bfbec))

## [4.233.0](https://github.com/kirinnee/ferretry/compare/v4.232.0...v4.233.0) (2026-11-02)

### Features

* **pwa:** + Add skills sheet on the Skills tab ([#1348](https://github.com/kirinnee/ferretry/issues/1348)) ([5cbbcdd](https://github.com/kirinnee/ferretry/commit/5cbbcdd208bc4db925112638b0d884eebe3f3bf5))

### Fixes

* **input:** accounts saved for another site go behind a second step ([#1352](https://github.com/kirinnee/ferretry/issues/1352)) ([c33f5ac](https://github.com/kirinnee/ferretry/commit/c33f5acb560e42c755e6d96d7db1f2fe28eb4d23))
* **pwa:** show a card once in the Inbox when its gate item is parked ([#1350](https://github.com/kirinnee/ferretry/issues/1350)) ([9681a8e](https://github.com/kirinnee/ferretry/commit/9681a8e51036c33016ee47394a21272113a0c78e))

## [4.232.0](https://github.com/kirinnee/ferretry/compare/v4.231.0...v4.232.0) (2026-11-02)

### Features

* **board:** the daemon refuses a ferret's card where the board is off ([#1341](https://github.com/kirinnee/ferretry/issues/1341)) ([94ddfad](https://github.com/kirinnee/ferretry/commit/94ddfad5669f0b243130045210e2577d83657999))

### Fixes

* **fleet:** a linear secret redactor that never hides less than before ([#1347](https://github.com/kirinnee/ferretry/issues/1347)) ([58e7d67](https://github.com/kirinnee/ferretry/commit/58e7d674d8de151447af43576776a0f505948fdb))

## [4.231.0](https://github.com/kirinnee/ferretry/compare/v4.230.1...v4.231.0) (2026-11-02)

### Features

* **pwa:** Sharing becomes Subscriptions, My catalogs and People (B131 A3) ([#1345](https://github.com/kirinnee/ferretry/issues/1345)) ([55073fe](https://github.com/kirinnee/ferretry/commit/55073fedf05f4d8e6d2ee3fe22b12b78a655a9db))
* **tidy:** add fy tidy to drop a ferret's own unwanted cards and tracking items ([#1344](https://github.com/kirinnee/ferretry/issues/1344)) ([8fa3f13](https://github.com/kirinnee/ferretry/commit/8fa3f13b4ffc9ca8d8c08d9da2c8d89ec35036f5))

### Fixes

* **credentials:** CLI words, owner calls !A243 and !A244, and the hold re-check (audit PR 3) ([#1334](https://github.com/kirinnee/ferretry/issues/1334)) ([e5e6e3a](https://github.com/kirinnee/ferretry/commit/e5e6e3a4e869ffa84c978a881bd0225c57c4e1f6)), closes [#1331](https://github.com/kirinnee/ferretry/issues/1331)
* **input:** judge a page card's lock per page, and say why it is long ([#1333](https://github.com/kirinnee/ferretry/issues/1333)) ([cd9ee64](https://github.com/kirinnee/ferretry/commit/cd9ee645c7cb47fa18501cd4e002246f9caaf21f))

## [4.230.1](https://github.com/kirinnee/ferretry/compare/v4.230.0...v4.230.1) (2026-11-02)

### Fixes

* **accounts:** a second account on one site, and know who is signing in ([#1331](https://github.com/kirinnee/ferretry/issues/1331)) ([51b54b5](https://github.com/kirinnee/ferretry/commit/51b54b56ebee8fac5e3519f9ba59325bb675baf2))

## [4.230.0](https://github.com/kirinnee/ferretry/compare/v4.229.2...v4.230.0) (2026-11-02)

### Features

* **pwa:** the side panel lists the skills active in this session (B131 A1) ([#1337](https://github.com/kirinnee/ferretry/issues/1337)) ([3328fe9](https://github.com/kirinnee/ferretry/commit/3328fe99271e89f8f28c71dc5dc25f58ec3638a5))
* **relay:** the signed link bundle and the link-store wire (catalogs 3f-1) ([#1335](https://github.com/kirinnee/ferretry/issues/1335)) ([4fc49c2](https://github.com/kirinnee/ferretry/commit/4fc49c23223ee33765f227a915ae1a664c74eccd))

### Fixes

* **board:** only the owner's closing of a gate counts as asked ([#1340](https://github.com/kirinnee/ferretry/issues/1340)) ([7d62642](https://github.com/kirinnee/ferretry/commit/7d626425bc935d0c77d4425989f4c8344bf581de))

## [4.229.2](https://github.com/kirinnee/ferretry/compare/v4.229.1...v4.229.2) (2026-11-02)

### Fixes

* **board:** one gate item per card across every agenda ([#1336](https://github.com/kirinnee/ferretry/issues/1336)) ([14a023f](https://github.com/kirinnee/ferretry/commit/14a023fdc360759cb16ddef754f53e960846345b))
* **pwa:** credentials audit PR 2, the app ([#1332](https://github.com/kirinnee/ferretry/issues/1332)) ([7adb0f9](https://github.com/kirinnee/ferretry/commit/7adb0f91b04c769ae128e220c4632cb26eb4bb99))
* **pwa:** hold the compaction bar through pane gaps; swipe by touch only ([#1338](https://github.com/kirinnee/ferretry/issues/1338)) ([a002039](https://github.com/kirinnee/ferretry/commit/a002039f7472f6ab33404639965f78e6c05e22e2))

## [4.229.1](https://github.com/kirinnee/ferretry/compare/v4.229.0...v4.229.1) (2026-11-02)

### Fixes

* **accounts:** point ferrets to Approve on your phone for a phone prompt ([#1330](https://github.com/kirinnee/ferretry/issues/1330)) ([b1785a2](https://github.com/kirinnee/ferretry/commit/b1785a260282cd6633195c08d47bd3b46a009887))
* **credentials:** one source per fact and the ferret's view (audit PR 1) ([#1329](https://github.com/kirinnee/ferretry/issues/1329)) ([96092fb](https://github.com/kirinnee/ferretry/commit/96092fba6bc91aea3d6302b7cf4121794279e391))

## [4.229.0](https://github.com/kirinnee/ferretry/compare/v4.228.1...v4.229.0) (2026-11-02)

### Features

* **pwa:** versions you can see, compare, roll back and retire (catalogs 3d-4) ([#1327](https://github.com/kirinnee/ferretry/issues/1327)) ([3fbbca7](https://github.com/kirinnee/ferretry/commit/3fbbca7aa474240da2754f4c59c4e45b37bc628a))

## [4.228.1](https://github.com/kirinnee/ferretry/compare/v4.228.0...v4.228.1) (2026-11-02)

### Fixes

* **pwa:** line up the Inbox toolbar and list on phone and desktop ([#1326](https://github.com/kirinnee/ferretry/issues/1326)) ([8f6124f](https://github.com/kirinnee/ferretry/commit/8f6124fa66d78f25af583e9f0025d98dd9fc1028))

## [4.228.0](https://github.com/kirinnee/ferretry/compare/v4.227.1...v4.228.0) (2026-11-02)

### Features

* **catalogs:** make a version current, retire a version, and a signed version list (catalogs 3d-2) ([#1321](https://github.com/kirinnee/ferretry/issues/1321)) ([4de7aa1](https://github.com/kirinnee/ferretry/commit/4de7aa155bd1976962f2d4c8b65a90ffb006eff7))
* **pwa:** answer quickly on a wide screen ([#1325](https://github.com/kirinnee/ferretry/issues/1325)) ([a0302ae](https://github.com/kirinnee/ferretry/commit/a0302ae5dd45695df1b814adc7380ab0af20ac4b))
* **sign-in-rules:** standing sign-in rules in the app, and advertise sign-in-rules.1 (R3c-6) ([#1320](https://github.com/kirinnee/ferretry/issues/1320)) ([33cb671](https://github.com/kirinnee/ferretry/commit/33cb6716743c6126b6d1fdd56bd2cd2d97bae7ab)), closes [#rules](https://github.com/kirinnee/ferretry/issues/rules)

### Fixes

* **pwa:** sent words leave the composer under a phone keyboard; choose the phone button layout ([#1323](https://github.com/kirinnee/ferretry/issues/1323)) ([16ba89e](https://github.com/kirinnee/ferretry/commit/16ba89ed0449975962504cac5dedd025e301e5bb))

## [4.227.1](https://github.com/kirinnee/ferretry/compare/v4.227.0...v4.227.1) (2026-11-02)

### Fixes

* **agenda:** read a board past one bad entry, and say why the Inbox could not read it ([#1322](https://github.com/kirinnee/ferretry/issues/1322)) ([8e1fa1e](https://github.com/kirinnee/ferretry/commit/8e1fa1ea8f46470f17829b9027a890d927c0e03d))

## [4.227.0](https://github.com/kirinnee/ferretry/compare/v4.226.1...v4.227.0) (2026-11-02)

### Features

* **daemon:** what changed between versions, and publishing an item update (catalogs 3d-1) ([#1316](https://github.com/kirinnee/ferretry/issues/1316)) ([888044b](https://github.com/kirinnee/ferretry/commit/888044bebd68d2b8a9640ef43c2faa36ed0d05d6))
* **pwa:** one card UI, compact phone Inbox filters, swipe from the middle ([#1318](https://github.com/kirinnee/ferretry/issues/1318)) ([17f7a88](https://github.com/kirinnee/ferretry/commit/17f7a88f4101a139a4785fdaf3c5583ceefa9e3d))

## [4.226.1](https://github.com/kirinnee/ferretry/compare/v4.226.0...v4.226.1) (2026-11-02)

### Fixes

* **pwa:** rich text in task cards, label above a numbered list stays a label ([#1319](https://github.com/kirinnee/ferretry/issues/1319)) ([2713e99](https://github.com/kirinnee/ferretry/commit/2713e99ee5ee9b8e2cc958156138581fd05a4801))

## [4.226.0](https://github.com/kirinnee/ferretry/compare/v4.225.0...v4.226.0) (2026-11-02)

### Features

* **pwa:** one-tap Add with Undo, and the default catalog (catalogs 3c-4) ([#1315](https://github.com/kirinnee/ferretry/issues/1315)) ([1b1ef93](https://github.com/kirinnee/ferretry/commit/1b1ef932b0fc583bdd2478bee27f042a0c438187))

### Fixes

* **pwa:** put a peer message's footer on one row ([#1317](https://github.com/kirinnee/ferretry/issues/1317)) ([dade1e8](https://github.com/kirinnee/ferretry/commit/dade1e8f5854dfa19f28c72094892bcb7f8b694a))

## [4.225.0](https://github.com/kirinnee/ferretry/compare/v4.224.0...v4.225.0) (2026-11-02)

### Features

* **pwa:** Warden recent triggers, one row per trigger ([#1314](https://github.com/kirinnee/ferretry/issues/1314)) ([12de8c9](https://github.com/kirinnee/ferretry/commit/12de8c9b0d5c90b0d0e6bb10fc2fc73ef3187738))

## [4.224.0](https://github.com/kirinnee/ferretry/compare/v4.223.0...v4.224.0) (2026-11-01)

### Features

* **daemon:** one-tap Add into the default catalog, with Undo (catalogs 3c-3) ([#1308](https://github.com/kirinnee/ferretry/issues/1308)) ([acaf71a](https://github.com/kirinnee/ferretry/commit/acaf71a422c54be360fb60afcc30f069c59821e6))
* **pwa:** plan-approval cards on the swipe shell in Board Cards ([#1312](https://github.com/kirinnee/ferretry/issues/1312)) ([e788976](https://github.com/kirinnee/ferretry/commit/e788976dd29deb4369cb2e9fa04a37f4de08bc31))
* **sign-in-rules:** ferret rule suggestions and fy rules (R3c-5) ([#1311](https://github.com/kirinnee/ferretry/issues/1311)) ([adf5195](https://github.com/kirinnee/ferretry/commit/adf5195c393d9c8ed65aca7df8da94ddd38d4486))

### Fixes

* **catalogs:** mint share links for a machine reached through its relay ([#1310](https://github.com/kirinnee/ferretry/issues/1310)) ([d503eda](https://github.com/kirinnee/ferretry/commit/d503eda61a0bef6ac87f4aee57e50ed4d1667cbc))
* **pwa:** one Inbox count everywhere, and an Updating that ends ([#1313](https://github.com/kirinnee/ferretry/issues/1313)) ([eeaf1f4](https://github.com/kirinnee/ferretry/commit/eeaf1f409f39040814788c6f66af76c1b92d0d48)), closes [#1304](https://github.com/kirinnee/ferretry/issues/1304)
* **pwa:** tell only a machine that takes it which files are still uploading ([#1309](https://github.com/kirinnee/ferretry/issues/1309)) ([c1b4f7e](https://github.com/kirinnee/ferretry/commit/c1b4f7ef975caca45ffcab9bfeafff99e94d6aa2))
* **shared-drafts:** budget each device on its own, never meter a send's clear, and never move back on a repeat's answer ([#1306](https://github.com/kirinnee/ferretry/issues/1306)) ([77e1f91](https://github.com/kirinnee/ferretry/commit/77e1f91167125a9947a82c0a889704a4680d6a8f))

## [4.223.0](https://github.com/kirinnee/ferretry/compare/v4.222.0...v4.223.0) (2026-11-01)

### Features

* **pwa:** roomier phone Inbox with swipe-first cards ([#1304](https://github.com/kirinnee/ferretry/issues/1304)) ([8ea3fbb](https://github.com/kirinnee/ferretry/commit/8ea3fbb7ec91d15edf9c8f46ff65e0884b079232))
* **pwa:** share the composer's files and place across the owner's devices ([#1294](https://github.com/kirinnee/ferretry/issues/1294)) ([8ecb501](https://github.com/kirinnee/ferretry/commit/8ecb501f8d98ff8dc64b1c79cb42be1086e84cab))
* **sign-in-rules:** report terminal standing rules, the known limit accepted (R3c-T-on) ([#1307](https://github.com/kirinnee/ferretry/issues/1307)) ([f9da4d3](https://github.com/kirinnee/ferretry/commit/f9da4d37e2ec89c3cdb08b0f005c5e0a04e1206e))

## [4.222.0](https://github.com/kirinnee/ferretry/compare/v4.221.0...v4.222.0) (2026-11-01)

### Features

* **pwa:** keep the composer the same on every device with the session open ([#1287](https://github.com/kirinnee/ferretry/issues/1287)) ([5f16862](https://github.com/kirinnee/ferretry/commit/5f168627767668ec73f2362701d7a75a06ee0cfe)), closes [#1233](https://github.com/kirinnee/ferretry/issues/1233) [1287/#1294](https://github.com/1287/ferretry/issues/1294)
* **pwa:** lane stages in the lane editor, Internal board filter, shared snooze choices ([#1303](https://github.com/kirinnee/ferretry/issues/1303)) ([84d6669](https://github.com/kirinnee/ferretry/commit/84d66698ef9a786d0b4adaec3dacb619741dac84))
* **sign-in-rules:** standing rules for sudo, su and doas, kernel-proved (R3c-T) ([#1301](https://github.com/kirinnee/ferretry/issues/1301)) ([c23051c](https://github.com/kirinnee/ferretry/commit/c23051c54e77d72e4d1cd52c81fe0e7dbdb59dab))

### Fixes

* **daemon:** judge a start against a published fleet, never mid-apply ([#1305](https://github.com/kirinnee/ferretry/issues/1305)) ([d248f90](https://github.com/kirinnee/ferretry/commit/d248f90142a2aa5f42fab5860ea454b3928be8f9))

## [4.221.0](https://github.com/kirinnee/ferretry/compare/v4.220.2...v4.221.0) (2026-11-01)

### Features

* **daemon:** one shared item in many catalogs, and a default catalog (catalogs 3c-2) ([#1300](https://github.com/kirinnee/ferretry/issues/1300)) ([b2c7e9e](https://github.com/kirinnee/ferretry/commit/b2c7e9e6a587adf8ac4de26e6cbf38cb5f8e7014))

## [4.220.2](https://github.com/kirinnee/ferretry/compare/v4.220.1...v4.220.2) (2026-11-01)

### Fixes

* **board:** a ferret's lane change waits for the owner ([#1291](https://github.com/kirinnee/ferretry/issues/1291)) ([2075c9e](https://github.com/kirinnee/ferretry/commit/2075c9e0df3c8c294a0c69b3bb4ba17d307c5614))

## [4.220.1](https://github.com/kirinnee/ferretry/compare/v4.220.0...v4.220.1) (2026-11-01)

### Fixes

* **pwa:** every &task reference opens its card on this machine ([#1295](https://github.com/kirinnee/ferretry/issues/1295)) ([126d1c1](https://github.com/kirinnee/ferretry/commit/126d1c1b3cbe3fcfbd18104abe028ede369ca3ef))

## [4.220.0](https://github.com/kirinnee/ferretry/compare/v4.219.0...v4.220.0) (2026-11-01)

### Features

* **pwa:** declutter the catalog side panel and give every MCP row a ⋯ ([#1299](https://github.com/kirinnee/ferretry/issues/1299)) ([4db28e8](https://github.com/kirinnee/ferretry/commit/4db28e8174d1b1f75431a8fdcf04ce8641ad21fe))

### Fixes

* **agenda:** bind owner answers to the daemon's own items, not a forged sourceRef ([#1297](https://github.com/kirinnee/ferretry/issues/1297)) ([ee8c335](https://github.com/kirinnee/ferretry/commit/ee8c335180a803c7a88a3e94af0fccc439f1a868))
* **warden:** auto-moves check quota, headroom and record the actor ([#1296](https://github.com/kirinnee/ferretry/issues/1296)) ([1c72e48](https://github.com/kirinnee/ferretry/commit/1c72e4839f671ec4c7369339d0084cb465e55884))

## [4.219.0](https://github.com/kirinnee/ferretry/compare/v4.218.0...v4.219.0) (2026-11-01)

### Features

* **daemon:** catalogs store v2 with a shared item table, migrated from v1 (catalogs 3c-1) ([#1293](https://github.com/kirinnee/ferretry/issues/1293)) ([4c013cd](https://github.com/kirinnee/ferretry/commit/4c013cd0b5ec468fa3d214397e2938b1206e5dc3))
* **daemon:** fill sign-ins under standing rules through the shared matcher (R3c-4) ([#1282](https://github.com/kirinnee/ferretry/issues/1282)) ([105701f](https://github.com/kirinnee/ferretry/commit/105701fa80ae42bd86e90030d5e246eaa4827371))
* **pwa:** inbox gate items, the swipe-down compass and the owner-only Cards view ([#1283](https://github.com/kirinnee/ferretry/issues/1283)) ([5cdc716](https://github.com/kirinnee/ferretry/commit/5cdc716584a819cc2ae3897a32566d14b0342051))

## [4.218.0](https://github.com/kirinnee/ferretry/compare/v4.217.1...v4.218.0) (2026-11-01)

### Features

* **board:** gates ask the owner through one agenda item ([#1280](https://github.com/kirinnee/ferretry/issues/1280)) ([906326f](https://github.com/kirinnee/ferretry/commit/906326f9b76838dc4b6cea0a8a8b01e4114817c3)), closes [#1230](https://github.com/kirinnee/ferretry/issues/1230)
* **pwa:** a Sharing destination for catalogs, people and skills (catalogs 3a) ([#1290](https://github.com/kirinnee/ferretry/issues/1290)) ([1ab1496](https://github.com/kirinnee/ferretry/commit/1ab1496fe72f6265d6d61497c0a8c4e16adddb51))
* **pwa:** skill and MCP rows with Share and Add on the side (catalogs 3b) ([#1289](https://github.com/kirinnee/ferretry/issues/1289)) ([ccbada2](https://github.com/kirinnee/ferretry/commit/ccbada287861d699114941141c1738e6c9481012))

### Fixes

* **board:** read the owner's words from every turn and the send ledger ([#1292](https://github.com/kirinnee/ferretry/issues/1292)) ([61a05e2](https://github.com/kirinnee/ferretry/commit/61a05e25d2d0d2a067258c2688e2db84b4f5db81))
* **pwa:** Inbox card text can be highlighted; Inbox composer gets the mic ([#1288](https://github.com/kirinnee/ferretry/issues/1288)) ([89c4a8e](https://github.com/kirinnee/ferretry/commit/89c4a8ed03b96deb6ab69abe2011a8b50485f8f1))

## [4.217.1](https://github.com/kirinnee/ferretry/compare/v4.217.0...v4.217.1) (2026-11-01)

### Fixes

* **board:** let a card's assignee hand it down to its own sub-ferret ([#1286](https://github.com/kirinnee/ferretry/issues/1286)) ([72459e6](https://github.com/kirinnee/ferretry/commit/72459e6b54639f702cfbe57842f8df9045d0b32a))

## [4.217.0](https://github.com/kirinnee/ferretry/compare/v4.216.0...v4.217.0) (2026-11-01)

### Features

* **board:** gate line, turn-end gate check, fy board workflow show|edit ([#1279](https://github.com/kirinnee/ferretry/issues/1279)) ([c95ffa5](https://github.com/kirinnee/ferretry/commit/c95ffa5910106837c01a423eb432e149a24bacb4))

## [4.216.0](https://github.com/kirinnee/ferretry/compare/v4.215.0...v4.216.0) (2026-11-01)

### Features

* **board:** workflow stages — gates and automatic steps, stage migration, reported triggers ([#1281](https://github.com/kirinnee/ferretry/issues/1281)) ([db5e987](https://github.com/kirinnee/ferretry/commit/db5e987a8edf5c683e66c0bd4c94f86e93706745))
* **pwa:** put the snooze clock back in the card's one-row head ([#1284](https://github.com/kirinnee/ferretry/issues/1284)) ([326afb2](https://github.com/kirinnee/ferretry/commit/326afb2553fdc157b3dcb9234b6a12af6c1197b3))

## [4.215.0](https://github.com/kirinnee/ferretry/compare/v4.214.0...v4.215.0) (2026-11-01)

### Features

* **warden:** move a ferret that hit a limit to another login (autoMigrate) ([#1277](https://github.com/kirinnee/ferretry/issues/1277)) ([a6347e6](https://github.com/kirinnee/ferretry/commit/a6347e60c47e122d56372fe03638e5911719070f))

## [4.214.0](https://github.com/kirinnee/ferretry/compare/v4.213.1...v4.214.0) (2026-11-01)

### Features

* **agenda:** every segment keeps its lines, and long paragraphs draw a warning ([#1278](https://github.com/kirinnee/ferretry/issues/1278)) ([fbcd03f](https://github.com/kirinnee/ferretry/commit/fbcd03fac4d8d238cdd8547ebbdf67b59699b57f))
* **daemon:** standing sign-in rule service, store, routes, suspension and history (R3c-3) ([#1274](https://github.com/kirinnee/ferretry/issues/1274)) ([788bee4](https://github.com/kirinnee/ferretry/commit/788bee486d7c910c4b3cb41b1920136453e3086b)), closes [#write](https://github.com/kirinnee/ferretry/issues/write)
* **pwa:** inbox lists only person-asked cards to test, with project name ([#1275](https://github.com/kirinnee/ferretry/issues/1275)) ([b7d550d](https://github.com/kirinnee/ferretry/commit/b7d550d1db63a052a4ecf9bcf2739f20217d23ac))

## [4.213.1](https://github.com/kirinnee/ferretry/compare/v4.213.0...v4.213.1) (2026-11-01)

### Fixes

* **pwa:** route /join and /shared to the app on Pages ([#1231](https://github.com/kirinnee/ferretry/issues/1231)) ([a766bbd](https://github.com/kirinnee/ferretry/commit/a766bbde38c814112c22151086c587af9cd54fad))
* **pwa:** swipe down is Skip on every card; Not needed is a button only ([#1276](https://github.com/kirinnee/ferretry/issues/1276)) ([d3795a9](https://github.com/kirinnee/ferretry/commit/d3795a993f8c4eded4564ed02299cf5b463e0587))

## [4.213.0](https://github.com/kirinnee/ferretry/compare/v4.212.1...v4.213.0) (2026-11-01)

### Features

* **daemon:** stored passkey proofs for standing sign-in rules (R3c-2) ([#1272](https://github.com/kirinnee/ferretry/issues/1272)) ([aef4bd0](https://github.com/kirinnee/ferretry/commit/aef4bd0d6cbd7f3cae26ce841273f4e692a00fed))

## [4.212.1](https://github.com/kirinnee/ferretry/compare/v4.212.0...v4.212.1) (2026-11-01)

### Fixes

* **daemon:** bind the step-up witness so device commits stop answering 500 ([#1273](https://github.com/kirinnee/ferretry/issues/1273)) ([d32ba32](https://github.com/kirinnee/ferretry/commit/d32ba327a07e1dbfeea6912b891d6badb237cc56))

## [4.212.0](https://github.com/kirinnee/ferretry/compare/v4.211.0...v4.212.0) (2026-11-01)

### Features

* **protocol:** standing sign-in rule wire contract and the approve-sign-in-rule act (R3c-1) ([#1271](https://github.com/kirinnee/ferretry/issues/1271)) ([7e1bb43](https://github.com/kirinnee/ferretry/commit/7e1bb431defe13d2d65a3cce03e6dcde13412678))

### Fixes

* **fleet:** route the conversation lease store through checked folder handles (&B122) ([#1270](https://github.com/kirinnee/ferretry/issues/1270)) ([fa2092e](https://github.com/kirinnee/ferretry/commit/fa2092e70587a2145b7b4ac70072b200ab5341d2))

## [4.211.0](https://github.com/kirinnee/ferretry/compare/v4.210.1...v4.211.0) (2026-11-01)

### Features

* **pwa:** task-plan card, passkey-bound approval, advertise task-plan.1 ([#1268](https://github.com/kirinnee/ferretry/issues/1268)) ([edefedf](https://github.com/kirinnee/ferretry/commit/edefedf7cb7094ba00ee680e6a39f57a83939c28))

## [4.210.1](https://github.com/kirinnee/ferretry/compare/v4.210.0...v4.210.1) (2026-11-01)

### Fixes

* **fleet:** route the shared-history migration through checked folder handles (&B120) ([#1269](https://github.com/kirinnee/ferretry/issues/1269)) ([783b8ba](https://github.com/kirinnee/ferretry/commit/783b8baacdfe91d793087420a4d36f2e97b7c1c4)), closes [#1262](https://github.com/kirinnee/ferretry/issues/1262)

## [4.210.0](https://github.com/kirinnee/ferretry/compare/v4.209.0...v4.210.0) (2026-11-01)

### Features

* **daemon:** fill task-plan sign-ins through the shared matcher ([#1266](https://github.com/kirinnee/ferretry/issues/1266)) ([3872ad2](https://github.com/kirinnee/ferretry/commit/3872ad252fb9b1ff8801a53673383b025aa20141))

## [4.209.0](https://github.com/kirinnee/ferretry/compare/v4.208.0...v4.209.0) (2026-11-01)

### Features

* **pwa:** show the provisioner's skipped entries under each runtime ([#1267](https://github.com/kirinnee/ferretry/issues/1267)) ([6b838c0](https://github.com/kirinnee/ferretry/commit/6b838c00f736a75f3c2112132b8ac1946944747c))

## [4.208.0](https://github.com/kirinnee/ferretry/compare/v4.207.2...v4.208.0) (2026-11-01)

### Features

* **agent-tools:** task_plan tool and fy plan (R3a-3) ([#1265](https://github.com/kirinnee/ferretry/issues/1265)) ([2f127e2](https://github.com/kirinnee/ferretry/commit/2f127e2ce88b76ade1d13034eb4e7f69a5dfd430))

## [4.207.2](https://github.com/kirinnee/ferretry/compare/v4.207.1...v4.207.2) (2026-11-01)

### Fixes

* **fleet:** reach every provisioner destination through checked folder handles (&B118) ([#1262](https://github.com/kirinnee/ferretry/issues/1262)) ([ba00e24](https://github.com/kirinnee/ferretry/commit/ba00e2416d3694674178e0a088083d566d4f0c93))

## [4.207.1](https://github.com/kirinnee/ferretry/compare/v4.207.0...v4.207.1) (2026-11-01)

### Fixes

* **daemon:** keep full ctime precision and make the ABA rename test deterministic ([#1264](https://github.com/kirinnee/ferretry/issues/1264)) ([197dc8f](https://github.com/kirinnee/ferretry/commit/197dc8f78dc292cbf93edaefa67697adda4e15ee))

## [4.207.0](https://github.com/kirinnee/ferretry/compare/v4.206.1...v4.207.0) (2026-11-01)

### Features

* **daemon:** task plan service and owner routes (R3a-2) ([#1261](https://github.com/kirinnee/ferretry/issues/1261)) ([eba4f5e](https://github.com/kirinnee/ferretry/commit/eba4f5e53a659841080cdfa891b26bf40e0ce703))

## [4.206.1](https://github.com/kirinnee/ferretry/compare/v4.206.0...v4.206.1) (2026-11-01)

### Fixes

* keep component sources and agent session-file reads out of the state home ([#1260](https://github.com/kirinnee/ferretry/issues/1260)) ([c284c3c](https://github.com/kirinnee/ferretry/commit/c284c3c3a2cf285f43f255b0491f6d40d8b6c0ab)), closes [#1255](https://github.com/kirinnee/ferretry/issues/1255)

## [4.206.0](https://github.com/kirinnee/ferretry/compare/v4.205.1...v4.206.0) (2026-11-01)

### Features

* **protocol:** task plan wire contract and the approve-task-plan act (R3a-1) ([#1258](https://github.com/kirinnee/ferretry/issues/1258)) ([431a601](https://github.com/kirinnee/ferretry/commit/431a601d71cb26c040b87a86cd0bead5b629914a))
* **pwa:** Accounts screen and the staged 2FA seed card (R1-7) ([#1256](https://github.com/kirinnee/ferretry/issues/1256)) ([a07abf3](https://github.com/kirinnee/ferretry/commit/a07abf34c71510af07faccee5f1788f98daa5913))

### Fixes

* **daemon:** keep the agent file tools out of the state home ([#1255](https://github.com/kirinnee/ferretry/issues/1255)) ([85f4e39](https://github.com/kirinnee/ferretry/commit/85f4e39522f3db9a1088b56336cb4be9014a0452))
* **pwa:** run card fills its box; option labels show no literal Markdown ([#1259](https://github.com/kirinnee/ferretry/issues/1259)) ([4301068](https://github.com/kirinnee/ferretry/commit/430106816bb3ea913e0299f6951503954e9d5fb1))

## [4.205.1](https://github.com/kirinnee/ferretry/compare/v4.205.0...v4.205.1) (2026-11-01)

### Fixes

* **pwa:** keep the snooze menu on screen and let the run's to-test card scroll ([#1257](https://github.com/kirinnee/ferretry/issues/1257)) ([505a436](https://github.com/kirinnee/ferretry/commit/505a4367251db9a7ab2d0469909c7188265b464c))

## [4.205.0](https://github.com/kirinnee/ferretry/compare/v4.204.2...v4.205.0) (2026-11-01)

### Features

* **cli:** fy account over accounts, sign-ins and 2FA keys (R1-6) ([#1253](https://github.com/kirinnee/ferretry/issues/1253)) ([71954a0](https://github.com/kirinnee/ferretry/commit/71954a0b0ca6ef01987f443023c2f42a2e8f7168))

## [4.204.2](https://github.com/kirinnee/ferretry/compare/v4.204.1...v4.204.2) (2026-11-01)

### Fixes

* **daemon:** finish an early release before the unwinding boot may exit ([#1254](https://github.com/kirinnee/ferretry/issues/1254)) ([b715e81](https://github.com/kirinnee/ferretry/commit/b715e81f5f5c12f605b5707b2f756ebfae412b0c))

## [4.204.1](https://github.com/kirinnee/ferretry/compare/v4.204.0...v4.204.1) (2026-11-01)

### Fixes

* **nix:** make a stale bun-deps hash fail every build, not only cold caches ([#1251](https://github.com/kirinnee/ferretry/issues/1251)) ([7d3dc75](https://github.com/kirinnee/ferretry/commit/7d3dc752e44d04dfc3abc5027eb86c56bf51f6c0)), closes [#1244](https://github.com/kirinnee/ferretry/issues/1244)

## [4.204.0](https://github.com/kirinnee/ferretry/compare/v4.203.0...v4.204.0) (2026-11-01)

### Features

* **pwa:** code cards, automatic-codes setup panel and approve-on-phone card (R2-5) ([#1249](https://github.com/kirinnee/ferretry/issues/1249)) ([2dc2d0a](https://github.com/kirinnee/ferretry/commit/2dc2d0a89ea84c4baf63a1eafd5589a520b2c962))

### Fixes

* **daemon:** require the audit log on the agenda confirm and record the file kind ([#1250](https://github.com/kirinnee/ferretry/issues/1250)) ([3c621ca](https://github.com/kirinnee/ferretry/commit/3c621caa4ec07156f9193d2a9edafb779e0033e3))

## [4.203.0](https://github.com/kirinnee/ferretry/compare/v4.202.1...v4.203.0) (2026-11-01)

### Features

* **daemon:** take a ferret's sub-ferret lineage from its credential, and let a person revoke one (RF-4) ([#1248](https://github.com/kirinnee/ferretry/issues/1248)) ([bcfd16d](https://github.com/kirinnee/ferretry/commit/bcfd16d41d47e4bc44cd7f3bf347ec599af5298d))

## [4.202.1](https://github.com/kirinnee/ferretry/compare/v4.202.0...v4.202.1) (2026-11-01)

### Fixes

* **daemon:** let the owner answer a config-confirm agenda card ([#1245](https://github.com/kirinnee/ferretry/issues/1245)) ([69f9d49](https://github.com/kirinnee/ferretry/commit/69f9d495330005b32efca591f80f05de9639fc7f))

## [4.202.0](https://github.com/kirinnee/ferretry/compare/v4.201.0...v4.202.0) (2026-11-01)

### Features

* **accounts:** order sign-in cards by the owner's defaults and say why ([#1247](https://github.com/kirinnee/ferretry/issues/1247)) ([035030a](https://github.com/kirinnee/ferretry/commit/035030a809cdcbaf9267c6207731ac3f48f61f9e))

## [4.201.0](https://github.com/kirinnee/ferretry/compare/v4.200.0...v4.201.0) (2026-11-01)

### Features

* **daemon:** sequence one shared composer draft across the owner's devices ([#1233](https://github.com/kirinnee/ferretry/issues/1233)) ([2e73ca4](https://github.com/kirinnee/ferretry/commit/2e73ca4dd205de640aeb3eeef1e6b12f0f1c996a))
* **pwa:** snooze cards waiting for a try ([#1246](https://github.com/kirinnee/ferretry/issues/1246)) ([f835359](https://github.com/kirinnee/ferretry/commit/f835359a1cd03759840a511412f680f46727d393))

## [4.200.0](https://github.com/kirinnee/ferretry/compare/v4.199.1...v4.200.0) (2026-11-01)

### Features

* **cli:** a ferret's fy and MCP server present its own credential (RF-3) ([#1243](https://github.com/kirinnee/ferretry/issues/1243)) ([c46a365](https://github.com/kirinnee/ferretry/commit/c46a365b0fcc883caaed17726c01f7df4ef2f217))
* **daemon:** approve-on-phone card, daemon side (R2-4) ([#1244](https://github.com/kirinnee/ferretry/issues/1244)) ([bd7e104](https://github.com/kirinnee/ferretry/commit/bd7e1049a8f07ef6c701c70a9dbb328d3c39c20b))

## [4.199.1](https://github.com/kirinnee/ferretry/compare/v4.199.0...v4.199.1) (2026-11-01)

### Fixes

* **pwa:** stop a queued note from drawing a sent message twice ([#1228](https://github.com/kirinnee/ferretry/issues/1228)) ([dd39742](https://github.com/kirinnee/ferretry/commit/dd397420b420cf4e33b2f66a4d9b8ed896611fd9))

## [4.199.0](https://github.com/kirinnee/ferretry/compare/v4.198.0...v4.199.0) (2026-11-01)

### Features

* **daemon:** decide at the route spine whether a ferret may call each route (RF-2) ([#1242](https://github.com/kirinnee/ferretry/issues/1242)) ([90b9587](https://github.com/kirinnee/ferretry/commit/90b9587c90d12a50dc6a5036fbfa242b2e585601)), closes [#1240](https://github.com/kirinnee/ferretry/issues/1240)

## [4.198.0](https://github.com/kirinnee/ferretry/compare/v4.197.0...v4.198.0) (2026-11-01)

### Features

* **accounts:** default account per place in config/account-defaults.yaml (R1-4) ([#1240](https://github.com/kirinnee/ferretry/issues/1240)) ([072f74d](https://github.com/kirinnee/ferretry/commit/072f74db1c1124a611f0ed5245895bb2549e1fb5))
* **daemon:** code cards labelled by 2FA key and daemon-made TOTP per key (R2-3) ([#1241](https://github.com/kirinnee/ferretry/issues/1241)) ([9a96f3b](https://github.com/kirinnee/ferretry/commit/9a96f3b0059dd3edbc734fbdb42c57c3025eacfb))

## [4.197.0](https://github.com/kirinnee/ferretry/compare/v4.196.0...v4.197.0) (2026-11-01)

### Features

* **daemon:** 2FA keys in the store and the passkey-bound seed save (R2-2) ([#1236](https://github.com/kirinnee/ferretry/issues/1236)) ([79a578c](https://github.com/kirinnee/ferretry/commit/79a578c75284599ecd4272ec22590d59d33798e7))
* **daemon:** add the ferret session credential bearer class (RF-1) ([#1207](https://github.com/kirinnee/ferretry/issues/1207)) ([87c75cd](https://github.com/kirinnee/ferretry/commit/87c75cd105ca6029e2f79a841539c0eca5fdc41e))

## [4.196.0](https://github.com/kirinnee/ferretry/compare/v4.195.0...v4.196.0) (2026-11-01)

### Features

* **board:** make the board opt-in per project, with an owner-only switch ([#1237](https://github.com/kirinnee/ferretry/issues/1237)) ([9147a8a](https://github.com/kirinnee/ferretry/commit/9147a8a1d946819470bbc635c5a9625eef1e1864))
* **secure-copy:** copy rules may target programs in the owner's own profile (setting, off by default) ([#1235](https://github.com/kirinnee/ferretry/issues/1235)) ([80363b5](https://github.com/kirinnee/ferretry/commit/80363b5e5b5a640ffa3241c1099eb6e507451547))

## [4.195.0](https://github.com/kirinnee/ferretry/compare/v4.194.0...v4.195.0) (2026-11-01)

### Features

* **daemon:** the input card bridge over sign-ins (R1-3) ([#1234](https://github.com/kirinnee/ferretry/issues/1234)) ([2967cd1](https://github.com/kirinnee/ferretry/commit/2967cd178976fe857403c4c8e98149bf7752c168))

### Fixes

* **pwa:** match the run pager's 2/2 in the swipe-down Skip test ([#1238](https://github.com/kirinnee/ferretry/issues/1238)) ([c0fb908](https://github.com/kirinnee/ferretry/commit/c0fb9089972d582a30889c3452cb772e3b49ca5e))

## [4.194.0](https://github.com/kirinnee/ferretry/compare/v4.193.0...v4.194.0) (2026-11-01)

### Features

* **pwa:** one-row agenda card head with marquee title and ⓘ ([#1229](https://github.com/kirinnee/ferretry/issues/1229)) ([2df6343](https://github.com/kirinnee/ferretry/commit/2df6343256f2b9dbf26ad2d9108975aac4ba23d5))
* **pwa:** swipe to-test cards left=Done, right=Not good, down=Skip; name the task ([#1230](https://github.com/kirinnee/ferretry/issues/1230)) ([a2ab0c8](https://github.com/kirinnee/ferretry/commit/a2ab0c833b57c37fc5e7ed66b9739db4843b73e7))

## [4.193.0](https://github.com/kirinnee/ferretry/compare/v4.192.0...v4.193.0) (2026-11-01)

### Features

* **agenda:** form items answered with one Send ([#1199](https://github.com/kirinnee/ferretry/issues/1199)) ([567025b](https://github.com/kirinnee/ferretry/commit/567025bd55307707693cde230f4a1a14f6cbc6aa))
* **cli:** search cards and agenda items, and check for related work before filing ([#1197](https://github.com/kirinnee/ferretry/issues/1197)) ([1ba2331](https://github.com/kirinnee/ferretry/commit/1ba2331119df994e72a4cd35a9257f2e5c71c84d))

### Fixes

* **fleet:** tighten pack wording so the prompt fits its cap again ([#1232](https://github.com/kirinnee/ferretry/issues/1232)) ([3845722](https://github.com/kirinnee/ferretry/commit/3845722639a4376f3af6a87e83e386ea4fdf12f5)), closes [#1197](https://github.com/kirinnee/ferretry/issues/1197) [#1199](https://github.com/kirinnee/ferretry/issues/1199)

## [4.192.0](https://github.com/kirinnee/ferretry/compare/v4.191.1...v4.192.0) (2026-11-01)

### Features

* **daemon:** accounts store, boot migration and routes (R1-2) ([#1225](https://github.com/kirinnee/ferretry/issues/1225)) ([afe346f](https://github.com/kirinnee/ferretry/commit/afe346f0fc6797170e4b61facad5bc810d09f16c))
* **pwa:** answer quickly includes the cards waiting for a try ([#1226](https://github.com/kirinnee/ferretry/issues/1226)) ([9345d42](https://github.com/kirinnee/ferretry/commit/9345d423669f7399fecf257aed546a5a3147b5b3))
* **pwa:** share catalogs with people, join and browse (phase 2c) ([#1209](https://github.com/kirinnee/ferretry/issues/1209)) ([8f573d3](https://github.com/kirinnee/ferretry/commit/8f573d32490bc031725938f14f482c27504602cd))

### Fixes

* **input:** prove every reader of a secret card's terminal, and trust a store path only from a root folder ([#1223](https://github.com/kirinnee/ferretry/issues/1223)) ([27beef4](https://github.com/kirinnee/ferretry/commit/27beef4147c80d70f8345a84a6cd31d6ba91f8cc))

## [4.191.1](https://github.com/kirinnee/ferretry/compare/v4.191.0...v4.191.1) (2026-11-01)

### Fixes

* **input:** read look-alike spellings, narrow the echo-off code exception, cap high pushes per ferret ([#1218](https://github.com/kirinnee/ferretry/issues/1218)) ([a443142](https://github.com/kirinnee/ferretry/commit/a4431420a8ca7d12ac8589f2d5b1127242b7d23b))

## [4.191.0](https://github.com/kirinnee/ferretry/compare/v4.190.0...v4.191.0) (2026-11-01)

### Features

* **protocol:** 2FA keys and approve-on-phone data model (R2-1) ([#1222](https://github.com/kirinnee/ferretry/issues/1222)) ([a086429](https://github.com/kirinnee/ferretry/commit/a086429c3c333468a459371d79fc1b29c9986f57))
* **pwa:** condense the browser tab into one bar ([#1216](https://github.com/kirinnee/ferretry/issues/1216)) ([be126ed](https://github.com/kirinnee/ferretry/commit/be126edb09266ab3b515474253941575bc20558e))
* **pwa:** find cards and agenda items by any words in the finder and pickers ([#1203](https://github.com/kirinnee/ferretry/issues/1203)) ([cd2fe60](https://github.com/kirinnee/ferretry/commit/cd2fe60798432c490139264374ec0a33deaf011b))
* **pwa:** notifications open the installed app at the Inbox item ([#1219](https://github.com/kirinnee/ferretry/issues/1219)) ([ee53a33](https://github.com/kirinnee/ferretry/commit/ee53a3334a334751f55692e707bc04d23cbb6be2))
* **pwa:** open the task panel on a card stack with swipe Done / Not good ([#1215](https://github.com/kirinnee/ferretry/issues/1215)) ([f6a98e6](https://github.com/kirinnee/ferretry/commit/f6a98e68205c85d2d5d1d39a669931f7263438e7))

## [4.190.0](https://github.com/kirinnee/ferretry/compare/v4.189.0...v4.190.0) (2026-11-01)

### Features

* **notifications:** skip an unreadable ledger line and say when pushes fail ([#1204](https://github.com/kirinnee/ferretry/issues/1204)) ([7bd0d5e](https://github.com/kirinnee/ferretry/commit/7bd0d5e66921df575e27ef9441ee1fcea50780f1))
* **protocol:** accounts and sign-ins data model (R1-1) ([#1201](https://github.com/kirinnee/ferretry/issues/1201)) ([8e5eed1](https://github.com/kirinnee/ferretry/commit/8e5eed1353687635d9ae3a2439a92f1ce6631f58))
* **pwa:** cards waiting for a try appear in the Inbox with swipe Done / Not good ([#1210](https://github.com/kirinnee/ferretry/issues/1210)) ([2d6d605](https://github.com/kirinnee/ferretry/commit/2d6d605dccd2446d3c35847fbc7782802ea109a8))
* **pwa:** machine home overview at /d/:id ([#1214](https://github.com/kirinnee/ferretry/issues/1214)) ([90810f5](https://github.com/kirinnee/ferretry/commit/90810f5ed26cc5c0f3970c32243efead10790159))

### Fixes

* **agenda:** never let a question end with only Got it ([#1208](https://github.com/kirinnee/ferretry/issues/1208)) ([bae32dd](https://github.com/kirinnee/ferretry/commit/bae32dd9fcce098f5097a33b15ce52ad10677592))
* **analytics:** price what we can, say why the rest is unpriced ([#1221](https://github.com/kirinnee/ferretry/issues/1221)) ([25f018c](https://github.com/kirinnee/ferretry/commit/25f018cb39d18423a2af24b601df3059a2a21df7))
* **grants:** let Sharing follow Pairing for devices paired before it existed ([#1205](https://github.com/kirinnee/ferretry/issues/1205)) ([9555930](https://github.com/kirinnee/ferretry/commit/95559305c6bd9285e8891af6089c79bbc76dbd08))
* **pwa:** a markdown table never paints over an agenda card's sticky head ([#1220](https://github.com/kirinnee/ferretry/issues/1220)) ([5ebfa20](https://github.com/kirinnee/ferretry/commit/5ebfa20ece9cdc3f2b325db846c18e3cdb9acb39))

## [4.189.0](https://github.com/kirinnee/ferretry/compare/v4.188.0...v4.189.0) (2026-10-31)

### Features

* **input:** the code sensitivity for one-time codes, and high-priority code pushes (R0b) ([#1206](https://github.com/kirinnee/ferretry/issues/1206)) ([3e32166](https://github.com/kirinnee/ferretry/commit/3e32166dbf306fe56387ff73ccad074c05122af4))

## [4.188.0](https://github.com/kirinnee/ferretry/compare/v4.187.1...v4.188.0) (2026-10-31)

### Features

* **daemon:** one fast search over cards and agenda items, with a related check ([#1196](https://github.com/kirinnee/ferretry/issues/1196)) ([5b1dc02](https://github.com/kirinnee/ferretry/commit/5b1dc02bb2124cd3e16dbacbc52e92e36e15607a))

## [4.187.1](https://github.com/kirinnee/ferretry/compare/v4.187.0...v4.187.1) (2026-10-31)

### Fixes

* **pwa:** no band above the composer in a chat with no agenda ([#1212](https://github.com/kirinnee/ferretry/issues/1212)) ([a14cb7a](https://github.com/kirinnee/ferretry/commit/a14cb7a2e6d69dd24e806e8851a763d475ed2792))

## [4.187.0](https://github.com/kirinnee/ferretry/compare/v4.186.0...v4.187.0) (2026-10-31)

### Features

* **pwa:** name and filter by daemon on the Warden page ([#1200](https://github.com/kirinnee/ferretry/issues/1200)) ([a0ef4e4](https://github.com/kirinnee/ferretry/commit/a0ef4e40fa1b882e1f833478cf3ee5b5ebb96a5b))

### Fixes

* **pwa:** one rule decides every Resume button ([#1202](https://github.com/kirinnee/ferretry/issues/1202)) ([4013ddb](https://github.com/kirinnee/ferretry/commit/4013ddbe1587df5ec31d33ed83e883c1bfac0018))

## [4.186.0](https://github.com/kirinnee/ferretry/compare/v4.185.0...v4.186.0) (2026-10-31)

### Features

* **account:** fy account and account_hint/account_propose (R0-B) ([#1194](https://github.com/kirinnee/ferretry/issues/1194)) ([3160b47](https://github.com/kirinnee/ferretry/commit/3160b47206ad766bf31c9c4e82aa4d8d1fb6e72e))
* Ferretry-sent chat messages draw as one system row ([#1193](https://github.com/kirinnee/ferretry/issues/1193)) ([e5cfa9d](https://github.com/kirinnee/ferretry/commit/e5cfa9d23d92519833363ebf6ee8e6eab9d9a41b))
* **pwa:** split Settings Secrets into Secrets, Accounts and Secure copy (R0-A) ([#1195](https://github.com/kirinnee/ferretry/issues/1195)) ([1ab25cb](https://github.com/kirinnee/ferretry/commit/1ab25cb9595f73b2aa1284da668b4246b8da0d36))

### Fixes

* **notifications:** read pre-rename ledger lines again, so the phone buzzes ([#1198](https://github.com/kirinnee/ferretry/issues/1198)) ([2f785a4](https://github.com/kirinnee/ferretry/commit/2f785a4631af1cfead4db56a1cf91a6465219281)), closes [#943](https://github.com/kirinnee/ferretry/issues/943)

## [4.185.0](https://github.com/kirinnee/ferretry/compare/v4.184.0...v4.185.0) (2026-10-31)

### Features

* **pwa:** sticky agenda item head and answer row; one row above the composer ([#1192](https://github.com/kirinnee/ferretry/issues/1192)) ([ef974a5](https://github.com/kirinnee/ferretry/commit/ef974a5ce0d92cdd1e68461f343b4eecccf93329))

## [4.184.0](https://github.com/kirinnee/ferretry/compare/v4.183.0...v4.184.0) (2026-10-31)

### Features

* **catalogs:** join and member sessions on the publisher (phase 2b-2) ([#1191](https://github.com/kirinnee/ferretry/issues/1191)) ([6655def](https://github.com/kirinnee/ferretry/commit/6655def4e9ff76d63d7c1fd096e9a25d3deae088))

## [4.183.0](https://github.com/kirinnee/ferretry/compare/v4.182.0...v4.183.0) (2026-10-31)

### Features

* **agenda:** one clear answer shape per card kind ([#1190](https://github.com/kirinnee/ferretry/issues/1190)) ([33a5312](https://github.com/kirinnee/ferretry/commit/33a53122d9bca8b9007505433df79974b91fca72))

## [4.182.0](https://github.com/kirinnee/ferretry/compare/v4.181.0...v4.182.0) (2026-10-31)

### Features

* **input:** adaptive post-typing lock — 10 s when proven hidden (!A149) ([#1187](https://github.com/kirinnee/ferretry/issues/1187)) ([ad1f86b](https://github.com/kirinnee/ferretry/commit/ad1f86b61945af80d2c32d343d498181980f00ab))

## [4.181.0](https://github.com/kirinnee/ferretry/compare/v4.180.1...v4.181.0) (2026-10-31)

### Features

* **catalogs:** mint shares and manage members (phase 2b-1) ([#1186](https://github.com/kirinnee/ferretry/issues/1186)) ([8bfd713](https://github.com/kirinnee/ferretry/commit/8bfd71382c1a317458c228847261c60f92bc242a))
* **logins:** login recipes and daemon-observed sign-in facts ([#1183](https://github.com/kirinnee/ferretry/issues/1183)) ([33ba1ca](https://github.com/kirinnee/ferretry/commit/33ba1cad77f5e23f4ee536d0229f228932f1a1c3))
* **warden:** flag and chase a sub-ferret that never answered its parent ([#1165](https://github.com/kirinnee/ferretry/issues/1165)) ([4903327](https://github.com/kirinnee/ferretry/commit/49033274b4fbc27bc451a178e1b7c7fdc170b5ab))

### Fixes

* **pwa:** a diagram never traps the page's scroll ([#1189](https://github.com/kirinnee/ferretry/issues/1189)) ([a98abd1](https://github.com/kirinnee/ferretry/commit/a98abd1b99f03a82dfb6b7653f204fcc998f2f3d))
* **pwa:** draw one bullet for a point that carries its own list marker ([#1188](https://github.com/kirinnee/ferretry/issues/1188)) ([b5dbad7](https://github.com/kirinnee/ferretry/commit/b5dbad78526b0f4010a5a2a6fe91fc7378eb63a0))

## [4.180.1](https://github.com/kirinnee/ferretry/compare/v4.180.0...v4.180.1) (2026-10-31)

### Fixes

* **input:** re-find a target that changed under the card instead of refusing it forever ([#1184](https://github.com/kirinnee/ferretry/issues/1184)) ([9b9e03e](https://github.com/kirinnee/ferretry/commit/9b9e03ed679db19d28c8070c40eb43e0b567731e))
* **pwa:** task picker lists every open human card of the project ([#1185](https://github.com/kirinnee/ferretry/issues/1185)) ([5ce9f72](https://github.com/kirinnee/ferretry/commit/5ce9f72e69560f8895e21503bf7914011cee00c7))

## [4.180.0](https://github.com/kirinnee/ferretry/compare/v4.179.0...v4.180.0) (2026-10-31)

### Features

* **protocol:** add the catalog members contract (catalogs phase 2a) ([#1182](https://github.com/kirinnee/ferretry/issues/1182)) ([a5f2be6](https://github.com/kirinnee/ferretry/commit/a5f2be6ab837cc641547d0da23c18aad244975c3))

## [4.179.0](https://github.com/kirinnee/ferretry/compare/v4.178.0...v4.179.0) (2026-10-31)

### Features

* **logins:** sign-in method, login domains and a login hint; never passkeys ([#1181](https://github.com/kirinnee/ferretry/issues/1181)) ([96a1d24](https://github.com/kirinnee/ferretry/commit/96a1d24d26fe40af4a903b74034b161e716090c4))

## [4.178.0](https://github.com/kirinnee/ferretry/compare/v4.177.2...v4.178.0) (2026-10-31)

### Features

* **pwa:** add to catalog, catalogs settings and install from a catalog file (phase 1c) ([#1176](https://github.com/kirinnee/ferretry/issues/1176)) ([9c82097](https://github.com/kirinnee/ferretry/commit/9c82097a2f632d2f30d5e9cc0b4fff73ff247ab6))

## [4.177.2](https://github.com/kirinnee/ferretry/compare/v4.177.1...v4.177.2) (2026-10-31)

### Fixes

* **pwa:** stop the jump-to-latest flicker at the bottom of a chat ([#1180](https://github.com/kirinnee/ferretry/issues/1180)) ([8418b45](https://github.com/kirinnee/ferretry/commit/8418b454a4d64b37f574ad9171429b863fca850e))

## [4.177.1](https://github.com/kirinnee/ferretry/compare/v4.177.0...v4.177.1) (2026-10-31)

### Fixes

* **agenda:** a bare Got it on an info item no longer wakes the ferret ([#1178](https://github.com/kirinnee/ferretry/issues/1178)) ([ae589bd](https://github.com/kirinnee/ferretry/commit/ae589bd4ae4dc9892990141a9b0157a8fa2b0016))
* **cli:** give fy catalog install, installs and uninstall real --json output ([#1177](https://github.com/kirinnee/ferretry/issues/1177)) ([ce29952](https://github.com/kirinnee/ferretry/commit/ce2995275d2112da31e132fd248dd451ec501bb9))
* **test:** wait for a daemon's tmux client to leave before kill-server ([#1179](https://github.com/kirinnee/ferretry/issues/1179)) ([82f7d85](https://github.com/kirinnee/ferretry/commit/82f7d85b936a94177bc73c2e772ce5726d0c2c76))

## [4.177.0](https://github.com/kirinnee/ferretry/compare/v4.176.0...v4.177.0) (2026-10-31)

### Features

* **catalogs:** publish catalogs and export a signed file (phase 1a) ([#1171](https://github.com/kirinnee/ferretry/issues/1171)) ([0ef68cb](https://github.com/kirinnee/ferretry/commit/0ef68cb026b0aa2cd6d7ea8289dd6c8abc545b25))

## [4.176.0](https://github.com/kirinnee/ferretry/compare/v4.175.0...v4.176.0) (2026-10-31)

### Features

* **catalogs:** install a catalog item from a signed file (phase 1b) ([#1170](https://github.com/kirinnee/ferretry/issues/1170)) ([e6a9309](https://github.com/kirinnee/ferretry/commit/e6a93094d1b072697d4cba683ffcf38c4437776b))

### Fixes

* **daemon:** give process provenance an explicit no-procfs value ([#1175](https://github.com/kirinnee/ferretry/issues/1175)) ([0afd380](https://github.com/kirinnee/ferretry/commit/0afd380eb4fc233cc686d709b9313de9c78898b5))

## [4.175.0](https://github.com/kirinnee/ferretry/compare/v4.174.0...v4.175.0) (2026-10-31)

### Features

* **secure-copy:** copy a page element, and keep its page out of pictures (SC3b) ([#1172](https://github.com/kirinnee/ferretry/issues/1172)) ([0966af3](https://github.com/kirinnee/ferretry/commit/0966af31e22bbdd82876607904ce3de683e7accf)), closes [#F230](https://github.com/kirinnee/ferretry/issues/F230)

## [4.174.0](https://github.com/kirinnee/ferretry/compare/v4.173.0...v4.174.0) (2026-10-31)

### Features

* **warden:** let Jev's confidence bars go down to 30%, default 70% ([#1174](https://github.com/kirinnee/ferretry/issues/1174)) ([31df41e](https://github.com/kirinnee/ferretry/commit/31df41eddf5ede306636b205f6129f9c74a12ecc))

### Fixes

* **pwa:** offer the budget editor only on a machine that keeps budgets ([#1173](https://github.com/kirinnee/ferretry/issues/1173)) ([19902af](https://github.com/kirinnee/ferretry/commit/19902aff624bff70932fa3a6fab8f595e02c2cc3))

## [4.173.0](https://github.com/kirinnee/ferretry/compare/v4.172.0...v4.173.0) (2026-10-31)

### Features

* **secure-copy:** paste a secure copy into a page field, and name the file a copy came from (SC3a) ([#1169](https://github.com/kirinnee/ferretry/issues/1169)) ([4400a6c](https://github.com/kirinnee/ferretry/commit/4400a6c85bec65dec13f1846366a33dbb4a136ee)), closes [#1147](https://github.com/kirinnee/ferretry/issues/1147) [#F230](https://github.com/kirinnee/ferretry/issues/F230)

## [4.172.0](https://github.com/kirinnee/ferretry/compare/v4.171.0...v4.172.0) (2026-10-31)

### Features

* **protocol:** add the signed catalog contract (catalogs phase 0) ([#1166](https://github.com/kirinnee/ferretry/issues/1166)) ([ccd0166](https://github.com/kirinnee/ferretry/commit/ccd01667a3235d61bd5d1d5d13d164bac761a3f1))

## [4.171.0](https://github.com/kirinnee/ferretry/compare/v4.170.0...v4.171.0) (2026-10-31)

### Features

* **pwa:** show and edit login spend budgets ([#1073](https://github.com/kirinnee/ferretry/issues/1073)) ([459daca](https://github.com/kirinnee/ferretry/commit/459daca5b4dbb4241dca7a8f39a461a0d6c36359))
* **send:** never tell a ferret no reply is needed; add send --expect-reply ([#1167](https://github.com/kirinnee/ferretry/issues/1167)) ([2fd0bc9](https://github.com/kirinnee/ferretry/commit/2fd0bc91213dbf46bead6027bdd85bee839ca084))

### Fixes

* **board:** an unassigned Todo child never keeps its parent from being orphaned ([#1168](https://github.com/kirinnee/ferretry/issues/1168)) ([9d74719](https://github.com/kirinnee/ferretry/commit/9d74719df3e51e0382a1d8696e6448d13a192396))

## [4.170.0](https://github.com/kirinnee/ferretry/compare/v4.169.0...v4.170.0) (2026-10-31)

### Features

* **daemon:** per-login daily and weekly spend budgets with a trigger and a hard limit ([#1057](https://github.com/kirinnee/ferretry/issues/1057)) ([e963c93](https://github.com/kirinnee/ferretry/commit/e963c933b1960f822f75a3cde5c93d7303bb5a37))

## [4.169.0](https://github.com/kirinnee/ferretry/compare/v4.168.2...v4.169.0) (2026-10-31)

### Features

* **fleet:** teach ferrets the input bridge for web logins (P4 instruction) ([#1148](https://github.com/kirinnee/ferretry/issues/1148)) ([26239ff](https://github.com/kirinnee/ferretry/commit/26239ff3f6707f88f751fb1c3486541520c4b1c0))
* **input:** pages through the input bridge — browser fields, page holds, passkeys off (P4) ([#1147](https://github.com/kirinnee/ferretry/issues/1147)) ([49ecf9e](https://github.com/kirinnee/ferretry/commit/49ecf9ed6dd23cc94d5812e2b3b2b249f31bb688))

### Fixes

* **quota:** record a Codex turn that ended on its usage limit as rate limited ([#1164](https://github.com/kirinnee/ferretry/issues/1164)) ([e44f119](https://github.com/kirinnee/ferretry/commit/e44f119aedb7acd593d9f4697c253796fb3da0a0))

## [4.168.2](https://github.com/kirinnee/ferretry/compare/v4.168.1...v4.168.2) (2026-10-31)

### Fixes

* **pwa:** give Jump to latest its own row so it never hides the last block ([#1163](https://github.com/kirinnee/ferretry/issues/1163)) ([ac60600](https://github.com/kirinnee/ferretry/commit/ac60600b0b4af08ce21c76d8ba89610d69481599))

## [4.168.1](https://github.com/kirinnee/ferretry/compare/v4.168.0...v4.168.1) (2026-10-31)

### Fixes

* **secrets:** refuse a ferret every write to the secret store ([#1162](https://github.com/kirinnee/ferretry/issues/1162)) ([54b36d0](https://github.com/kirinnee/ferretry/commit/54b36d088adc627275c3661da216008c4dcb800d))

## [4.168.0](https://github.com/kirinnee/ferretry/compare/v4.167.0...v4.168.0) (2026-10-31)

### Features

* **secure-copy:** paste a secure copy into the secret store (SC2b) ([#1161](https://github.com/kirinnee/ferretry/issues/1161)) ([4a6c07a](https://github.com/kirinnee/ferretry/commit/4a6c07a1e2e1a68726e87653e6de12fd80b2bba7)), closes [#F230](https://github.com/kirinnee/ferretry/issues/F230)

## [4.167.0](https://github.com/kirinnee/ferretry/compare/v4.166.0...v4.167.0) (2026-10-31)

### Features

* **secure-copy:** paste a sealed copy into a terminal, approved by the owner or in advance (SC2a) ([#1159](https://github.com/kirinnee/ferretry/issues/1159)) ([e75a77a](https://github.com/kirinnee/ferretry/commit/e75a77abfe1a318fe70a0028d54eca8b9cc83265))

## [4.166.0](https://github.com/kirinnee/ferretry/compare/v4.165.0...v4.166.0) (2026-10-31)

### Features

* **secure-copy:** seal what a command prints, paste by handle later (SC1) ([#1139](https://github.com/kirinnee/ferretry/issues/1139)) ([2ec8e4e](https://github.com/kirinnee/ferretry/commit/2ec8e4e0a5119987f03ff75b27165914d0d59f77))

## [4.165.0](https://github.com/kirinnee/ferretry/compare/v4.164.0...v4.165.0) (2026-10-31)

### Features

* **input:** cards of several fields, each with its own sensitivity (P2) ([#1134](https://github.com/kirinnee/ferretry/issues/1134)) ([03fc192](https://github.com/kirinnee/ferretry/commit/03fc1923817aec6f34169708aac7f423c6d0c784))

## [4.164.0](https://github.com/kirinnee/ferretry/compare/v4.163.0...v4.164.0) (2026-10-31)

### Features

* **input:** saved logins — save as, one-tap use, 2FA codes (P3) ([#1094](https://github.com/kirinnee/ferretry/issues/1094)) ([fc7a543](https://github.com/kirinnee/ferretry/commit/fc7a543035574a4f75dcd53b327b1a94e68ee8ae))

## [4.163.0](https://github.com/kirinnee/ferretry/compare/v4.162.0...v4.163.0) (2026-10-31)

### Features

* **daemon:** secure input bridge for terminal secrets (P1) ([#1013](https://github.com/kirinnee/ferretry/issues/1013)) ([d39a164](https://github.com/kirinnee/ferretry/commit/d39a16472bb3315175b6ac5efffbf7cdd40300d1))

## [4.162.0](https://github.com/kirinnee/ferretry/compare/v4.161.0...v4.162.0) (2026-10-31)

### Features

* **daemon:** make the public /usage and /metrics feeds opt-in ([#1156](https://github.com/kirinnee/ferretry/issues/1156)) ([fac289b](https://github.com/kirinnee/ferretry/commit/fac289b04d58cc779518466d3fb39af5287f785b))
* **daemon:** warn in doctor when a shared host's user slice is uncapped or linger is off ([#1160](https://github.com/kirinnee/ferretry/issues/1160)) ([4604263](https://github.com/kirinnee/ferretry/commit/460426394bd05b1ac64302292361315ecb8aa8e6))

### Fixes

* **cli:** keep the daemon lifecycle claim in the user's private runtime directory ([#1158](https://github.com/kirinnee/ferretry/issues/1158)) ([3a0bb58](https://github.com/kirinnee/ferretry/commit/3a0bb5826b02449c1b3699fc059b89b42af3a01c))
* **daemon:** send tmux pane environment and typed keys on stdin, never in argv ([#1115](https://github.com/kirinnee/ferretry/issues/1115)) ([942e002](https://github.com/kirinnee/ferretry/commit/942e0027f40037eadf5be25da5e0cd8e5970705f))

## [4.161.0](https://github.com/kirinnee/ferretry/compare/v4.160.1...v4.161.0) (2026-10-31)

### Features

* **board:** teach ferrets which lane by the work, and enter it for them ([#1150](https://github.com/kirinnee/ferretry/issues/1150)) ([fd63e3f](https://github.com/kirinnee/ferretry/commit/fd63e3fb563e54810062ea57c46ba7e1ed270438))
* **browser:** browserPorts setting and fy browser firewall entry ([#1128](https://github.com/kirinnee/ferretry/issues/1128)) ([8e4e10f](https://github.com/kirinnee/ferretry/commit/8e4e10f944f313dbdd48c16f79b1e56a6abab185))
* **daemon:** gzip large JSON answers on every carrier ([#1140](https://github.com/kirinnee/ferretry/issues/1140)) ([4363fbb](https://github.com/kirinnee/ferretry/commit/4363fbb5602af35705853462bba98c669225a54a))
* **daemon:** warn when the loopback firewall is failed, missing, stale or unverified ([#1130](https://github.com/kirinnee/ferretry/issues/1130)) ([ac8dfe7](https://github.com/kirinnee/ferretry/commit/ac8dfe7260bb911d0ebf8e0b362d6f60fa5d3229))
* **pwa:** fit, zoom and pan diagrams ([#1142](https://github.com/kirinnee/ferretry/issues/1142)) ([63fd214](https://github.com/kirinnee/ferretry/commit/63fd2144d016491c190f89a0f5c4b87810ddc037))
* **warden:** ask Jev a yes/no decision tree instead of one 7-way choice ([#1141](https://github.com/kirinnee/ferretry/issues/1141)) ([17372a5](https://github.com/kirinnee/ferretry/commit/17372a50072e50d67a4f8ef9bcd4df62b2cf8f5d))

### Fixes

* **daemon:** do not start the Codex link sign-in on its own on a shared host ([#1155](https://github.com/kirinnee/ferretry/issues/1155)) ([9b2de76](https://github.com/kirinnee/ferretry/commit/9b2de767d6a6c7b27cfdc6b6b409e33f25b1629c))
* **daemon:** re-assert owner-only mode on an existing API token at boot ([#1157](https://github.com/kirinnee/ferretry/issues/1157)) ([53fb082](https://github.com/kirinnee/ferretry/commit/53fb082efcbc10e70bfbf4f121a9aaaccf5cee01))
* **daemon:** read a token from the Authorization header only, never from a URL ([#1154](https://github.com/kirinnee/ferretry/issues/1154)) ([887562e](https://github.com/kirinnee/ferretry/commit/887562ef994bd6cd96871a82a52a89aa9a125247))
* **daemon:** stop board github watch activities nesting inside each other ([#1152](https://github.com/kirinnee/ferretry/issues/1152)) ([85986dc](https://github.com/kirinnee/ferretry/commit/85986dcad7ac169c2fafac169e73e529f6c8ef45))
* **pwa:** show only the parts of a reply that are about the agenda item ([#1146](https://github.com/kirinnee/ferretry/issues/1146)) ([f6c2e09](https://github.com/kirinnee/ferretry/commit/f6c2e09771ca2086c9b53ac332f86d0774794c56))

### Performance

* **agenda:** keep each session's parsed agenda against its file's identity ([#1145](https://github.com/kirinnee/ferretry/issues/1145)) ([bbb2b40](https://github.com/kirinnee/ferretry/commit/bbb2b40e7cb266f09dcc81315b2f0bedaa8fa75f))
* **send:** answer a page of sends, and read the ledger incrementally ([#1149](https://github.com/kirinnee/ferretry/issues/1149)) ([034cfa9](https://github.com/kirinnee/ferretry/commit/034cfa9f63e087076d328966d1aed9f9389f1815))

## [4.160.1](https://github.com/kirinnee/ferretry/compare/v4.160.0...v4.160.1) (2026-10-31)

### Performance

* **session:** parse a session's unchanged documents once for the presence check ([#1144](https://github.com/kirinnee/ferretry/issues/1144)) ([4c91932](https://github.com/kirinnee/ferretry/commit/4c9193232e49ecb64dad69e424769cf55493b9ef))

## [4.160.0](https://github.com/kirinnee/ferretry/compare/v4.159.0...v4.160.0) (2026-10-31)

### Features

* **board:** readable cards with How to test above Done ([#1135](https://github.com/kirinnee/ferretry/issues/1135)) ([7017a82](https://github.com/kirinnee/ferretry/commit/7017a82a916b6426760fb297a90a214aaee85822))
* **cli:** ship the loopback firewall script and unit for shared hosts ([#1126](https://github.com/kirinnee/ferretry/issues/1126)) ([724ea35](https://github.com/kirinnee/ferretry/commit/724ea355e795d1cf93cf3a2b1b54578bebb03f60))
* **warden:** revive and action stats by decider on the Warden page ([#1137](https://github.com/kirinnee/ferretry/issues/1137)) ([e4618bd](https://github.com/kirinnee/ferretry/commit/e4618bd221c4da4b1ede585289c132e55b9566a1))

### Performance

* **board:** derive one card from its neighbourhood, and memoize the roster ([#1143](https://github.com/kirinnee/ferretry/issues/1143)) ([d1990da](https://github.com/kirinnee/ferretry/commit/d1990da00af60e771ec7b948b0abe7b16607cbee))

## [4.159.0](https://github.com/kirinnee/ferretry/compare/v4.158.1...v4.159.0) (2026-10-31)

### Features

* **fleet:** answer owner questions on the agenda too ([#1138](https://github.com/kirinnee/ferretry/issues/1138)) ([fa165f0](https://github.com/kirinnee/ferretry/commit/fa165f0ed8647cab9052bd5a23e3689428363900))

### Performance

* **agenda:** check a session exists without projecting its transcript ([#1136](https://github.com/kirinnee/ferretry/issues/1136)) ([92d721e](https://github.com/kirinnee/ferretry/commit/92d721e592ea7d0d6153d07f48f1b6754a8f149c))
* **daemon:** keep the transcript parse worker warm for ten minutes idle ([#1131](https://github.com/kirinnee/ferretry/issues/1131)) ([b82555e](https://github.com/kirinnee/ferretry/commit/b82555e083048f2ad5a0810b8119bcb7c9fcb291))
* **pwa:** read an Inbox item's thread from the transcript tail ([#1132](https://github.com/kirinnee/ferretry/issues/1132)) ([a7503e6](https://github.com/kirinnee/ferretry/commit/a7503e6e44659a532370ac521cbaca29b0928823))

## [4.158.1](https://github.com/kirinnee/ferretry/compare/v4.158.0...v4.158.1) (2026-10-31)

### Performance

* **protocol:** share one frozen session list instead of deep-copying it per read ([#1129](https://github.com/kirinnee/ferretry/issues/1129)) ([5915434](https://github.com/kirinnee/ferretry/commit/5915434ae48de510f3bbcd2f59314c065c2859e9))

## [4.158.0](https://github.com/kirinnee/ferretry/compare/v4.157.0...v4.158.0) (2026-10-31)

### Features

* **daemon:** prove the browser's loopback listeners are its own ([#1127](https://github.com/kirinnee/ferretry/issues/1127)) ([1ab7d1a](https://github.com/kirinnee/ferretry/commit/1ab7d1ae5ec0be214e73371c27ca2af2bb82eea5)), closes [#1112](https://github.com/kirinnee/ferretry/issues/1112)

## [4.157.0](https://github.com/kirinnee/ferretry/compare/v4.156.2...v4.157.0) (2026-10-31)

### Features

* **pwa:** draw every agenda card section open, no folding ([#1121](https://github.com/kirinnee/ferretry/issues/1121)) ([6b3385b](https://github.com/kirinnee/ferretry/commit/6b3385b4c11818a09b49bc558adb384135a44984))

### Fixes

* **board:** upload Not good pictures over the machine's carrier ([#1124](https://github.com/kirinnee/ferretry/issues/1124)) ([3ab664c](https://github.com/kirinnee/ferretry/commit/3ab664c42eba23fb11e6b64308ad4b92359f2945))
* **daemon:** drive the agent browser over a DevTools pipe, not a shared port ([#1123](https://github.com/kirinnee/ferretry/issues/1123)) ([41803e3](https://github.com/kirinnee/ferretry/commit/41803e3625b236fb4e456e683ce3d6cb30fb3552))
* **migrate:** say to update an old daemon, and keep Claude's status line out of jobs ([#1125](https://github.com/kirinnee/ferretry/issues/1125)) ([19b4638](https://github.com/kirinnee/ferretry/commit/19b4638096791254168ca01cb4ad5afdc83a2b62))
* **pwa:** finder tap no longer closes the What's new sheet it opens ([#1122](https://github.com/kirinnee/ferretry/issues/1122)) ([42aafc5](https://github.com/kirinnee/ferretry/commit/42aafc5af12d618f082eb1ad14f4837e108b7d5c))

## [4.156.2](https://github.com/kirinnee/ferretry/compare/v4.156.1...v4.156.2) (2026-10-31)

### Fixes

* **daemon:** re-issue the session credential on every pane launch ([#1119](https://github.com/kirinnee/ferretry/issues/1119)) ([1e5e73f](https://github.com/kirinnee/ferretry/commit/1e5e73fc6058d23680179bb815d841795a285cf5)), closes [#1115](https://github.com/kirinnee/ferretry/issues/1115)
* **pwa:** show the current proxy setting and save and test in one step ([#1120](https://github.com/kirinnee/ferretry/issues/1120)) ([cdb879a](https://github.com/kirinnee/ferretry/commit/cdb879a54120ac5be8837310151421f9dae29954))

## [4.156.1](https://github.com/kirinnee/ferretry/compare/v4.156.0...v4.156.1) (2026-10-31)

### Fixes

* **pair:** sweep pairing redirect pages a killed fy pair leaves behind ([#1118](https://github.com/kirinnee/ferretry/issues/1118)) ([640fb88](https://github.com/kirinnee/ferretry/commit/640fb8807387db42f019f747c9b0461ed9899574))
* **pwa:** stop the expanded board flickering shut when an item is open ([#1117](https://github.com/kirinnee/ferretry/issues/1117)) ([2f5dbef](https://github.com/kirinnee/ferretry/commit/2f5dbef251195718ac65dad1e17f9db655c582ba)), closes [#1101](https://github.com/kirinnee/ferretry/issues/1101)

## [4.156.0](https://github.com/kirinnee/ferretry/compare/v4.155.1...v4.156.0) (2026-10-31)

### Features

* **pwa:** stack and tint the agenda card's premise and context ([#1114](https://github.com/kirinnee/ferretry/issues/1114)) ([2f5883c](https://github.com/kirinnee/ferretry/commit/2f5883c8babe28e3ad992b90a0dc31275e042f98))

### Fixes

* **cli:** keep the pairing link out of argv when opening a browser ([#1111](https://github.com/kirinnee/ferretry/issues/1111)) ([5bd09db](https://github.com/kirinnee/ferretry/commit/5bd09db38caaba92e6a8dfe891eff8a0db5cdce1))
* **cli:** send local credentials only to a loopback listener this user owns ([#1112](https://github.com/kirinnee/ferretry/issues/1112)) ([5df3a0b](https://github.com/kirinnee/ferretry/commit/5df3a0bbaa95f3f3809e2d9a837fab9a1e682fab))
* **daemon:** authenticate the private Xvfb displays with an MIT-MAGIC-COOKIE ([#1113](https://github.com/kirinnee/ferretry/issues/1113)) ([c96b567](https://github.com/kirinnee/ferretry/commit/c96b5675f7ae1c9ce9948fa7d90f6318287f8b02))

## [4.155.1](https://github.com/kirinnee/ferretry/compare/v4.155.0...v4.155.1) (2026-10-31)

### Fixes

* **security:** keep the syscall trace and CLI version probe out of the shared tmp ([#1110](https://github.com/kirinnee/ferretry/issues/1110)) ([a594ea1](https://github.com/kirinnee/ferretry/commit/a594ea10e107dd333c7ada1cd3dd9d59285e3a28))

## [4.155.0](https://github.com/kirinnee/ferretry/compare/v4.154.0...v4.155.0) (2026-10-31)

### Features

* **browser:** run an agent's own script in a page, behind the owner's Page scripts switch ([#1108](https://github.com/kirinnee/ferretry/issues/1108)) ([a68b6f1](https://github.com/kirinnee/ferretry/commit/a68b6f1c23b96fcdffd3402d2d0cb667cab0e586))
* **pwa:** agenda card v6 — one card at the composer's width, premise and context, a History about the item only ([#1109](https://github.com/kirinnee/ferretry/issues/1109)) ([94a1aa7](https://github.com/kirinnee/ferretry/commit/94a1aa718e876447a99b897d454cd6f5f7b3a546))

## [4.154.0](https://github.com/kirinnee/ferretry/compare/v4.153.0...v4.154.0) (2026-10-31)

### Features

* **chat:** search within a conversation — the whole transcript, jump to a hit ([#1107](https://github.com/kirinnee/ferretry/issues/1107)) ([12f41a1](https://github.com/kirinnee/ferretry/commit/12f41a1f282cc6ca254b8a27367163431c039d58))

### Fixes

* **pwa:** keep Test proxy pressable and explain the secret-name boxes ([#1106](https://github.com/kirinnee/ferretry/issues/1106)) ([d60dfe8](https://github.com/kirinnee/ferretry/commit/d60dfe8beb1e2782d46b438fcfbb4e53218972fb))

## [4.153.0](https://github.com/kirinnee/ferretry/compare/v4.152.0...v4.153.0) (2026-10-31)

### Features

* **migrate:** ask the agent to stop its own background jobs on a refused migration ([#1103](https://github.com/kirinnee/ferretry/issues/1103)) ([e0dd62b](https://github.com/kirinnee/ferretry/commit/e0dd62bdf3396f19de38508185a69d1f1474fab9))

### Fixes

* **chat:** scroll a long conversation back to its first message ([#1099](https://github.com/kirinnee/ferretry/issues/1099)) ([6de3ba2](https://github.com/kirinnee/ferretry/commit/6de3ba2115d43e82f7a009d2c8be71337015b7b6))
* **pwa:** key the visual fixture cache on every build input ([#1104](https://github.com/kirinnee/ferretry/issues/1104)) ([59f8c69](https://github.com/kirinnee/ferretry/commit/59f8c691bc732a39de4e6d0cef8f32bc7c212e66))
* **pwa:** show the board's nudges as a Board system row, not an owner bubble ([#1102](https://github.com/kirinnee/ferretry/issues/1102)) ([b35e6ea](https://github.com/kirinnee/ferretry/commit/b35e6eaef8d302908a9e58cd7bd324477b918802))

## [4.152.0](https://github.com/kirinnee/ferretry/compare/v4.151.0...v4.152.0) (2026-10-31)

### Features

* **browser:** add pointer and keys tools for agents ([#1083](https://github.com/kirinnee/ferretry/issues/1083)) ([a6957fe](https://github.com/kirinnee/ferretry/commit/a6957fe9349c01fcd190ecbf6fa39f3ad488042d)), closes [#1086](https://github.com/kirinnee/ferretry/issues/1086) [#1087](https://github.com/kirinnee/ferretry/issues/1087)

### Fixes

* **fleet:** teach ferrets the agenda is not a task tracker ([#1100](https://github.com/kirinnee/ferretry/issues/1100)) ([f80bc77](https://github.com/kirinnee/ferretry/commit/f80bc775309d5e77faed1a0f08191426fa7426b0))
* **pwa:** close the agenda when the board is expanded over the chat ([#1101](https://github.com/kirinnee/ferretry/issues/1101)) ([8942a91](https://github.com/kirinnee/ferretry/commit/8942a912b98ffeb5a3239e903f91040b906c7194))

## [4.151.0](https://github.com/kirinnee/ferretry/compare/v4.150.0...v4.151.0) (2026-10-31)

### Features

* **browser:** upload, download and pdf file tools ([#1087](https://github.com/kirinnee/ferretry/issues/1087)) ([a39a0af](https://github.com/kirinnee/ferretry/commit/a39a0af362f4c14fd3419c3ac9a806695813fdcb))

### Fixes

* **daemon:** ignore a pressure read that finishes after stop ([#1098](https://github.com/kirinnee/ferretry/issues/1098)) ([1f72a64](https://github.com/kirinnee/ferretry/commit/1f72a64ed4f400db1f0693f3b6d10f62be0952fd))
* **pwa:** visible close and a failure-proof door for What's new on phones ([#1096](https://github.com/kirinnee/ferretry/issues/1096)) ([de87390](https://github.com/kirinnee/ferretry/commit/de87390f37675c2f57379831c0a460587ce554c1))

## [4.150.0](https://github.com/kirinnee/ferretry/compare/v4.149.0...v4.150.0) (2026-10-31)

### Features

* **agenda:** Done · closes &F12 resolves the item and closes its card in one tap ([#1082](https://github.com/kirinnee/ferretry/issues/1082)) ([c4aa542](https://github.com/kirinnee/ferretry/commit/c4aa5424267cef5acb8ef8af4cf5e4e5390491c6))

### Fixes

* **pwa:** one Done row per board card ([#1093](https://github.com/kirinnee/ferretry/issues/1093)) ([fa83149](https://github.com/kirinnee/ferretry/commit/fa83149e7fa4c480efd7f1eac1ac608b076910e3))

## [4.149.0](https://github.com/kirinnee/ferretry/compare/v4.148.0...v4.149.0) (2026-10-31)

### Features

* **browser:** page lifecycle tools — dialog, tabs, wait_for, console, network, emulate ([#1086](https://github.com/kirinnee/ferretry/issues/1086)) ([738078b](https://github.com/kirinnee/ferretry/commit/738078b3f657c3d9372b8029d28b620f5a0da81f))

### Fixes

* **board:** refile Unfiled cards to projects with no lanes or an ssh-alias origin ([#1091](https://github.com/kirinnee/ferretry/issues/1091)) ([9164f9a](https://github.com/kirinnee/ferretry/commit/9164f9ac46d73abb501ecf107165ee7b3d2c817f))

## [4.148.0](https://github.com/kirinnee/ferretry/compare/v4.147.0...v4.148.0) (2026-10-31)

### Features

* **browser:** act on snapshot refs and points, and scrub what pages show ([#1078](https://github.com/kirinnee/ferretry/issues/1078)) ([a17c82a](https://github.com/kirinnee/ferretry/commit/a17c82a5f2e5f8dfa9bc2cc87270ebf59b823192))
* **browser:** Browser settings tab and Test proxy check ([#1080](https://github.com/kirinnee/ferretry/issues/1080)) ([79a92cb](https://github.com/kirinnee/ferretry/commit/79a92cba9b2196c5d354af8a6f3aaf3caae216e7))
* **pwa:** Table to-test rows get the card's Done and Not good ([#1084](https://github.com/kirinnee/ferretry/issues/1084)) ([38858c6](https://github.com/kirinnee/ferretry/commit/38858c682828feb469835b7cc48f7c127585f112))

### Fixes

* **daemon:** release what a boot acquires while a stop during boot runs ([#1085](https://github.com/kirinnee/ferretry/issues/1085)) ([47fa20a](https://github.com/kirinnee/ferretry/commit/47fa20a2aecc00687ec03ea2475358203b7c9867))

## [4.147.0](https://github.com/kirinnee/ferretry/compare/v4.146.0...v4.147.0) (2026-10-31)

### Features

* **pwa:** side-panel board is human-only by default, with a full-chat expand ([#1076](https://github.com/kirinnee/ferretry/issues/1076)) ([be7fe8f](https://github.com/kirinnee/ferretry/commit/be7fe8fbf02713a97a3e99d0fe891719d88b2080))

### Fixes

* **board:** keep lanes right: re-resolve Unfiled cards, quick gets To test, done never stalls ([#1079](https://github.com/kirinnee/ferretry/issues/1079)) ([89321e2](https://github.com/kirinnee/ferretry/commit/89321e2601b7b761d67d2e4b8b993c306f682b7c))

## [4.146.0](https://github.com/kirinnee/ferretry/compare/v4.145.0...v4.146.0) (2026-10-30)

### Features

* **pwa:** agenda card v5 — premise on top, typed layouts, conversation history, revisions ([#1072](https://github.com/kirinnee/ferretry/issues/1072)) ([5065fec](https://github.com/kirinnee/ferretry/commit/5065fecf4e15144d49713b8f6a929d2acf5d5e07))

### Fixes

* **pwa:** move Add card out of the board's chip row ([#1067](https://github.com/kirinnee/ferretry/issues/1067)) ([f8af1c9](https://github.com/kirinnee/ferretry/commit/f8af1c9e0f24362354c5b26518ef7c95a1dd832c))

## [4.145.0](https://github.com/kirinnee/ferretry/compare/v4.144.0...v4.145.0) (2026-10-30)

### Features

* **board:** Done and Not good spin in place, never spill, and Not good sends pictures ([#1066](https://github.com/kirinnee/ferretry/issues/1066)) ([2e7ebf4](https://github.com/kirinnee/ferretry/commit/2e7ebf4d23cb018d7eb431be1b78283f0e7070e1)), closes [#1062](https://github.com/kirinnee/ferretry/issues/1062) [#1060](https://github.com/kirinnee/ferretry/issues/1060)

## [4.144.0](https://github.com/kirinnee/ferretry/compare/v4.143.0...v4.144.0) (2026-10-30)

### Features

* **agenda:** refresh the whole card on every ferret reply; clear agent-ferret backlog ([#1068](https://github.com/kirinnee/ferretry/issues/1068)) ([4dd6d11](https://github.com/kirinnee/ferretry/commit/4dd6d11a941b24d759ab57a88dfc8762d65b4bc3))

### Fixes

* **pwa:** every !A opens the same item card; Info has one agenda list ([#1071](https://github.com/kirinnee/ferretry/issues/1071)) ([014330c](https://github.com/kirinnee/ferretry/commit/014330c6d0749ebff74f5b891b48908ed7e31178)), closes [#1043](https://github.com/kirinnee/ferretry/issues/1043)
* **pwa:** hold the browser pane still while it works ([#1074](https://github.com/kirinnee/ferretry/issues/1074)) ([8c73f49](https://github.com/kirinnee/ferretry/commit/8c73f497866695c7264a1014ee0b81f6ebdc0b24))

## [4.143.0](https://github.com/kirinnee/ferretry/compare/v4.142.0...v4.143.0) (2026-10-30)

### Features

* **board:** action-first lanes, declared Done/Not good lanes, human vs agent cards ([#1064](https://github.com/kirinnee/ferretry/issues/1064)) ([13bc0f7](https://github.com/kirinnee/ferretry/commit/13bc0f70039705a0ba2ad1eed9c5df5e630ee21a))
* **pwa:** Board table as the current summary, agent tasks hidden by default ([#1060](https://github.com/kirinnee/ferretry/issues/1060)) ([6e4fbff](https://github.com/kirinnee/ferretry/commit/6e4fbffa26d38895182e47f6403ad1e036bd78fe))

## [4.142.0](https://github.com/kirinnee/ferretry/compare/v4.141.5...v4.142.0) (2026-10-30)

### Features

* **daemon:** send the instructions-updated note as its own Instructions message, no tag ([#1063](https://github.com/kirinnee/ferretry/issues/1063)) ([68758eb](https://github.com/kirinnee/ferretry/commit/68758eb727c3a77ae80a4b21e7dfff77a60b4f60))
* **pwa:** chat polish — peer messages, image reads, task picker, instruction updates ([#1065](https://github.com/kirinnee/ferretry/issues/1065)) ([b161a6b](https://github.com/kirinnee/ferretry/commit/b161a6bf4b1b865df14809fb6df04ad3b98e1c21))
* **pwa:** the board in the ferret — Kanban or List in Info › Tasks ([#1062](https://github.com/kirinnee/ferretry/issues/1062)) ([c193675](https://github.com/kirinnee/ferretry/commit/c1936752f84467f8aa6266bf67497afa7efc1cab))

## [4.141.5](https://github.com/kirinnee/ferretry/compare/v4.141.4...v4.141.5) (2026-10-30)

### Fixes

* **pwa:** give the Inbox card a margin and let it swipe from anywhere ([#1059](https://github.com/kirinnee/ferretry/issues/1059)) ([b5501ba](https://github.com/kirinnee/ferretry/commit/b5501ba37c6c86a9f26424abc67c39995033b9e6))

## [4.141.4](https://github.com/kirinnee/ferretry/compare/v4.141.3...v4.141.4) (2026-10-30)

### Fixes

* **daemon:** a transcript paged past one step can prove a send absent again ([#1058](https://github.com/kirinnee/ferretry/issues/1058)) ([4ca2325](https://github.com/kirinnee/ferretry/commit/4ca2325aabaf29b47c125835152cc43d7408da9a))

## [4.141.3](https://github.com/kirinnee/ferretry/compare/v4.141.2...v4.141.3) (2026-10-30)

### Fixes

* **agenda:** offer snooze only to a machine that can do it ([#1056](https://github.com/kirinnee/ferretry/issues/1056)) ([e535ff6](https://github.com/kirinnee/ferretry/commit/e535ff6c9d452b80754ec3d677aec1a71d8901ef))
* **board:** any open PR pulls a shipped card back to Review/CI ([#1055](https://github.com/kirinnee/ferretry/issues/1055)) ([7e6a0fe](https://github.com/kirinnee/ferretry/commit/7e6a0febc36f33b427c098f2222b8c44a6b70124))
* **daemon:** re-prove the old "not delivered" sends, and read a paste Claude lifted an image out of ([#1054](https://github.com/kirinnee/ferretry/issues/1054)) ([bb6b5dc](https://github.com/kirinnee/ferretry/commit/bb6b5dc773d337a62da6bcd3f508a389b2dc2175)), closes [#967](https://github.com/kirinnee/ferretry/issues/967) [#N](https://github.com/kirinnee/ferretry/issues/N)

## [4.141.2](https://github.com/kirinnee/ferretry/compare/v4.141.1...v4.141.2) (2026-10-30)

### Fixes

* **pwa:** put the theme picker back in the chat bar and make it always closable ([#1053](https://github.com/kirinnee/ferretry/issues/1053)) ([924962e](https://github.com/kirinnee/ferretry/commit/924962ed7acc8d6a660bc2e965e48480e0d31a3f))
* **pwa:** small inline On/Off switch in runtime and login card headers ([#1052](https://github.com/kirinnee/ferretry/issues/1052)) ([1f6f206](https://github.com/kirinnee/ferretry/commit/1f6f20684f4cb589e98db515174ef7fbed1349c5))

## [4.141.1](https://github.com/kirinnee/ferretry/compare/v4.141.0...v4.141.1) (2026-10-30)

### Fixes

* **agenda:** count parked items in the snapshot again, so the board reads back on the wire ([#1051](https://github.com/kirinnee/ferretry/issues/1051)) ([fbe4e00](https://github.com/kirinnee/ferretry/commit/fbe4e0090f2f1d68c7c029e94ed5600e71374465)), closes [#1043](https://github.com/kirinnee/ferretry/issues/1043)

## [4.141.0](https://github.com/kirinnee/ferretry/compare/v4.140.0...v4.141.0) (2026-10-30)

### Features

* **agenda:** let a lead edit, surface, close and dismiss its sub-ferrets' items ([#1050](https://github.com/kirinnee/ferretry/issues/1050)) ([fd07e80](https://github.com/kirinnee/ferretry/commit/fd07e80e7ae612d990126e1a55d9920929a2afab))

### Fixes

* **board:** a newer open PR pulls a shipped card back to Review/CI ([#1049](https://github.com/kirinnee/ferretry/issues/1049)) ([6df084f](https://github.com/kirinnee/ferretry/commit/6df084f4615b17ce886434357cae1dbc83e1d5c6))

### Performance

* **pwa:** trim the settings walk on a 2-vCPU runner ([#1034](https://github.com/kirinnee/ferretry/issues/1034)) ([9cde5df](https://github.com/kirinnee/ferretry/commit/9cde5df5df133243ba19334973aa3c2e6d0dacdb))

## [4.140.0](https://github.com/kirinnee/ferretry/compare/v4.139.0...v4.140.0) (2026-10-30)

### Features

* **pwa:** let a file picked offline wait in the outbox with its message ([#1048](https://github.com/kirinnee/ferretry/issues/1048)) ([412d009](https://github.com/kirinnee/ferretry/commit/412d0090a93c57b3d616f7e37dce6cc34f788865))

## [4.139.0](https://github.com/kirinnee/ferretry/compare/v4.138.0...v4.139.0) (2026-10-30)

### Features

* **pwa:** Done on Kanban cards in To test and Released and in the ⋯ menu ([#1045](https://github.com/kirinnee/ferretry/issues/1045)) ([07649b9](https://github.com/kirinnee/ferretry/commit/07649b9e6aaf71ba025a26f8e01ee28c211822f6))

### Fixes

* **pwa:** keep a reply's agenda reference on every outbox attempt ([#1047](https://github.com/kirinnee/ferretry/issues/1047)) ([ebdda55](https://github.com/kirinnee/ferretry/commit/ebdda55c5e99367ad77f61efbf2d5b27b4bf1508))
* **pwa:** space the card detail sections apart ([#1046](https://github.com/kirinnee/ferretry/issues/1046)) ([6d00e4d](https://github.com/kirinnee/ferretry/commit/6d00e4d56bdd4c2ae9bfdd35e20be9ae1d3f6377))

## [4.138.0](https://github.com/kirinnee/ferretry/compare/v4.137.0...v4.138.0) (2026-10-30)

### Features

* **agenda:** snooze an agenda item, and park replied ones instead of closing them ([#1043](https://github.com/kirinnee/ferretry/issues/1043)) ([e303aa9](https://github.com/kirinnee/ferretry/commit/e303aa9e8f51f4b1bc0eb5257732058ac2dc9250))
* **daemon:** sub-ferrets report to their lead, no agenda items or card moves ([#1037](https://github.com/kirinnee/ferretry/issues/1037)) ([95839c1](https://github.com/kirinnee/ferretry/commit/95839c1ec64309e60320428ac0a966404f5b4fb5))
* **pwa:** device outbox as tick one, and queue views ([#1042](https://github.com/kirinnee/ferretry/issues/1042)) ([4693608](https://github.com/kirinnee/ferretry/commit/4693608d8c0d39a396a5655aa1062c4d46b1c332))
* **pwa:** redesign the board card detail as one flowing page ([#1040](https://github.com/kirinnee/ferretry/issues/1040)) ([3595920](https://github.com/kirinnee/ferretry/commit/35959208c6a781efdf929bc925183c672e75c972))

### Fixes

* **daemon:** quote a dying codex probe, not its broken pipe; deflake three tests ([#1044](https://github.com/kirinnee/ferretry/issues/1044)) ([8d9e3fb](https://github.com/kirinnee/ferretry/commit/8d9e3fbe6addd7fffd88b6375026941b23055b67))
* **pwa:** let the Board Table use the full page width ([#1041](https://github.com/kirinnee/ferretry/issues/1041)) ([6e5c846](https://github.com/kirinnee/ferretry/commit/6e5c8462364fd75ddedaebed80faa685dd0b2aba))

## [4.137.0](https://github.com/kirinnee/ferretry/compare/v4.136.0...v4.137.0) (2026-10-30)

### Features

* **daemon:** interrupt is a flag on a queued message, not a separate path (F155) ([#1039](https://github.com/kirinnee/ferretry/issues/1039)) ([4d8411f](https://github.com/kirinnee/ferretry/commit/4d8411f5879279364ce5b77fd889aa4dfc3556b2))
* **pwa:** Board Table view with an owner Done and Reopen ([#1035](https://github.com/kirinnee/ferretry/issues/1035)) ([1b8659d](https://github.com/kirinnee/ferretry/commit/1b8659db5e75cde9b6ba724f541b012e42d856aa))

## [4.136.0](https://github.com/kirinnee/ferretry/compare/v4.135.0...v4.136.0) (2026-10-30)

### Features

* **pwa:** agenda card acts like the chat (quote, History bubbles, Esc) ([#1031](https://github.com/kirinnee/ferretry/issues/1031)) ([167a9a3](https://github.com/kirinnee/ferretry/commit/167a9a3f40b08d833a5f92b9f9d6b6845c86144e))
* **pwa:** declutter the chat top bar ([#1032](https://github.com/kirinnee/ferretry/issues/1032)) ([eae6af7](https://github.com/kirinnee/ferretry/commit/eae6af7874964039c28fd2643ccc2305bb73c05c))
* **pwa:** read a chat's tasks from the board; retire per-session task code ([#1030](https://github.com/kirinnee/ferretry/issues/1030)) ([06c80b8](https://github.com/kirinnee/ferretry/commit/06c80b83da817cb0a08b64ef795570119883c88f))

### Fixes

* **board:** type no board news into chats; keep only actionable nudges, as plain sentences ([#1026](https://github.com/kirinnee/ferretry/issues/1026)) ([92a69a0](https://github.com/kirinnee/ferretry/commit/92a69a0630a667ba2388d529b5b5464407466d2c))
* **pwa:** a queue message typed and not proven reads unconfirmed, never 'sending' ([#1038](https://github.com/kirinnee/ferretry/issues/1038)) ([725267f](https://github.com/kirinnee/ferretry/commit/725267f801a5be6fe30bfdbc0a5e3de923fb4012))
* **pwa:** remove left accent rails everywhere ([#1036](https://github.com/kirinnee/ferretry/issues/1036)) ([dd41c0d](https://github.com/kirinnee/ferretry/commit/dd41c0ddf91dbb65633102ff1609bcc21d6d77b3))

## [4.135.0](https://github.com/kirinnee/ferretry/compare/v4.134.1...v4.135.0) (2026-10-30)

### Features

* **pwa:** queue ticks, wait reasons, edit and cancel on chat bubbles (S5) ([#1016](https://github.com/kirinnee/ferretry/issues/1016)) ([81b3b33](https://github.com/kirinnee/ferretry/commit/81b3b332100836fb9aa42928c5beaeb69d07c824))

### Fixes

* **daemon:** a long transcript is still being read, not unreadable — no false 'unconfirmed', no resend notice ([#1033](https://github.com/kirinnee/ferretry/issues/1033)) ([4925ce1](https://github.com/kirinnee/ferretry/commit/4925ce1b6bae70589bc3a237221ec36e0d96b09a))
* **daemon:** Ferretry's own notices are plain sentences; who a turn is from is metadata (B66) ([#1028](https://github.com/kirinnee/ferretry/issues/1028)) ([c165225](https://github.com/kirinnee/ferretry/commit/c165225a86ca4bc5d8c301416b80ba06244beb1a))
* **pwa:** one compact row of agenda actions, a one-line phone head and composer ([#1023](https://github.com/kirinnee/ferretry/issues/1023)) ([6b337fe](https://github.com/kirinnee/ferretry/commit/6b337feecf9e24e9e71ecddf4c7b286496188d19))
* **pwa:** wrap board card titles to two lines and keep meta items whole ([#1017](https://github.com/kirinnee/ferretry/issues/1017)) ([efcf07d](https://github.com/kirinnee/ferretry/commit/efcf07dc396824278f3637bad239949fc6284be7))

## [4.134.1](https://github.com/kirinnee/ferretry/compare/v4.134.0...v4.134.1) (2026-10-30)

### Fixes

* **pwa:** call the agenda client on itself when a card opens ([#1029](https://github.com/kirinnee/ferretry/issues/1029)) ([268b27a](https://github.com/kirinnee/ferretry/commit/268b27a3b9564339a5b482755a3768ffcba6e773))

## [4.134.0](https://github.com/kirinnee/ferretry/compare/v4.133.0...v4.134.0) (2026-10-30)

### Features

* **daemon:** who a queued message is from is metadata, never text (QueuedMessage.by) ([#1025](https://github.com/kirinnee/ferretry/issues/1025)) ([4980a8e](https://github.com/kirinnee/ferretry/commit/4980a8ec8034839f285a322de9853c652ebaf30d))

## [4.133.0](https://github.com/kirinnee/ferretry/compare/v4.132.0...v4.133.0) (2026-10-30)

### Features

* **pwa:** ClickUp-dense Board cards on a phone ([#1012](https://github.com/kirinnee/ferretry/issues/1012)) ([6714f5f](https://github.com/kirinnee/ferretry/commit/6714f5f968afa2b7e043e01b7943d31cc8704855))

### Fixes

* **daemon:** read a multi-paragraph Codex draft down to the cursor; a may-have-landed message is unconfirmed, not failed ([#1024](https://github.com/kirinnee/ferretry/issues/1024)) ([78be655](https://github.com/kirinnee/ferretry/commit/78be6553bd9138ebc2d35a561ac09fd95efab9f7))
* **pwa:** withdraw the recovery chip once a page renders again ([#1027](https://github.com/kirinnee/ferretry/issues/1027)) ([9512b42](https://github.com/kirinnee/ferretry/commit/9512b42baab9d421508413fdf50889ccac7f29bb))

## [4.132.0](https://github.com/kirinnee/ferretry/compare/v4.131.0...v4.132.0) (2026-10-30)

### Features

* **board:** parent fy new cards from intent; add fy task reparent ([#1021](https://github.com/kirinnee/ferretry/issues/1021)) ([0cae998](https://github.com/kirinnee/ferretry/commit/0cae998af659a21f3a4056f88db31a6a4c5d8670))
* Inbox v2 — full item view with composer, swipe deck, who+what, mandatory premise/context ([#1002](https://github.com/kirinnee/ferretry/issues/1002)) ([ccee241](https://github.com/kirinnee/ferretry/commit/ccee241e0aadf87ef27be0356a4ad52c4bc9a0f8)), closes [#1001](https://github.com/kirinnee/ferretry/issues/1001)

### Performance

* **pwa:** load each session-layout scenario once and flip the theme family in place ([#1019](https://github.com/kirinnee/ferretry/issues/1019)) ([2eba12c](https://github.com/kirinnee/ferretry/commit/2eba12cf4e3e6098ecb173fc52521cba64cc36f8))

## [4.131.0](https://github.com/kirinnee/ferretry/compare/v4.130.0...v4.131.0) (2026-10-30)

### Features

* **agenda:** rich, lettered agenda card with one-row quick replies ([#1000](https://github.com/kirinnee/ferretry/issues/1000)) ([6398499](https://github.com/kirinnee/ferretry/commit/6398499a924a5686736ccf66a16b43ec3f5c6033))
* **board:** lanes follow PR facts, reconciled on every poll ([#1015](https://github.com/kirinnee/ferretry/issues/1015)) ([201e896](https://github.com/kirinnee/ferretry/commit/201e89630560453b587c15fa8c795903a9230385))

### Fixes

* **pwa:** decode markdown entities without an innerHTML write ([#1018](https://github.com/kirinnee/ferretry/issues/1018)) ([4604672](https://github.com/kirinnee/ferretry/commit/4604672cbb6e4090db0816d5d477201b916275e1))
* **pwa:** scroll the Board in one place on a phone and fold its header ([#1011](https://github.com/kirinnee/ferretry/issues/1011)) ([f94a539](https://github.com/kirinnee/ferretry/commit/f94a539deceb75f7703e918daa046289b3e96213))

## [4.130.0](https://github.com/kirinnee/ferretry/compare/v4.129.0...v4.130.0) (2026-10-30)

### Features

* **board:** ferrets register projects, and fy board --project binds to its verb ([#1009](https://github.com/kirinnee/ferretry/issues/1009)) ([a8fb6f2](https://github.com/kirinnee/ferretry/commit/a8fb6f2ada7e99d8894bd4609b49c6dcd14f3ab7))
* **daemon:** every producer sends through the durable queue, on by default; agenda answers unbatched (S4) ([#1007](https://github.com/kirinnee/ferretry/issues/1007)) ([8d23af4](https://github.com/kirinnee/ferretry/commit/8d23af48cfe02d09041b2a70d1311f1ab2a0c1bc))
* **protocol:** add the secure input request contract (P0) ([#1008](https://github.com/kirinnee/ferretry/issues/1008)) ([b88b1be](https://github.com/kirinnee/ferretry/commit/b88b1be87aaba2bce4441faa56d889304a3bc2c7))
* **pwa:** card detail drawer and page for the Board ([#982](https://github.com/kirinnee/ferretry/issues/982)) ([94ee313](https://github.com/kirinnee/ferretry/commit/94ee31370e3847aa83892e17dad3c2d0e7869194))
* send through the durable queue behind delivery.queue, and edit or cancel a waiting message (S3) ([#1005](https://github.com/kirinnee/ferretry/issues/1005)) ([d09f0ff](https://github.com/kirinnee/ferretry/commit/d09f0ff0f537ad9b9c116cd8818362c4f6e9f3e6))

### Fixes

* **daemon:** prove a queued prompt Claude drained as content blocks; never call a received message not delivered ([#1010](https://github.com/kirinnee/ferretry/issues/1010)) ([463f0a6](https://github.com/kirinnee/ferretry/commit/463f0a62ac5573f4784423ffdbfffa0d2e3df3bc))

## [4.129.0](https://github.com/kirinnee/ferretry/compare/v4.128.1...v4.129.0) (2026-10-30)

### Features

* **agenda:** close an item the owner replied to ([#1006](https://github.com/kirinnee/ferretry/issues/1006)) ([50e38ad](https://github.com/kirinnee/ferretry/commit/50e38adda109c575abe0eeca4fca683b1d27d8ad))
* **daemon:** deliver queued messages to Codex too (S2b) ([#999](https://github.com/kirinnee/ferretry/issues/999)) ([57934b3](https://github.com/kirinnee/ferretry/commit/57934b3d4b12eb28375212262502f09bbdaac866))
* **daemon:** the queue's deliverer for Claude Code — owner first, input box empty (S2) ([#998](https://github.com/kirinnee/ferretry/issues/998)) ([805eda2](https://github.com/kirinnee/ferretry/commit/805eda2853130fab48939dcdb9bce6b119ceee89)), closes [#992](https://github.com/kirinnee/ferretry/issues/992)

## [4.128.1](https://github.com/kirinnee/ferretry/compare/v4.128.0...v4.128.1) (2026-10-30)

### Fixes

* **sessions:** never title a session with the mode word ([#1001](https://github.com/kirinnee/ferretry/issues/1001)) ([f87e7e1](https://github.com/kirinnee/ferretry/commit/f87e7e16614804edb313cafd3376ab265390b03d))

## [4.128.0](https://github.com/kirinnee/ferretry/compare/v4.127.0...v4.128.0) (2026-10-30)

### Features

* **daemon:** durable per-session message queue — model, owner-first order, log store, and a read route (S1) ([#997](https://github.com/kirinnee/ferretry/issues/997)) ([8f5973c](https://github.com/kirinnee/ferretry/commit/8f5973c29cca15bbdf4e9ade420c4225fb26b719))
* **fleet:** switch a login or runtime off without deleting it ([#995](https://github.com/kirinnee/ferretry/issues/995)) ([32948b5](https://github.com/kirinnee/ferretry/commit/32948b52439310b572a68478634d5c1954065a2d))
* **pwa:** add a tasks tier to the composer reference menus ([#965](https://github.com/kirinnee/ferretry/issues/965)) ([04a35bd](https://github.com/kirinnee/ferretry/commit/04a35bd4ead6ee11514112e6432b6c6c060fe24a))
* **pwa:** add full screen and a slim control row to shared surfaces ([#968](https://github.com/kirinnee/ferretry/issues/968)) ([b2f8116](https://github.com/kirinnee/ferretry/commit/b2f8116f897709bcf1c8a67237757fd429c01440))
* **pwa:** open the Board on the chat's ferret with an All cards toggle ([#996](https://github.com/kirinnee/ferretry/issues/996)) ([912f172](https://github.com/kirinnee/ferretry/commit/912f1726928fb04b1538269ae040338ca3260e93))
* **pwa:** sidebar ⋯ menu holds Show stopped and Restart outdated ([#989](https://github.com/kirinnee/ferretry/issues/989)) ([169ceea](https://github.com/kirinnee/ferretry/commit/169ceeafc25617f775be0b300538a17f42ea3ab6))

### Fixes

* **daemon:** keep a person's refused send open and type it first; never type Warden notices into an owner's chat ([#992](https://github.com/kirinnee/ferretry/issues/992)) ([5e2b15c](https://github.com/kirinnee/ferretry/commit/5e2b15c69b4fb0ca991218b16eba644e1183f09f))
* **daemon:** treat the Claude usage-limit dialog as a spent login ([#990](https://github.com/kirinnee/ferretry/issues/990)) ([309da16](https://github.com/kirinnee/ferretry/commit/309da16f083cc2ad67cc6b2551cd1c98bb81933e))
* **pwa:** Cmd/Ctrl+K always opens the global finder ([#993](https://github.com/kirinnee/ferretry/issues/993)) ([a52e269](https://github.com/kirinnee/ferretry/commit/a52e26955288c553fbad9e4f934c498780fa60b3))
* **pwa:** phone chat header is name · card · one status dot · menu ([#994](https://github.com/kirinnee/ferretry/issues/994)) ([84e26a9](https://github.com/kirinnee/ferretry/commit/84e26a9f2db18aa85926246515740b487db61a67))
* **pwa:** self-host each theme's fonts so themes stop sharing one typeface ([#970](https://github.com/kirinnee/ferretry/issues/970)) ([0317ca9](https://github.com/kirinnee/ferretry/commit/0317ca90c627365bc6bdecb34b9d115b3c351f15))
* **pwa:** stop re-opening resolved agenda items on chat entry ([#966](https://github.com/kirinnee/ferretry/issues/966)) ([6bfc3cc](https://github.com/kirinnee/ferretry/commit/6bfc3cce82d55cc87fefbbb10b4e096c298fa4a6))

## [4.127.0](https://github.com/kirinnee/ferretry/compare/v4.126.0...v4.127.0) (2026-10-30)

### Features

* **browser:** honest user agent and a per-machine browser proxy ([#971](https://github.com/kirinnee/ferretry/issues/971)) ([09b501d](https://github.com/kirinnee/ferretry/commit/09b501d86c8e297981246de5796c3c395e3b9f46))

### Fixes

* **daemon:** read a multi-paragraph Claude draft whole, so it never blocks every send as unreadable ([#987](https://github.com/kirinnee/ferretry/issues/987)) ([ab81bcb](https://github.com/kirinnee/ferretry/commit/ab81bcbd13d986bf9d6766c1eb15fb353552f7dc))
* **pwa:** give the chat's message list the log's one grid cell, so an open agenda item shows and the chat scrolls ([#988](https://github.com/kirinnee/ferretry/issues/988)) ([99d849b](https://github.com/kirinnee/ferretry/commit/99d849b640dde0c942b389f743aa5bac4a582beb))

## [4.126.0](https://github.com/kirinnee/ferretry/compare/v4.125.0...v4.126.0) (2026-10-30)

### Features

* **pwa:** lane editor, template picker and lane-proposal Edit deep link (U15) ([#986](https://github.com/kirinnee/ferretry/issues/986)) ([5862c18](https://github.com/kirinnee/ferretry/commit/5862c188c1d5922291b033c748852f59bdfe5d65))

## [4.125.0](https://github.com/kirinnee/ferretry/compare/v4.124.0...v4.125.0) (2026-10-30)

### Features

* **board:** enforce the board — Board prompt section, turn-end check, fy task skip, fy ps CARD (U8) ([#985](https://github.com/kirinnee/ferretry/issues/985)) ([f558009](https://github.com/kirinnee/ferretry/commit/f558009733df41ce31ca126f814028ed8208e9b2))
* **pwa:** per-chat card chip, Tasks side tab and Info card row (U14) ([#984](https://github.com/kirinnee/ferretry/issues/984)) ([8dce512](https://github.com/kirinnee/ferretry/commit/8dce512f8d40fc031a1eaeb3525e07fc5ff32827))

## [4.124.0](https://github.com/kirinnee/ferretry/compare/v4.123.0...v4.124.0) (2026-10-30)

### Features

* **pwa:** board on the phone (U13) ([#981](https://github.com/kirinnee/ferretry/issues/981)) ([a41a6a8](https://github.com/kirinnee/ferretry/commit/a41a6a8ab5768431e48a503a0458051050f71eac))
* **warden:** report orphaned cards and hand a resumed ferret its focus card (U9) ([#983](https://github.com/kirinnee/ferretry/issues/983)) ([4d23982](https://github.com/kirinnee/ferretry/commit/4d2398269c11859154963636aaee0fb4508400bc))

### Performance

* **cli:** fy wait asks less often while the session it waits on is still ([#979](https://github.com/kirinnee/ferretry/issues/979)) ([42ddaa3](https://github.com/kirinnee/ferretry/commit/42ddaa3266ea9d8b130d578c49562956affc7d3d))
* **daemon:** count running sessions from a tally the state feed keeps, not a read per catalogue ([#978](https://github.com/kirinnee/ferretry/issues/978)) ([24b22f1](https://github.com/kirinnee/ferretry/commit/24b22f14d900382ccfca8e9427d3a70cef1cecdc)), closes [#runningSessions](https://github.com/kirinnee/ferretry/issues/runningSessions)
* **daemon:** derive Pack's routing line once per configuration, not per ferret view ([#977](https://github.com/kirinnee/ferretry/issues/977)) ([4c929cb](https://github.com/kirinnee/ferretry/commit/4c929cbdd588d2ad5a37b1bce869223b41eaeee8)), closes [#load](https://github.com/kirinnee/ferretry/issues/load) [facts/#runningSessions](https://github.com/facts/ferretry/issues/runningSessions)
* **daemon:** read the fleet manifest once per file, not once per ask ([#980](https://github.com/kirinnee/ferretry/issues/980)) ([145efc2](https://github.com/kirinnee/ferretry/commit/145efc27bc4eb1752ceac2f4b4acdaa8d7d8d25f))

## [4.123.0](https://github.com/kirinnee/ferretry/compare/v4.122.0...v4.123.0) (2026-10-30)

### Features

* **board:** GitHub watcher — PR auto-link, lane triggers, CI, releases, refiling (U6) ([#956](https://github.com/kirinnee/ferretry/issues/956)) ([24a5251](https://github.com/kirinnee/ferretry/commit/24a52510ba5c733b9033a469f9abb7653f3b7612))
* **daemon:** propose inferred lanes when a start lands in a project with none ([#975](https://github.com/kirinnee/ferretry/issues/975)) ([b940527](https://github.com/kirinnee/ferretry/commit/b9405272c6304230fcbfee998e93cc9a17c00aa5))

## [4.122.0](https://github.com/kirinnee/ferretry/compare/v4.121.0...v4.122.0) (2026-10-30)

### Features

* **daemon:** board activity, staleness nudges and quiet events to the lead ([#945](https://github.com/kirinnee/ferretry/issues/945)) ([89bdc97](https://github.com/kirinnee/ferretry/commit/89bdc97530271613d1be81c88b021a9f56ecab7e))

## [4.121.0](https://github.com/kirinnee/ferretry/compare/v4.120.2...v4.121.0) (2026-10-30)

### Features

* **daemon:** import per-session tasks.json and open agenda items into the project board ([#957](https://github.com/kirinnee/ferretry/issues/957)) ([3da9d6a](https://github.com/kirinnee/ferretry/commit/3da9d6a75d8ae4e3f8ba42a3f43ed7c75f0f39e3))
* **pwa:** Board page with shared compact task cards (U11) ([#972](https://github.com/kirinnee/ferretry/issues/972)) ([a7413c4](https://github.com/kirinnee/ferretry/commit/a7413c40805eb3f5c9ad76fe449b95b2f05dcbf6))

### Fixes

* **daemon:** never re-send a message the agent already took a turn on ([#974](https://github.com/kirinnee/ferretry/issues/974)) ([59b43e9](https://github.com/kirinnee/ferretry/commit/59b43e9e76975c168a4d8b365694efb302fd17a8)), closes [#N](https://github.com/kirinnee/ferretry/issues/N) [#N](https://github.com/kirinnee/ferretry/issues/N)

## [4.120.2](https://github.com/kirinnee/ferretry/compare/v4.120.1...v4.120.2) (2026-10-30)

### Performance

* **daemon:** stop the login status scan re-reading every session per login ([#973](https://github.com/kirinnee/ferretry/issues/973)) ([aeff479](https://github.com/kirinnee/ferretry/commit/aeff4799a769fe12b4d715f774e7c9107a928952))

## [4.120.1](https://github.com/kirinnee/ferretry/compare/v4.120.0...v4.120.1) (2026-10-30)

### Fixes

* **daemon:** settle launches a restart interrupted, and bound stop behind a live launch ([#969](https://github.com/kirinnee/ferretry/issues/969)) ([7cc382d](https://github.com/kirinnee/ferretry/commit/7cc382d67b040217dd8e3128ab266af2bae9c53b))
* **pwa:** session rows always show the session name; outdated becomes an icon ([#949](https://github.com/kirinnee/ferretry/issues/949)) ([978f205](https://github.com/kirinnee/ferretry/commit/978f205b7b23bb0f545937b7913a0f9726f13c8a))

## [4.120.0](https://github.com/kirinnee/ferretry/compare/v4.119.1...v4.120.0) (2026-10-30)

### Features

* **cli:** fy task and fy board speak the project board (U4) ([#955](https://github.com/kirinnee/ferretry/issues/955)) ([6f6f571](https://github.com/kirinnee/ferretry/commit/6f6f571f9163052bd74b82e53a26582f2f0f8b67))

### Fixes

* **pwa:** keep the Inbox above the phone tab bar ([#967](https://github.com/kirinnee/ferretry/issues/967)) ([b732c83](https://github.com/kirinnee/ferretry/commit/b732c83219316509aa6c27874f3ce2ef8f29b9d9))

## [4.119.1](https://github.com/kirinnee/ferretry/compare/v4.119.0...v4.119.1) (2026-10-30)

### Fixes

* **daemon:** stop live-feed backlog scans from starving session writes ([#964](https://github.com/kirinnee/ferretry/issues/964)) ([3b406f6](https://github.com/kirinnee/ferretry/commit/3b406f665798014570abc4b840c93d851d2d19c2))
* **pwa:** do not repeat a reply card's own reference in its body ([#963](https://github.com/kirinnee/ferretry/issues/963)) ([9cc4ec0](https://github.com/kirinnee/ferretry/commit/9cc4ec07545e7d6c6058c74d62579b05d99ca173))

## [4.119.0](https://github.com/kirinnee/ferretry/compare/v4.118.0...v4.119.0) (2026-10-30)

### Features

* **pwa:** agenda item view v3 — the real composer below, quick replies above it ([#962](https://github.com/kirinnee/ferretry/issues/962)) ([d4ad45f](https://github.com/kirinnee/ferretry/commit/d4ad45feefc48fab323dd15eaf7cb1fcdfff06c2))

## [4.118.0](https://github.com/kirinnee/ferretry/compare/v4.117.0...v4.118.0) (2026-10-30)

### Features

* **warden:** revive sessions that died abnormally ([#960](https://github.com/kirinnee/ferretry/issues/960)) ([bf113ef](https://github.com/kirinnee/ferretry/commit/bf113ef0885355666cbe6fbe379a114774cf8f0f))

## [4.117.0](https://github.com/kirinnee/ferretry/compare/v4.116.0...v4.117.0) (2026-10-30)

### Features

* **daemon:** warn in fy doctor when tmux is older than 3.7 ([#959](https://github.com/kirinnee/ferretry/issues/959)) ([bb7a51e](https://github.com/kirinnee/ferretry/commit/bb7a51ef42ee59dd0ff9c70d597830430992302f))

### Fixes

* **daemon:** release control clients before killing a session so tmux 3.6a cannot crash ([#958](https://github.com/kirinnee/ferretry/issues/958)) ([540fd82](https://github.com/kirinnee/ferretry/commit/540fd829934672cc186d863d906ce681f2481719))
* **daemon:** stop the restart queue, downloads and session lists stalling the loop ([#950](https://github.com/kirinnee/ferretry/issues/950)) ([a0e4036](https://github.com/kirinnee/ferretry/commit/a0e40360481a56d6fced45359304da7416c3fb06))
* **question:** see an open Claude question while its form is on screen ([#952](https://github.com/kirinnee/ferretry/issues/952)) ([4cf70c2](https://github.com/kirinnee/ferretry/commit/4cf70c2c44223c801cade8f0bc22f5eb12686b3a))
* **scripts:** rename a stale old-name reference beside its new name instead of refusing it as a collision ([#954](https://github.com/kirinnee/ferretry/issues/954)) ([59b527f](https://github.com/kirinnee/ferretry/commit/59b527fe28b414215b418bb03738d94ddc2e136c))

## [4.116.0](https://github.com/kirinnee/ferretry/compare/v4.115.0...v4.116.0) (2026-10-30)

### Features

* **board:** starts make cards, signal done moves them, agenda items tie to cards (U7) ([#946](https://github.com/kirinnee/ferretry/issues/946)) ([713b120](https://github.com/kirinnee/ferretry/commit/713b12075f5ee0466d9f525b0bec3144ee941971))
* **pwa:** board data layer with live updates, filters and write verbs (U10) ([#948](https://github.com/kirinnee/ferretry/issues/948)) ([44b8848](https://github.com/kirinnee/ferretry/commit/44b884898daea2800ede165cc358bd7e9d648e5a)), closes [#932](https://github.com/kirinnee/ferretry/issues/932)

### Fixes

* **daemon:** close the tunnel listener before stopping cloudflared ([#951](https://github.com/kirinnee/ferretry/issues/951)) ([f837a1d](https://github.com/kirinnee/ferretry/commit/f837a1d07088b10bcc4565cf1aebdde7085b7bd8))
* **fleet:** compare directory devices when judging a shared-history rename ([#947](https://github.com/kirinnee/ferretry/issues/947)) ([6c9c42c](https://github.com/kirinnee/ferretry/commit/6c9c42c4f1f3ddd7ccb0db4445f321a613ad123b))

## [4.115.0](https://github.com/kirinnee/ferretry/compare/v4.114.0...v4.115.0) (2026-10-30)

### Features

* **board:** session projects, Unfiled board and lane proposal flow (U3) ([#932](https://github.com/kirinnee/ferretry/issues/932)) ([f413b09](https://github.com/kirinnee/ferretry/commit/f413b095ab9eb2974d92f0ba75e21ead2e82f9d6))

## [4.114.0](https://github.com/kirinnee/ferretry/compare/v4.113.0...v4.114.0) (2026-10-30)

### Features

* **daemon:** project board store, BoardService and /v1/board routes ([#933](https://github.com/kirinnee/ferretry/issues/933)) ([ff4301e](https://github.com/kirinnee/ferretry/commit/ff4301ed262a347c4220055503af94b55880b38d))
* **pwa:** agenda drawer rows and a full-height item focus view ([#934](https://github.com/kirinnee/ferretry/issues/934)) ([971f06c](https://github.com/kirinnee/ferretry/commit/971f06ccce455455ee72fbed58cbe4e85d31c8c1))
* show context window usage as a ring ([#937](https://github.com/kirinnee/ferretry/issues/937)) ([b7f8e96](https://github.com/kirinnee/ferretry/commit/b7f8e96c02329986935bfb16b002c96227bbc62a))

## [4.113.0](https://github.com/kirinnee/ferretry/compare/v4.112.0...v4.113.0) (2026-10-30)

### Features

* **protocol:** board v2 — project boards, lanes, cards and the agenda task link ([#930](https://github.com/kirinnee/ferretry/issues/930)) ([16c0185](https://github.com/kirinnee/ferretry/commit/16c01852e7039fbc2947e23b5fe83fda19579299))
* **pwa:** put the theme switch in the header row that is already there ([#924](https://github.com/kirinnee/ferretry/issues/924)) ([1843ee6](https://github.com/kirinnee/ferretry/commit/1843ee6009661bbc9b3acd739e020e0e1e9ceda5))

## [4.112.0](https://github.com/kirinnee/ferretry/compare/v4.111.0...v4.112.0) (2026-10-30)

### Features

* **daemon:** move the agenda's files to agenda names, never losing an item ([#926](https://github.com/kirinnee/ferretry/issues/926)) ([b989630](https://github.com/kirinnee/ferretry/commit/b9896306cdb451d820f07bd9c0c23da7acb362fd))

## [4.111.0](https://github.com/kirinnee/ferretry/compare/v4.110.0...v4.111.0) (2026-10-30)

### Features

* speak the agenda wire, and keep answering older clients ([#923](https://github.com/kirinnee/ferretry/issues/923)) ([3a981f2](https://github.com/kirinnee/ferretry/commit/3a981f2f73e30de35af1d000daad00b9eb88eb75))

### Fixes

* **cli:** wait out a starting daemon in the MCP tools, as fy does ([#928](https://github.com/kirinnee/ferretry/issues/928)) ([478abb4](https://github.com/kirinnee/ferretry/commit/478abb4c188aad4f04b761717b5f5f1c0c521fd7))

## [4.110.0](https://github.com/kirinnee/ferretry/compare/v4.109.0...v4.110.0) (2026-10-30)

### Features

* **agenda:** Allow on a card confirms a held config change ([#920](https://github.com/kirinnee/ferretry/issues/920)) ([6af4ec0](https://github.com/kirinnee/ferretry/commit/6af4ec0d241b8c9997b4094811dcac1087063f64))
* **agenda:** default Agenda mode on for new ferrets ([#910](https://github.com/kirinnee/ferretry/issues/910)) ([9c9e1d7](https://github.com/kirinnee/ferretry/commit/9c9e1d746cbbac25bb7ee988b7621d7e6b5c7bed))
* **pwa:** draw agenda answers and replies as compact cards ([#912](https://github.com/kirinnee/ferretry/issues/912)) ([f1eae7d](https://github.com/kirinnee/ferretry/commit/f1eae7d35f7e66bf15a4a251aeabd083108d4bdc))
* **pwa:** keep tool-returned pictures behind the tool row's chevron ([#909](https://github.com/kirinnee/ferretry/issues/909)) ([d72b7ec](https://github.com/kirinnee/ferretry/commit/d72b7ec44bfc6b2c0cfe77d5ca3c7bce7449a602))
* **pwa:** theme quick switch in the top-right corner ([#902](https://github.com/kirinnee/ferretry/issues/902)) ([de4f677](https://github.com/kirinnee/ferretry/commit/de4f67713741fe85c1e4c203ada9efb9a89e45de))
* restart ferrets whose instructions are out of date ([#918](https://github.com/kirinnee/ferretry/issues/918)) ([7a7e32c](https://github.com/kirinnee/ferretry/commit/7a7e32c5838e36e4f6fd29069df7411920e2e390))
* say agenda, not attention, everywhere people and agents read it ([#914](https://github.com/kirinnee/ferretry/issues/914)) ([2d578ca](https://github.com/kirinnee/ferretry/commit/2d578cab9239fac33b8a960feb519a5877a000be))
* **warden:** show Jev's result beside every LLM investigation, and Jev cost at a glance ([#917](https://github.com/kirinnee/ferretry/issues/917)) ([a68eacc](https://github.com/kirinnee/ferretry/commit/a68eacc32d8f922dafeb4c23fb22d590dfa2c1dc))

### Fixes

* **daemon:** never attach a session worker's tmux client read-only ([#919](https://github.com/kirinnee/ferretry/issues/919)) ([7824b3e](https://github.com/kirinnee/ferretry/commit/7824b3e10a2fce15eb539ec62fe15c4ab655065a))
* **daemon:** prove a dead pane tmux 3.8 prints no pid for ([#927](https://github.com/kirinnee/ferretry/issues/927)) ([6656f8b](https://github.com/kirinnee/ferretry/commit/6656f8bda0f533079adbac4c20458ce6a5f2a3db))
* **daemon:** wait out the session workers' tmux clients when the daemon stops ([#921](https://github.com/kirinnee/ferretry/issues/921)) ([85d0c39](https://github.com/kirinnee/ferretry/commit/85d0c394628ee09f7426e7969bc6387c51c84314))
* **pwa:** drop the Done / Dismiss strip from the sidebar's Needs you rows ([#906](https://github.com/kirinnee/ferretry/issues/906)) ([05c00f5](https://github.com/kirinnee/ferretry/commit/05c00f5371dc833fba249bf5370b335668b033c3))
* **relay:** back-pressure a request burst instead of ending the session ([#925](https://github.com/kirinnee/ferretry/issues/925)) ([8fb4d74](https://github.com/kirinnee/ferretry/commit/8fb4d742ebc8caf7211cee80239eeafa46cd6b0c))
* **warden:** keep held edits through app saves, and make Jev's checks visible ([#907](https://github.com/kirinnee/ferretry/issues/907)) ([c381fd5](https://github.com/kirinnee/ferretry/commit/c381fd5154f5448ff1344b911db402313b1c6a5d))

## [4.109.0](https://github.com/kirinnee/ferretry/compare/v4.108.1...v4.109.0) (2026-10-30)

### Features

* retire Attention for notifications, an optional agenda mode and the Inbox ([#897](https://github.com/kirinnee/ferretry/issues/897)) ([4810173](https://github.com/kirinnee/ferretry/commit/4810173fdc8b984f582aac0b7de2bff36ed8cb85))

## [4.108.1](https://github.com/kirinnee/ferretry/compare/v4.108.0...v4.108.1) (2026-10-30)

### Fixes

* **test:** measure session workers outside the shared test process, and end a wedged run ([#903](https://github.com/kirinnee/ferretry/issues/903)) ([da4ad4f](https://github.com/kirinnee/ferretry/commit/da4ad4f2e26c48000aca42bb21c0ef96468d1e5d)), closes [#897](https://github.com/kirinnee/ferretry/issues/897) [#897](https://github.com/kirinnee/ferretry/issues/897)

## [4.108.0](https://github.com/kirinnee/ferretry/compare/v4.107.0...v4.108.0) (2026-10-29)

### Features

* **pwa:** keep recent chats fresh in the background ([#899](https://github.com/kirinnee/ferretry/issues/899)) ([b4f9835](https://github.com/kirinnee/ferretry/commit/b4f98356c3161023147e48233b22cb113a738564))

### Fixes

* **daemon:** say a harness exited when tmux 3.8 prints no pid for its dead pane ([#901](https://github.com/kirinnee/ferretry/issues/901)) ([bc87d8c](https://github.com/kirinnee/ferretry/commit/bc87d8c60de52f8d5c33d6f92718e22f89276f5f))
* **warden:** price Jev at its real $0.042 per million input tokens ([#900](https://github.com/kirinnee/ferretry/issues/900)) ([d93ee9a](https://github.com/kirinnee/ferretry/commit/d93ee9a0cea95489621a727794ba8428caa3e32c))

## [4.107.0](https://github.com/kirinnee/ferretry/compare/v4.106.1...v4.107.0) (2026-10-29)

### Features

* **warden:** stats-first Warden page, compact actions by actor, and warden-NNNNNN investigators ([#894](https://github.com/kirinnee/ferretry/issues/894)) ([ae3f81a](https://github.com/kirinnee/ferretry/commit/ae3f81a6d72dd4cb3e1a42ecde6a09be662c1394))

### Fixes

* keep tests and daemon stops away from the live tmux server ([#896](https://github.com/kirinnee/ferretry/issues/896)) ([447d3f2](https://github.com/kirinnee/ferretry/commit/447d3f23bed0d5937095343f9bd43185ea7d9f37))
* **pwa:** name the fleet triage's investigator, say queued ones have not started, and open its report ([#898](https://github.com/kirinnee/ferretry/issues/898)) ([b8e2fc8](https://github.com/kirinnee/ferretry/commit/b8e2fc8d21665eba744407238df0228dc3b7189e))
* **session:** show Claude Code's real compaction progress ([#893](https://github.com/kirinnee/ferretry/issues/893)) ([d33ac60](https://github.com/kirinnee/ferretry/commit/d33ac608c944a57074f22a9a40ea2fa67e38898c))

### Performance

* **daemon:** parse transcripts on a lean worker thread ([#895](https://github.com/kirinnee/ferretry/issues/895)) ([81b9dd8](https://github.com/kirinnee/ferretry/commit/81b9dd8857f45efbafc47a9560b3b9e91ca81b02))

## [4.106.1](https://github.com/kirinnee/ferretry/compare/v4.106.0...v4.106.1) (2026-10-29)

### Fixes

* **pwa:** keep reader state when new chat messages arrive ([#892](https://github.com/kirinnee/ferretry/issues/892)) ([30a2b5e](https://github.com/kirinnee/ferretry/commit/30a2b5ef5d0701d3c0f8b5d864a20e10541895f2))

## [4.106.0](https://github.com/kirinnee/ferretry/compare/v4.105.5...v4.106.0) (2026-10-29)

### Features

* **daemon:** tell the owner as one Warden notification per subject ([#890](https://github.com/kirinnee/ferretry/issues/890)) ([d9ff772](https://github.com/kirinnee/ferretry/commit/d9ff7721da05fed1e1fb0c36cc3990cf45416702))

## [4.105.5](https://github.com/kirinnee/ferretry/compare/v4.105.4...v4.105.5) (2026-10-29)

### Fixes

* **warden:** stop the flag noise that burnt both caps, and pace each cap through the day ([#888](https://github.com/kirinnee/ferretry/issues/888)) ([5e7fdc9](https://github.com/kirinnee/ferretry/commit/5e7fdc9d80cc76828f000975c2f77ec9346e523d))

### Performance

* **transcript:** allocate less per parse step under memory pressure ([#889](https://github.com/kirinnee/ferretry/issues/889)) ([96c8f1f](https://github.com/kirinnee/ferretry/commit/96c8f1f0215078480d375cf071f258031d4dee09))

## [4.105.4](https://github.com/kirinnee/ferretry/compare/v4.105.3...v4.105.4) (2026-10-29)

### Fixes

* **fleet:** keep a valid default runtime when copying settings ([#887](https://github.com/kirinnee/ferretry/issues/887)) ([7a81ac2](https://github.com/kirinnee/ferretry/commit/7a81ac2b5d7d0c8cb116c6ff7192530fb5cf3d86))

## [4.105.3](https://github.com/kirinnee/ferretry/compare/v4.105.2...v4.105.3) (2026-10-29)

### Fixes

* **daemon:** parse the built-in catalogs when the build is made ([#883](https://github.com/kirinnee/ferretry/issues/883)) ([26e5c3a](https://github.com/kirinnee/ferretry/commit/26e5c3afb3dce95db67e4122c2da71b37015d527))
* **pwa:** stop one photo upload from failing every upload on the connection ([#884](https://github.com/kirinnee/ferretry/issues/884)) ([34ead3e](https://github.com/kirinnee/ferretry/commit/34ead3e442b4d2e7b90f919db452b5e096360703))
* **relay:** let a daemon reclaim its rendezvous at once after a drop ([#886](https://github.com/kirinnee/ferretry/issues/886)) ([c9b8a1b](https://github.com/kirinnee/ferretry/commit/c9b8a1bb20f64aa5e743740e8307ddbedd13e642))

## [4.105.2](https://github.com/kirinnee/ferretry/compare/v4.105.1...v4.105.2) (2026-10-29)

### Fixes

* **daemon:** page long and live transcripts through an incremental conversation index ([#881](https://github.com/kirinnee/ferretry/issues/881)) ([143ef45](https://github.com/kirinnee/ferretry/commit/143ef45d8248ead1ec0021fc006d350a842cbece))
* **pwa:** open resolved Attention in a drawer with a header and close ([#882](https://github.com/kirinnee/ferretry/issues/882)) ([e1fc73c](https://github.com/kirinnee/ferretry/commit/e1fc73cf408c5ea443776a652e2cb1596b2991fe))
* **transcript:** skip subtrees the parser never reads in large records ([#885](https://github.com/kirinnee/ferretry/issues/885)) ([4740e4f](https://github.com/kirinnee/ferretry/commit/4740e4fad9c4d2bb62ad718170792c4ca5170a9a)), closes [#875](https://github.com/kirinnee/ferretry/issues/875)

## [4.105.1](https://github.com/kirinnee/ferretry/compare/v4.105.0...v4.105.1) (2026-10-29)

### Fixes

* **attention:** deliver card answers on receipt, and give Discuss its own state ([#880](https://github.com/kirinnee/ferretry/issues/880)) ([9ba2770](https://github.com/kirinnee/ferretry/commit/9ba2770dbb9442496c49f6e5a767eae79502c0de))

## [4.105.0](https://github.com/kirinnee/ferretry/compare/v4.104.0...v4.105.0) (2026-10-29)

### Features

* **attention:** premise vs context cards, fixed height, forward-only skipping ([#878](https://github.com/kirinnee/ferretry/issues/878)) ([db8fa62](https://github.com/kirinnee/ferretry/commit/db8fa621eca0952af11966b57141c69525f913e2))

## [4.104.0](https://github.com/kirinnee/ferretry/compare/v4.103.2...v4.104.0) (2026-10-29)

### Features

* **pwa:** redesign the Attention page around the item card ([#876](https://github.com/kirinnee/ferretry/issues/876)) ([3a62c3a](https://github.com/kirinnee/ferretry/commit/3a62c3a7bb18cecb4909d67c5cef2a91ac740e52))
* show shared images in chats ([#877](https://github.com/kirinnee/ferretry/issues/877)) ([4c45222](https://github.com/kirinnee/ferretry/commit/4c452226cdeaa5a5104e83f18f7112c2a1edd67d))

## [4.103.2](https://github.com/kirinnee/ferretry/compare/v4.103.1...v4.103.2) (2026-10-29)

### Fixes

* **transcript:** reference large base64 payloads instead of parsing them ([#875](https://github.com/kirinnee/ferretry/issues/875)) ([01d54c0](https://github.com/kirinnee/ferretry/commit/01d54c0dbecf22bc5729cf95d1b7e38317f53827))

## [4.103.1](https://github.com/kirinnee/ferretry/compare/v4.103.0...v4.103.1) (2026-10-29)

### Fixes

* **daemon:** close live sockets before storage on shutdown ([#874](https://github.com/kirinnee/ferretry/issues/874)) ([95a99a9](https://github.com/kirinnee/ferretry/commit/95a99a9b93c73caf3f89111dbdfe7b561ac04587))
* **daemon:** open the session index on its writer thread ([#870](https://github.com/kirinnee/ferretry/issues/870)) ([9e8078d](https://github.com/kirinnee/ferretry/commit/9e8078da96651f1c96e6131baf5cb15b6640bfe1)), closes [#857](https://github.com/kirinnee/ferretry/issues/857) [#866](https://github.com/kirinnee/ferretry/issues/866)

## [4.103.0](https://github.com/kirinnee/ferretry/compare/v4.102.0...v4.103.0) (2026-10-29)

### Features

* **attention:** Discuss on every card, and batch what the ferret hears instead of footering every message ([#871](https://github.com/kirinnee/ferretry/issues/871)) ([01f1782](https://github.com/kirinnee/ferretry/commit/01f1782e1a33d92acd6ef5dbaa92ec6b417ce260))

### Fixes

* **daemon:** keep analytics index writes off the event loop ([#872](https://github.com/kirinnee/ferretry/issues/872)) ([3b5e41f](https://github.com/kirinnee/ferretry/commit/3b5e41f5ca44276083fb50ae3dac8143a66ef840))
* **transcript:** count record bytes without copying them ([#873](https://github.com/kirinnee/ferretry/issues/873)) ([d7ec75e](https://github.com/kirinnee/ferretry/commit/d7ec75e8e90b452ace435da7e9c2ea69c9332dfb)), closes [#870](https://github.com/kirinnee/ferretry/issues/870)

## [4.102.0](https://github.com/kirinnee/ferretry/compare/v4.101.3...v4.102.0) (2026-10-29)

### Features

* **daemon:** say the disk is saturated when it stalls the event loop ([#866](https://github.com/kirinnee/ferretry/issues/866)) ([f892976](https://github.com/kirinnee/ferretry/commit/f892976e64ab4ce77b2f235ee8a3d0fb5445162d))
* **pwa:** fold the pinned Attention card to one line ([#864](https://github.com/kirinnee/ferretry/issues/864)) ([f159622](https://github.com/kirinnee/ferretry/commit/f159622dd3fcd95be6d5f12312110d281e1683dd))

### Fixes

* **daemon:** stop transcript reads holding the event loop under memory pressure ([#869](https://github.com/kirinnee/ferretry/issues/869)) ([c0ef697](https://github.com/kirinnee/ferretry/commit/c0ef69778f1197da6b8a7ea8fc1345188e389383))
* **pwa:** give the pinned Attention card the deck's answer bar ([#867](https://github.com/kirinnee/ferretry/issues/867)) ([d83e0c7](https://github.com/kirinnee/ferretry/commit/d83e0c79892087d0d92e81131c6fe0bc5756a670))

## [4.101.3](https://github.com/kirinnee/ferretry/compare/v4.101.2...v4.101.3) (2026-10-29)

### Fixes

* **daemon:** keep session index writes off the event loop ([#868](https://github.com/kirinnee/ferretry/issues/868)) ([2664d71](https://github.com/kirinnee/ferretry/commit/2664d71b19ac25f1cd13d829a3d5c2aae31e18dd))
* **pwa:** fit the Sessions Needs-you card to the phone screen ([#865](https://github.com/kirinnee/ferretry/issues/865)) ([a7f93d8](https://github.com/kirinnee/ferretry/commit/a7f93d8e09c0cb529e1b81684d63de6463d27fce))

## [4.101.2](https://github.com/kirinnee/ferretry/compare/v4.101.1...v4.101.2) (2026-10-29)

### Fixes

* **warden:** give Jev one act per ferret and per situation, not per subject ([#863](https://github.com/kirinnee/ferretry/issues/863)) ([7ea7bff](https://github.com/kirinnee/ferretry/commit/7ea7bff2fe404c4f241447d7d765ffd6e5887cbf))

## [4.101.1](https://github.com/kirinnee/ferretry/compare/v4.101.0...v4.101.1) (2026-10-29)

### Fixes

* **pwa:** say a lone attention question once, and fade the detail into the answer bar ([#861](https://github.com/kirinnee/ferretry/issues/861)) ([dff62dd](https://github.com/kirinnee/ferretry/commit/dff62dda6b608368f4f6d4bc5752a38c38356e50))

## [4.101.0](https://github.com/kirinnee/ferretry/compare/v4.100.0...v4.101.0) (2026-10-29)

### Features

* **attention:** cards v2 — title and ask, up to three swipe answers plus reply, only Attention notifies ([#860](https://github.com/kirinnee/ferretry/issues/860)) ([8ec884e](https://github.com/kirinnee/ferretry/commit/8ec884e0ca40467fb8c95cb196f7b8b521c699b7))
* **processes:** show every subprocess a ferret runs, with live output ([#859](https://github.com/kirinnee/ferretry/issues/859)) ([bdf63de](https://github.com/kirinnee/ferretry/commit/bdf63de7c239a8708d4c75140129df77a5a1a582))

### Fixes

* **pwa:** keep a relay session whose request never left before its deadline ([#857](https://github.com/kirinnee/ferretry/issues/857)) ([887083b](https://github.com/kirinnee/ferretry/commit/887083b39cd65832220586aea0a670a089242aec))

## [4.100.0](https://github.com/kirinnee/ferretry/compare/v4.99.1...v4.100.0) (2026-10-29)

### Features

* **pwa:** draw nothing for empty Attention, move resolved out of chat ([#854](https://github.com/kirinnee/ferretry/issues/854)) ([2a9bd89](https://github.com/kirinnee/ferretry/commit/2a9bd89f7968bee5a0219cbd1d4a56a825fe9450))

## [4.99.1](https://github.com/kirinnee/ferretry/compare/v4.99.0...v4.99.1) (2026-10-29)

### Fixes

* **fleet:** trim the Mermaid hint so the whole prompt fits its 7.1 KB cap ([#858](https://github.com/kirinnee/ferretry/issues/858)) ([7fc0f3e](https://github.com/kirinnee/ferretry/commit/7fc0f3e946c068e68afd4e9a3520c22595c9b6bb)), closes [#845](https://github.com/kirinnee/ferretry/issues/845) [#853](https://github.com/kirinnee/ferretry/issues/853)
* **pwa:** let the gallery's theme flips land before the next click ([#856](https://github.com/kirinnee/ferretry/issues/856)) ([93e5344](https://github.com/kirinnee/ferretry/commit/93e534489312366e27de6fbb88c2071491a4777e))

## [4.99.0](https://github.com/kirinnee/ferretry/compare/v4.98.0...v4.99.0) (2026-10-29)

### Features

* **daemon:** back the Attention rule with a turn-end check ([#853](https://github.com/kirinnee/ferretry/issues/853)) ([5a9d0ed](https://github.com/kirinnee/ferretry/commit/5a9d0edcd2f67f9ad7f3230cc2ed2be03e1f655c))
* **pwa:** draw mermaid top-down and readable on phones ([#845](https://github.com/kirinnee/ferretry/issues/845)) ([8d613a5](https://github.com/kirinnee/ferretry/commit/8d613a51c7f2febeb2ef22fd0018ecd039e791fc))
* **warden:** Jev becomes the Warden's first responder ([#855](https://github.com/kirinnee/ferretry/issues/855)) ([9ef031a](https://github.com/kirinnee/ferretry/commit/9ef031a933e967886db9939ace4674004094ce37))

## [4.98.0](https://github.com/kirinnee/ferretry/compare/v4.97.2...v4.98.0) (2026-10-29)

### Features

* **pwa:** let dictation insert straight into the composer, with Undo ([#852](https://github.com/kirinnee/ferretry/issues/852)) ([61aab0f](https://github.com/kirinnee/ferretry/commit/61aab0faab38b28b9ed5d8a036b005f63343299c))

## [4.97.2](https://github.com/kirinnee/ferretry/compare/v4.97.1...v4.97.2) (2026-10-29)

### Fixes

* **daemon:** read memory usage again when Bun reports it interrupted ([#841](https://github.com/kirinnee/ferretry/issues/841)) ([6ad30ce](https://github.com/kirinnee/ferretry/commit/6ad30cef12a2782f61eda67a47d61353ac7484c6))
* **test:** stop requiring the newest releases to show changes in the in-app list ([#851](https://github.com/kirinnee/ferretry/issues/851)) ([006a643](https://github.com/kirinnee/ferretry/commit/006a64301e117a7ac8f88a33b2a3eb04d8eba642))

## [4.97.1](https://github.com/kirinnee/ferretry/compare/v4.97.0...v4.97.1) (2026-10-29)

### Fixes

* **ci:** hold the compiled binaries' download to a manifest ([#842](https://github.com/kirinnee/ferretry/issues/842)) ([06ca66e](https://github.com/kirinnee/ferretry/commit/06ca66e1d52e8c89b6fe2f32ff206ff46a01d913)), closes [actions/download-artifact#454](https://github.com/actions/download-artifact/issues/454)

## [4.97.0](https://github.com/kirinnee/ferretry/compare/v4.96.1...v4.97.0) (2026-10-29)

### Features

* **pwa:** add an in-app What's new page ([#832](https://github.com/kirinnee/ferretry/issues/832)) ([e06da76](https://github.com/kirinnee/ferretry/commit/e06da7665219ab5eec95eb10a5dba0bc3aa58d7a))
* **pwa:** capitalise What's new lines and hide test, ci and build entries ([#839](https://github.com/kirinnee/ferretry/issues/839)) ([1367606](https://github.com/kirinnee/ferretry/commit/1367606a0cd660ae75ebff771650d7eb44e1e0dc))

## [4.96.1](https://github.com/kirinnee/ferretry/compare/v4.96.0...v4.96.1) (2026-10-29)

### Fixes

* **daemon:** stop an idle feedback-draft panel reading as a running turn ([#838](https://github.com/kirinnee/ferretry/issues/838)) ([bd6fd57](https://github.com/kirinnee/ferretry/commit/bd6fd57ad86289cd6d0d819203da089b62e4dfec))
* **daemon:** wait for the turn end when a busy pane's queue is unreadable ([#837](https://github.com/kirinnee/ferretry/issues/837)) ([0ad9ae8](https://github.com/kirinnee/ferretry/commit/0ad9ae84164b3f4f64a1d3323bf586e83fdd189c))
* **release:** list each release's changes in the changelog and GitHub notes ([#828](https://github.com/kirinnee/ferretry/issues/828)) ([24d4926](https://github.com/kirinnee/ferretry/commit/24d4926520ab14213e29144d53cbc78a0459ff98))

## [4.96.0](https://github.com/kirinnee/ferretry/compare/v4.95.1...v4.96.0) (2026-10-28)

### Features

* **pwa:** attention cards render Markdown, steps as a checklist, to-do actions ([#835](https://github.com/kirinnee/ferretry/issues/835)) ([a802980](https://github.com/kirinnee/ferretry/commit/a80298060ab7e39288efeb052d87537021a84983))

## [4.95.1](https://github.com/kirinnee/ferretry/compare/v4.95.0...v4.95.1) (2026-10-28)

### Fixes

* **cli:** refuse unknown attention verbs and add a read-only show ([#829](https://github.com/kirinnee/ferretry/issues/829)) ([e637cad](https://github.com/kirinnee/ferretry/commit/e637cad0e35e6fb9bf2809d314bbec9da83b5b7d))
* **pwa:** draw Mermaid node and cluster borders with contrast in light themes ([#836](https://github.com/kirinnee/ferretry/issues/836)) ([3a1b977](https://github.com/kirinnee/ferretry/commit/3a1b9778e2a82d7cedb61725e055683a7ed7c21f))
* **test:** drive the idle budget suite with a manual clock, not Bun's fake timers ([#824](https://github.com/kirinnee/ferretry/issues/824)) ([b5b90cb](https://github.com/kirinnee/ferretry/commit/b5b90cb0db78cb7bd54b44a3853d32678d6ced63)), closes [#695](https://github.com/kirinnee/ferretry/issues/695)

## [4.95.0](https://github.com/kirinnee/ferretry/compare/v4.94.1...v4.95.0) (2026-10-28)

### Features

* **pwa:** per-machine notifications, single-source Needs you ([#816](https://github.com/kirinnee/ferretry/issues/816)) ([0cd2aff](https://github.com/kirinnee/ferretry/commit/0cd2aff5e93ec71c28cee4d29d0f82e718a7485b))
* **pwa:** themed chart hypermedia type, and Mermaid that follows the theme ([#827](https://github.com/kirinnee/ferretry/issues/827)) ([e1bafed](https://github.com/kirinnee/ferretry/commit/e1bafed242dfe2a82e4b4df9e34cc7eba943ad06))

### Fixes

* **pwa:** join hard-wrapped terminal links and say when 'Open links in' cannot be honoured ([#834](https://github.com/kirinnee/ferretry/issues/834)) ([159c736](https://github.com/kirinnee/ferretry/commit/159c736cb7b6131256e54b761ffe2fb6c349f39f))
* **warden:** stop investigating idle ferrets and back off repeat looks ([#825](https://github.com/kirinnee/ferretry/issues/825)) ([af69428](https://github.com/kirinnee/ferretry/commit/af6942898152fa154a180e15ee93d89182a62dd2))

## [4.94.1](https://github.com/kirinnee/ferretry/compare/v4.94.0...v4.94.1) (2026-10-28)

### Fixes

* **daemon:** open terminals in the owner's login shell instead of /bin/sh ([#830](https://github.com/kirinnee/ferretry/issues/830)) ([a9d16ca](https://github.com/kirinnee/ferretry/commit/a9d16ca18ea62402865428b71b8cc6f85a07d218))

## [4.94.0](https://github.com/kirinnee/ferretry/compare/v4.93.0...v4.94.0) (2026-10-28)

### Features

* **attention:** to-do items with Done / Need more info, and every human action its own item ([#833](https://github.com/kirinnee/ferretry/issues/833)) ([a80eaeb](https://github.com/kirinnee/ferretry/commit/a80eaeb6c8714ffca26ceef907228099c14008c3))

### Fixes

* **daemon:** wait out the tmux control client before the daemon exits ([#826](https://github.com/kirinnee/ferretry/issues/826)) ([613b797](https://github.com/kirinnee/ferretry/commit/613b7974ed3000e622db161524801a91bfe56a55))
* **pwa:** Text size on every engine, per-device label, iPad bottom gap ([#821](https://github.com/kirinnee/ferretry/issues/821)) ([79b0160](https://github.com/kirinnee/ferretry/commit/79b016078091fcc6f5b522a037fb17300ff444bc))

## [4.93.0](https://github.com/kirinnee/ferretry/compare/v4.92.1...v4.93.0) (2026-10-28)

### Features

* **attention:** step-by-step instructions and progress on items ([#818](https://github.com/kirinnee/ferretry/issues/818)) ([9363a14](https://github.com/kirinnee/ferretry/commit/9363a14d05f3011154c48fd0e03c8d93b43871f5))

### Fixes

* **pwa:** capture the push-to-talk shortcut without relying on button focus ([#823](https://github.com/kirinnee/ferretry/issues/823)) ([a153124](https://github.com/kirinnee/ferretry/commit/a15312402e8809d386d09c2c1f4c3f5d1a4068e2))

## [4.92.1](https://github.com/kirinnee/ferretry/compare/v4.92.0...v4.92.1) (2026-10-28)

### Fixes

* **chat:** show a reply's blocks as the agent writes them ([#815](https://github.com/kirinnee/ferretry/issues/815)) ([b07177b](https://github.com/kirinnee/ferretry/commit/b07177bae0ca50f053b4d45c70c50ca42b50ce80))

## [4.92.0](https://github.com/kirinnee/ferretry/compare/v4.91.0...v4.92.0) (2026-10-28)

### Features

* **attention:** batch the owner's answers to a ferret into one message ([#817](https://github.com/kirinnee/ferretry/issues/817)) ([3fb347a](https://github.com/kirinnee/ferretry/commit/3fb347a2ee46c7d61a512c096ced1e1719ae95d8))

## [4.91.0](https://github.com/kirinnee/ferretry/compare/v4.90.0...v4.91.0) (2026-10-28)

### Features

* **daemon:** raise a harness parked on its own prompt as an Attention item ([#814](https://github.com/kirinnee/ferretry/issues/814)) ([0f81f2c](https://github.com/kirinnee/ferretry/commit/0f81f2c7871ace51a68b872139907e46d1eb3831))

### Fixes

* **attention:** a ferret's raise is its own, so the owner's answer reaches it ([#813](https://github.com/kirinnee/ferretry/issues/813)) ([93b36ab](https://github.com/kirinnee/ferretry/commit/93b36abff707792a175ec459496a2c6f3e9ac5e5))

## [4.90.0](https://github.com/kirinnee/ferretry/compare/v4.89.4...v4.90.0) (2026-10-28)

### Features

* **daemon:** gate Codex conversion by rollout format, add 0.165 ([#812](https://github.com/kirinnee/ferretry/issues/812)) ([6333c71](https://github.com/kirinnee/ferretry/commit/6333c7151b29f29fe06814292500a28893a404c0))

## [4.89.4](https://github.com/kirinnee/ferretry/compare/v4.89.3...v4.89.4) (2026-10-28)

### Fixes

* **mcp-oauth:** read a successful registration leniently and name the bad field ([#803](https://github.com/kirinnee/ferretry/issues/803)) ([de7d3a2](https://github.com/kirinnee/ferretry/commit/de7d3a22e77d4830e86fc1805e2a56680ea9b636))

## [4.89.3](https://github.com/kirinnee/ferretry/compare/v4.89.2...v4.89.3) (2026-10-28)

### Fixes

* **fleet:** decode the contract PTY transcript as one stream ([#801](https://github.com/kirinnee/ferretry/issues/801)) ([8b9e1e1](https://github.com/kirinnee/ferretry/commit/8b9e1e10002cba50a163c384b16cb6f4dbed0d91))

## [4.89.2](https://github.com/kirinnee/ferretry/compare/v4.89.1...v4.89.2) (2026-10-27)

### Fixes

* **convert:** support Codex 0.164.0 in the conversation converter ([#802](https://github.com/kirinnee/ferretry/issues/802)) ([761bedd](https://github.com/kirinnee/ferretry/commit/761beddee8035f162302a19d16d4e096c717a6af))
* **daemon:** diagnose and retry refused MCP OAuth client registration ([#800](https://github.com/kirinnee/ferretry/issues/800)) ([4c55893](https://github.com/kirinnee/ferretry/commit/4c55893e3368a9c34456e40f859665cdbb04fbf2))

## [4.89.1](https://github.com/kirinnee/ferretry/compare/v4.89.0...v4.89.1) (2026-10-27)

### Fixes

* **daemon:** sign in to a project MCP server in an unregistered folder ([#798](https://github.com/kirinnee/ferretry/issues/798)) ([05b6aa4](https://github.com/kirinnee/ferretry/commit/05b6aa423a3f46a348faf04daad925c4fff7f8e8))

## [4.89.0](https://github.com/kirinnee/ferretry/compare/v4.88.0...v4.89.0) (2026-10-27)

### Features

* **attention:** point-form items, concise pushes, writing lint and edit ([#797](https://github.com/kirinnee/ferretry/issues/797)) ([ff9c3ec](https://github.com/kirinnee/ferretry/commit/ff9c3ecdce9e420881552090972ae65d447fd6b6))
* **pwa:** ask multi-question forms one question at a time ([#796](https://github.com/kirinnee/ferretry/issues/796)) ([d162b03](https://github.com/kirinnee/ferretry/commit/d162b03a49d9c60f889d91309df0df4025d53650))

## [4.88.0](https://github.com/kirinnee/ferretry/compare/v4.87.0...v4.88.0) (2026-10-26)

### Features

* **attention:** structured items, a quiet in-ferret panel, conversation-titled pushes ([#794](https://github.com/kirinnee/ferretry/issues/794)) ([2048cc3](https://github.com/kirinnee/ferretry/commit/2048cc37f54528a162b72eaa09fc9483daeec52f))

### Fixes

* **question:** finish tabbed question forms from any tab, pause instead of cancelling ([#795](https://github.com/kirinnee/ferretry/issues/795)) ([93f7cec](https://github.com/kirinnee/ferretry/commit/93f7cecf1d25c056c6308abd39021467185c13ab))

## [4.87.0](https://github.com/kirinnee/ferretry/compare/v4.86.2...v4.87.0) (2026-10-26)

### Features

* **pwa:** make links in terminals clickable ([#793](https://github.com/kirinnee/ferretry/issues/793)) ([3520136](https://github.com/kirinnee/ferretry/commit/3520136132ec15cccc5e20ede0a61a0a72eebbe3))

## [4.86.2](https://github.com/kirinnee/ferretry/compare/v4.86.1...v4.86.2) (2026-10-26)

### Fixes

* **pwa:** say "needs an update" for old machines, name unreadable MCP files, hold a send whose file failed ([#792](https://github.com/kirinnee/ferretry/issues/792)) ([609c912](https://github.com/kirinnee/ferretry/commit/609c912542d2cc2199a987fc13e7d3fb5bb507f0))

## [4.86.1](https://github.com/kirinnee/ferretry/compare/v4.86.0...v4.86.1) (2026-10-26)

### Fixes

* **warden:** name logins by runtime name, not manifest id ([#791](https://github.com/kirinnee/ferretry/issues/791)) ([4febb68](https://github.com/kirinnee/ferretry/commit/4febb68b5877ef5dc4ee252d727db485b3fa6bd5))

## [4.86.0](https://github.com/kirinnee/ferretry/compare/v4.85.0...v4.86.0) (2026-10-25)

### Features

* **pwa:** gate raised limits on the daemon's reported features ([#790](https://github.com/kirinnee/ferretry/issues/790)) ([7e5568a](https://github.com/kirinnee/ferretry/commit/7e5568a2adf78d1a330c5995a842365216268d22)), closes [#789](https://github.com/kirinnee/ferretry/issues/789)

## [4.85.0](https://github.com/kirinnee/ferretry/compare/v4.84.0...v4.85.0) (2026-10-25)

### Features

* **pack:** make "Your idea" a growing text area that takes 4,000 characters ([#789](https://github.com/kirinnee/ferretry/issues/789)) ([d259e7e](https://github.com/kirinnee/ferretry/commit/d259e7ebde03903f01786bd8a9c0aab473556599))

## [4.84.0](https://github.com/kirinnee/ferretry/compare/v4.83.0...v4.84.0) (2026-10-25)

### Features

* **pwa:** Context › MCP and Skills show every scope, with Check and Sign in ([#788](https://github.com/kirinnee/ferretry/issues/788)) ([153eae9](https://github.com/kirinnee/ferretry/commit/153eae92f6edbafe6fa23391175d9dba6a686753)), closes [#786](https://github.com/kirinnee/ferretry/issues/786) [#785](https://github.com/kirinnee/ferretry/issues/785)

## [4.83.0](https://github.com/kirinnee/ferretry/compare/v4.82.0...v4.83.0) (2026-10-25)

### Features

* **pack:** write the routing prompt for the owner ([#787](https://github.com/kirinnee/ferretry/issues/787)) ([a82e55f](https://github.com/kirinnee/ferretry/commit/a82e55fd48f2625c076c6ce9b3442d96d9fe7796))

## [4.82.0](https://github.com/kirinnee/ferretry/compare/v4.81.7...v4.82.0) (2026-10-24)

### Features

* **daemon:** skills inventory by scope; read a ferret's own home ([#785](https://github.com/kirinnee/ferretry/issues/785)) ([769d2a3](https://github.com/kirinnee/ferretry/commit/769d2a3b87d90b3c58318b45655e52614007a500))

### Fixes

* **daemon:** list, check and sign in to MCP servers in every scope ([#786](https://github.com/kirinnee/ferretry/issues/786)) ([4c37e87](https://github.com/kirinnee/ferretry/commit/4c37e87497976b4195f5170adf0d2153550078c2))

## [4.81.7](https://github.com/kirinnee/ferretry/compare/v4.81.6...v4.81.7) (2026-10-24)

### Fixes

* **pwa:** a notification tap opens its conversation on the machine that sent it ([#784](https://github.com/kirinnee/ferretry/issues/784)) ([2b3d6be](https://github.com/kirinnee/ferretry/commit/2b3d6be8fe45d17308d5c1e402860c8e0526004a)), closes [#768](https://github.com/kirinnee/ferretry/issues/768) [#768](https://github.com/kirinnee/ferretry/issues/768)

## [4.81.6](https://github.com/kirinnee/ferretry/compare/v4.81.5...v4.81.6) (2026-10-24)

### Fixes

* **daemon:** send a worker nothing it was told before it was ended while loading ([#783](https://github.com/kirinnee/ferretry/issues/783)) ([a4c3bde](https://github.com/kirinnee/ferretry/commit/a4c3bdedc006754a4093fe8e450fc9c09b919c6a)), closes [#777](https://github.com/kirinnee/ferretry/issues/777)

## [4.81.5](https://github.com/kirinnee/ferretry/compare/v4.81.4...v4.81.5) (2026-10-24)

### Fixes

* **daemon:** a stopping daemon's session worker can no longer leave a tmux server behind ([#782](https://github.com/kirinnee/ferretry/issues/782)) ([7c42819](https://github.com/kirinnee/ferretry/commit/7c42819e768c4668e36eb4c1a0f19d4c33b8d2fa)), closes [#777](https://github.com/kirinnee/ferretry/issues/777)

## [4.81.4](https://github.com/kirinnee/ferretry/compare/v4.81.3...v4.81.4) (2026-10-24)

### Fixes

* **question:** bind the question forms Claude and Codex really draw ([#776](https://github.com/kirinnee/ferretry/issues/776)) ([59519af](https://github.com/kirinnee/ferretry/commit/59519af86c11c0b9434456e83b36738f61e9f5e5))

## [4.81.3](https://github.com/kirinnee/ferretry/compare/v4.81.2...v4.81.3) (2026-10-24)

### Fixes

* **daemon:** settle an answer receipt once when a worker's look is one append behind ([#779](https://github.com/kirinnee/ferretry/issues/779)) ([0133ee5](https://github.com/kirinnee/ferretry/commit/0133ee572dfe3be6ab9916dbccb2a903a9120969))

## [4.81.2](https://github.com/kirinnee/ferretry/compare/v4.81.1...v4.81.2) (2026-10-24)

### Fixes

* **daemon:** never end a worker thread while it is still loading ([#777](https://github.com/kirinnee/ferretry/issues/777)) ([6a3e0c4](https://github.com/kirinnee/ferretry/commit/6a3e0c4544d6ef780ea2e3aff3dd91d054e9fe40))
* **daemon:** say why Chrome did not start; retry the smoke browser open ([#778](https://github.com/kirinnee/ferretry/issues/778)) ([4789c75](https://github.com/kirinnee/ferretry/commit/4789c75919120aafa64189ba2aae56e10493a414))

## [4.81.1](https://github.com/kirinnee/ferretry/compare/v4.81.0...v4.81.1) (2026-10-24)

### Fixes

* **pwa:** stop shipping a file over Cloudflare Pages' 25 MiB limit ([#772](https://github.com/kirinnee/ferretry/issues/772)) ([4e1e1c3](https://github.com/kirinnee/ferretry/commit/4e1e1c35f54a440a4db7095ae2d7cf968b57ef5d))

## [4.81.0](https://github.com/kirinnee/ferretry/compare/v4.80.1...v4.81.0) (2026-10-23)

### Features

* **pwa:** Attention — unread feel, in-ferret panel, swipe inbox, !A3 references ([#770](https://github.com/kirinnee/ferretry/issues/770)) ([23466b9](https://github.com/kirinnee/ferretry/commit/23466b99935b116a461fa6f64d2926d69229a1c2))

## [4.80.1](https://github.com/kirinnee/ferretry/compare/v4.80.0...v4.80.1) (2026-10-23)

### Fixes

* **question:** one request id per answer, friendly already-answered state ([#771](https://github.com/kirinnee/ferretry/issues/771)) ([a687109](https://github.com/kirinnee/ferretry/commit/a6871094cef80404bf29777cadfe010e6671feba))

## [4.80.0](https://github.com/kirinnee/ferretry/compare/v4.79.0...v4.80.0) (2026-10-23)

### Features

* **pack:** one routing prompt replaces the use-case guide, migrated once with a backup ([#769](https://github.com/kirinnee/ferretry/issues/769)) ([aa00456](https://github.com/kirinnee/ferretry/commit/aa004569c59ba4e141a72c92a8598256fd749f21))

## [4.79.0](https://github.com/kirinnee/ferretry/compare/v4.78.0...v4.79.0) (2026-10-23)

### Features

* **attention:** notifications are Attention — one push per ask, answers reach the ferret ([#768](https://github.com/kirinnee/ferretry/issues/768)) ([9759287](https://github.com/kirinnee/ferretry/commit/9759287d61098151eda0a1e385479281613b3eb9))
* open links in this computer's default browser ([#767](https://github.com/kirinnee/ferretry/issues/767)) ([7991411](https://github.com/kirinnee/ferretry/commit/7991411ace0d6f61a7fac77d34daa9b8e4ac1b2e))

## [4.78.0](https://github.com/kirinnee/ferretry/compare/v4.77.0...v4.78.0) (2026-10-23)

### Features

* **fleet:** teach every ferret to raise Attention for asks ([#766](https://github.com/kirinnee/ferretry/issues/766)) ([01a5be0](https://github.com/kirinnee/ferretry/commit/01a5be0e259e5df607fbb8c9384ac50f295c35ab))

## [4.77.0](https://github.com/kirinnee/ferretry/compare/v4.76.0...v4.77.0) (2026-10-23)

### Features

* **fleet:** remove a login from the app, with an impact preview ([#765](https://github.com/kirinnee/ferretry/issues/765)) ([67ce862](https://github.com/kirinnee/ferretry/commit/67ce862f00b144b119972e81c2341e232b627201)), closes [#752](https://github.com/kirinnee/ferretry/issues/752)

## [4.76.0](https://github.com/kirinnee/ferretry/compare/v4.75.4...v4.76.0) (2026-10-22)

### Features

* **pwa:** measured engine numbers, Parakeet 110M phone default, drop Zipformer 20M ([#750](https://github.com/kirinnee/ferretry/issues/750)) ([60b73df](https://github.com/kirinnee/ferretry/commit/60b73dfa0b30211a943f04cc6f4611282c0bf842))
* **pwa:** Vosk small English on-device dictation with live words ([#743](https://github.com/kirinnee/ferretry/issues/743)) ([ea40b26](https://github.com/kirinnee/ferretry/commit/ea40b260b584464c6136b3d773f74767837f42d0))
* **pwa:** Whisper tiny.en and base.en on-device dictation via transformers.js ([#745](https://github.com/kirinnee/ferretry/issues/745)) ([5e5bf42](https://github.com/kirinnee/ferretry/commit/5e5bf42beb14429f115ba4e32305568c6bf2f95d))

### Fixes

* **pwa:** keep one offline machine from blocking the rest of the app ([#764](https://github.com/kirinnee/ferretry/issues/764)) ([1ad52de](https://github.com/kirinnee/ferretry/commit/1ad52ded3c9b9e72ba1c81e91b504a81ca703bc2))

## [4.75.4](https://github.com/kirinnee/ferretry/compare/v4.75.3...v4.75.4) (2026-10-22)

### Performance

* **daemon:** walk Codex homes on the housekeeping worker, and only when they move ([#762](https://github.com/kirinnee/ferretry/issues/762)) ([8d85d61](https://github.com/kirinnee/ferretry/commit/8d85d616ccdf1a33eade6b77c6cd41a810f28861)), closes [#697](https://github.com/kirinnee/ferretry/issues/697)

## [4.75.3](https://github.com/kirinnee/ferretry/compare/v4.75.2...v4.75.3) (2026-10-22)

### Performance

* **daemon:** answer a watched, unchanged session document with no stat ([#763](https://github.com/kirinnee/ferretry/issues/763)) ([077dcdd](https://github.com/kirinnee/ferretry/commit/077dcdd19482e149affd8841d94c191941c0afab)), closes [#693](https://github.com/kirinnee/ferretry/issues/693)

## [4.75.2](https://github.com/kirinnee/ferretry/compare/v4.75.1...v4.75.2) (2026-10-22)

### Fixes

* **daemon:** tell a composer placeholder from typed text by its dim ink, and answer Claude's folder-trust screen ([#761](https://github.com/kirinnee/ferretry/issues/761)) ([9e456c0](https://github.com/kirinnee/ferretry/commit/9e456c0f03866931391ee0f850fdad8c6fc5c3fa)), closes [#756](https://github.com/kirinnee/ferretry/issues/756)

## [4.75.1](https://github.com/kirinnee/ferretry/compare/v4.75.0...v4.75.1) (2026-10-22)

### Performance

* **daemon:** run the remaining housekeeping timers on events, each with a slow backstop ([#759](https://github.com/kirinnee/ferretry/issues/759)) ([b7ee7de](https://github.com/kirinnee/ferretry/commit/b7ee7de865ff923666c7f4aed71e950b3e56fb5f)), closes [#740](https://github.com/kirinnee/ferretry/issues/740)

## [4.75.0](https://github.com/kirinnee/ferretry/compare/v4.74.0...v4.75.0) (2026-10-22)

### Features

* **pack:** draft a models guide with a short-lived builder ferret, reviewed as a diff ([#757](https://github.com/kirinnee/ferretry/issues/757)) ([bd3fb72](https://github.com/kirinnee/ferretry/commit/bd3fb72f9b08083d2fd798bf6cea0d209dd94ade))
* **pwa:** Moonshine Tiny/Base and Parakeet 110M on the sherpa runtime ([#744](https://github.com/kirinnee/ferretry/issues/744)) ([f55aea1](https://github.com/kirinnee/ferretry/commit/f55aea108dcd2aa36d7b3305a565b002129715d7))
* **pwa:** sherpa-onnx streaming Zipformer dictation with live words ([#741](https://github.com/kirinnee/ferretry/issues/741)) ([a8e23c7](https://github.com/kirinnee/ferretry/commit/a8e23c7bb99f2b23afc46b94e302fbed7176a036))

### Fixes

* **daemon:** a stop signalled during boot releases what the boot acquired ([#760](https://github.com/kirinnee/ferretry/issues/760)) ([11378ad](https://github.com/kirinnee/ferretry/commit/11378ad04f86acb237774d9898ce57fb75913664))
* **daemon:** wait out a stalled pane, type a send once, and offer Send it / Clear it / Retry ([#756](https://github.com/kirinnee/ferretry/issues/756)) ([81ecfb4](https://github.com/kirinnee/ferretry/commit/81ecfb4352cd97a5a83073615d6024128a656bb7))

### Performance

* **daemon:** a session worker reads only what its agent appended to the transcript ([#758](https://github.com/kirinnee/ferretry/issues/758)) ([ebf6a18](https://github.com/kirinnee/ferretry/commit/ebf6a183b250c356294633e98099d34d93c55fcd))

## [4.74.0](https://github.com/kirinnee/ferretry/compare/v4.73.1...v4.74.0) (2026-10-22)

### Features

* rename and remove runtimes (CLI + app) ([#752](https://github.com/kirinnee/ferretry/issues/752)) ([5576211](https://github.com/kirinnee/ferretry/commit/5576211f82e2e5bd5b010e10ece96a5a1608b07f))

## [4.73.1](https://github.com/kirinnee/ferretry/compare/v4.73.0...v4.73.1) (2026-10-22)

### Fixes

* **daemon:** hear dot-files through FSEvents on macOS instead of polling their directory ([#755](https://github.com/kirinnee/ferretry/issues/755)) ([742dad4](https://github.com/kirinnee/ferretry/commit/742dad467eb0fba2e3746426ac3fe50d03dd7827))

### Performance

* **cli:** say in every profile how the daemon is run, launchd's ProcessType included ([#754](https://github.com/kirinnee/ferretry/issues/754)) ([1dd45b9](https://github.com/kirinnee/ferretry/commit/1dd45b98008e67ae1e90b4cbd0e751e1ddf4af2c)), closes [#713](https://github.com/kirinnee/ferretry/issues/713)

## [4.73.0](https://github.com/kirinnee/ferretry/compare/v4.72.1...v4.73.0) (2026-10-22)

### Features

* **pack:** route sub-ferrets with the guide's routing prompt and live quota ([#753](https://github.com/kirinnee/ferretry/issues/753)) ([6464a0e](https://github.com/kirinnee/ferretry/commit/6464a0e1ba37dd1504bb941658e40a78995a0554))

## [4.72.1](https://github.com/kirinnee/ferretry/compare/v4.72.0...v4.72.1) (2026-10-22)

### Fixes

* **daemon:** let the lifecycle read and stop a session in any protocol status ([#749](https://github.com/kirinnee/ferretry/issues/749)) ([6898087](https://github.com/kirinnee/ferretry/commit/6898087215e803578907bff5462fd0515a83721b))
* **pwa:** keep Android Chrome in-browser dictation words ([#734](https://github.com/kirinnee/ferretry/issues/734)) ([e13dbcf](https://github.com/kirinnee/ferretry/commit/e13dbcfcf48062fda320b4618d0f4e382bc05b0a))

## [4.72.0](https://github.com/kirinnee/ferretry/compare/v4.71.1...v4.72.0) (2026-10-22)

### Features

* **pwa:** offer to turn on a machine's tunnel, and keep the device's tunnel in step with its switch ([#732](https://github.com/kirinnee/ferretry/issues/732)) ([fb0cf44](https://github.com/kirinnee/ferretry/commit/fb0cf44f22f4584c363a9ee593c16d7fac9198f6))
* **pwa:** on-device speech model catalog with install, use and try per engine ([#738](https://github.com/kirinnee/ferretry/issues/738)) ([8e480c8](https://github.com/kirinnee/ferretry/commit/8e480c853ae99f261c6872632fad8b957a381075))

### Fixes

* **daemon:** prove a revive-carried send by the pointer the relaunch typed ([#747](https://github.com/kirinnee/ferretry/issues/747)) ([ccc67df](https://github.com/kirinnee/ferretry/commit/ccc67df6d20a7de1307c4f04e337742885ac8b93))
* **relay:** measure tunnel session drops and recover them before they show ([#746](https://github.com/kirinnee/ferretry/issues/746)) ([f97aaf6](https://github.com/kirinnee/ferretry/commit/f97aaf61e50b42c02c55b5457e7f578cbd1b29ad))

### Performance

* **daemon:** start the WebRTC engine on the first offer and stop it when no peer needs it ([#748](https://github.com/kirinnee/ferretry/issues/748)) ([b5d8f64](https://github.com/kirinnee/ferretry/commit/b5d8f640bc364343c92cc8430d2fa97247ffd40d))

## [4.71.1](https://github.com/kirinnee/ferretry/compare/v4.71.0...v4.71.1) (2026-10-22)

### Fixes

* **cli:** read launchd plists that plutil or Xcode reformatted ([#739](https://github.com/kirinnee/ferretry/issues/739)) ([0579497](https://github.com/kirinnee/ferretry/commit/05794974100ee62d59695f46b0fc3f20c2ff1d1f))

## [4.71.0](https://github.com/kirinnee/ferretry/compare/v4.70.0...v4.71.0) (2026-10-22)

### Features

* **cli:** show progress for slow commands ([#736](https://github.com/kirinnee/ferretry/issues/736)) ([6d5aa7f](https://github.com/kirinnee/ferretry/commit/6d5aa7f21de9d4e45050603ad89c73ce334950c2))
* **pwa:** redesign the composer "+" menu and add a full-screen image viewer ([#730](https://github.com/kirinnee/ferretry/issues/730)) ([c865eed](https://github.com/kirinnee/ferretry/commit/c865eedde1cbc9068333fde2ba7e25dd672f35b8))
* **pwa:** time each dictation stage so a slow one is visible ([#735](https://github.com/kirinnee/ferretry/issues/735)) ([a2aafeb](https://github.com/kirinnee/ferretry/commit/a2aafeb83eb38a062efbdc2eb5b7541f860813ca))

### Performance

* **daemon:** a session-worker pool of two by default, shown in status and every profile ([#737](https://github.com/kirinnee/ferretry/issues/737)) ([6da239e](https://github.com/kirinnee/ferretry/commit/6da239eac3c9e4e41e9c43b47cce415ad3c7d3e5))
* **daemon:** session workers own every running session; main thread keeps no observation loop ([#740](https://github.com/kirinnee/ferretry/issues/740)) ([fec9407](https://github.com/kirinnee/ferretry/commit/fec9407079e3832a09396712e5c0925c5d7e7541))

## [4.70.0](https://github.com/kirinnee/ferretry/compare/v4.69.4...v4.70.0) (2026-10-22)

### Features

* **daemon:** make the Cloudflare tunnel carrier opt-in ([#731](https://github.com/kirinnee/ferretry/issues/731)) ([56dc952](https://github.com/kirinnee/ferretry/commit/56dc9521950244aed279312a85b6c33932798fe1))
* **pwa:** one small ⋯ menu for a message's actions ([#728](https://github.com/kirinnee/ferretry/issues/728)) ([0615295](https://github.com/kirinnee/ferretry/commit/061529540e7a2fc077d65f09e3ece6a37883e457))

### Fixes

* **pwa:** keep a machine's tunnel across reloads, and ask the daemon when it is gone ([#726](https://github.com/kirinnee/ferretry/issues/726)) ([1c7e2e9](https://github.com/kirinnee/ferretry/commit/1c7e2e98becc94c07b1c5b1e4efc44020ea486c6))

### Performance

* **daemon:** count a worker's looks and its answers apart in the profile ([#733](https://github.com/kirinnee/ferretry/issues/733)) ([d8f01ac](https://github.com/kirinnee/ferretry/commit/d8f01ac7e021c93c38f895e6cbd57b3adcb6d1ae))
* **daemon:** keep the fleet reading current by events, not a timer ([#724](https://github.com/kirinnee/ferretry/issues/724)) ([c4b0372](https://github.com/kirinnee/ferretry/commit/c4b0372f945cbeb9912dcd78920e9edd0d17c676))

## [4.69.4](https://github.com/kirinnee/ferretry/compare/v4.69.3...v4.69.4) (2026-10-22)

### Fixes

* **pwa:** keep the reconnect notice off the layout and stop Sessions cards overflowing ([#725](https://github.com/kirinnee/ferretry/issues/725)) ([d71b2f8](https://github.com/kirinnee/ferretry/commit/d71b2f84cd8061ba6c176a64009dd32b2030a100))

### Performance

* **daemon:** event-driven session workers own each running session's observation (stage 3c) ([#727](https://github.com/kirinnee/ferretry/issues/727)) ([aa02508](https://github.com/kirinnee/ferretry/commit/aa025084f83c989ff4e4aba0b3fa1d7088659e18))
* **daemon:** read the fleet's credentials and usage on a housekeeping worker ([#720](https://github.com/kirinnee/ferretry/issues/720)) ([445fae1](https://github.com/kirinnee/ferretry/commit/445fae19b7e3f21985f730dee5f97b17a88f33d2))

## [4.69.3](https://github.com/kirinnee/ferretry/compare/v4.69.2...v4.69.3) (2026-10-22)

### Fixes

* **daemon:** never type into a composer not proven empty, and never retype ([#721](https://github.com/kirinnee/ferretry/issues/721)) ([2e1d241](https://github.com/kirinnee/ferretry/commit/2e1d241125208de6d57c95e392a67d42e30768bc))

## [4.69.2](https://github.com/kirinnee/ferretry/compare/v4.69.1...v4.69.2) (2026-10-22)

### Performance

* **daemon:** observe each running session's turn on its own worker thread (stage 3b) ([#723](https://github.com/kirinnee/ferretry/issues/723)) ([4c59897](https://github.com/kirinnee/ferretry/commit/4c5989707ba5d4b5f52422329e11b28d1fb914cc))
* **daemon:** stop the self-check's late-tick feedback loop ([#722](https://github.com/kirinnee/ferretry/issues/722)) ([db8bf55](https://github.com/kirinnee/ferretry/commit/db8bf550fca8ec0742d9b191fc1b46e352d4f375))

## [4.69.1](https://github.com/kirinnee/ferretry/compare/v4.69.0...v4.69.1) (2026-10-22)

### Performance

* **daemon:** hand out one frozen instance per cached session document ([#718](https://github.com/kirinnee/ferretry/issues/718)) ([3105261](https://github.com/kirinnee/ferretry/commit/31052618d78f3835a58b720189577ed7a2a5f3ab)), closes [#693](https://github.com/kirinnee/ferretry/issues/693)
* **daemon:** two garbage-collector markers for the daemon, and none of its engine options for its agents ([#719](https://github.com/kirinnee/ferretry/issues/719)) ([0ce99d4](https://github.com/kirinnee/ferretry/commit/0ce99d4c93cdce59629f3873e840d61f69be6dcb))

## [4.69.0](https://github.com/kirinnee/ferretry/compare/v4.68.1...v4.69.0) (2026-10-22)

### Features

* **pwa:** choose where links open — your browser or Ferretry's side panel ([#717](https://github.com/kirinnee/ferretry/issues/717)) ([480a2b8](https://github.com/kirinnee/ferretry/commit/480a2b872581113325b1a4c77b21dab1f4b890f7))

### Performance

* **daemon:** redact a whole read with one vault open ([#715](https://github.com/kirinnee/ferretry/issues/715)) ([29daf07](https://github.com/kirinnee/ferretry/commit/29daf07125f524177ca34bd1d1f54c9442d2eec3))
* **pwa:** read the session lists when the fleet feed says something moved ([#716](https://github.com/kirinnee/ferretry/issues/716)) ([28f26bd](https://github.com/kirinnee/ferretry/commit/28f26bdce04271628ec40d65ca21a2160a2b10cd)), closes [#707](https://github.com/kirinnee/ferretry/issues/707) [#707](https://github.com/kirinnee/ferretry/issues/707) [#707](https://github.com/kirinnee/ferretry/issues/707)

## [4.68.1](https://github.com/kirinnee/ferretry/compare/v4.68.0...v4.68.1) (2026-10-22)

### Fixes

* **cli:** run the launchd daemon as an Interactive process ([#713](https://github.com/kirinnee/ferretry/issues/713)) ([d32f2fa](https://github.com/kirinnee/ferretry/commit/d32f2fa7c8c316f543231fff9d1acad4e70390e5))
* **daemon:** never retype a message Claude Code is holding in its queue ([#714](https://github.com/kirinnee/ferretry/issues/714)) ([7ebd08a](https://github.com/kirinnee/ferretry/commit/7ebd08a5e7ede6582e14012f164bac702377a221))
* **daemon:** stop macOS throttling the daemon, and cut its idle overhead ([#706](https://github.com/kirinnee/ferretry/issues/706)) ([39d1521](https://github.com/kirinnee/ferretry/commit/39d1521199d341588a93d2eb465fe812b2e03534))

### Performance

* **daemon:** anchor codex discovery's eager window to the session start ([#703](https://github.com/kirinnee/ferretry/issues/703)) ([a70d6d0](https://github.com/kirinnee/ferretry/commit/a70d6d02815a6cf71f1335c1353d9bf551384e6e)), closes [#697](https://github.com/kirinnee/ferretry/issues/697) [#702](https://github.com/kirinnee/ferretry/issues/702)

## [4.68.0](https://github.com/kirinnee/ferretry/compare/v4.67.1...v4.68.0) (2026-10-22)

### Features

* **pwa:** record a performance report from Settings › Machine › Performance ([#708](https://github.com/kirinnee/ferretry/issues/708)) ([955df6a](https://github.com/kirinnee/ferretry/commit/955df6ad5726aafd10666fee5e0a6de02e4116b1))

### Fixes

* **daemon:** stop the usage pass caching its own credential reads as unknown ([#710](https://github.com/kirinnee/ferretry/issues/710)) ([a346045](https://github.com/kirinnee/ferretry/commit/a346045fd534460609428723b3d3f96c00e2f4cb))
* **send:** finish a stranded turn pointer instead of refusing every later send ([#705](https://github.com/kirinnee/ferretry/issues/705)) ([b77da74](https://github.com/kirinnee/ferretry/commit/b77da74f25ca3f1bdf6ee390413a20ad01388d02))

### Performance

* **daemon:** extract the session observer as a pure fold behind an inline host (stage 3a) ([#712](https://github.com/kirinnee/ferretry/issues/712)) ([1874b94](https://github.com/kirinnee/ferretry/commit/1874b943649bfe7c1f006beb4a35569e678c7fbe)), closes [#689](https://github.com/kirinnee/ferretry/issues/689) [#701](https://github.com/kirinnee/ferretry/issues/701)
* **daemon:** let the app ask cheaply — a 304 fleet list, a fleet feed with no replay, a feed live at once ([#707](https://github.com/kirinnee/ferretry/issues/707)) ([5cfa0e3](https://github.com/kirinnee/ferretry/commit/5cfa0e3a180fbcedf9a295cc2c9f501e684683c2)), closes [#695](https://github.com/kirinnee/ferretry/issues/695)
* **daemon:** name every background timer in a profile, and plan stage 4 ([#709](https://github.com/kirinnee/ferretry/issues/709)) ([e271906](https://github.com/kirinnee/ferretry/commit/e271906f18c9ea2fc379b892e921823d333ac3cc))
* **daemon:** read each fleet credential once a pass and keep only its facts ([#711](https://github.com/kirinnee/ferretry/issues/711)) ([e36e32f](https://github.com/kirinnee/ferretry/commit/e36e32f394a542ec39bdc3e04197005912013ef1))

## [4.67.1](https://github.com/kirinnee/ferretry/compare/v4.67.0...v4.67.1) (2026-10-22)

### Performance

* **daemon:** profiles name polled directories and use the real sample interval ([#704](https://github.com/kirinnee/ferretry/issues/704)) ([fb21e3a](https://github.com/kirinnee/ferretry/commit/fb21e3a87b74d660508b38be5eaaf6df32fc64ab))
* **daemon:** say which timer started each child process, and lower the idle ceilings ([#702](https://github.com/kirinnee/ferretry/issues/702)) ([7525cdb](https://github.com/kirinnee/ferretry/commit/7525cdb2610bcd752917f65570d22d447ce2ef31)), closes [#693](https://github.com/kirinnee/ferretry/issues/693) [#696](https://github.com/kirinnee/ferretry/issues/696) [#697](https://github.com/kirinnee/ferretry/issues/697) [#698](https://github.com/kirinnee/ferretry/issues/698)
* **pwa:** stop the idle app re-asking, and record what each request costs ([#695](https://github.com/kirinnee/ferretry/issues/695)) ([159130f](https://github.com/kirinnee/ferretry/commit/159130fa09579b9ae4e81ddf512379b5fe1f3f07))

## [4.67.0](https://github.com/kirinnee/ferretry/compare/v4.66.7...v4.67.0) (2026-10-22)

### Features

* **daemon:** type tmux %extended-output as pane output ([#699](https://github.com/kirinnee/ferretry/issues/699)) ([b91dfdd](https://github.com/kirinnee/ferretry/commit/b91dfdd6bac4c03bb035c50197741a60f55d33dd))

## [4.66.7](https://github.com/kirinnee/ferretry/compare/v4.66.6...v4.66.7) (2026-10-22)

### Fixes

* **daemon:** write lifecycle transitions as locked read-modify-writes ([#700](https://github.com/kirinnee/ferretry/issues/700)) ([7199d03](https://github.com/kirinnee/ferretry/commit/7199d035c867784f7aee645406f1e4330571d02c))

### Performance

* **daemon:** pace codex rollout discovery and harden the walk cache ([#697](https://github.com/kirinnee/ferretry/issues/697)) ([9b52e7d](https://github.com/kirinnee/ferretry/commit/9b52e7d88bcd2c451efc1aef11046f3134feedf5)), closes [#693](https://github.com/kirinnee/ferretry/issues/693)

## [4.66.6](https://github.com/kirinnee/ferretry/compare/v4.66.5...v4.66.6) (2026-10-22)

### Performance

* **daemon:** answer tmux reads over one control-mode client ([#696](https://github.com/kirinnee/ferretry/issues/696)) ([12190fb](https://github.com/kirinnee/ferretry/commit/12190fbeb7c88d35e9e5137fed605f14dc3d1961))
* **daemon:** one file-event hub; transcript tails and config re-validated on events ([#698](https://github.com/kirinnee/ferretry/issues/698)) ([59956e0](https://github.com/kirinnee/ferretry/commit/59956e07d159f1832d3ae51e4010776e0f3b5166))
* **daemon:** profile the daemon from inside, and hold an idle fleet to CI ceilings ([#694](https://github.com/kirinnee/ferretry/issues/694)) ([2de8cb2](https://github.com/kirinnee/ferretry/commit/2de8cb29e473f67864e0ec186415229b71e29311))

## [4.66.5](https://github.com/kirinnee/ferretry/compare/v4.66.4...v4.66.5) (2026-10-22)

### Fixes

* **cli:** read the attach proof's start identity from the daemon's own module ([#692](https://github.com/kirinnee/ferretry/issues/692)) ([6a33233](https://github.com/kirinnee/ferretry/commit/6a332332c8e040fab8a8fb6e8c46dd5aa06f1acd))

### Performance

* **daemon:** read unchanged session documents from their identity, not the disk ([#693](https://github.com/kirinnee/ferretry/issues/693)) ([8780493](https://github.com/kirinnee/ferretry/commit/87804934cb5ae85083174d684b85b7023049df96))

## [4.66.4](https://github.com/kirinnee/ferretry/compare/v4.66.3...v4.66.4) (2026-10-21)

### Performance

* **daemon:** prove a file index through one shared walk instead of per-file opens ([#691](https://github.com/kirinnee/ferretry/issues/691)) ([92d3b93](https://github.com/kirinnee/ferretry/commit/92d3b939978488b7c3f2b67feebf072a66b9f356))

## [4.66.3](https://github.com/kirinnee/ferretry/compare/v4.66.2...v4.66.3) (2026-10-21)

### Performance

* **daemon:** fold analytics on a worker and hold boot to a 200 ms loop budget ([#690](https://github.com/kirinnee/ferretry/issues/690)) ([42ef847](https://github.com/kirinnee/ferretry/commit/42ef847a5a5d4fc02a5f1ef2eb847f4832de403a))

## [4.66.2](https://github.com/kirinnee/ferretry/compare/v4.66.1...v4.66.2) (2026-10-21)

### Fixes

* **daemon:** start worker threads inside the compiled binary ([#688](https://github.com/kirinnee/ferretry/issues/688)) ([a77b7f7](https://github.com/kirinnee/ferretry/commit/a77b7f77aeaf35cd0a51ba44309629856a15efc6))

## [4.66.1](https://github.com/kirinnee/ferretry/compare/v4.66.0...v4.66.1) (2026-10-21)

### Fixes

* **daemon:** finish the first declared-wait tick before the turn watcher starts ([#689](https://github.com/kirinnee/ferretry/issues/689)) ([0f0042c](https://github.com/kirinnee/ferretry/commit/0f0042c5339f35e2bbbf72b9d344cf47bb09eada)), closes [#687](https://github.com/kirinnee/ferretry/issues/687)

## [4.66.0](https://github.com/kirinnee/ferretry/compare/v4.65.0...v4.66.0) (2026-10-21)

### Features

* **daemon:** auto-resume ferrets after a host restart; relay is the default carrier ([#686](https://github.com/kirinnee/ferretry/issues/686)) ([6e1d5ed](https://github.com/kirinnee/ferretry/commit/6e1d5ed18bf92f33c75d581f0e48376c1d89c162))

### Fixes

* **daemon:** stop large fleets from stalling the event loop at boot ([#687](https://github.com/kirinnee/ferretry/issues/687)) ([02ed502](https://github.com/kirinnee/ferretry/commit/02ed50262e902937980e0ca035dbfa94579b3233))

## [4.65.0](https://github.com/kirinnee/ferretry/compare/v4.64.0...v4.65.0) (2026-10-21)

### Features

* **pwa:** dial the daemon peer-to-peer over WebRTC, and fall back saying why ([#684](https://github.com/kirinnee/ferretry/issues/684)) ([08c37cf](https://github.com/kirinnee/ferretry/commit/08c37cf0c4805e41fc92470f30d9191d1f2eacc6)), closes [#680](https://github.com/kirinnee/ferretry/issues/680)

### Performance

* open long sessions without a replay storm, and stop flashing Reconnecting ([#683](https://github.com/kirinnee/ferretry/issues/683)) ([44bbe5c](https://github.com/kirinnee/ferretry/commit/44bbe5c68c4cefa7803f50ebc3b5b850c5890906))

## [4.64.0](https://github.com/kirinnee/ferretry/compare/v4.63.0...v4.64.0) (2026-10-21)

### Features

* **daemon:** answer WebRTC offers and carry sessions over data channels ([#682](https://github.com/kirinnee/ferretry/issues/682)) ([f61fde6](https://github.com/kirinnee/ferretry/commit/f61fde68abbcb9b20ce81495d2dfc5e6bafe076f))
* **daemon:** run the hosted tunnel carrier ([#681](https://github.com/kirinnee/ferretry/issues/681)) ([82b6f2a](https://github.com/kirinnee/ferretry/commit/82b6f2aa133116e86806327e8cd7d2b9da7e5c7b))

## [4.63.0](https://github.com/kirinnee/ferretry/compare/v4.62.0...v4.63.0) (2026-10-21)

### Features

* **relay:** provision hosted Cloudflare tunnels from an account pool ([#679](https://github.com/kirinnee/ferretry/issues/679)) ([2a7c62a](https://github.com/kirinnee/ferretry/commit/2a7c62abd04f489f2d2736a347a266e33c835d2e))

## [4.62.0](https://github.com/kirinnee/ferretry/compare/v4.61.0...v4.62.0) (2026-10-21)

### Features

* **daemon:** embed a WebRTC engine and prove it on every target ([#678](https://github.com/kirinnee/ferretry/issues/678)) ([efc1097](https://github.com/kirinnee/ferretry/commit/efc1097731d6e26253062dc078893e0d47b7ed01))
* **pwa:** choose a connection per machine and dial the Cloudflare tunnel ([#680](https://github.com/kirinnee/ferretry/issues/680)) ([3eb4c8d](https://github.com/kirinnee/ferretry/commit/3eb4c8dae81d6278d49f458de0ad97b69b368d49))

## [4.61.0](https://github.com/kirinnee/ferretry/compare/v4.60.2...v4.61.0) (2026-10-21)

### Features

* **relay:** define the hosted tunnel carrier and the carrier choice ([#676](https://github.com/kirinnee/ferretry/issues/676)) ([7a7c887](https://github.com/kirinnee/ferretry/commit/7a7c88738711f6914f9e4675c8a27a738e586b5b))

### Fixes

* **daemon:** answer liveness from the first second and end a wedged loop ([#671](https://github.com/kirinnee/ferretry/issues/671)) ([e21da93](https://github.com/kirinnee/ferretry/commit/e21da93b5233a21e766bbe41142bbd9a571f43e5))
* **pwa:** fold cancelled sends into the timeline and let the reader dismiss them ([#677](https://github.com/kirinnee/ferretry/issues/677)) ([f4dd721](https://github.com/kirinnee/ferretry/commit/f4dd72142189a01523b9ad32e63f2805b8f4012e))

## [4.60.2](https://github.com/kirinnee/ferretry/compare/v4.60.1...v4.60.2) (2026-10-21)

### Fixes

* **relay:** read only the visible screen for the live activity line ([#673](https://github.com/kirinnee/ferretry/issues/673)) ([07227bd](https://github.com/kirinnee/ferretry/commit/07227bdade456eefc5ef556856db0e7785b84b6f))

## [4.60.1](https://github.com/kirinnee/ferretry/compare/v4.60.0...v4.60.1) (2026-10-21)

### Fixes

* **daemon:** answer unchanged transcript reads with 304 ([#675](https://github.com/kirinnee/ferretry/issues/675)) ([d81bb8c](https://github.com/kirinnee/ferretry/commit/d81bb8c6e7878492b94a21775517880b69e35373))
* **relay:** raise hosted byte ceilings to 20 GiB a day per daemon ([#670](https://github.com/kirinnee/ferretry/issues/670)) ([b0b81dc](https://github.com/kirinnee/ferretry/commit/b0b81dc8c8cba2be34a1eb62796ed8e9211981bc))
* **relay:** say when a spent relay allowance resets, and wait for it ([#672](https://github.com/kirinnee/ferretry/issues/672)) ([220a499](https://github.com/kirinnee/ferretry/commit/220a499a9c114dc8a977687934bafa2c0f2858b7))
* **relay:** stop streaming unseen terminals and pages, and repeated resizes ([#674](https://github.com/kirinnee/ferretry/issues/674)) ([9da2737](https://github.com/kirinnee/ferretry/commit/9da2737ff09d154bd71e0bc765f5f2f0acf451bb)), closes [#4](https://github.com/kirinnee/ferretry/issues/4) [#4b](https://github.com/kirinnee/ferretry/issues/4b) [#3](https://github.com/kirinnee/ferretry/issues/3)

## [4.60.0](https://github.com/kirinnee/ferretry/compare/v4.59.0...v4.60.0) (2026-10-21)

### Features

* **agent-tools:** open agent terminals and pages as workspace tabs ([#669](https://github.com/kirinnee/ferretry/issues/669)) ([465426e](https://github.com/kirinnee/ferretry/commit/465426e4f4dccf1586b00f981a2ad0103373752b))
* **pwa:** device permissions page, iPhone camera prompt and share my location ([#664](https://github.com/kirinnee/ferretry/issues/664)) ([8a33865](https://github.com/kirinnee/ferretry/commit/8a338656809b141da77f9297bad90cf2c483de89))

### Fixes

* **pwa:** reach the iPhone's bottom edge and pin Jump to latest to the composer ([#668](https://github.com/kirinnee/ferretry/issues/668)) ([2020b0e](https://github.com/kirinnee/ferretry/commit/2020b0e6c930eff2c7738b9456762255f363370f)), closes [#651](https://github.com/kirinnee/ferretry/issues/651)

## [4.59.0](https://github.com/kirinnee/ferretry/compare/v4.58.0...v4.59.0) (2026-10-21)

### Features

* **pwa:** dictation clean-up debug view and transcription log ([#667](https://github.com/kirinnee/ferretry/issues/667)) ([caf5f9c](https://github.com/kirinnee/ferretry/commit/caf5f9c8bea13904e9215bdb026ea8e74309fd5c))

## [4.58.0](https://github.com/kirinnee/ferretry/compare/v4.57.0...v4.58.0) (2026-10-21)

### Features

* **browser:** add a Real window browser mode for owners ([#662](https://github.com/kirinnee/ferretry/issues/662)) ([22207c3](https://github.com/kirinnee/ferretry/commit/22207c30d0afc5d9ccc0b2a3c683611ffa653264))
* **import:** list and continue the computer's default CLI conversations ([#666](https://github.com/kirinnee/ferretry/issues/666)) ([667d9be](https://github.com/kirinnee/ferretry/commit/667d9be9debf87f4363196e98120846e87c0f5c7))
* **pwa:** compact Sessions sidebar with a quick density toggle ([#660](https://github.com/kirinnee/ferretry/issues/660)) ([b246d9f](https://github.com/kirinnee/ferretry/commit/b246d9f020b8fe50979b783a5a8f614f98f3149f))
* **pwa:** render type: map fy-render blocks inline ([#663](https://github.com/kirinnee/ferretry/issues/663)) ([41b50d8](https://github.com/kirinnee/ferretry/commit/41b50d86ab3e86c5e17d2e959ec3d64ba166aaa4))

### Fixes

* **pwa:** draw each sent message once, handing its bubble over in place ([#665](https://github.com/kirinnee/ferretry/issues/665)) ([fc4c838](https://github.com/kirinnee/ferretry/commit/fc4c838c32261b7458b31dc35e5f5151c152a8c5))
* **pwa:** let every key reach the remote browser view ([#661](https://github.com/kirinnee/ferretry/issues/661)) ([ff8b1ba](https://github.com/kirinnee/ferretry/commit/ff8b1ba23501a7ed184148f46cea64ab77b86369))

## [4.57.0](https://github.com/kirinnee/ferretry/compare/v4.56.3...v4.57.0) (2026-10-21)

### Features

* **daemon:** let the daemon update and restart while ferrets are mid-turn ([#658](https://github.com/kirinnee/ferretry/issues/658)) ([4777895](https://github.com/kirinnee/ferretry/commit/4777895bf245bfcd2a29592bdebef4d7a3c17c64))
* default sessions filter to Interactive; readable titles for unnamed sub-ferrets ([#655](https://github.com/kirinnee/ferretry/issues/655)) ([7f44321](https://github.com/kirinnee/ferretry/commit/7f443213a4cbf6221d4a1a472c2eadc1d7b36b2a))

## [4.56.3](https://github.com/kirinnee/ferretry/compare/v4.56.2...v4.56.3) (2026-10-21)

### Fixes

* **fleet:** start Claude sessions with Remote Control off ([#656](https://github.com/kirinnee/ferretry/issues/656)) ([b69036f](https://github.com/kirinnee/ferretry/commit/b69036fdce15f97407ccdbcfc6c4884fb9fa6db3))
* **settings:** keep typing through re-renders; unlock up to a week, raised with a passkey, kept across restarts ([#657](https://github.com/kirinnee/ferretry/issues/657)) ([c57461b](https://github.com/kirinnee/ferretry/commit/c57461b4845221a91d96d15bd9debc06d96a8e44))

## [4.56.2](https://github.com/kirinnee/ferretry/compare/v4.56.1...v4.56.2) (2026-10-21)

### Fixes

* **daemon:** confirm sends to huge (adopted) transcripts and bound every transcript read ([#652](https://github.com/kirinnee/ferretry/issues/652)) ([f678abe](https://github.com/kirinnee/ferretry/commit/f678abe9c97ab27e4157f85c99b75c440a69dde8))
* **pwa:** calm phone session bar, task-titled sidebar rows, shorter bottom gap ([#651](https://github.com/kirinnee/ferretry/issues/651)) ([00afe95](https://github.com/kirinnee/ferretry/commit/00afe955d1b184f161b0bd00b4d5108d60fc7c94))
* **pwa:** roomier composer, sessions page that fits a phone, sub-ferret pill only for active children ([#654](https://github.com/kirinnee/ferretry/issues/654)) ([3cdb06c](https://github.com/kirinnee/ferretry/commit/3cdb06cb4dec17290a2437d37db06971a9ad6592))
* **relay:** never leave a phone's message on "Sending" forever ([#650](https://github.com/kirinnee/ferretry/issues/650)) ([191a563](https://github.com/kirinnee/ferretry/commit/191a5634ba57bbfb30c020c5d35afc43468f8680))

### Performance

* **terminal:** echo a relayed keystroke in one round trip, and paint used terminals at all ([#653](https://github.com/kirinnee/ferretry/issues/653)) ([d3fb1cb](https://github.com/kirinnee/ferretry/commit/d3fb1cbc24cd5dec235696774ba13156ac28dc9c))

## [4.56.1](https://github.com/kirinnee/ferretry/compare/v4.56.0...v4.56.1) (2026-10-20)

### Fixes

* **pwa:** pay the bottom safe-area inset once (iPhone dead band) ([#649](https://github.com/kirinnee/ferretry/issues/649)) ([b0879f0](https://github.com/kirinnee/ferretry/commit/b0879f097f732d4a94103f08fd642f39d6f77164))

## [4.56.0](https://github.com/kirinnee/ferretry/compare/v4.55.0...v4.56.0) (2026-10-20)

### Features

* **pwa:** keep the app alive on Back, cache sessions, restore scroll ([#648](https://github.com/kirinnee/ferretry/issues/648)) ([65c926c](https://github.com/kirinnee/ferretry/commit/65c926c740f2cc514caae8049b49f7a609d52d20))

## [4.55.0](https://github.com/kirinnee/ferretry/compare/v4.54.0...v4.55.0) (2026-10-20)

### Features

* **insights:** Overview + Query pages, catalog list prices, active time ([#646](https://github.com/kirinnee/ferretry/issues/646)) ([4477e76](https://github.com/kirinnee/ferretry/commit/4477e760aa64f4fbae615ae2e23064b025531bb8))

## [4.54.0](https://github.com/kirinnee/ferretry/compare/v4.53.2...v4.54.0) (2026-10-20)

### Features

* **migrate:** move a ferret to the other harness by converting its conversation ([#647](https://github.com/kirinnee/ferretry/issues/647)) ([60f8ff8](https://github.com/kirinnee/ferretry/commit/60f8ff8b323af817580cf287816862949a047e1d))

### Fixes

* **daemon:** say why a sub-ferret's harness exited at start ([#642](https://github.com/kirinnee/ferretry/issues/642)) ([443e057](https://github.com/kirinnee/ferretry/commit/443e057cd31afecf62d392d48945fc4c161d28d8))

## [4.53.2](https://github.com/kirinnee/ferretry/compare/v4.53.1...v4.53.2) (2026-10-20)

### Fixes

* **hypermedia:** resumed ferrets hear their sections; Pack and Hypermedia marks ([#645](https://github.com/kirinnee/ferretry/issues/645)) ([2a65fb5](https://github.com/kirinnee/ferretry/commit/2a65fb5e5742d8b07ce6eb9540437897e219aa70))

## [4.53.1](https://github.com/kirinnee/ferretry/compare/v4.53.0...v4.53.1) (2026-10-20)

### Fixes

* **chat:** send restart notice only when it matters; one meta row on bubbles ([#643](https://github.com/kirinnee/ferretry/issues/643)) ([0861f97](https://github.com/kirinnee/ferretry/commit/0861f975a96944a5d9337149954508df4c262f33))

## [4.53.0](https://github.com/kirinnee/ferretry/compare/v4.52.0...v4.53.0) (2026-10-20)

### Features

* **clone:** copy API-key logins with their keys, never a sign-in ([#644](https://github.com/kirinnee/ferretry/issues/644)) ([93bde7b](https://github.com/kirinnee/ferretry/commit/93bde7b2967a6daf43b9b47bd7cdfe56ca0fed31))

### Fixes

* **pwa:** draw every new chat card from the active theme ([#640](https://github.com/kirinnee/ferretry/issues/640)) ([ade6c00](https://github.com/kirinnee/ferretry/commit/ade6c0022afa256e78c240b77acbad57389eff6b)), closes [575-#631](https://github.com/kirinnee/575-/issues/631)

## [4.52.0](https://github.com/kirinnee/ferretry/compare/v4.51.0...v4.52.0) (2026-10-20)

### Features

* **harness:** know how claude and codex were installed and update them ([#641](https://github.com/kirinnee/ferretry/issues/641)) ([0f65c23](https://github.com/kirinnee/ferretry/commit/0f65c2394761cd58f32c5c1fbbda8fe6617ce3a3))
* **pwa:** clean up dictation straight from the browser with a device-held Groq/Cerebras key ([#639](https://github.com/kirinnee/ferretry/issues/639)) ([acaf231](https://github.com/kirinnee/ferretry/commit/acaf2313af5ea2780f6c31ef265ed8f52e888042))

## [4.51.0](https://github.com/kirinnee/ferretry/compare/v4.50.0...v4.51.0) (2026-10-20)

### Features

* **pwa:** name the agent once per run of messages ([#635](https://github.com/kirinnee/ferretry/issues/635)) ([44b6915](https://github.com/kirinnee/ferretry/commit/44b6915237d39191f38e42dfec76bb1ab684dd23))

## [4.50.0](https://github.com/kirinnee/ferretry/compare/v4.49.1...v4.50.0) (2026-10-20)

### Features

* **pwa:** drag to reorder machines in the Sessions bar ([#637](https://github.com/kirinnee/ferretry/issues/637)) ([4e889e2](https://github.com/kirinnee/ferretry/commit/4e889e20b0c6cb990fa9953e396d54c7e5d400a8))
* **secrets:** copy secrets to another machine, sealed end to end ([#636](https://github.com/kirinnee/ferretry/issues/636)) ([c0e6e0b](https://github.com/kirinnee/ferretry/commit/c0e6e0b54ba8331e5290139e12cf5b33d6f76ec7))

## [4.49.1](https://github.com/kirinnee/ferretry/compare/v4.49.0...v4.49.1) (2026-10-20)

### Fixes

* **daemon:** Restart and same-harness migrate resume the bound conversation ([#632](https://github.com/kirinnee/ferretry/issues/632)) ([05fb99e](https://github.com/kirinnee/ferretry/commit/05fb99eef9ae67532e974b2cce4e7534c4bf1952))
* **pack:** probe the runtime through the start's own launcher ([#634](https://github.com/kirinnee/ferretry/issues/634)) ([40d9a85](https://github.com/kirinnee/ferretry/commit/40d9a85fa175aa29e00a3024a389b810c79c1958))
* **pwa:** open each machine's row as that machine, and mark every machine's rows ([#633](https://github.com/kirinnee/ferretry/issues/633)) ([81af753](https://github.com/kirinnee/ferretry/commit/81af753a1e2c17f8e06acb26245dfcfc9051d147))

## [4.49.0](https://github.com/kirinnee/ferretry/compare/v4.48.5...v4.49.0) (2026-10-20)

### Features

* **cli:** add `fy setup` and an agent prompt that hands commands to the person ([#631](https://github.com/kirinnee/ferretry/issues/631)) ([9b4d4b8](https://github.com/kirinnee/ferretry/commit/9b4d4b8de24fca9ca4a628921641451f546fcb85))

## [4.48.5](https://github.com/kirinnee/ferretry/compare/v4.48.4...v4.48.5) (2026-10-20)

### Fixes

* Restart keeps the session's context window and speaks plainly ([#630](https://github.com/kirinnee/ferretry/issues/630)) ([3e21253](https://github.com/kirinnee/ferretry/commit/3e21253f8e1768bcd889ca8d687700be8fd70547))

## [4.48.4](https://github.com/kirinnee/ferretry/compare/v4.48.3...v4.48.4) (2026-10-20)

### Fixes

* **pwa:** route each request to the daemon it was built for ([#629](https://github.com/kirinnee/ferretry/issues/629)) ([4faaa8f](https://github.com/kirinnee/ferretry/commit/4faaa8f91f47d1aabdb006986334324574514314))
* Restart CLI no longer refused by the agent's own processes ([#628](https://github.com/kirinnee/ferretry/issues/628)) ([cd4251d](https://github.com/kirinnee/ferretry/commit/cd4251df1f249c0ff136167e7f3bd41c8eb50704))

## [4.48.3](https://github.com/kirinnee/ferretry/compare/v4.48.2...v4.48.3) (2026-10-20)

### Fixes

* **stt:** bound dictation cleanup context and say why a cleanup was kept raw ([#627](https://github.com/kirinnee/ferretry/issues/627)) ([17b395c](https://github.com/kirinnee/ferretry/commit/17b395ca6c6c34b6eecb5fc77e6c4e1db3ccc5b1))

## [4.48.2](https://github.com/kirinnee/ferretry/compare/v4.48.1...v4.48.2) (2026-10-20)

### Fixes

* **daemon:** prove codex delivery from the composer and let a person cancel stuck messages ([#626](https://github.com/kirinnee/ferretry/issues/626)) ([e8c539c](https://github.com/kirinnee/ferretry/commit/e8c539cc28235736f7ff7093abbc6e9f512a6b28))

## [4.48.1](https://github.com/kirinnee/ferretry/compare/v4.48.0...v4.48.1) (2026-10-20)

### Fixes

* **cli:** accept a newer install when updating the daemon ([#625](https://github.com/kirinnee/ferretry/issues/625)) ([56dc7fd](https://github.com/kirinnee/ferretry/commit/56dc7fd4eaf53e7ddead50200a674f43ec3c0f03))

## [4.48.0](https://github.com/kirinnee/ferretry/compare/v4.47.1...v4.48.0) (2026-10-20)

### Features

* **pwa:** right-click / long-press actions menu on a session row ([#624](https://github.com/kirinnee/ferretry/issues/624)) ([e5cd04c](https://github.com/kirinnee/ferretry/commit/e5cd04c246c756764ab6461aad99c84575367e4a))

## [4.47.1](https://github.com/kirinnee/ferretry/compare/v4.47.0...v4.47.1) (2026-10-20)

### Fixes

* **relay:** heal leaked hosted reservations so a daemon can never be locked out by 4432 ([#623](https://github.com/kirinnee/ferretry/issues/623)) ([00c18c6](https://github.com/kirinnee/ferretry/commit/00c18c6a881d0dea76099c4fc25cba919e9281de))

## [4.47.0](https://github.com/kirinnee/ferretry/compare/v4.46.0...v4.47.0) (2026-10-20)

### Features

* **pwa:** one colourful conversation list with source filters and clean titles ([#622](https://github.com/kirinnee/ferretry/issues/622)) ([67d972e](https://github.com/kirinnee/ferretry/commit/67d972e8dce82fe83c2c1bbb0ed930641ce40c4d))

### Fixes

* **daemon:** keep codex trust and the correlation root correct on codex 0.163 ([#621](https://github.com/kirinnee/ferretry/issues/621)) ([a47a7c0](https://github.com/kirinnee/ferretry/commit/a47a7c00a7472a947363d5b5d6cf7dc134d5c287))

## [4.46.0](https://github.com/kirinnee/ferretry/compare/v4.45.0...v4.46.0) (2026-10-20)

### Features

* **pwa:** read-only Connection status that says reconnecting and links the self-hosting runbook ([#620](https://github.com/kirinnee/ferretry/issues/620)) ([58c7579](https://github.com/kirinnee/ferretry/commit/58c7579fecf6932685d984c98c4f0e6dc594539c))

### Fixes

* **pwa:** keep shell redirections out of the Sent-to card ([#619](https://github.com/kirinnee/ferretry/issues/619)) ([8205e65](https://github.com/kirinnee/ferretry/commit/8205e650900fbfaf49dfa2e13309db6975853613))

## [4.45.0](https://github.com/kirinnee/ferretry/compare/v4.44.1...v4.45.0) (2026-10-20)

### Features

* **pwa:** run html with script as an inline interactive illustration ([#616](https://github.com/kirinnee/ferretry/issues/616)) ([1626d83](https://github.com/kirinnee/ferretry/commit/1626d8354db53525e9cc7e70e4395d7dd7532e5e))

## [4.44.1](https://github.com/kirinnee/ferretry/compare/v4.44.0...v4.44.1) (2026-10-20)

### Fixes

* **pack:** sub-ferrets in the parent's project, lineage, first-class cards, harness events ([#618](https://github.com/kirinnee/ferretry/issues/618)) ([76cb1d9](https://github.com/kirinnee/ferretry/commit/76cb1d943807ac0510d5a8982312ce25bcc132ab)), closes [#608](https://github.com/kirinnee/ferretry/issues/608)

## [4.44.0](https://github.com/kirinnee/ferretry/compare/v4.43.0...v4.44.0) (2026-10-20)

### Features

* **import:** show conversation names first ([#617](https://github.com/kirinnee/ferretry/issues/617)) ([67cba3f](https://github.com/kirinnee/ferretry/commit/67cba3f8260057b8e18034d7d654bb495af525eb))

## [4.43.0](https://github.com/kirinnee/ferretry/compare/v4.42.0...v4.43.0) (2026-10-19)

### Features

* fast mode for Claude Code and Codex ([#610](https://github.com/kirinnee/ferretry/issues/610)) ([e13f0ce](https://github.com/kirinnee/ferretry/commit/e13f0cea7c74e9799f845425b9ae1cbbd910b976))

### Fixes

* **fleet:** read a macOS Claude login by Claude's own acct rule, and say where a sign-in looked ([#615](https://github.com/kirinnee/ferretry/issues/615)) ([428d1c0](https://github.com/kirinnee/ferretry/commit/428d1c0c2f5c7761a450d3995b42911fa150807d)), closes [#477](https://github.com/kirinnee/ferretry/issues/477)

## [4.42.0](https://github.com/kirinnee/ferretry/compare/v4.41.0...v4.42.0) (2026-10-19)

### Features

* **models:** detect locally installed Ollama models ([#605](https://github.com/kirinnee/ferretry/issues/605)) ([1f6f6e3](https://github.com/kirinnee/ferretry/commit/1f6f6e309ff97bd69901524d3266f06adc18fe7b))

## [4.41.0](https://github.com/kirinnee/ferretry/compare/v4.40.0...v4.41.0) (2026-10-19)

### Features

* Pack mode — sub-ferrets on the right model, instructions as system prompt ([#612](https://github.com/kirinnee/ferretry/issues/612)) ([06a89c0](https://github.com/kirinnee/ferretry/commit/06a89c07242e40ca68a5814193dd6a566b4208c6))

### Fixes

* **pwa:** fy-render under Pages, static html fragments, and servable agent media ([#606](https://github.com/kirinnee/ferretry/issues/606)) ([54067bd](https://github.com/kirinnee/ferretry/commit/54067bd1d623ee57ece2140d83795200331bfa4c))
* **update:** refresh the Homebrew tap before upgrading the cask ([#614](https://github.com/kirinnee/ferretry/issues/614)) ([0265ab3](https://github.com/kirinnee/ferretry/commit/0265ab31208fe76f569526507184244d82306e48))

## [4.40.0](https://github.com/kirinnee/ferretry/compare/v4.39.0...v4.40.0) (2026-10-19)

### Features

* **pwa:** nest sub-ferrets under their parent in the Sessions bar ([#611](https://github.com/kirinnee/ferretry/issues/611)) ([1f43d17](https://github.com/kirinnee/ferretry/commit/1f43d1797eeb91f5e7ccdab82f2602d84103ee65))

### Fixes

* **daemon:** bind Codex transcripts from the launch, not the first long send ([#609](https://github.com/kirinnee/ferretry/issues/609)) ([b5d1635](https://github.com/kirinnee/ferretry/commit/b5d1635a49d324383fab69230cc60b8e6b7db260))

## [4.39.0](https://github.com/kirinnee/ferretry/compare/v4.38.0...v4.39.0) (2026-10-19)

### Features

* **fleet:** Codex in-chat model picker offers the runtime's catalog ([#602](https://github.com/kirinnee/ferretry/issues/602)) ([b5282b0](https://github.com/kirinnee/ferretry/commit/b5282b02e75aec49ab7fd8834aefb301b9405c2e))
* **pwa:** make messages between ferrets first class ([#608](https://github.com/kirinnee/ferretry/issues/608)) ([4ba259d](https://github.com/kirinnee/ferretry/commit/4ba259dd25ec3b18663c6961d32212f33fe4eec9))
* **pwa:** pick the new-session runtime with buttons, split Claude and Codex ([#603](https://github.com/kirinnee/ferretry/issues/603)) ([396ac52](https://github.com/kirinnee/ferretry/commit/396ac52c1d2cb74d3f49ef8771f468e8b5ba255d))

### Fixes

* **ci:** walk the gallery's viewports one after the other again ([#613](https://github.com/kirinnee/ferretry/issues/613)) ([e5d500a](https://github.com/kirinnee/ferretry/commit/e5d500a4d82e29aef7b60a5247519968352098d0)), closes [#598](https://github.com/kirinnee/ferretry/issues/598) [#598](https://github.com/kirinnee/ferretry/issues/598)
* small batch — hypermedia default, colour tokens, question preview, harness path ([#604](https://github.com/kirinnee/ferretry/issues/604)) ([9c28669](https://github.com/kirinnee/ferretry/commit/9c28669b1a009e8f91e5e55a24993392b4f6e83e)), closes [#589](https://github.com/kirinnee/ferretry/issues/589)
* surface harness startup dialogs instead of leaving sessions stuck ([#607](https://github.com/kirinnee/ferretry/issues/607)) ([067a8d2](https://github.com/kirinnee/ferretry/commit/067a8d23d0ebb3a8bc5c97b28f75e8346fab1a12))

## [4.38.0](https://github.com/kirinnee/ferretry/compare/v4.37.0...v4.38.0) (2026-10-19)

### Features

* **pwa:** flatten Add a login into one screen ([#599](https://github.com/kirinnee/ferretry/issues/599)) ([5921a9a](https://github.com/kirinnee/ferretry/commit/5921a9ae2d2710bb7e2fc99b31905d9757409c37))
* **pwa:** render hypermedia inline, as if native ([#601](https://github.com/kirinnee/ferretry/issues/601)) ([eb0de6f](https://github.com/kirinnee/ferretry/commit/eb0de6f554afd150b16e5a0ab44fa7945b056dc2))
* **pwa:** review dictation in a mini box before inserting ([#600](https://github.com/kirinnee/ferretry/issues/600)) ([7e60347](https://github.com/kirinnee/ferretry/commit/7e6034772a3ba1f0a2b3a922637d7909ba21d028))

## [4.37.0](https://github.com/kirinnee/ferretry/compare/v4.36.0...v4.37.0) (2026-10-19)

### Features

* **stt:** editable dictation cleanup prompts, gpt-oss default, always-on guard ([#585](https://github.com/kirinnee/ferretry/issues/585)) ([5469356](https://github.com/kirinnee/ferretry/commit/546935611f3813269945d407d4bd59a06d208133))

## [4.36.0](https://github.com/kirinnee/ferretry/compare/v4.35.0...v4.36.0) (2026-10-19)

### Features

* **pwa:** show compaction progress with an estimated percent ([#596](https://github.com/kirinnee/ferretry/issues/596)) ([f67a7b8](https://github.com/kirinnee/ferretry/commit/f67a7b89b2ee413ecbc23c329ef86e2a8014e975))

### Fixes

* first runtime becomes the default; push setup to create one ([#582](https://github.com/kirinnee/ferretry/issues/582)) ([a40341c](https://github.com/kirinnee/ferretry/commit/a40341c8094d6caa62dd899d55d269901bd0fb12))

## [4.35.0](https://github.com/kirinnee/ferretry/compare/v4.34.0...v4.35.0) (2026-10-19)

### Features

* **pwa:** run interactive html and show workspace media in fy-render ([#588](https://github.com/kirinnee/ferretry/issues/588)) ([8e973eb](https://github.com/kirinnee/ferretry/commit/8e973eb079e5a1c9272c4eed058b3e48f4336963))

## [4.34.0](https://github.com/kirinnee/ferretry/compare/v4.33.1...v4.34.0) (2026-10-19)

### Features

* **fleet:** let interactive ferrets ask the owner questions ([#581](https://github.com/kirinnee/ferretry/issues/581)) ([2ecd37c](https://github.com/kirinnee/ferretry/commit/2ecd37c9458f1082257da60ba00b9164075c4960))
* **hypermedia:** per-ferret Hypermedia switch, on by default ([#589](https://github.com/kirinnee/ferretry/issues/589)) ([22d0d8a](https://github.com/kirinnee/ferretry/commit/22d0d8aa9e93d8f9404df066476987d4ddacaa58))
* **pwa:** continue from stopped ferrets or Ferretry's own history ([#575](https://github.com/kirinnee/ferretry/issues/575)) ([45effa8](https://github.com/kirinnee/ferretry/commit/45effa8b3f6e8265ebcb4b393eee4402de237e97))
* **pwa:** filter the sessions list by kind and hide stopped sessions ([#578](https://github.com/kirinnee/ferretry/issues/578)) ([0f963f8](https://github.com/kirinnee/ferretry/commit/0f963f81ce643895dfd21d276a21b3c03057d5f4))
* **pwa:** show a live input meter while dictating; live words off by default ([#580](https://github.com/kirinnee/ferretry/issues/580)) ([cfa2914](https://github.com/kirinnee/ferretry/commit/cfa2914a1012731bfc9b0799d65ee13e43d52a7a)), closes [#545](https://github.com/kirinnee/ferretry/issues/545)
* **pwa:** simpler setup import, one conversation choice and one-line results ([#579](https://github.com/kirinnee/ferretry/issues/579)) ([0aace8b](https://github.com/kirinnee/ferretry/commit/0aace8bc8df6036d16d70b7bb517e34cc9cfa9a6))
* **warden:** layered triage and a growing cooldown ([#583](https://github.com/kirinnee/ferretry/issues/583)) ([212908b](https://github.com/kirinnee/ferretry/commit/212908b1dfcf17188a05f57812044527a772cde9))
* **warden:** restart and a liveness check (replays [#586](https://github.com/kirinnee/ferretry/issues/586) and [#587](https://github.com/kirinnee/ferretry/issues/587) onto main) ([#592](https://github.com/kirinnee/ferretry/issues/592)) ([2a620df](https://github.com/kirinnee/ferretry/commit/2a620df6f07b55423746259c9ae00429047f9c84))

### Fixes

* **ci:** pin node in the devshells and guard it comes from /nix/store ([#590](https://github.com/kirinnee/ferretry/issues/590)) ([753d50c](https://github.com/kirinnee/ferretry/commit/753d50c6fd8d60517e16ea103c6779a42e46e79c)), closes [#584](https://github.com/kirinnee/ferretry/issues/584)
* **daemon:** read process age with portable ps etime (macOS Restart CLI) ([#577](https://github.com/kirinnee/ferretry/issues/577)) ([4ba3c40](https://github.com/kirinnee/ferretry/commit/4ba3c4040561fe3a99cb73c25ce06a13c0c3e21c)), closes [#session-workspace](https://github.com/kirinnee/ferretry/issues/session-workspace)
* **runtime:** confirm a Claude /model switch and bound "switching…" ([#576](https://github.com/kirinnee/ferretry/issues/576)) ([72f3aa3](https://github.com/kirinnee/ferretry/commit/72f3aa3a9c7c6738b27910cbee2fd21abf364676))

## [4.33.1](https://github.com/kirinnee/ferretry/compare/v4.33.0...v4.33.1) (2026-10-19)

### Fixes

* **relay:** restore a daemon claim the rendezvous lost, and let the daemon prove it holds one ([#572](https://github.com/kirinnee/ferretry/issues/572)) ([42c12cd](https://github.com/kirinnee/ferretry/commit/42c12cd4e5e7c2f6c77f50d9864a7c30ce8c97b1))
* **update:** tell home-manager inside nix-darwin/NixOS from a system install ([#573](https://github.com/kirinnee/ferretry/issues/573)) ([1d95f9f](https://github.com/kirinnee/ferretry/commit/1d95f9fc5e3c49d566e8ebd9e49b6fa584a0d991))

## [4.33.0](https://github.com/kirinnee/ferretry/compare/v4.32.1...v4.33.0) (2026-10-19)

### Features

* **pwa:** let an agent set Ferretry up, and stop the floating CTA covering buttons ([#571](https://github.com/kirinnee/ferretry/issues/571)) ([6d14437](https://github.com/kirinnee/ferretry/commit/6d14437ccd21b729e0cfdfdb3ad5bdeef2d5f42f))

## [4.32.1](https://github.com/kirinnee/ferretry/compare/v4.32.0...v4.32.1) (2026-10-19)

### Fixes

* **pwa:** show conversations as compact two-line rows ([#569](https://github.com/kirinnee/ferretry/issues/569)) ([008cf85](https://github.com/kirinnee/ferretry/commit/008cf8584088ee81d53af99db829795d1c8f9c65))
* **tests:** stop test daemons launching real harnesses and leaking tmux ([#568](https://github.com/kirinnee/ferretry/issues/568)) ([689748b](https://github.com/kirinnee/ferretry/commit/689748b4639e673b89afd45790c23c7e335fb51b))

## [4.32.0](https://github.com/kirinnee/ferretry/compare/v4.31.0...v4.32.0) (2026-10-19)

### Features

* **models:** follow a published model catalog without a release ([#566](https://github.com/kirinnee/ferretry/issues/566)) ([02373cd](https://github.com/kirinnee/ferretry/commit/02373cdf3967783ff6d977655eefb17d4685486d))
* **pwa:** add a /get-started guide and refresh the landing copy ([#563](https://github.com/kirinnee/ferretry/issues/563)) ([e4413a4](https://github.com/kirinnee/ferretry/commit/e4413a410befaee27de41f7114112e91385abd9b))

## [4.31.0](https://github.com/kirinnee/ferretry/compare/v4.30.1...v4.31.0) (2026-10-19)

### Features

* **daemon:** detect the install method and update the daemon in place ([#564](https://github.com/kirinnee/ferretry/issues/564)) ([2744b2e](https://github.com/kirinnee/ferretry/commit/2744b2e81e7e47a837cbd5cbba930a9aab1f30bf))

## [4.30.1](https://github.com/kirinnee/ferretry/compare/v4.30.0...v4.30.1) (2026-10-19)

### Fixes

* **daemon:** relaunch sessions on current settings ([#567](https://github.com/kirinnee/ferretry/issues/567)) ([023f512](https://github.com/kirinnee/ferretry/commit/023f51274f82047c39b1c5623030af8a04904ce4))

## [4.30.0](https://github.com/kirinnee/ferretry/compare/v4.29.0...v4.30.0) (2026-10-19)

### Features

* **fleet:** per-provider model catalogs for every login and picker ([#565](https://github.com/kirinnee/ferretry/issues/565)) ([770f600](https://github.com/kirinnee/ferretry/commit/770f6000e99b59755d5d3e0985bba040a08c1002))

## [4.29.0](https://github.com/kirinnee/ferretry/compare/v4.28.1...v4.29.0) (2026-10-19)

### Features

* keep existing Claude Code and Codex conversations as ferrets ([#562](https://github.com/kirinnee/ferretry/issues/562)) ([11432c9](https://github.com/kirinnee/ferretry/commit/11432c9330633fd00f35a489382fa6d5b07be749))

## [4.28.1](https://github.com/kirinnee/ferretry/compare/v4.28.0...v4.28.1) (2026-10-18)

### Fixes

* **cli:** leave a claimed home after reset so install works again ([#561](https://github.com/kirinnee/ferretry/issues/561)) ([5a5e148](https://github.com/kirinnee/ferretry/commit/5a5e1484f1b11036a4281210e7038c0d6770e7a5))

## [4.28.0](https://github.com/kirinnee/ferretry/compare/v4.27.1...v4.28.0) (2026-10-18)

### Features

* **pwa:** live activity row — theme spinners, ticking clock, live token counts ([#560](https://github.com/kirinnee/ferretry/issues/560)) ([db739d9](https://github.com/kirinnee/ferretry/commit/db739d9de05183be7dbc4727a9c4155a2dab2471))

## [4.27.1](https://github.com/kirinnee/ferretry/compare/v4.27.0...v4.27.1) (2026-10-18)

### Fixes

* **pwa:** settle the full-browser frame's transition before measuring it ([#559](https://github.com/kirinnee/ferretry/issues/559)) ([8608349](https://github.com/kirinnee/ferretry/commit/8608349f16a2279c8f7eb6f88ae446de0874f276))

## [4.27.0](https://github.com/kirinnee/ferretry/compare/v4.26.1...v4.27.0) (2026-10-18)

### Features

* surface harness permission prompts as approval cards ([#558](https://github.com/kirinnee/ferretry/issues/558)) ([80830f9](https://github.com/kirinnee/ferretry/commit/80830f971ba2efecbb239e36b38f786ba0603153))

## [4.26.1](https://github.com/kirinnee/ferretry/compare/v4.26.0...v4.26.1) (2026-10-18)

### Fixes

* **warden:** stop defaulting the investigation login to a compiled-in wrapper ([#556](https://github.com/kirinnee/ferretry/issues/556)) ([c3e6a30](https://github.com/kirinnee/ferretry/commit/c3e6a30e243d9b211f6ff8067ec0a45b922eb0a0))

## [4.26.0](https://github.com/kirinnee/ferretry/compare/v4.25.0...v4.26.0) (2026-10-18)

### Features

* **pwa:** one session list across every paired machine ([#557](https://github.com/kirinnee/ferretry/issues/557)) ([683016f](https://github.com/kirinnee/ferretry/commit/683016f48d1d2a860a6dd6a88db193af732f0ef5))

## [4.25.0](https://github.com/kirinnee/ferretry/compare/v4.24.1...v4.25.0) (2026-10-18)

### Features

* **pwa:** a calmer Sessions list, and closable workspace tabs on a phone ([#555](https://github.com/kirinnee/ferretry/issues/555)) ([970902a](https://github.com/kirinnee/ferretry/commit/970902ad0d7cdf027fb2ebe5b79de2d4e3ce8101)), closes [#551](https://github.com/kirinnee/ferretry/issues/551)

## [4.24.1](https://github.com/kirinnee/ferretry/compare/v4.24.0...v4.24.1) (2026-10-18)

### Fixes

* make the phone-daemon connection survive relay drops, and stay calm when it can't ([#553](https://github.com/kirinnee/ferretry/issues/553)) ([b15df17](https://github.com/kirinnee/ferretry/commit/b15df1716b27770633305c533490b4c4e15e3125)), closes [#507](https://github.com/kirinnee/ferretry/issues/507) [DaemonCarrierRouter#hold](https://github.com/kirinnee/DaemonCarrierRouter/issues/hold)
* **pwa:** show what the person sent, not the turn-file pointer ([#554](https://github.com/kirinnee/ferretry/issues/554)) ([43ab097](https://github.com/kirinnee/ferretry/commit/43ab097cd84c67e9d1f7d4dc831d3b2d391a798b))

## [4.24.0](https://github.com/kirinnee/ferretry/compare/v4.23.3...v4.24.0) (2026-10-18)

### Features

* **pwa:** a comfortable phone without spending more space ([#551](https://github.com/kirinnee/ferretry/issues/551)) ([f09599d](https://github.com/kirinnee/ferretry/commit/f09599ded861fadb510481d8ef3b12c345599d25))
* **pwa:** flatten New machine setup into one rail; Add runtime is one form ([#552](https://github.com/kirinnee/ferretry/issues/552)) ([1b62b90](https://github.com/kirinnee/ferretry/commit/1b62b905bc46b349597380321a4996b3fed3a89d))

### Fixes

* **pwa:** show configuration changes live, without a reload ([#550](https://github.com/kirinnee/ferretry/issues/550)) ([1ffb679](https://github.com/kirinnee/ferretry/commit/1ffb679cf19054cc7dfd0b0b5e9d44d6e39158f7))

## [4.23.3](https://github.com/kirinnee/ferretry/compare/v4.23.2...v4.23.3) (2026-10-18)

### Fixes

* **pwa:** local message times and redrawn receipt ticks ([#549](https://github.com/kirinnee/ferretry/issues/549)) ([8539630](https://github.com/kirinnee/ferretry/commit/85396308b95502746b80cefcf50dd160d1c1e028))

## [4.23.2](https://github.com/kirinnee/ferretry/compare/v4.23.1...v4.23.2) (2026-10-18)

### Fixes

* **cli:** hand an unsupervised fyd over to systemd instead of starting a second one ([#548](https://github.com/kirinnee/ferretry/issues/548)) ([9523dcf](https://github.com/kirinnee/ferretry/commit/9523dcfe009c496c0f58acf6d5059abfc0ad6e58))
* **pwa:** give the harness file fixtures a size, and gate the full gallery ([#546](https://github.com/kirinnee/ferretry/issues/546)) ([4bf0415](https://github.com/kirinnee/ferretry/commit/4bf0415f575548784e9bced3363307430bf2e2ee)), closes [#432](https://github.com/kirinnee/ferretry/issues/432)

## [4.23.1](https://github.com/kirinnee/ferretry/compare/v4.23.0...v4.23.1) (2026-10-18)

### Fixes

* **fleet:** say why a Claude sign-in failed instead of "didn't answer" ([#547](https://github.com/kirinnee/ferretry/issues/547)) ([0c067cf](https://github.com/kirinnee/ferretry/commit/0c067cf0a72ff62a253a294bc41857cfc24aab19))

## [4.23.0](https://github.com/kirinnee/ferretry/compare/v4.22.1...v4.23.0) (2026-10-17)

### Features

* **pwa:** near-live Parakeet dictation words ([#545](https://github.com/kirinnee/ferretry/issues/545)) ([0b67f76](https://github.com/kirinnee/ferretry/commit/0b67f769f942cd4d6cb2a45f67cda01fb5fe9ef5))

## [4.22.1](https://github.com/kirinnee/ferretry/compare/v4.22.0...v4.22.1) (2026-10-16)

### Fixes

* **test:** remove six recurring CI failures at their cause ([#544](https://github.com/kirinnee/ferretry/issues/544)) ([8dd4d31](https://github.com/kirinnee/ferretry/commit/8dd4d31275015c9c7a1a8dc0941d715570c4a700))

## [4.22.0](https://github.com/kirinnee/ferretry/compare/v4.21.1...v4.22.0) (2026-10-16)

### Features

* onboarding v2, This machine / This device, Clone v2 + Export ([#542](https://github.com/kirinnee/ferretry/issues/542)) ([2a26a79](https://github.com/kirinnee/ferretry/commit/2a26a79df651ec944ad995480e487cab30477a42)), closes [#535](https://github.com/kirinnee/ferretry/issues/535)
* **pwa:** show passive learning on Info › Runtime ([#543](https://github.com/kirinnee/ferretry/issues/543)) ([e409a71](https://github.com/kirinnee/ferretry/commit/e409a71c16ab6bfbd46c2359e79ff16743d81149))

## [4.21.1](https://github.com/kirinnee/ferretry/compare/v4.21.0...v4.21.1) (2026-10-16)

### Performance

* **daemon:** serve relayed requests concurrently, per session ([#541](https://github.com/kirinnee/ferretry/issues/541)) ([e44a52f](https://github.com/kirinnee/ferretry/commit/e44a52fb1f36ec60ab5ff4ab61ce446e1bbaa7bc))

## [4.21.0](https://github.com/kirinnee/ferretry/compare/v4.20.1...v4.21.0) (2026-10-16)

### Features

* **pwa:** phone composer, type, slim switch, receipts and install prompt ([#539](https://github.com/kirinnee/ferretry/issues/539)) ([ecb2c5d](https://github.com/kirinnee/ferretry/commit/ecb2c5d19045236dc010cbfd1d30cc42bf9ab698)), closes [#507](https://github.com/kirinnee/ferretry/issues/507)

### Fixes

* **pwa:** stream the remote browser live view over the relay ([#540](https://github.com/kirinnee/ferretry/issues/540)) ([b10272a](https://github.com/kirinnee/ferretry/commit/b10272ad279ff4d8d15fff0e007af2bdb33f55d9))

## [4.20.1](https://github.com/kirinnee/ferretry/compare/v4.20.0...v4.20.1) (2026-10-16)

### Performance

* **relay:** take hosted metering off the frame path; quieter, snappier terminals ([#538](https://github.com/kirinnee/ferretry/issues/538)) ([62ddc92](https://github.com/kirinnee/ferretry/commit/62ddc9235665ae131fcde04e51af5ec59c8ad406))

## [4.20.0](https://github.com/kirinnee/ferretry/compare/v4.19.1...v4.20.0) (2026-10-16)

### Features

* **pwa:** group provider tiles and add a search to Add a login ([#536](https://github.com/kirinnee/ferretry/issues/536)) ([5004a5f](https://github.com/kirinnee/ferretry/commit/5004a5f6e5ba0387cac4951b70b6f5998380ca05))
* **pwa:** Parakeet on-device dictation beside phone/browser voice ([#535](https://github.com/kirinnee/ferretry/issues/535)) ([bdb2213](https://github.com/kirinnee/ferretry/commit/bdb22133788bfecd26544cdbfdc8fa392e8c1fcd))

### Fixes

* address agents by name everywhere and render peer messages as theirs ([#537](https://github.com/kirinnee/ferretry/issues/537)) ([020a369](https://github.com/kirinnee/ferretry/commit/020a36922601ef2549f9398d321a1bd9322e07f1))

## [4.19.1](https://github.com/kirinnee/ferretry/compare/v4.19.0...v4.19.1) (2026-10-16)

### Fixes

* **fleet:** stop Claude's one-shot auto-mode dialog from parking agents ([#534](https://github.com/kirinnee/ferretry/issues/534)) ([698e670](https://github.com/kirinnee/ferretry/commit/698e67021e1ccb6f8164d821753ff2063eca93d3))

## [4.19.0](https://github.com/kirinnee/ferretry/compare/v4.18.0...v4.19.0) (2026-10-16)

### Features

* **fleet:** one-click providers, auto-detect, and one login for both CLIs ([#533](https://github.com/kirinnee/ferretry/issues/533)) ([a79b434](https://github.com/kirinnee/ferretry/commit/a79b43416a9e3900ad74930fa0b3b0af2c29af2f))
* **pwa:** profiles as a bag of components (drag & drop + Resolved) ([#532](https://github.com/kirinnee/ferretry/issues/532)) ([9bd50ab](https://github.com/kirinnee/ferretry/commit/9bd50abf36c16722bab204aa427433f1d894e9c9))

## [4.18.0](https://github.com/kirinnee/ferretry/compare/v4.17.0...v4.18.0) (2026-10-16)

### Features

* **learning:** passive lessons, Global/Repo, Apply with diff, scan with estimate ([#529](https://github.com/kirinnee/ferretry/issues/529)) ([1ab2676](https://github.com/kirinnee/ferretry/commit/1ab267648da749f61e88593ca0cac845dd5746a2))

## [4.17.0](https://github.com/kirinnee/ferretry/compare/v4.16.0...v4.17.0) (2026-10-16)

### Features

* **usage:** provider quota adapters for environment logins ([#531](https://github.com/kirinnee/ferretry/issues/531)) ([dcd8ff7](https://github.com/kirinnee/ferretry/commit/dcd8ff711ce28a3f1cf7a580bc25b89cdd31624b))

## [4.16.0](https://github.com/kirinnee/ferretry/compare/v4.15.0...v4.16.0) (2026-10-16)

### Features

* **pwa:** Ask the Warden from Actions, and runtime pickers in Info › Runtime ([#530](https://github.com/kirinnee/ferretry/issues/530)) ([b9073c3](https://github.com/kirinnee/ferretry/commit/b9073c3449bbfd615ce142b12f39d94a85aef847))

## [4.15.0](https://github.com/kirinnee/ferretry/compare/v4.14.0...v4.15.0) (2026-10-16)

### Features

* **fleet:** environment logins and a built-in provider preset catalog ([#527](https://github.com/kirinnee/ferretry/issues/527)) ([dadddd5](https://github.com/kirinnee/ferretry/commit/dadddd5abe102a9e205a788eb302a791992e7592))

## [4.14.0](https://github.com/kirinnee/ferretry/compare/v4.13.0...v4.14.0) (2026-10-16)

### Features

* **pwa:** session header LOOK/DO — Info panel, Actions menu and Add MCP server ([#528](https://github.com/kirinnee/ferretry/issues/528)) ([bba1329](https://github.com/kirinnee/ferretry/commit/bba1329a8d678a7355ba64e7d58621db728efa60))

## [4.13.0](https://github.com/kirinnee/ferretry/compare/v4.12.1...v4.13.0) (2026-10-16)

### Features

* **warden:** Jev guard tier, spend caps, triggers, Needs-you feed, Warden page redesign ([#526](https://github.com/kirinnee/ferretry/issues/526)) ([5e2106e](https://github.com/kirinnee/ferretry/commit/5e2106e1bcbee93121b52118abf77290fa2d63fc))

## [4.12.1](https://github.com/kirinnee/ferretry/compare/v4.12.0...v4.12.1) (2026-10-16)

### Fixes

* **pwa:** compact runtime pickers — popover on desktop, sheet on phone ([#525](https://github.com/kirinnee/ferretry/issues/525)) ([6157960](https://github.com/kirinnee/ferretry/commit/61579603b47a70017f2d88d680c6dd01ac58ec2f))

## [4.12.0](https://github.com/kirinnee/ferretry/compare/v4.11.0...v4.12.0) (2026-10-16)

### Features

* **pwa:** This machine › Files — the configuration files and Edit as YAML ([#522](https://github.com/kirinnee/ferretry/issues/522)) ([993eeda](https://github.com/kirinnee/ferretry/commit/993eeda4446519fa7ed5d904896cb68bf7318506))

## [4.11.0](https://github.com/kirinnee/ferretry/compare/v4.10.1...v4.11.0) (2026-10-16)

### Features

* **config:** building blocks as human-editable YAML files ([#521](https://github.com/kirinnee/ferretry/issues/521)) ([94ceca6](https://github.com/kirinnee/ferretry/commit/94ceca6ccb9bedc8f8f2d5069bd90c31a0704149))

## [4.10.1](https://github.com/kirinnee/ferretry/compare/v4.10.0...v4.10.1) (2026-10-16)

### Fixes

* **pwa:** one phone title in the app bar, "Insights" for its views ([#524](https://github.com/kirinnee/ferretry/issues/524)) ([2fd5ccb](https://github.com/kirinnee/ferretry/commit/2fd5ccb79c19608ebcd25ef406a2843e56f32f2b)), closes [#519](https://github.com/kirinnee/ferretry/issues/519) [#520](https://github.com/kirinnee/ferretry/issues/520)

## [4.10.0](https://github.com/kirinnee/ferretry/compare/v4.9.1...v4.10.0) (2026-10-16)

### Features

* **pwa:** Insights shell, Analytics overview and session cost pane ([#520](https://github.com/kirinnee/ferretry/issues/520)) ([c28712b](https://github.com/kirinnee/ferretry/commit/c28712b608ced033818d4324052a7db22c916012))

## [4.9.1](https://github.com/kirinnee/ferretry/compare/v4.9.0...v4.9.1) (2026-10-16)

### Fixes

* **pwa:** fit the phone — keyboard-safe forms, one-line device notice, terminal keys, browser address ([#519](https://github.com/kirinnee/ferretry/issues/519)) ([43aaf4f](https://github.com/kirinnee/ferretry/commit/43aaf4f6360ba4feeef97f991e28cf6156c8df83)), closes [#509](https://github.com/kirinnee/ferretry/issues/509)

## [4.9.0](https://github.com/kirinnee/ferretry/compare/v4.8.0...v4.9.0) (2026-10-16)

### Features

* **pwa:** pair a phone from the machine menu and the finder ([#523](https://github.com/kirinnee/ferretry/issues/523)) ([aadabb5](https://github.com/kirinnee/ferretry/commit/aadabb5c6c2a10edecfdcc0d40556fbf5258af1f))

## [4.8.0](https://github.com/kirinnee/ferretry/compare/v4.7.0...v4.8.0) (2026-10-16)

### Features

* **daemon:** speed-up keys — Jev, Groq, Cerebras behind ports ([#514](https://github.com/kirinnee/ferretry/issues/514)) ([b431f1f](https://github.com/kirinnee/ferretry/commit/b431f1fba0bca8b99fbee0839793bba35b78c760))

### Fixes

* **pwa:** Add to chat leaves the caret after what it added in every editor ([#517](https://github.com/kirinnee/ferretry/issues/517)) ([fbb4785](https://github.com/kirinnee/ferretry/commit/fbb478545c6738e6e4ccb442b5011657caae6d17)), closes [#511](https://github.com/kirinnee/ferretry/issues/511)
* **pwa:** show a new session as Ready, with its launch runtime and real quota ([#510](https://github.com/kirinnee/ferretry/issues/510)) ([66617cb](https://github.com/kirinnee/ferretry/commit/66617cbb7fd654140ac447e78741d33148215103)), closes [#516](https://github.com/kirinnee/ferretry/issues/516)

## [4.7.0](https://github.com/kirinnee/ferretry/compare/v4.6.0...v4.7.0) (2026-10-16)

### Features

* **pwa:** quiet the chat transcript and follow the tail like kteam ([#512](https://github.com/kirinnee/ferretry/issues/512)) ([da53673](https://github.com/kirinnee/ferretry/commit/da536739a9ccef6dd369c97622bf1ae4ecb2bfec))

### Fixes

* **pwa:** say what failed on each leg when pairing cannot reach a machine ([#518](https://github.com/kirinnee/ferretry/issues/518)) ([44634e9](https://github.com/kirinnee/ferretry/commit/44634e9b2799dcda31aa366986cbe97554aeafce))
* **relay:** stop the hosted Worker crashing on every rendezvous upgrade ([#515](https://github.com/kirinnee/ferretry/issues/515)) ([cf4e64d](https://github.com/kirinnee/ferretry/commit/cf4e64dade259013cb05ecd774db19b219844414))

## [4.6.0](https://github.com/kirinnee/ferretry/compare/v4.5.1...v4.6.0) (2026-10-16)

### Features

* **pwa:** drive agent terminals and browser pages from the workspace ([#513](https://github.com/kirinnee/ferretry/issues/513)) ([336e06c](https://github.com/kirinnee/ferretry/commit/336e06c4ce5304c72c6aae15aab1c968867b2f53))

### Fixes

* **pwa:** composer formats as you type, real Vim keys, and two send buttons ([#511](https://github.com/kirinnee/ferretry/issues/511)) ([f5feeb8](https://github.com/kirinnee/ferretry/commit/f5feeb821083135ffb0b91188268910b484835cc))

## [4.5.1](https://github.com/kirinnee/ferretry/compare/v4.5.0...v4.5.1) (2026-10-16)

### Fixes

* **pwa:** align the session page's conversation, tabs, panes and sidebar ([#509](https://github.com/kirinnee/ferretry/issues/509)) ([3a5544e](https://github.com/kirinnee/ferretry/commit/3a5544e3a23100344fa41047435db24bf748d2ab))

## [4.5.0](https://github.com/kirinnee/ferretry/compare/v4.4.0...v4.5.0) (2026-10-16)

### Features

* **send:** prove where every send went, and retry only what is proven absent ([#507](https://github.com/kirinnee/ferretry/issues/507)) ([7242991](https://github.com/kirinnee/ferretry/commit/7242991fda424bb886b8f69b00f17897b101d973))

## [4.4.0](https://github.com/kirinnee/ferretry/compare/v4.3.0...v4.4.0) (2026-10-16)

### Features

* **cli:** Ferretry tools MCP server in every agent runtime ([#501](https://github.com/kirinnee/ferretry/issues/501)) ([0701b3c](https://github.com/kirinnee/ferretry/commit/0701b3c6712ce70d64664c5e09a2607057443f63))

## [4.3.0](https://github.com/kirinnee/ferretry/compare/v4.2.0...v4.3.0) (2026-10-16)

### Features

* **daemon:** drive terminals and browser pages by name, with takeover ([#500](https://github.com/kirinnee/ferretry/issues/500)) ([cbb13e5](https://github.com/kirinnee/ferretry/commit/cbb13e58a19e2624d8bb1a8597469d7155f0e93c))

## [4.2.0](https://github.com/kirinnee/ferretry/compare/v4.1.1...v4.2.0) (2026-10-16)

### Features

* **fleet:** machine-wide default runtime and agent control settings ([#504](https://github.com/kirinnee/ferretry/issues/504)) ([7161f59](https://github.com/kirinnee/ferretry/commit/7161f594c870276eb38b541d1c9d79620d6eda7b))
* **pwa:** rich text editor, recall a queued message, and sends that never interrupt ([#508](https://github.com/kirinnee/ferretry/issues/508)) ([f34323b](https://github.com/kirinnee/ferretry/commit/f34323be46dd79ac241bbf7ffd3cc5fe83f38d94))

## [4.1.1](https://github.com/kirinnee/ferretry/compare/v4.1.0...v4.1.1) (2026-10-16)

### Fixes

* **pwa:** monospace terminals, a typeable Console, a resizable sessions bar and a close-tab choice ([#506](https://github.com/kirinnee/ferretry/issues/506)) ([ae77e35](https://github.com/kirinnee/ferretry/commit/ae77e35589c01e696b8353af59a3808ea91bbc3c)), closes [#497](https://github.com/kirinnee/ferretry/issues/497)

## [4.1.0](https://github.com/kirinnee/ferretry/compare/v4.0.0...v4.1.0) (2026-10-16)

### Features

* **daemon:** auto-name every agent and serve session rename ([#497](https://github.com/kirinnee/ferretry/issues/497)) ([592cdc1](https://github.com/kirinnee/ferretry/commit/592cdc18db6db38b3022a05ad6493ba27c96dfc9))

## [4.0.0](https://github.com/kirinnee/ferretry/compare/v3.53.0...v4.0.0) (2026-10-16)

### ⚠ BREAKING CHANGES

* **notifications:** RegisterPushDeviceRequestSchema and PushDeviceViewSchema no
longer carry `prefs`; PushPreferencesSchema is removed from @ferretry/protocol.
A pre-existing push.json enrolment document holding the old `prefs` field
now fails to parse (StatePushRepository is a strict schema) and must be
re-enrolled.

* fix(notifications): tolerate version skew, apply the filter in the real push path

### Features

* **notifications:** every daemon sends every event, the client filters ([#503](https://github.com/kirinnee/ferretry/issues/503)) ([7a73b96](https://github.com/kirinnee/ferretry/commit/7a73b96778c651eb5c4de1ace7bab1ed44f251e4))
* **release:** ship the browser worker in every channel and find Chrome ([#495](https://github.com/kirinnee/ferretry/issues/495)) ([53dd087](https://github.com/kirinnee/ferretry/commit/53dd087115480cb6d6aa19d65618dafeafdb6682))

## [3.53.0](https://github.com/kirinnee/ferretry/compare/v3.52.0...v3.53.0) (2026-10-16)

### Features

* **pwa:** editor style, per-device send key, motion and conversation settings ([#505](https://github.com/kirinnee/ferretry/issues/505)) ([67f1bd7](https://github.com/kirinnee/ferretry/commit/67f1bd70e5581aed6acc249152ec46bf0eebaaa5))

## [3.52.0](https://github.com/kirinnee/ferretry/compare/v3.51.0...v3.52.0) (2026-10-16)

### Features

* **pwa:** split workspace on the session page — Console, terminals, browser, files, context rail ([#502](https://github.com/kirinnee/ferretry/issues/502)) ([0d56653](https://github.com/kirinnee/ferretry/commit/0d56653f83ff617f1bc1cda681176dd916558144))

## [3.51.0](https://github.com/kirinnee/ferretry/compare/v3.50.0...v3.51.0) (2026-10-16)

### Features

* **pwa:** clean conversation, live activity line and compact composer ([#499](https://github.com/kirinnee/ferretry/issues/499)) ([cca1e7a](https://github.com/kirinnee/ferretry/commit/cca1e7adb85068eef8689894e328750ec17be50b))

## [3.50.0](https://github.com/kirinnee/ferretry/compare/v3.49.0...v3.50.0) (2026-10-16)

### Features

* **pwa:** split-tree workspace with draggable tabs and resizable panes ([#496](https://github.com/kirinnee/ferretry/issues/496)) ([0853225](https://github.com/kirinnee/ferretry/commit/0853225df9a7af47a5616b4e566809390325ee44))

## [3.49.0](https://github.com/kirinnee/ferretry/compare/v3.48.0...v3.49.0) (2026-10-16)

### Features

* **pwa:** phone workspace — chip row, swipe, terminal key bar, context sheet ([#493](https://github.com/kirinnee/ferretry/issues/493)) ([f4325e3](https://github.com/kirinnee/ferretry/commit/f4325e36ad47e9317d55692713a9949e971e2fb3))
* **pwa:** sessions bar, compact session bar and Insights ([#498](https://github.com/kirinnee/ferretry/issues/498)) ([934ae1f](https://github.com/kirinnee/ferretry/commit/934ae1fb0ad85872784a17dadc9dd773fb9bd523))
* **pwa:** This folder context rail — signals, MCP, skills, docs ([#494](https://github.com/kirinnee/ferretry/issues/494)) ([045dd99](https://github.com/kirinnee/ferretry/commit/045dd9982b2ee239ef9aedb36ff66649bbd874ce)), closes [#491](https://github.com/kirinnee/ferretry/issues/491)

## [3.48.0](https://github.com/kirinnee/ferretry/compare/v3.47.0...v3.48.0) (2026-10-16)

### Features

* **fleet:** sign in to remote MCP servers from the PWA ([#491](https://github.com/kirinnee/ferretry/issues/491)) ([74c1a41](https://github.com/kirinnee/ferretry/commit/74c1a418a35f217e017f3014075af1cd82ff36c1))

## [3.47.0](https://github.com/kirinnee/ferretry/compare/v3.46.2...v3.47.0) (2026-10-16)

### Features

* **fleet:** derive a profile's harness scope and refuse mixing Claude and Codex ([#492](https://github.com/kirinnee/ferretry/issues/492)) ([a6969f7](https://github.com/kirinnee/ferretry/commit/a6969f767d8d96cc6aa9d6a3472919099ff6a11c))

## [3.46.2](https://github.com/kirinnee/ferretry/compare/v3.46.1...v3.46.2) (2026-10-16)

### Fixes

* **fleet:** pick up a running sign-in instead of dead-ending on it ([#490](https://github.com/kirinnee/ferretry/issues/490)) ([47d3646](https://github.com/kirinnee/ferretry/commit/47d36461f7d08f79cce241c12059b8c8991e989b))

## [3.46.1](https://github.com/kirinnee/ferretry/compare/v3.46.0...v3.46.1) (2026-10-15)

### Fixes

* **daemon:** name passkeys by device and machine ([#479](https://github.com/kirinnee/ferretry/issues/479)) ([26d5ca9](https://github.com/kirinnee/ferretry/commit/26d5ca9c56655ded6b43ee59a731bd90b02fe389))

## [3.46.0](https://github.com/kirinnee/ferretry/compare/v3.45.2...v3.46.0) (2026-10-15)

### Features

* **pwa:** one look per navigation level, and a full-screen machine setup ([#478](https://github.com/kirinnee/ferretry/issues/478)) ([42bc574](https://github.com/kirinnee/ferretry/commit/42bc574b40692e069d7bdb3c5054360f30649c0a)), closes [#daemons](https://github.com/kirinnee/ferretry/issues/daemons) [#security](https://github.com/kirinnee/ferretry/issues/security) [#daemons](https://github.com/kirinnee/ferretry/issues/daemons)

## [3.45.2](https://github.com/kirinnee/ferretry/compare/v3.45.1...v3.45.2) (2026-10-14)

### Fixes

* **fleet:** read a Claude login by the keychain pair Claude itself reads ([#477](https://github.com/kirinnee/ferretry/issues/477)) ([675c438](https://github.com/kirinnee/ferretry/commit/675c438e0e431ecefe401ba2867b665ae5a9a2f6)), closes [#401](https://github.com/kirinnee/ferretry/issues/401)

## [3.45.1](https://github.com/kirinnee/ferretry/compare/v3.45.0...v3.45.1) (2026-10-14)

### Fixes

* prompts from the machine on screen, version header, live theme, skew advice, release banner, test timings ([#475](https://github.com/kirinnee/ferretry/issues/475)) ([5b1d131](https://github.com/kirinnee/ferretry/commit/5b1d1317dd7a337ed908bf90e4e498f6d4e6df6e))

## [3.45.0](https://github.com/kirinnee/ferretry/compare/v3.44.0...v3.45.0) (2026-10-14)

### Features

* **daemon:** security audit log and new-device alerts ([#461](https://github.com/kirinnee/ferretry/issues/461)) ([c3318be](https://github.com/kirinnee/ferretry/commit/c3318bed3a96e9ddc874ed181925e5756371c6e8)), closes [#463](https://github.com/kirinnee/ferretry/issues/463)

## [3.44.0](https://github.com/kirinnee/ferretry/compare/v3.43.1...v3.44.0) (2026-10-14)

### Features

* **security:** harden against one compromised machine reaching the others ([#468](https://github.com/kirinnee/ferretry/issues/468)) ([324ec60](https://github.com/kirinnee/ferretry/commit/324ec607b46a990bb3769a1296d823231cdb95d6)), closes [#464](https://github.com/kirinnee/ferretry/issues/464)

## [3.43.1](https://github.com/kirinnee/ferretry/compare/v3.43.0...v3.43.1) (2026-10-14)

### Fixes

* e2e prep bugs — daemon discovery, dead lifecycle claims, worktree rm without tmux, machine names, start help ([#469](https://github.com/kirinnee/ferretry/issues/469)) ([0767a9b](https://github.com/kirinnee/ferretry/commit/0767a9bf7bba8c6e58ce5a784b334b156a6c247a))
* revoked devices told to pair again, re-pair, Codex login on shutdown, detached start, version skew, fresh passkey to add a device ([#470](https://github.com/kirinnee/ferretry/issues/470)) ([716ce4f](https://github.com/kirinnee/ferretry/commit/716ce4ff7f67b2f1696a211db76f49e6c2298d1a))

## [3.43.0](https://github.com/kirinnee/ferretry/compare/v3.42.0...v3.43.0) (2026-10-14)

### Features

* **zero-trust:** passkey unlock, least-privilege device grants, security settings, operator password deleted ([#464](https://github.com/kirinnee/ferretry/issues/464)) ([22ba0dc](https://github.com/kirinnee/ferretry/commit/22ba0dc7e5bd7795608549a081ea3400f9a6837d)), closes [#417](https://github.com/kirinnee/ferretry/issues/417) [#463](https://github.com/kirinnee/ferretry/issues/463) [#security](https://github.com/kirinnee/ferretry/issues/security)

## [3.42.0](https://github.com/kirinnee/ferretry/compare/v3.41.0...v3.42.0) (2026-10-13)

### Features

* **pwa:** sign PWA releases and verify them in the service worker ([#462](https://github.com/kirinnee/ferretry/issues/462)) ([c50783a](https://github.com/kirinnee/ferretry/commit/c50783a2675e4c770d86c22796e68df9b1846a4a))

## [3.41.0](https://github.com/kirinnee/ferretry/compare/v3.40.0...v3.41.0) (2026-10-13)

### Features

* **zero-trust:** device keys, mutual handshake, access lease and idle expiry ([#463](https://github.com/kirinnee/ferretry/issues/463)) ([a3bdf01](https://github.com/kirinnee/ferretry/commit/a3bdf01fec925544282682d9ba45fe6ef2886ec5)), closes [#417](https://github.com/kirinnee/ferretry/issues/417)

## [3.40.0](https://github.com/kirinnee/ferretry/compare/v3.39.0...v3.40.0) (2026-10-13)

### Features

* **fleet-login:** sign Codex in with a pasted link when device codes are off ([#459](https://github.com/kirinnee/ferretry/issues/459)) ([0ea4552](https://github.com/kirinnee/ferretry/commit/0ea45527feac3a664b5a4f99a20d68e5583b28f8))

## [3.39.0](https://github.com/kirinnee/ferretry/compare/v3.38.0...v3.39.0) (2026-10-13)

### Features

* **account:** first run asks, never auto-imports ([#460](https://github.com/kirinnee/ferretry/issues/460)) ([697ad60](https://github.com/kirinnee/ferretry/commit/697ad607e362045c2fe7d20f2e0cc1af846a1913))

## [3.38.0](https://github.com/kirinnee/ferretry/compare/v3.37.0...v3.38.0) (2026-10-13)

### Features

* **account:** retire the old account system and polish the Machines margins (U21) ([#458](https://github.com/kirinnee/ferretry/issues/458)) ([5e3e062](https://github.com/kirinnee/ferretry/commit/5e3e0622a75adaef19527b7c52aa7d0afe663bed))

## [3.37.0](https://github.com/kirinnee/ferretry/compare/v3.36.0...v3.37.0) (2026-10-13)

### Features

* **pwa:** Machines Settings tab, first run, Clone, install and migration entry (U19) ([#455](https://github.com/kirinnee/ferretry/issues/455)) ([aef4e62](https://github.com/kirinnee/ferretry/commit/aef4e62e33995ffdc80906d7a993f6e45f1938e9))

## [3.36.0](https://github.com/kirinnee/ferretry/compare/v3.35.0...v3.36.0) (2026-10-13)

### Features

* **pwa:** Runtimes and Credentials tabs, Add a runtime, Add a login (U17) ([#454](https://github.com/kirinnee/ferretry/issues/454)) ([7d1cef7](https://github.com/kirinnee/ferretry/commit/7d1cef751a90c5468687b2c1972f7f7b02fb3e4b))

## [3.35.0](https://github.com/kirinnee/ferretry/compare/v3.34.0...v3.35.0) (2026-10-13)

### Features

* **cli:** account-model commands — setup, machine, runtimes, credentials, profiles, components (U20) ([#456](https://github.com/kirinnee/ferretry/issues/456)) ([acc95d8](https://github.com/kirinnee/ferretry/commit/acc95d805149f670ae4e67023e6de83da149ae94))
* **pwa:** Profiles and Components tabs, Build a profile (U18) ([#453](https://github.com/kirinnee/ferretry/issues/453)) ([a9b6bfc](https://github.com/kirinnee/ferretry/commit/a9b6bfce4a1e8bac930dc400db18b87602476bc3))

## [3.34.0](https://github.com/kirinnee/ferretry/compare/v3.33.0...v3.34.0) (2026-10-13)

### Features

* **pwa:** one shared stage-then-apply for account-model changes ([#452](https://github.com/kirinnee/ferretry/issues/452)) ([56b6daa](https://github.com/kirinnee/ferretry/commit/56b6daa1b968b421968c4e80fa79d4c026df7bbe))

## [3.33.0](https://github.com/kirinnee/ferretry/compare/v3.32.0...v3.33.0) (2026-10-13)

### Features

* **fleet:** setup and clone routes, executors and their dial (U15) ([#451](https://github.com/kirinnee/ferretry/issues/451)) ([8c217d2](https://github.com/kirinnee/ferretry/commit/8c217d2fb43125080dd9abb26c8f042a26171708))

## [3.32.0](https://github.com/kirinnee/ferretry/compare/v3.31.0...v3.32.0) (2026-10-13)

### Features

* **pwa:** Machines shell beside the old Accounts panels (U16) ([#450](https://github.com/kirinnee/ferretry/issues/450)) ([48f8bb2](https://github.com/kirinnee/ferretry/commit/48f8bb26a705855978ca8c61b0993dd451126719))

## [3.31.0](https://github.com/kirinnee/ferretry/compare/v3.30.0...v3.31.0) (2026-10-13)

### Features

* **fleet:** account-model catalogue routes, reviewed changes and their dial (U14) ([#449](https://github.com/kirinnee/ferretry/issues/449)) ([9d2387e](https://github.com/kirinnee/ferretry/commit/9d2387efebd7ac9b7f94142430e6065fed2d64cb))

## [3.30.0](https://github.com/kirinnee/ferretry/compare/v3.29.0...v3.30.0) (2026-10-13)

### Features

* **daemon:** launch policy for account-model runtimes (U12) ([#448](https://github.com/kirinnee/ferretry/issues/448)) ([a507e67](https://github.com/kirinnee/ferretry/commit/a507e6786f38075d06fe525af05a1d26a695c14c))
* **fleet:** migrate version-1 installs to the account model (U9) ([#447](https://github.com/kirinnee/ferretry/issues/447)) ([bf31681](https://github.com/kirinnee/ferretry/commit/bf316819dfb3530a2007ecf9edb1f363b3b198f7))

## [3.29.0](https://github.com/kirinnee/ferretry/compare/v3.28.0...v3.29.0) (2026-10-13)

### Features

* **daemon:** credential routes, Check now and sign-in by credential (account model U13) ([#446](https://github.com/kirinnee/ferretry/issues/446)) ([080f397](https://github.com/kirinnee/ferretry/commit/080f397a148a3ce929d49e754069378e6766cd20))

## [3.28.0](https://github.com/kirinnee/ferretry/compare/v3.27.0...v3.28.0) (2026-10-13)

### Features

* **fleet:** materialise the account model and runtime wrappers (U6) ([#445](https://github.com/kirinnee/ferretry/issues/445)) ([2e9cc61](https://github.com/kirinnee/ferretry/commit/2e9cc619b7ab228055ce3dfcfadb0e5651f58cc2))

## [3.27.0](https://github.com/kirinnee/ferretry/compare/v3.26.0...v3.27.0) (2026-10-13)

### Features

* **fleet:** import scan for first run and Import again (account model U10) ([#444](https://github.com/kirinnee/ferretry/issues/444)) ([777f3f6](https://github.com/kirinnee/ferretry/commit/777f3f6f52de74ba8f2236c257a1c4cab9038893))

## [3.26.0](https://github.com/kirinnee/ferretry/compare/v3.25.0...v3.26.0) (2026-10-13)

### Features

* **fleet:** credential status and usage for the account model (U7) ([#441](https://github.com/kirinnee/ferretry/issues/441)) ([1306eb7](https://github.com/kirinnee/ferretry/commit/1306eb7221386933a52e1a70577c3c1ebf981b2b))

## [3.25.0](https://github.com/kirinnee/ferretry/compare/v3.24.0...v3.25.0) (2026-10-13)

### Features

* **fleet:** adapt generic components to each harness (account model U5) ([#443](https://github.com/kirinnee/ferretry/issues/443)) ([41a13df](https://github.com/kirinnee/ferretry/commit/41a13df66a8d34039c995a0ad7a317f2a0cd0275))

### Fixes

* **fleet:** keep Codex .system skills on apply; read v1 skills references ([#442](https://github.com/kirinnee/ferretry/issues/442)) ([6228c34](https://github.com/kirinnee/ferretry/commit/6228c347e668588fe1733f7df274c16138aa6323))

## [3.24.0](https://github.com/kirinnee/ferretry/compare/v3.23.0...v3.24.0) (2026-10-13)

### Features

* **fleet:** add profile layering and the agent fixed layer (account model U2) ([#439](https://github.com/kirinnee/ferretry/issues/439)) ([fb13a03](https://github.com/kirinnee/ferretry/commit/fb13a0374f0d9f7f00602f6cf77b46b75d82ccd7))
* **fleet:** resolve and share credential stores for the account model (U3) ([#438](https://github.com/kirinnee/ferretry/issues/438)) ([8208b8b](https://github.com/kirinnee/ferretry/commit/8208b8b61c0981418e563209a7b68b5f4dfe3c19))

## [3.23.0](https://github.com/kirinnee/ferretry/compare/v3.22.0...v3.23.0) (2026-10-13)

### Features

* **fleet:** add the version-2 account model schema and the version-1 converter ([#437](https://github.com/kirinnee/ferretry/issues/437)) ([c6bafc9](https://github.com/kirinnee/ferretry/commit/c6bafc9101a498f478a4429eb8162e482c88b7c4))

## [3.22.0](https://github.com/kirinnee/ferretry/compare/v3.21.0...v3.22.0) (2026-10-13)

### Features

* **daemon:** install a harness tool on explicit request (account model U11) ([#435](https://github.com/kirinnee/ferretry/issues/435)) ([7ca30bb](https://github.com/kirinnee/ferretry/commit/7ca30bb49a9d4e027bc6e25188017deb81ca815b))

## [3.21.0](https://github.com/kirinnee/ferretry/compare/v3.20.9...v3.21.0) (2026-10-13)

### Features

* **fleet:** seed every account-model module and its registration once ([#434](https://github.com/kirinnee/ferretry/issues/434)) ([0da0e22](https://github.com/kirinnee/ferretry/commit/0da0e22cd863b817e6062e648d7787509d3f1da0))

## [3.20.9](https://github.com/kirinnee/ferretry/compare/v3.20.8...v3.20.9) (2026-10-12)

### Fixes

* **cli:** derive the binary and daemon names in every hint ([#431](https://github.com/kirinnee/ferretry/issues/431)) ([fa43128](https://github.com/kirinnee/ferretry/commit/fa43128884a3acbbd415f418b884d5f8e1dd7957))
* **cli:** make daemon lifecycle verbs act only on this state home's daemon ([#429](https://github.com/kirinnee/ferretry/issues/429)) ([3ae40c6](https://github.com/kirinnee/ferretry/commit/3ae40c697c66f53a49c18ae2ad38ae77ea2a50b5))
* **daemon:** close two sign-in races and refuse clone transports that run commands ([#423](https://github.com/kirinnee/ferretry/issues/423)) ([f626376](https://github.com/kirinnee/ferretry/commit/f62637689d24f811197182899a2e37dac09e4a58)), closes [#launch](https://github.com/kirinnee/ferretry/issues/launch)
* **daemon:** expire unlocked attachments and give the attachment tree one owner ([#426](https://github.com/kirinnee/ferretry/issues/426)) ([623698c](https://github.com/kirinnee/ferretry/commit/623698c85fc9b6c4c75c69748d3165fa36f743ac))
* **daemon:** parse learning, browser-profile and login documents at the boundary ([#428](https://github.com/kirinnee/ferretry/issues/428)) ([ccde53e](https://github.com/kirinnee/ferretry/commit/ccde53e4cb890a84aef0b24f2648098c3c12d2ae))
* **daemon:** prove host arrival, charge password attempts first, mask cut secrets ([#427](https://github.com/kirinnee/ferretry/issues/427)) ([1aae585](https://github.com/kirinnee/ferretry/commit/1aae58598cd950d6b717d6c14983cc65efd6433e))
* **fleet:** never destroy, expose or write through a user's credential and config files ([#424](https://github.com/kirinnee/ferretry/issues/424)) ([8b179fc](https://github.com/kirinnee/ferretry/commit/8b179fc6944aee25fee4b79765c409889513ae1e))
* **pwa:** one status badge in plain words, a real browser command, no "teammate" role word ([#425](https://github.com/kirinnee/ferretry/issues/425)) ([2efcfc7](https://github.com/kirinnee/ferretry/commit/2efcfc77f9d64c6c9fd0051500cc9cf21c7adf19))
* **pwa:** route every daemon read through the carrier, and ban direct network calls ([#432](https://github.com/kirinnee/ferretry/issues/432)) ([37db54e](https://github.com/kirinnee/ferretry/commit/37db54ed04b032a14941795619807f78540f4cc9))
* **relay,daemon:** keep the relay link up across ended sessions and close a revoked device's sockets ([#430](https://github.com/kirinnee/ferretry/issues/430)) ([d22b04f](https://github.com/kirinnee/ferretry/commit/d22b04f3190aae0018dafe77b6714723ea610479))

## [3.20.8](https://github.com/kirinnee/ferretry/compare/v3.20.7...v3.20.8) (2026-09-26)

### Fixes

* **daemon:** settle a session whose agent exited instead of reading running forever ([#419](https://github.com/kirinnee/ferretry/issues/419)) ([ab18c63](https://github.com/kirinnee/ferretry/commit/ab18c63e7b13efb938784219b1afb985054eb289))

## [3.20.7](https://github.com/kirinnee/ferretry/compare/v3.20.6...v3.20.7) (2026-09-26)

### Fixes

* **pwa:** remove the carrier chooser from first-run onboarding ([#421](https://github.com/kirinnee/ferretry/issues/421)) ([8dbae38](https://github.com/kirinnee/ferretry/commit/8dbae38a7872946f2b1365d895d6711da50713f3))

## [3.20.6](https://github.com/kirinnee/ferretry/compare/v3.20.5...v3.20.6) (2026-09-26)

### Fixes

* **pwa:** name a session's account by its fleet name, not the wrapper id ([#420](https://github.com/kirinnee/ferretry/issues/420)) ([908cd38](https://github.com/kirinnee/ferretry/commit/908cd38ffcae1cd010887d1be9ba81b46124953c))

## [3.20.5](https://github.com/kirinnee/ferretry/compare/v3.20.4...v3.20.5) (2026-09-26)

### Fixes

* **pwa:** lead the account box with the fleet's name, not the wrapper id ([#418](https://github.com/kirinnee/ferretry/issues/418)) ([59dd66a](https://github.com/kirinnee/ferretry/commit/59dd66a08f7995c1520ef0d8ce92ff04cbbe3109))

## [3.20.4](https://github.com/kirinnee/ferretry/compare/v3.20.3...v3.20.4) (2026-09-26)

### Fixes

* **daemon:** look for harness logins under the HOME the CLI ran with ([#417](https://github.com/kirinnee/ferretry/issues/417)) ([a64914b](https://github.com/kirinnee/ferretry/commit/a64914b6a4f356b46857865e012c6be24fd6b43f))

## [3.20.3](https://github.com/kirinnee/ferretry/compare/v3.20.2...v3.20.3) (2026-09-26)

### Fixes

* **daemon:** start sessions on macOS, and smoke a real session on every target ([#416](https://github.com/kirinnee/ferretry/issues/416)) ([ee2d66a](https://github.com/kirinnee/ferretry/commit/ee2d66ab450afa24762b50f26a40253e7e943141))

## [3.20.2](https://github.com/kirinnee/ferretry/compare/v3.20.1...v3.20.2) (2026-09-26)

### Fixes

* **daemon:** start sessions under a daemon that has no UTF-8 locale ([#415](https://github.com/kirinnee/ferretry/issues/415)) ([ce5c92a](https://github.com/kirinnee/ferretry/commit/ce5c92a3dc73228369d8ef76888c6aa01abfcb37))
* **fleet:** show a first run's copied logins as ready, not four sign-ins ([#414](https://github.com/kirinnee/ferretry/issues/414)) ([f8eab50](https://github.com/kirinnee/ferretry/commit/f8eab50316abc290b934f3b81ab7ddf54fc955e0))
* **pwa:** make the New session form speak the product on a phone ([#413](https://github.com/kirinnee/ferretry/issues/413)) ([5093276](https://github.com/kirinnee/ferretry/commit/5093276279b481db1f6554c7051179c46080e6a4))

## [3.20.1](https://github.com/kirinnee/ferretry/compare/v3.20.0...v3.20.1) (2026-09-26)

### Fixes

* **cli:** tell a non-interactive first start how to set a password ([#407](https://github.com/kirinnee/ferretry/issues/407)) ([efa0d15](https://github.com/kirinnee/ferretry/commit/efa0d15e8ce3eb8f0be40bac7e23d405ba36d8cb))
* **daemon:** name the account that can run a session when the terminal one is asked for ([#409](https://github.com/kirinnee/ferretry/issues/409)) ([0cae62e](https://github.com/kirinnee/ferretry/commit/0cae62ed008cb36cb05a8e9a2caf2cfdb2d398c7))
* **fleet-login:** say when a sign-in code was rejected or expired ([#410](https://github.com/kirinnee/ferretry/issues/410)) ([8764f5b](https://github.com/kirinnee/ferretry/commit/8764f5bd55d1b1f33d40e3ff71904369fc769f5d))
* **pwa:** offer only accounts that can run a session in the New session picker ([#411](https://github.com/kirinnee/ferretry/issues/411)) ([b7b76ef](https://github.com/kirinnee/ferretry/commit/b7b76ef440c8b66452927c0a11c25e17eaef0417))

## [3.20.0](https://github.com/kirinnee/ferretry/compare/v3.19.1...v3.20.0) (2026-09-02)

### Features

* **pwa:** Accounts becomes a daemon panel, one level under Fleet ([#406](https://github.com/kirinnee/ferretry/issues/406)) ([b506d7b](https://github.com/kirinnee/ferretry/commit/b506d7b896382e20c5f6700ffc032f99212dd3de))

## [3.19.1](https://github.com/kirinnee/ferretry/compare/v3.19.0...v3.19.1) (2026-09-02)

### Fixes

* **pwa:** one word per concept, and say where the web login is ([#405](https://github.com/kirinnee/ferretry/issues/405)) ([c944c61](https://github.com/kirinnee/ferretry/commit/c944c616fae913526ff13ad1c47a8799dccf6ac9))

## [3.19.0](https://github.com/kirinnee/ferretry/compare/v3.18.0...v3.19.0) (2026-09-02)

### Features

* **fleet:** say when a credential is still this host's own copy ([#404](https://github.com/kirinnee/ferretry/issues/404)) ([96e9ff5](https://github.com/kirinnee/ferretry/commit/96e9ff59839a99d81050be372c986a7181240e19))

## [3.18.0](https://github.com/kirinnee/ferretry/compare/v3.17.6...v3.18.0) (2026-09-02)

### Features

* **fleet:** renew a credential that can renew itself, when somebody is there ([#403](https://github.com/kirinnee/ferretry/issues/403)) ([6bd0f1f](https://github.com/kirinnee/ferretry/commit/6bd0f1f419b677636e976ed398cfe0d9bda2a1ce))

## [3.17.6](https://github.com/kirinnee/ferretry/compare/v3.17.5...v3.17.6) (2026-09-02)

### Fixes

* **fleet:** print the renewal command beside an account that can renew itself ([#402](https://github.com/kirinnee/ferretry/issues/402)) ([49f7665](https://github.com/kirinnee/ferretry/commit/49f766598ff050ff748f64174731d4df21b7a179))

## [3.17.5](https://github.com/kirinnee/ferretry/compare/v3.17.4...v3.17.5) (2026-08-26)

### Fixes

* **fleet:** read the credential the harness actually wrote, and stop crediting a login that wrote nothing ([#401](https://github.com/kirinnee/ferretry/issues/401)) ([1e2b661](https://github.com/kirinnee/ferretry/commit/1e2b661f5b41fa283d0dfb8a54b7a6ebd712c351))

## [3.17.4](https://github.com/kirinnee/ferretry/compare/v3.17.3...v3.17.4) (2026-08-25)

### Fixes

* **fleet:** close OAuth evidence categories ([#400](https://github.com/kirinnee/ferretry/issues/400)) ([8b93b94](https://github.com/kirinnee/ferretry/commit/8b93b9471ef8b8c686da303a540823ef3b87535a))
* **fleet:** retain safe OAuth rejection evidence ([#399](https://github.com/kirinnee/ferretry/issues/399)) ([dc63fd1](https://github.com/kirinnee/ferretry/commit/dc63fd1f1766e3f71a2aad0ff1b3cf60e9945176))

## [3.17.3](https://github.com/kirinnee/ferretry/compare/v3.17.2...v3.17.3) (2026-08-25)

### Fixes

* **fleet:** let colour and layout do the triage in fy fleet health ([#398](https://github.com/kirinnee/ferretry/issues/398)) ([4153eb4](https://github.com/kirinnee/ferretry/commit/4153eb42606a77dfefc499c820111ffb2aa5814a))

## [3.17.2](https://github.com/kirinnee/ferretry/compare/v3.17.1...v3.17.2) (2026-08-25)

### Fixes

* **fleet:** keep refreshable credentials honest ([#397](https://github.com/kirinnee/ferretry/issues/397)) ([c4b43b3](https://github.com/kirinnee/ferretry/commit/c4b43b371d65784d7249f0a84024bf501e01590e))

## [3.17.1](https://github.com/kirinnee/ferretry/compare/v3.17.0...v3.17.1) (2026-08-25)

### Fixes

* **fleet:** an edit keeps the model you took out of service, and the reason ([#396](https://github.com/kirinnee/ferretry/issues/396)) ([15ceb00](https://github.com/kirinnee/ferretry/commit/15ceb001a024c08c2901602c020084d7ba396a72)), closes [#390](https://github.com/kirinnee/ferretry/issues/390)

## [3.17.0](https://github.com/kirinnee/ferretry/compare/v3.16.0...v3.17.0) (2026-08-25)

### Features

* **pwa:** settings compose — several stack into one, and you can see the order ([#395](https://github.com/kirinnee/ferretry/issues/395)) ([5877dd5](https://github.com/kirinnee/ferretry/commit/5877dd53a6e1217e787bb9e54a740eb5c83fed4c))

## [3.16.0](https://github.com/kirinnee/ferretry/compare/v3.15.1...v3.16.0) (2026-08-25)

### Features

* **pwa:** profiles on screen — pick one, stack several, or add a new one ([#394](https://github.com/kirinnee/ferretry/issues/394)) ([61594d8](https://github.com/kirinnee/ferretry/commit/61594d8155acff5c2a970b075975bdd6dae20bf3))

## [3.15.1](https://github.com/kirinnee/ferretry/compare/v3.15.0...v3.15.1) (2026-08-25)

### Fixes

* **pwa:** a gallery capture is the card it names, or it refuses ([#393](https://github.com/kirinnee/ferretry/issues/393)) ([91da38c](https://github.com/kirinnee/ferretry/commit/91da38c68caf01ea30e7bc4a8a5a14ef21c50046))

## [3.15.0](https://github.com/kirinnee/ferretry/compare/v3.14.0...v3.15.0) (2026-08-25)

### Features

* **pwa:** the Fleet screen says what each harness has, and which one answers by default ([#392](https://github.com/kirinnee/ferretry/issues/392)) ([52cb59d](https://github.com/kirinnee/ferretry/commit/52cb59d728fa2f964f5166b77358f2111974b86c))

## [3.14.0](https://github.com/kirinnee/ferretry/compare/v3.13.0...v3.14.0) (2026-08-25)

### Features

* **pwa:** every step asks the same question — pick what this fleet has, or add one ([#391](https://github.com/kirinnee/ferretry/issues/391)) ([c04520a](https://github.com/kirinnee/ferretry/commit/c04520a5876d1898581c642758db72339d0072b2))

## [3.13.0](https://github.com/kirinnee/ferretry/compare/v3.12.0...v3.13.0) (2026-08-25)

### Features

* **fleet:** an account serves the models it declares, and says why one is off ([#390](https://github.com/kirinnee/ferretry/issues/390)) ([f4967c8](https://github.com/kirinnee/ferretry/commit/f4967c8893e4a6e1d2aba0e83b5160fadb57c54a)), closes [#383](https://github.com/kirinnee/ferretry/issues/383)

## [3.12.0](https://github.com/kirinnee/ferretry/compare/v3.11.0...v3.12.0) (2026-08-25)

### Features

* **fleet:** a profile can authenticate an account instead of a login ([#389](https://github.com/kirinnee/ferretry/issues/389)) ([b1683f9](https://github.com/kirinnee/ferretry/commit/b1683f9c1e15e41bd9aec343ce663544ad82a425))

## [3.11.0](https://github.com/kirinnee/ferretry/compare/v3.10.0...v3.11.0) (2026-08-25)

### Features

* **pwa:** accounts as a place — every account, its verdict, and when it was last checked ([#388](https://github.com/kirinnee/ferretry/issues/388)) ([426aa5d](https://github.com/kirinnee/ferretry/commit/426aa5d04c78bf9cbce68f0bfe0f635dabc361f4))

## [3.10.0](https://github.com/kirinnee/ferretry/compare/v3.9.1...v3.10.0) (2026-08-25)

### Features

* **fleet:** shared assets are one file, not two equal copies ([#387](https://github.com/kirinnee/ferretry/issues/387)) ([063cd8b](https://github.com/kirinnee/ferretry/commit/063cd8bf972f45ce49b521b3c0f8e434ff7e05a5))

## [3.9.1](https://github.com/kirinnee/ferretry/compare/v3.9.0...v3.9.1) (2026-08-25)

### Fixes

* **fleet:** a usage row names the account, not its uuid ([#386](https://github.com/kirinnee/ferretry/issues/386)) ([dc02751](https://github.com/kirinnee/ferretry/commit/dc027513e91a366495025f9748a23cb624630fd0))

## [3.9.0](https://github.com/kirinnee/ferretry/compare/v3.8.1...v3.9.0) (2026-08-25)

### Features

* **fleet:** seed default accounts from this host's own harness login ([#385](https://github.com/kirinnee/ferretry/issues/385)) ([4ad582c](https://github.com/kirinnee/ferretry/commit/4ad582cdc664b9d51d0a8d556589bbef0cec26ff))

### Fixes

* **fleet:** the four complaints the audit left standing ([#384](https://github.com/kirinnee/ferretry/issues/384)) ([0053ca2](https://github.com/kirinnee/ferretry/commit/0053ca2ee61f45ee42096eae18757f167056777b))

## [3.8.1](https://github.com/kirinnee/ferretry/compare/v3.8.0...v3.8.1) (2026-08-24)

### Fixes

* **fleet:** the account you sign in is the account that gets signed in ([#383](https://github.com/kirinnee/ferretry/issues/383)) ([04e6b86](https://github.com/kirinnee/ferretry/commit/04e6b863359ba23aee1e311122842b6a170a5ecb))

## [3.8.0](https://github.com/kirinnee/ferretry/compare/v3.7.0...v3.8.0) (2026-08-24)

### Features

* **fleet:** the Fleet screen says whether each account is signed in ([#380](https://github.com/kirinnee/ferretry/issues/380)) ([bd5d9eb](https://github.com/kirinnee/ferretry/commit/bd5d9eb741168023927f511d1bde2509ccd01240))

## [3.7.0](https://github.com/kirinnee/ferretry/compare/v3.6.2...v3.7.0) (2026-08-24)

### Features

* **fleet:** every account says whether it is signed in, and when that was last checked ([#379](https://github.com/kirinnee/ferretry/issues/379)) ([457fb3e](https://github.com/kirinnee/ferretry/commit/457fb3e6f93490f98fadcdd49959230ebbdeaecf)), closes [#378](https://github.com/kirinnee/ferretry/issues/378)

## [3.6.2](https://github.com/kirinnee/ferretry/compare/v3.6.1...v3.6.2) (2026-08-24)

### Fixes

* **pwa:** a live event feed that died stayed dead, and the page kept looking live ([#381](https://github.com/kirinnee/ferretry/issues/381)) ([2d961d7](https://github.com/kirinnee/ferretry/commit/2d961d70ad77bcdfea434157d5f81a97bbc7e111))

## [3.6.1](https://github.com/kirinnee/ferretry/compare/v3.6.0...v3.6.1) (2026-08-24)

### Fixes

* the daemon was billing your own fleet accounts on a timer, and no longer can ([#378](https://github.com/kirinnee/ferretry/issues/378)) ([646596a](https://github.com/kirinnee/ferretry/commit/646596a761a01fa9adfe72e68d06abfd3472bce8))

## [3.6.0](https://github.com/kirinnee/ferretry/compare/v3.5.0...v3.6.0) (2026-08-24)

### Features

* **fleet:** make a detected harness usable the moment the daemon starts ([#377](https://github.com/kirinnee/ferretry/issues/377)) ([b5c27f4](https://github.com/kirinnee/ferretry/commit/b5c27f4b7227c5c580ef3937141e79e7cf478c11))

## [3.5.0](https://github.com/kirinnee/ferretry/compare/v3.4.0...v3.5.0) (2026-08-19)

### Features

* **daemon:** drive each harness's own sign-in from a browser, holding no token ([#376](https://github.com/kirinnee/ferretry/issues/376)) ([63a7002](https://github.com/kirinnee/ferretry/commit/63a7002ff0fc10142a37892cf16e82f56f6931e8)), closes [#375](https://github.com/kirinnee/ferretry/issues/375)

## [3.4.0](https://github.com/kirinnee/ferretry/compare/v3.3.0...v3.4.0) (2026-08-19)

### Features

* **fleet:** renew an expired token without asking anybody ([#375](https://github.com/kirinnee/ferretry/issues/375)) ([912d48c](https://github.com/kirinnee/ferretry/commit/912d48c7fee9cfe321371827193e304f688f67ff))

## [3.3.0](https://github.com/kirinnee/ferretry/compare/v3.2.0...v3.3.0) (2026-08-19)

### Features

* **pwa:** ask one question at a time to add a fleet account ([#374](https://github.com/kirinnee/ferretry/issues/374)) ([6b45025](https://github.com/kirinnee/ferretry/commit/6b450253042de156ada355e8cdbf9fbbab7b9497))

## [3.2.0](https://github.com/kirinnee/ferretry/compare/v3.1.2...v3.2.0) (2026-08-19)

### Features

* **fleet:** select shared skills per item ([#373](https://github.com/kirinnee/ferretry/issues/373)) ([b7bba5e](https://github.com/kirinnee/ferretry/commit/b7bba5e8b09f0faa7b21585e6a10eff7a5ed6b1e))

## [3.1.2](https://github.com/kirinnee/ferretry/compare/v3.1.1...v3.1.2) (2026-08-19)

### Fixes

* **pwa:** ask the browser whether it is blocking the local network, instead of asserting the daemon is gone ([#371](https://github.com/kirinnee/ferretry/issues/371)) ([6f57801](https://github.com/kirinnee/ferretry/commit/6f578014bdf27ab1bf08949215a13ce80ae1c312)), closes [#370](https://github.com/kirinnee/ferretry/issues/370) [#370](https://github.com/kirinnee/ferretry/issues/370)

## [3.1.1](https://github.com/kirinnee/ferretry/compare/v3.1.0...v3.1.1) (2026-08-19)

### Fixes

* **pwa:** stop the Fleet panel asking for a password it cannot check, and drop the first-run ceremony ([#370](https://github.com/kirinnee/ferretry/issues/370)) ([803e30d](https://github.com/kirinnee/ferretry/commit/803e30df3c080d8325778d0ae5b6146f9a274847)), closes [#369](https://github.com/kirinnee/ferretry/issues/369)

## [3.1.0](https://github.com/kirinnee/ferretry/compare/v3.0.1...v3.1.0) (2026-08-19)

### Features

* **contracts:** gate the transport CORS allowlist against its clients ([#369](https://github.com/kirinnee/ferretry/issues/369)) ([ce4a443](https://github.com/kirinnee/ferretry/commit/ce4a443031910aa721addc860fb9efb1daeeb57e))

## [3.0.1](https://github.com/kirinnee/ferretry/compare/v3.0.0...v3.0.1) (2026-08-19)

### Fixes

* **daemon:** admit the operator unlock header on a CORS preflight ([#368](https://github.com/kirinnee/ferretry/issues/368)) ([5d7420e](https://github.com/kirinnee/ferretry/commit/5d7420e7863af101bbf77556bfdec21366b3c66c))

## [3.0.0](https://github.com/kirinnee/ferretry/compare/v2.1.0...v3.0.0) (2026-08-19)

### ⚠ BREAKING CHANGES

* **grants:** `fy daemon password clear` no longer exists, and
`PUT /v1/grants/password` no longer reads an absent `password` as a request to
remove one; such a body is now refused as invalid. Setting an operator password
is one-way. Replace a forgotten password with `fy daemon password set`, which
never asks for the old one.

### Features

* **grants:** remove the verb that removed the operator password ([#363](https://github.com/kirinnee/ferretry/issues/363)) ([79ddf16](https://github.com/kirinnee/ferretry/commit/79ddf16e5eefb2a5487b0e737d04e26ff42ab598))

## [2.1.0](https://github.com/kirinnee/ferretry/compare/v2.0.0...v2.1.0) (2026-08-19)

### Features

* **cli:** remove both roots of an installation with one verb ([#364](https://github.com/kirinnee/ferretry/issues/364)) ([c0cda74](https://github.com/kirinnee/ferretry/commit/c0cda74b83cb1f1a8b007cdcb5e0b8c3ceefb6b9))

## [2.0.0](https://github.com/kirinnee/ferretry/compare/v1.0.0...v2.0.0) (2026-08-19)

### ⚠ BREAKING CHANGES

* **fleet:** `POST /v1/fleet/proposals/:proposalId/authorize` and the
`fy fleet authorize` verb are removed. `FleetPermissions` is now
`{ mayInspect, mayPropose, mayApply, applyRefusal, confirmation }`; the proposal
apply request carries `operatorPassword` instead of `approvalCode`; the proposal
view no longer has an `approval` field; and `@ferretry/protocol` no longer exports
anything from `fleet-authorization.ts`.

Refs: docs/design/fleet-authority-unification.md §9

### Features

* **fleet:** govern the fleet by the capability model ([#362](https://github.com/kirinnee/ferretry/issues/362)) ([1940522](https://github.com/kirinnee/ferretry/commit/19405223865c08574e378593157af17a232f3b8e)), closes [#358](https://github.com/kirinnee/ferretry/issues/358)

## [1.0.0](https://github.com/kirinnee/ferretry/compare/v0.180.0...v1.0.0) (2026-08-19)

### ⚠ BREAKING CHANGES

* **cli:** `fy daemon snapshot build|list|promote` are removed. What
runs is the installed daemon; upgrading is your package manager's job and
`fy daemon restart` picks it up. `fy daemon which` no longer reports a
`promoted` identity, and its --json payload no longer carries that key.

### Features

* **cli:** run the daemon this host installed, not a snapshot of it ([#361](https://github.com/kirinnee/ferretry/issues/361)) ([7db6564](https://github.com/kirinnee/ferretry/commit/7db656428997e6c44ee21f7dddf536e0b91be35e))

### Fixes

* **pwa:** make the settings screen look designed ([#360](https://github.com/kirinnee/ferretry/issues/360)) ([c76cf0f](https://github.com/kirinnee/ferretry/commit/c76cf0ffd1c88492d943f6745c06e8da0a6e8761))

## [0.180.0](https://github.com/kirinnee/ferretry/compare/v0.179.0...v0.180.0) (2026-08-18)

### Features

* **grants:** gate a local browser behind the operator password ([#358](https://github.com/kirinnee/ferretry/issues/358)) ([727cb7f](https://github.com/kirinnee/ferretry/commit/727cb7f13153a24a3fc573837d0f327720cf48e0))

## [0.179.0](https://github.com/kirinnee/ferretry/compare/v0.178.0...v0.179.0) (2026-08-18)

### Features

* **fleet:** declare and switch the documents a fleet shares ([#357](https://github.com/kirinnee/ferretry/issues/357)) ([5a08a0f](https://github.com/kirinnee/ferretry/commit/5a08a0f87bb4822f8440642fa4adef486fedd1da)), closes [#356](https://github.com/kirinnee/ferretry/issues/356)

## [0.178.0](https://github.com/kirinnee/ferretry/compare/v0.177.1...v0.178.0) (2026-08-18)

### Features

* **fleet:** fill the new-account form from what the host already knows ([#356](https://github.com/kirinnee/ferretry/issues/356)) ([03d07b2](https://github.com/kirinnee/ferretry/commit/03d07b2f7295b5f46a9e78c29111a98d17164ce0)), closes [#355](https://github.com/kirinnee/ferretry/issues/355)

## [0.177.1](https://github.com/kirinnee/ferretry/compare/v0.177.0...v0.177.1) (2026-08-18)

### Fixes

* **pwa:** prevent unit network pollution ([#354](https://github.com/kirinnee/ferretry/issues/354)) ([1cbc299](https://github.com/kirinnee/ferretry/commit/1cbc29975d287d0b839e530ccc672c4360229664))
* **pwa:** retry the fy-render sandbox handshake ([#352](https://github.com/kirinnee/ferretry/issues/352)) ([d82a44e](https://github.com/kirinnee/ferretry/commit/d82a44eb81b1310bef8aeacbac64f9b164bfd156))

## [0.177.0](https://github.com/kirinnee/ferretry/compare/v0.176.0...v0.177.0) (2026-08-18)

### Features

* **daemon:** let an operator say where the harnesses are ([#359](https://github.com/kirinnee/ferretry/issues/359)) ([0a9b184](https://github.com/kirinnee/ferretry/commit/0a9b184b94f252662cd375a1ccf7cd95611e1ad6))

## [0.176.0](https://github.com/kirinnee/ferretry/compare/v0.175.4...v0.176.0) (2026-08-14)

### Features

* **daemon:** fork a conversation from any durable message ([#350](https://github.com/kirinnee/ferretry/issues/350)) ([43a3370](https://github.com/kirinnee/ferretry/commit/43a3370477626d29e09a87540fdf36f9a20a1f32))

## [0.175.4](https://github.com/kirinnee/ferretry/compare/v0.175.3...v0.175.4) (2026-08-14)

### Fixes

* **cli:** refresh stale daemon snapshots on start ([#351](https://github.com/kirinnee/ferretry/issues/351)) ([06a0b88](https://github.com/kirinnee/ferretry/commit/06a0b8829a5c327ee31c65f18285e7ea1b731b4b))

## [0.175.3](https://github.com/kirinnee/ferretry/compare/v0.175.2...v0.175.3) (2026-08-10)

### Fixes

* **pwa:** render mermaid and lottie as trusted data in an opaque sandbox ([#349](https://github.com/kirinnee/ferretry/issues/349)) ([cd72e6f](https://github.com/kirinnee/ferretry/commit/cd72e6f1b2373876a771d5a880c4baccf4e0c916))

## [0.175.2](https://github.com/kirinnee/ferretry/compare/v0.175.1...v0.175.2) (2026-08-10)

### Performance

* **pwa:** complete bounded current-session search ([#331](https://github.com/kirinnee/ferretry/issues/331) recovered) ([#348](https://github.com/kirinnee/ferretry/issues/348)) ([abf83af](https://github.com/kirinnee/ferretry/commit/abf83afdf55f70b71270e09023b7d8b6c8fc4778))

## [0.175.1](https://github.com/kirinnee/ferretry/compare/v0.175.0...v0.175.1) (2026-08-10)

### Fixes

* **daemon:** enforce locality for public privileged routes ([#347](https://github.com/kirinnee/ferretry/issues/347)) ([33eef7f](https://github.com/kirinnee/ferretry/commit/33eef7f2802c6af5064dd2851f913a7b27b02b19))

## [0.175.0](https://github.com/kirinnee/ferretry/compare/v0.174.0...v0.175.0) (2026-08-10)

### Features

* **worktrees:** managed worktree lifecycle (recovered) ([#338](https://github.com/kirinnee/ferretry/issues/338)) ([641a5aa](https://github.com/kirinnee/ferretry/commit/641a5aae0849117cd2a5f981e22129887c67eb9f))

## [0.174.0](https://github.com/kirinnee/ferretry/compare/v0.173.1...v0.174.0) (2026-08-10)

### Features

* **analytics:** configurable model pricing (recovered) ([#337](https://github.com/kirinnee/ferretry/issues/337)) ([cc7980b](https://github.com/kirinnee/ferretry/commit/cc7980b34209abe5df9de62bc2eeac9e018eb1f3))

## [0.173.1](https://github.com/kirinnee/ferretry/compare/v0.173.0...v0.173.1) (2026-08-10)

### Fixes

* **daemon:** preserve structured answer recovery ([#329](https://github.com/kirinnee/ferretry/issues/329), recovered) ([#346](https://github.com/kirinnee/ferretry/issues/346)) ([3271861](https://github.com/kirinnee/ferretry/commit/32718617f556e61ae3c8658347d8a6b2f566e039)), closes [#326](https://github.com/kirinnee/ferretry/issues/326) [#20](https://github.com/kirinnee/ferretry/issues/20)

## [0.173.0](https://github.com/kirinnee/ferretry/compare/v0.172.1...v0.173.0) (2026-08-10)

### Features

* **daemon:** agent-callable notifications ([#332](https://github.com/kirinnee/ferretry/issues/332)) ([a7f2805](https://github.com/kirinnee/ferretry/commit/a7f28054d8f849a2955c2d8a4140ef19cf58311c))

## [0.172.1](https://github.com/kirinnee/ferretry/compare/v0.172.0...v0.172.1) (2026-08-10)

### Fixes

* **catalog:** refuse relative project paths at the protocol boundary ([#342](https://github.com/kirinnee/ferretry/issues/342)) ([25d5509](https://github.com/kirinnee/ferretry/commit/25d5509a31c2d0cd43f0348f0fa8498336abf2ba))

## [0.172.0](https://github.com/kirinnee/ferretry/compare/v0.171.0...v0.172.0) (2026-08-10)

### Features

* **pwa:** add project detail core (#F116, recovered) ([#345](https://github.com/kirinnee/ferretry/issues/345)) ([9cc88e8](https://github.com/kirinnee/ferretry/commit/9cc88e886bcdca6553f6453326b8fb988245bf16)), closes [#F116](https://github.com/kirinnee/ferretry/issues/F116) [#F116](https://github.com/kirinnee/ferretry/issues/F116)

## [0.171.0](https://github.com/kirinnee/ferretry/compare/v0.170.0...v0.171.0) (2026-08-10)

### Features

* complete composer backlog rows 33, 39, and 49 ([#326](https://github.com/kirinnee/ferretry/issues/326)) ([7b9ce37](https://github.com/kirinnee/ferretry/commit/7b9ce379b12cab7e4442e91ab608b841868ff85e)), closes [#39](https://github.com/kirinnee/ferretry/issues/39) [#63](https://github.com/kirinnee/ferretry/issues/63)
* enforce closed schema maps ([#343](https://github.com/kirinnee/ferretry/issues/343)) ([9af5108](https://github.com/kirinnee/ferretry/commit/9af5108b371a68e8581841172ee0e86d81c0d4ee))
* **pwa:** complete the filesystem surface ([#333](https://github.com/kirinnee/ferretry/issues/333)) ([659cc2f](https://github.com/kirinnee/ferretry/commit/659cc2f908cb04fac215b531a8d282758f1660ea)), closes [#37](https://github.com/kirinnee/ferretry/issues/37) [#62](https://github.com/kirinnee/ferretry/issues/62)

## [0.170.0](https://github.com/kirinnee/ferretry/compare/v0.169.0...v0.170.0) (2026-08-10)

### Features

* **daemon:** deliver the replacement-start half of cross-harness handover ([#48](https://github.com/kirinnee/ferretry/issues/48), recovered) ([#341](https://github.com/kirinnee/ferretry/issues/341)) ([1b1b8cb](https://github.com/kirinnee/ferretry/commit/1b1b8cb984043b4aa1f85f954c528e471ebd0e06))

### Fixes

* **attention:** stop the Attention sheet answering the wrong item (recovered row-40 follow-ups) ([#340](https://github.com/kirinnee/ferretry/issues/340)) ([fbc83f3](https://github.com/kirinnee/ferretry/commit/fbc83f39b08b0325e4d9871efba30d794055126d)), closes [#336](https://github.com/kirinnee/ferretry/issues/336) [#336](https://github.com/kirinnee/ferretry/issues/336) [#335](https://github.com/kirinnee/ferretry/issues/335) [#336](https://github.com/kirinnee/ferretry/issues/336)

## [0.169.0](https://github.com/kirinnee/ferretry/compare/v0.168.0...v0.169.0) (2026-08-10)

### Features

* **pwa:** register projects from the browser ([#69](https://github.com/kirinnee/ferretry/issues/69)) ([#339](https://github.com/kirinnee/ferretry/issues/339)) ([5e43048](https://github.com/kirinnee/ferretry/commit/5e43048a3de366aead51fb252e69a37b43b86789))

## [0.168.0](https://github.com/kirinnee/ferretry/compare/v0.167.0...v0.168.0) (2026-08-10)

### Features

* **search:** complete bounded current-session search ([#322](https://github.com/kirinnee/ferretry/issues/322)) ([9d7db2b](https://github.com/kirinnee/ferretry/commit/9d7db2b72444793b07b2ef9c26166137601c26ae))

## [0.167.0](https://github.com/kirinnee/ferretry/compare/v0.166.0...v0.167.0) (2026-08-09)

### Features

* **attention:** add lifecycle action surfaces ([#336](https://github.com/kirinnee/ferretry/issues/336)) ([3b1fdaf](https://github.com/kirinnee/ferretry/commit/3b1fdafad27200aa19b15800d9f6cbe92630ee5c))
* **daemon:** mount session browser runtime ([#316](https://github.com/kirinnee/ferretry/issues/316)) ([d359fea](https://github.com/kirinnee/ferretry/commit/d359fead9f61a6a8b1443eafc0a849edf7be3d78))

## [0.166.0](https://github.com/kirinnee/ferretry/compare/v0.165.0...v0.166.0) (2026-08-09)

### Features

* add fleet cgroup controls ([#324](https://github.com/kirinnee/ferretry/issues/324)) ([357c478](https://github.com/kirinnee/ferretry/commit/357c47893ff7ab9f0c6fad2fa05523d33978567c))
* **pwa:** add bounded fy-render illustrations ([#327](https://github.com/kirinnee/ferretry/issues/327)) ([86dcbc8](https://github.com/kirinnee/ferretry/commit/86dcbc89742c923df0a8e4a7c87ef209518a3b27)), closes [#65](https://github.com/kirinnee/ferretry/issues/65) [#65](https://github.com/kirinnee/ferretry/issues/65) [#65](https://github.com/kirinnee/ferretry/issues/65) [#65](https://github.com/kirinnee/ferretry/issues/65) [#65](https://github.com/kirinnee/ferretry/issues/65) [#id](https://github.com/kirinnee/ferretry/issues/id)

### Fixes

* **tasks:** preserve completion provenance ([#330](https://github.com/kirinnee/ferretry/issues/330)) ([266ca32](https://github.com/kirinnee/ferretry/commit/266ca32bf26594ab334f727e9c1b2ef27cc90406))

## [0.165.0](https://github.com/kirinnee/ferretry/compare/v0.164.0...v0.165.0) (2026-08-07)

### Features

* **cli:** run the daemon from stable snapshots with per-snapshot GC roots and serialized lifecycle ([#323](https://github.com/kirinnee/ferretry/issues/323)) ([20cf7f8](https://github.com/kirinnee/ferretry/commit/20cf7f822affd487c04a3d7c39dfadf460b81ad6))
* **relay:** pair and stream across the relay, so a phone works from anywhere ([#325](https://github.com/kirinnee/ferretry/issues/325)) ([a3ad0e4](https://github.com/kirinnee/ferretry/commit/a3ad0e4271dd10beb0565b0c1a9e99010edfb73e)), closes [#v1](https://github.com/kirinnee/ferretry/issues/v1) [#v2](https://github.com/kirinnee/ferretry/issues/v2) [#v1](https://github.com/kirinnee/ferretry/issues/v1) [#v1](https://github.com/kirinnee/ferretry/issues/v1)

### Fixes

* **pwa:** harden current-session search interaction ([#321](https://github.com/kirinnee/ferretry/issues/321)) ([fa346ae](https://github.com/kirinnee/ferretry/commit/fa346ae52a58a845505d27245ac32cfa6d06eb7f))

## [0.164.0](https://github.com/kirinnee/ferretry/compare/v0.163.0...v0.164.0) (2026-08-06)

### Features

* **daemon:** authorize warden remedies at the route spine ([#315](https://github.com/kirinnee/ferretry/issues/315)) ([26754ce](https://github.com/kirinnee/ferretry/commit/26754ceeb27564b3c098833e51006b779107275c))
* **protocol:** add board task aggregate contract ([#320](https://github.com/kirinnee/ferretry/issues/320)) ([11b889e](https://github.com/kirinnee/ferretry/commit/11b889e722b3b652f442226bd708338627eda1d7))
* **pwa:** add global destination finder ([#318](https://github.com/kirinnee/ferretry/issues/318)) ([4389fa6](https://github.com/kirinnee/ferretry/commit/4389fa6d1390f753d7c053ce76c6cff3c199672f))

### Fixes

* **pwa:** key the access legend from the weights on screen ([#317](https://github.com/kirinnee/ferretry/issues/317)) ([7fe4806](https://github.com/kirinnee/ferretry/commit/7fe48066a301f1e143cc9825ff6dfeaad95a9bd6))
* **tasks:** bound fleet task-board reads ([#319](https://github.com/kirinnee/ferretry/issues/319)) ([fffbcda](https://github.com/kirinnee/ferretry/commit/fffbcdab5947e0372e5b4b38290a6f1c969c8579)), closes [#5](https://github.com/kirinnee/ferretry/issues/5)

## [0.163.0](https://github.com/kirinnee/ferretry/compare/v0.162.2...v0.163.0) (2026-08-06)

### Features

* **pwa:** tree-board and Skills reference actions ([#43](https://github.com/kirinnee/ferretry/issues/43)) ([#311](https://github.com/kirinnee/ferretry/issues/311)) ([df9d953](https://github.com/kirinnee/ferretry/commit/df9d9534c105b4479ea8b5644181d3145114ea11)), closes [#35](https://github.com/kirinnee/ferretry/issues/35)

## [0.162.2](https://github.com/kirinnee/ferretry/compare/v0.162.1...v0.162.2) (2026-08-06)

### Fixes

* **daemon:** govern remote project registration ([#313](https://github.com/kirinnee/ferretry/issues/313)) ([e0a1e72](https://github.com/kirinnee/ferretry/commit/e0a1e72f6f44a6e9cb8daa14b58bcca7b5804788))
* **relay:** compile one hosted directory default ([#312](https://github.com/kirinnee/ferretry/issues/312)) ([d436aa9](https://github.com/kirinnee/ferretry/commit/d436aa9e26710312f249f66510161c15cac77666))

## [0.162.1](https://github.com/kirinnee/ferretry/compare/v0.162.0...v0.162.1) (2026-08-06)

### Fixes

* **nix:** install git hooks reliably across linked worktrees ([#314](https://github.com/kirinnee/ferretry/issues/314)) ([27021e8](https://github.com/kirinnee/ferretry/commit/27021e8c477d9cc9a34f27615a28d0b08feef024)), closes [#283](https://github.com/kirinnee/ferretry/issues/283)

## [0.162.0](https://github.com/kirinnee/ferretry/compare/v0.161.0...v0.162.0) (2026-08-06)

### Features

* **daemon:** serve web push enrolment and a per-daemon VAPID key ([#302](https://github.com/kirinnee/ferretry/issues/302)) ([ee36220](https://github.com/kirinnee/ferretry/commit/ee362203f5381a1dcaf9383eb529f045dcbf20ec))

## [0.161.0](https://github.com/kirinnee/ferretry/compare/v0.160.4...v0.161.0) (2026-08-06)

### Features

* **validate:** add Wave A drift gates ([#308](https://github.com/kirinnee/ferretry/issues/308)) ([5ae3fb9](https://github.com/kirinnee/ferretry/commit/5ae3fb950a7d9f96516509fbdd6d6512dbf72c97))

## [0.160.4](https://github.com/kirinnee/ferretry/compare/v0.160.3...v0.160.4) (2026-08-06)

### Fixes

* finish pairing advertisement follow-ups ([#307](https://github.com/kirinnee/ferretry/issues/307)) ([bc80c76](https://github.com/kirinnee/ferretry/commit/bc80c7696af78539a0e2071340529a53b5f2bcd2))

## [0.160.3](https://github.com/kirinnee/ferretry/compare/v0.160.2...v0.160.3) (2026-08-06)

### Fixes

* stop advertising loopback pairing QR codes ([#306](https://github.com/kirinnee/ferretry/issues/306)) ([b781975](https://github.com/kirinnee/ferretry/commit/b781975108f638348116891b95e5f31e4e09513a))

## [0.160.2](https://github.com/kirinnee/ferretry/compare/v0.160.1...v0.160.2) (2026-08-05)

### Fixes

* resolve the conflict that shipped in docs/grants.md, and gate the marker class ([#300](https://github.com/kirinnee/ferretry/issues/300)) ([5411c56](https://github.com/kirinnee/ferretry/commit/5411c56983fd88c44d7cdb5303a39d1a41d089df)), closes [#295](https://github.com/kirinnee/ferretry/issues/295)

## [0.160.1](https://github.com/kirinnee/ferretry/compare/v0.160.0...v0.160.1) (2026-08-05)

### Fixes

* **daemon:** dial the advertised relay when none is configured ([#301](https://github.com/kirinnee/ferretry/issues/301)) ([d69072a](https://github.com/kirinnee/ferretry/commit/d69072a003f155393e5c4c36f31e85373fd0d009))

## [0.160.0](https://github.com/kirinnee/ferretry/compare/v0.159.1...v0.160.0) (2026-08-05)

### Features

* **pwa:** add daemon account and project pickers ([#297](https://github.com/kirinnee/ferretry/issues/297)) ([1748959](https://github.com/kirinnee/ferretry/commit/174895917ab5bbd278d8de65b9a327c1b6f2ca8b))

## [0.159.1](https://github.com/kirinnee/ferretry/compare/v0.159.0...v0.159.1) (2026-08-05)

### Fixes

* **pwa:** pass the daemon's own posture, and label the one-way door ([#296](https://github.com/kirinnee/ferretry/issues/296)) ([e109895](https://github.com/kirinnee/ferretry/commit/e109895f2c70eee3ce5009d5a7fdf75f0044f911))

## [0.159.0](https://github.com/kirinnee/ferretry/compare/v0.158.0...v0.159.0) (2026-08-05)

### Features

* **pwa:** add a device to one daemon from the browser ([#295](https://github.com/kirinnee/ferretry/issues/295)) ([0d0b883](https://github.com/kirinnee/ferretry/commit/0d0b883e4fa22584f66a7334e3d7442c50f61ff5))

## [0.158.0](https://github.com/kirinnee/ferretry/compare/v0.157.0...v0.158.0) (2026-08-05)

### Features

* **pwa:** a structurally varied theme catalogue ([#290](https://github.com/kirinnee/ferretry/issues/290)) ([3c0ce05](https://github.com/kirinnee/ferretry/commit/3c0ce05b26ff88107162c80ec4e166f5a0dbcc0d))

### Fixes

* **pwa:** stop a theme change cutting the app in half ([#294](https://github.com/kirinnee/ferretry/issues/294)) ([bc795c2](https://github.com/kirinnee/ferretry/commit/bc795c2ef4a0ba2d29a3341bf2ccf8ab9da3db72))

## [0.157.0](https://github.com/kirinnee/ferretry/compare/v0.156.0...v0.157.0) (2026-08-05)

### Features

* **daemon:** widening is a local act, and every refusal names its fix ([#292](https://github.com/kirinnee/ferretry/issues/292)) ([f62e444](https://github.com/kirinnee/ferretry/commit/f62e44497bccca8d3a2bfcd4b454e6da9087ad23)), closes [#289](https://github.com/kirinnee/ferretry/issues/289) [#289](https://github.com/kirinnee/ferretry/issues/289)

### Fixes

* **cli:** claim the state-home layout wherever Ferretry creates it ([#293](https://github.com/kirinnee/ferretry/issues/293)) ([008f1b9](https://github.com/kirinnee/ferretry/commit/008f1b98bc3f7d13bf997e20e212e4c168310ba4))

## [0.156.0](https://github.com/kirinnee/ferretry/compare/v0.155.0...v0.156.0) (2026-08-05)

### Features

* **history:** import foreign Claude and Codex transcripts ([#287](https://github.com/kirinnee/ferretry/issues/287)) ([13c52bb](https://github.com/kirinnee/ferretry/commit/13c52bbda25543417dbb1ae81fc425b1923bcd3e))

## [0.155.0](https://github.com/kirinnee/ferretry/compare/v0.154.1...v0.155.0) (2026-08-05)

### Features

* **daemon:** capability grants for callers that are not on this host ([#289](https://github.com/kirinnee/ferretry/issues/289)) ([a30c0bd](https://github.com/kirinnee/ferretry/commit/a30c0bde60b7c80dc5db083a5088aad7e105919a))

### Fixes

* **daemon:** render doctor impacts only when missing ([#291](https://github.com/kirinnee/ferretry/issues/291)) ([5b24b42](https://github.com/kirinnee/ferretry/commit/5b24b42afe18650beccc8ef78553390b7b3d96c9))

## [0.154.1](https://github.com/kirinnee/ferretry/compare/v0.154.0...v0.154.1) (2026-08-05)

### Fixes

* **daemon:** read the fleet manifest the CLI writes, and refuse the one it cannot ([#288](https://github.com/kirinnee/ferretry/issues/288)) ([a96ae6f](https://github.com/kirinnee/ferretry/commit/a96ae6f070101e20c61d91236d332f75f8e5475a))

## [0.154.0](https://github.com/kirinnee/ferretry/compare/v0.153.1...v0.154.0) (2026-08-05)

### Features

* **settings:** move daemon panels to a vertical rail ([#286](https://github.com/kirinnee/ferretry/issues/286)) ([8889707](https://github.com/kirinnee/ferretry/commit/8889707fc2b0e94475f515ef9ba8550fa9d0b411))

## [0.153.1](https://github.com/kirinnee/ferretry/compare/v0.153.0...v0.153.1) (2026-08-05)

### Fixes

* **fleet:** add first account to empty config ([#285](https://github.com/kirinnee/ferretry/issues/285)) ([94c6293](https://github.com/kirinnee/ferretry/commit/94c6293be44ec1e86936febbfdbded5a730988fe))

## [0.153.0](https://github.com/kirinnee/ferretry/compare/v0.152.2...v0.153.0) (2026-08-05)

### Features

* **fleet:** guide first account setup ([#284](https://github.com/kirinnee/ferretry/issues/284)) ([390867f](https://github.com/kirinnee/ferretry/commit/390867f80bf3c0f31df2dd6fd6bc7719a4111197))

## [0.152.2](https://github.com/kirinnee/ferretry/compare/v0.152.1...v0.152.2) (2026-08-05)

### Fixes

* **tasks:** parallelize fleet board reads ([#282](https://github.com/kirinnee/ferretry/issues/282)) ([37af20d](https://github.com/kirinnee/ferretry/commit/37af20d49c9b556e98d8049e4ae2551212e66849))

## [0.152.1](https://github.com/kirinnee/ferretry/compare/v0.152.0...v0.152.1) (2026-08-05)

### Fixes

* preserve commit hooks across worktrees ([#283](https://github.com/kirinnee/ferretry/issues/283)) ([5ed0c50](https://github.com/kirinnee/ferretry/commit/5ed0c50941f417b429b18428b6cf26099450b24e))

## [0.152.0](https://github.com/kirinnee/ferretry/compare/v0.151.1...v0.152.0) (2026-08-05)

### Features

* **settings:** add a resource limits surface ([#279](https://github.com/kirinnee/ferretry/issues/279)) ([f0c2488](https://github.com/kirinnee/ferretry/commit/f0c248838f69aefafedfcfcbaf2e4692bac84fed))

## [0.151.1](https://github.com/kirinnee/ferretry/compare/v0.151.0...v0.151.1) (2026-08-05)

### Fixes

* **nix:** derive install workspace graph ([#278](https://github.com/kirinnee/ferretry/issues/278)) ([d278119](https://github.com/kirinnee/ferretry/commit/d278119c11a1d00c030f486b57af531df4de6090))

## [0.151.0](https://github.com/kirinnee/ferretry/compare/v0.150.1...v0.151.0) (2026-08-05)

### Features

* answer structured questions end to end ([#277](https://github.com/kirinnee/ferretry/issues/277)) ([25e08aa](https://github.com/kirinnee/ferretry/commit/25e08aa2f78a99021a0f445968cf5bb095a2909c))

## [0.150.1](https://github.com/kirinnee/ferretry/compare/v0.150.0...v0.150.1) (2026-08-05)

### Fixes

* **stt:** close browser-only review gaps ([#274](https://github.com/kirinnee/ferretry/issues/274)) ([bb56587](https://github.com/kirinnee/ferretry/commit/bb56587bf8c980a4f50fe120044513b43298b3c5)), closes [#273](https://github.com/kirinnee/ferretry/issues/273)

## [0.150.0](https://github.com/kirinnee/ferretry/compare/v0.149.1...v0.150.0) (2026-08-05)

### Features

* **fleet:** configure the fleet from the UI, under host authority ([#276](https://github.com/kirinnee/ferretry/issues/276)) ([9b33c29](https://github.com/kirinnee/ferretry/commit/9b33c2953e228bb7d9c7eef947d0fea2e6385497))

## [0.149.1](https://github.com/kirinnee/ferretry/compare/v0.149.0...v0.149.1) (2026-08-05)

### Fixes

* **stt:** tighten dictation bounds and disclosure ([#275](https://github.com/kirinnee/ferretry/issues/275)) ([af4aa65](https://github.com/kirinnee/ferretry/commit/af4aa65b87cf86b71743e371687f023edffdb1e8))

## [0.149.0](https://github.com/kirinnee/ferretry/compare/v0.148.1...v0.149.0) (2026-08-05)

### Features

* add safe rich file previews ([#272](https://github.com/kirinnee/ferretry/issues/272)) ([dd782c5](https://github.com/kirinnee/ferretry/commit/dd782c51e6f2704d31f741df8a1a4bf8251199b8))

## [0.148.1](https://github.com/kirinnee/ferretry/compare/v0.148.0...v0.148.1) (2026-08-05)

### Fixes

* **pwa:** preserve mobile text selection ([#271](https://github.com/kirinnee/ferretry/issues/271)) ([a82650c](https://github.com/kirinnee/ferretry/commit/a82650cf051ea64b67fcd832d50f13e4e4dfb28e))

## [0.148.0](https://github.com/kirinnee/ferretry/compare/v0.147.0...v0.148.0) (2026-08-05)

### Features

* **daemon:** add encrypted attachment routes ([#268](https://github.com/kirinnee/ferretry/issues/268)) ([54d16df](https://github.com/kirinnee/ferretry/commit/54d16df7dcf26dd487229d54395c3c97381daa8a))

## [0.147.0](https://github.com/kirinnee/ferretry/compare/v0.146.0...v0.147.0) (2026-08-05)

### Features

* **pwa:** render warden report evidence readably ([#269](https://github.com/kirinnee/ferretry/issues/269)) ([b799103](https://github.com/kirinnee/ferretry/commit/b799103fa868de9a8ebd2417c00c42427282bdd9))

## [0.146.0](https://github.com/kirinnee/ferretry/compare/v0.145.0...v0.146.0) (2026-08-05)

### Features

* **pwa:** make each linked daemon a settings sub-tab ([#264](https://github.com/kirinnee/ferretry/issues/264)) ([11b5b62](https://github.com/kirinnee/ferretry/commit/11b5b62574102ed4497a18c9605621c6ad0a6dbf))

## [0.145.0](https://github.com/kirinnee/ferretry/compare/v0.144.0...v0.145.0) (2026-08-05)

### Features

* **pwa:** polish transcript density ([#267](https://github.com/kirinnee/ferretry/issues/267)) ([a5cb02d](https://github.com/kirinnee/ferretry/commit/a5cb02dec682afb91db13fc61c629c7d30612f5f))

### Fixes

* **pwa:** retire clear session command ([#266](https://github.com/kirinnee/ferretry/issues/266)) ([b8e0ee1](https://github.com/kirinnee/ferretry/commit/b8e0ee18340c2b2948010fc111615873c7ea2c80))

## [0.144.0](https://github.com/kirinnee/ferretry/compare/v0.143.0...v0.144.0) (2026-08-05)

### Features

* **pwa:** expand landing feature story ([#263](https://github.com/kirinnee/ferretry/issues/263)) ([0badb40](https://github.com/kirinnee/ferretry/commit/0badb40440381f85a61edcc3ad9cc92904ee13ab))
* **pwa:** mount composer runtime controls ([#256](https://github.com/kirinnee/ferretry/issues/256)) ([c073532](https://github.com/kirinnee/ferretry/commit/c07353244779b33dc3e176edc2052e15790d76b6))
* **pwa:** simplify lineage navigation ([#262](https://github.com/kirinnee/ferretry/issues/262)) ([95d156d](https://github.com/kirinnee/ferretry/commit/95d156dd59817ee512e4ea1a44f3d611cb1c7a4d))

### Fixes

* **pwa:** the Illegal invocation regression, the silent relay socket, and the green pill that lied ([#265](https://github.com/kirinnee/ferretry/issues/265)) ([defa8ff](https://github.com/kirinnee/ferretry/commit/defa8ff88403f5d8f3aa1c8682819476127db0ac)), closes [#235](https://github.com/kirinnee/ferretry/issues/235)

## [0.143.0](https://github.com/kirinnee/ferretry/compare/v0.142.0...v0.143.0) (2026-08-05)

### Features

* **pwa:** remote provider login by URL handoff ([#260](https://github.com/kirinnee/ferretry/issues/260)) ([e6cc51b](https://github.com/kirinnee/ferretry/commit/e6cc51b93904814e16c074f5d3cfb03a7f890cc0))
* **tasks:** add a Mark done control, enforced in the daemon ([#259](https://github.com/kirinnee/ferretry/issues/259)) ([f609e65](https://github.com/kirinnee/ferretry/commit/f609e65bb001bda1da0be8fa34c33af35d8da914))

### Fixes

* **nix:** link the relay workspace package into the compiled binaries ([#261](https://github.com/kirinnee/ferretry/issues/261)) ([183a298](https://github.com/kirinnee/ferretry/commit/183a2985499d0d37eecb79c43ca6a945e2f92235))

## [0.142.0](https://github.com/kirinnee/ferretry/compare/v0.141.0...v0.142.0) (2026-08-05)

### Features

* **daemon:** add a cross-platform browser worker ([#257](https://github.com/kirinnee/ferretry/issues/257)) ([289d0d8](https://github.com/kirinnee/ferretry/commit/289d0d806e2f325951c529d2dfcb2701a6572921))
* **fleet:** ship default assets a fresh account can run with ([#253](https://github.com/kirinnee/ferretry/issues/253)) ([f04986e](https://github.com/kirinnee/ferretry/commit/f04986e07eba1f00b4ba0af90ef1f608129aff1e))
* **pwa:** expand browser to full viewport ([#258](https://github.com/kirinnee/ferretry/issues/258)) ([79ecbaf](https://github.com/kirinnee/ferretry/commit/79ecbaf805da9c64dee3f3e006df590b0323c60c))

## [0.141.0](https://github.com/kirinnee/ferretry/compare/v0.140.1...v0.141.0) (2026-08-05)

### Features

* **fleet:** pool Claude and Codex history independently, and migrate what exists ([#255](https://github.com/kirinnee/ferretry/issues/255)) ([411f9bb](https://github.com/kirinnee/ferretry/commit/411f9bb5efb4488349e0fb87f7c6e326811ebf37)), closes [#F85](https://github.com/kirinnee/ferretry/issues/F85) [#F85](https://github.com/kirinnee/ferretry/issues/F85)

## [0.140.1](https://github.com/kirinnee/ferretry/compare/v0.140.0...v0.140.1) (2026-08-05)

### Fixes

* **cli:** remove the duplicated fleet health entry ([#254](https://github.com/kirinnee/ferretry/issues/254)) ([c551c5b](https://github.com/kirinnee/ferretry/commit/c551c5bcd931955b9834f228fa57215409a17e46))

## [0.140.0](https://github.com/kirinnee/ferretry/compare/v0.139.0...v0.140.0) (2026-08-05)

### Features

* **fleet:** know which accounts can actually complete a turn ([#252](https://github.com/kirinnee/ferretry/issues/252)) ([3c2d6c1](https://github.com/kirinnee/ferretry/commit/3c2d6c107b638cbb5e9d7719be16f9878247770b))

## [0.139.0](https://github.com/kirinnee/ferretry/compare/v0.138.0...v0.139.0) (2026-08-05)

### Features

* **daemon:** refresh fleet evidence unattended ([#250](https://github.com/kirinnee/ferretry/issues/250)) ([7f57c40](https://github.com/kirinnee/ferretry/commit/7f57c408f84a02334188bd923131d370cea233fb))
* **doctor:** report host dependencies ([#244](https://github.com/kirinnee/ferretry/issues/244)) ([fc4f80b](https://github.com/kirinnee/ferretry/commit/fc4f80bf56b662ab9d1ce0a76e9dd5f5b03c2533))

## [0.138.0](https://github.com/kirinnee/ferretry/compare/v0.137.0...v0.138.0) (2026-08-05)

### Features

* **daemon:** read quota from this host's own fleet, not from kfleet ([#251](https://github.com/kirinnee/ferretry/issues/251)) ([bef8afa](https://github.com/kirinnee/ferretry/commit/bef8afaa3ea68cf4acc95d0bce700deb3f49cc69))

## [0.137.0](https://github.com/kirinnee/ferretry/compare/v0.136.0...v0.137.0) (2026-08-05)

### Features

* **pwa:** add current-session file and task search ([#239](https://github.com/kirinnee/ferretry/issues/239)) ([69b72b6](https://github.com/kirinnee/ferretry/commit/69b72b68d5e3cfb484b64ddf91a9a62dd81ccdf8))

## [0.136.0](https://github.com/kirinnee/ferretry/compare/v0.135.0...v0.136.0) (2026-08-05)

### Features

* **secrets:** a daemon secret store agents use without ever holding one ([#245](https://github.com/kirinnee/ferretry/issues/245)) ([6bffba9](https://github.com/kirinnee/ferretry/commit/6bffba959a42f723128789e4ac9af7546c8767ad))

## [0.135.0](https://github.com/kirinnee/ferretry/compare/v0.134.0...v0.135.0) (2026-08-05)

### Features

* **attention:** enforce asymmetric dismissal authority ([#242](https://github.com/kirinnee/ferretry/issues/242)) ([5d3a0dc](https://github.com/kirinnee/ferretry/commit/5d3a0dca3bdca6779d933d23a780730d7b0fb025))
* **fleet:** report real Anthropic quota, from one probe both consumers share ([#247](https://github.com/kirinnee/ferretry/issues/247)) ([c51c046](https://github.com/kirinnee/ferretry/commit/c51c04637dcdfe20d93e0fccb573786a52e77466))

## [0.134.0](https://github.com/kirinnee/ferretry/compare/v0.133.0...v0.134.0) (2026-08-05)

### Features

* configure portable fleet environment per daemon ([#238](https://github.com/kirinnee/ferretry/issues/238)) ([7dd12fe](https://github.com/kirinnee/ferretry/commit/7dd12fee5cb32513f9df6ee59d8cc8ab19f345cc))

## [0.133.0](https://github.com/kirinnee/ferretry/compare/v0.132.0...v0.133.0) (2026-08-05)

### Features

* **fleet:** one browser approval per provider account, not per wrapper ([#240](https://github.com/kirinnee/ferretry/issues/240)) ([2522dcd](https://github.com/kirinnee/ferretry/commit/2522dcd4575f42f3df3c566bb4499dec90d638f4))

### Fixes

* **fleet:** let a first run create the fleet root ([#241](https://github.com/kirinnee/ferretry/issues/241)) ([aab7d8d](https://github.com/kirinnee/ferretry/commit/aab7d8d7e32f202036a02b3f407783f3366a2ea9))
* **pwa:** refuse ambiguous file references ([#243](https://github.com/kirinnee/ferretry/issues/243)) ([1ff99eb](https://github.com/kirinnee/ferretry/commit/1ff99eb0b164c8d23b119796d61cc21f80f17de1))

## [0.132.0](https://github.com/kirinnee/ferretry/compare/v0.131.0...v0.132.0) (2026-08-05)

### Features

* **daemon:** tell an operator whether any agent harness is ready ([#230](https://github.com/kirinnee/ferretry/issues/230)) ([0b58290](https://github.com/kirinnee/ferretry/commit/0b5829025c56639e6f3c88b43ab7356ecbba5666))
* **fleet:** map what stands between us and deleting kfleet, then close three of it ([#236](https://github.com/kirinnee/ferretry/issues/236)) ([bafb7c2](https://github.com/kirinnee/ferretry/commit/bafb7c286214d132d32dd089fe255bfded9515bb)), closes [#231](https://github.com/kirinnee/ferretry/issues/231)
* **pwa:** the browser half of the relay, so a phone can reach a daemon behind NAT ([#235](https://github.com/kirinnee/ferretry/issues/235)) ([bfe86c9](https://github.com/kirinnee/ferretry/commit/bfe86c96b29402d33bf9772131d03237bb380669))

## [0.131.0](https://github.com/kirinnee/ferretry/compare/v0.130.0...v0.131.0) (2026-08-05)

### Features

* **daemon:** mount fleet routes ([#237](https://github.com/kirinnee/ferretry/issues/237)) ([44684ea](https://github.com/kirinnee/ferretry/commit/44684ea302fe3b4f4e339784c8bcd1c1dbed1868))
* **pwa:** daemon-scoped settings, a Warden tab, and configurable Enter ([#234](https://github.com/kirinnee/ferretry/issues/234)) ([29a97f5](https://github.com/kirinnee/ferretry/commit/29a97f54f78912eeb07c77e17196cb92a53c115a))

## [0.130.0](https://github.com/kirinnee/ferretry/compare/v0.129.0...v0.130.0) (2026-08-05)

### Features

* **pwa:** add daemon fleet inventory surface ([#231](https://github.com/kirinnee/ferretry/issues/231)) ([d704ee4](https://github.com/kirinnee/ferretry/commit/d704ee436f6cb504c6cff9978324fe166534d154))
* **pwa:** make daemon scoping an enforced invariant ([#233](https://github.com/kirinnee/ferretry/issues/233)) ([f73e340](https://github.com/kirinnee/ferretry/commit/f73e3405e5dfc4aff461c19ed4e2a9f29e6b69df))
* **pwa:** the daemon needs a computer, so stop asking phones what they are ([#222](https://github.com/kirinnee/ferretry/issues/222)) ([4fffe63](https://github.com/kirinnee/ferretry/commit/4fffe63b4feceaed11ba57f1aa019a2ff1fb2189)), closes [#215](https://github.com/kirinnee/ferretry/issues/215)

## [0.129.0](https://github.com/kirinnee/ferretry/compare/v0.128.0...v0.129.0) (2026-08-04)

### Features

* add a durable Projects registry and hub ([#221](https://github.com/kirinnee/ferretry/issues/221)) ([9a41a08](https://github.com/kirinnee/ferretry/commit/9a41a089d1d4cf28726197f4464d2c0436f472f2))
* **daemon:** dial the rendezvous, so a phone can reach a daemon behind NAT ([#225](https://github.com/kirinnee/ferretry/issues/225)) ([02596a3](https://github.com/kirinnee/ferretry/commit/02596a31b4279f9e64c2aaac0d6ba08f160bf710))
* **pwa:** simplify the landing page to a StoryBrand arc ([#226](https://github.com/kirinnee/ferretry/issues/226)) ([8c84fc9](https://github.com/kirinnee/ferretry/commit/8c84fc9a21316091899dc2c9871e88d0e4478c1e))

## [0.128.0](https://github.com/kirinnee/ferretry/compare/v0.127.1...v0.128.0) (2026-08-04)

### Features

* **pwa:** split settings into sections and manage daemons ([#227](https://github.com/kirinnee/ferretry/issues/227)) ([2a3c269](https://github.com/kirinnee/ferretry/commit/2a3c26902d1be55207cbf75c0fa51ade40c3ec8d))

## [0.127.1](https://github.com/kirinnee/ferretry/compare/v0.127.0...v0.127.1) (2026-08-04)

### Fixes

* **daemon:** make a fresh install work, and say what it is doing ([#224](https://github.com/kirinnee/ferretry/issues/224)) ([f93a1ae](https://github.com/kirinnee/ferretry/commit/f93a1ae7e149e3840dfee96c65b1f95f036eac2e))

## [0.127.0](https://github.com/kirinnee/ferretry/compare/v0.126.0...v0.127.0) (2026-08-04)

### Features

* **pwa:** distinguish attention action kinds ([#219](https://github.com/kirinnee/ferretry/issues/219)) ([f0db384](https://github.com/kirinnee/ferretry/commit/f0db384952f25337f045e55c64fa7c9cac36195d))

### Fixes

* bind PWA fetch and clarify pairing ([#223](https://github.com/kirinnee/ferretry/issues/223)) ([cc3b762](https://github.com/kirinnee/ferretry/commit/cc3b762277397dda2f71e47b0e01d2df5b17e4db))
* **pwa:** stabilize terminal deck theme test ([#220](https://github.com/kirinnee/ferretry/issues/220)) ([5145741](https://github.com/kirinnee/ferretry/commit/5145741278497918d0430cbe67fb62e14801c57e))

## [0.126.0](https://github.com/kirinnee/ferretry/compare/v0.125.0...v0.126.0) (2026-08-04)

### Features

* **cli:** hold a Nix-store daemon against garbage collection ([#218](https://github.com/kirinnee/ferretry/issues/218)) ([3a55a53](https://github.com/kirinnee/ferretry/commit/3a55a5329f95d69fc4f69b8c5c74ad5618481cca))

## [0.125.0](https://github.com/kirinnee/ferretry/compare/v0.124.0...v0.125.0) (2026-08-04)

### Features

* **daemon:** add portable transcript digest ([#214](https://github.com/kirinnee/ferretry/issues/214)) ([1492c14](https://github.com/kirinnee/ferretry/commit/1492c14e5d28aa796b50ce8128217ced8fd6a16b))
* **pwa:** ask who does the setup before asking what the device is ([#215](https://github.com/kirinnee/ferretry/issues/215)) ([28b01c0](https://github.com/kirinnee/ferretry/commit/28b01c0c44f6206c4da57d8a6e5e7cac00ca5f9e))

## [0.124.0](https://github.com/kirinnee/ferretry/compare/v0.123.0...v0.124.0) (2026-08-04)

### Features

* **task-boards:** verify replacement authority before handoff ([#212](https://github.com/kirinnee/ferretry/issues/212)) ([5cb7901](https://github.com/kirinnee/ferretry/commit/5cb7901bfc1ac1588251916553a4d078d14f15ff))

### Fixes

* **daemon:** declare the log directory so a fresh machine can start the daemon ([#213](https://github.com/kirinnee/ferretry/issues/213)) ([07cede8](https://github.com/kirinnee/ferretry/commit/07cede8486aad2c954d40f572cbeded4cb275824))

## [0.123.0](https://github.com/kirinnee/ferretry/compare/v0.122.0...v0.123.0) (2026-08-04)

### Features

* **daemon:** ingest finished sessions into a queryable analytics store ([#209](https://github.com/kirinnee/ferretry/issues/209)) ([520dc46](https://github.com/kirinnee/ferretry/commit/520dc46c316fff210734c708f6ca6ad5ede5170e))
* **pwa:** one tab per file, and Pins and Attention out of the side-pane model ([#210](https://github.com/kirinnee/ferretry/issues/210)) ([820e5af](https://github.com/kirinnee/ferretry/commit/820e5af6baf12cf4608dc1aaacb715ac4c339712)), closes [#35](https://github.com/kirinnee/ferretry/issues/35) [#63](https://github.com/kirinnee/ferretry/issues/63) [#17](https://github.com/kirinnee/ferretry/issues/17) [#17](https://github.com/kirinnee/ferretry/issues/17) [#35](https://github.com/kirinnee/ferretry/issues/35) [#35](https://github.com/kirinnee/ferretry/issues/35)

### Fixes

* **pages:** do not let devshell chatter corrupt the relay origin ([#211](https://github.com/kirinnee/ferretry/issues/211)) ([9b68e21](https://github.com/kirinnee/ferretry/commit/9b68e216fd319f660f046e1fa6e14465dabc8f53))

## [0.122.0](https://github.com/kirinnee/ferretry/compare/v0.121.0...v0.122.0) (2026-08-04)

### Features

* **pwa:** onboarding asks what the device is, and the same machine stops scanning its own screen ([#207](https://github.com/kirinnee/ferretry/issues/207)) ([d03d4d2](https://github.com/kirinnee/ferretry/commit/d03d4d232776fbe250bc4fc150b158d7278cfdee))

## [0.121.0](https://github.com/kirinnee/ferretry/compare/v0.120.1...v0.121.0) (2026-08-04)

### Features

* **pwa:** co-control a session terminal with the agent that opened it ([#206](https://github.com/kirinnee/ferretry/issues/206)) ([a456a65](https://github.com/kirinnee/ferretry/commit/a456a65c43d36e7d1c9e8587e32b047fe99ffffe)), closes [#34](https://github.com/kirinnee/ferretry/issues/34) [#21](https://github.com/kirinnee/ferretry/issues/21) [#41](https://github.com/kirinnee/ferretry/issues/41)

## [0.120.1](https://github.com/kirinnee/ferretry/compare/v0.120.0...v0.120.1) (2026-08-04)

### Fixes

* **relay:** close hosted failure gaps ([#205](https://github.com/kirinnee/ferretry/issues/205)) ([0f49332](https://github.com/kirinnee/ferretry/commit/0f493329aac55e0863f717c146f4266615631c0b))

## [0.120.0](https://github.com/kirinnee/ferretry/compare/v0.119.0...v0.120.0) (2026-08-04)

### Features

* **pwa:** one reference standard everywhere — skills, references inside code, and one wired surface ([#203](https://github.com/kirinnee/ferretry/issues/203)) ([17bbf74](https://github.com/kirinnee/ferretry/commit/17bbf743b809a7e84d3a01a8ba5ef9f5475bcee0)), closes [#64](https://github.com/kirinnee/ferretry/issues/64) [#64](https://github.com/kirinnee/ferretry/issues/64)
* **relay:** ship a survivable hosted default ([#204](https://github.com/kirinnee/ferretry/issues/204)) ([2dd6f4f](https://github.com/kirinnee/ferretry/commit/2dd6f4f0d56d632dc2a67410803f1114aca8ff2e)), closes [#198](https://github.com/kirinnee/ferretry/issues/198) [#198](https://github.com/kirinnee/ferretry/issues/198) [#198](https://github.com/kirinnee/ferretry/issues/198) [#198](https://github.com/kirinnee/ferretry/issues/198) [#198](https://github.com/kirinnee/ferretry/issues/198) [#198](https://github.com/kirinnee/ferretry/issues/198)

## [0.119.0](https://github.com/kirinnee/ferretry/compare/v0.118.0...v0.119.0) (2026-08-04)

### Features

* **pwa:** resolve the relay origin at build time and disclose the live carrier ([#202](https://github.com/kirinnee/ferretry/issues/202)) ([f499fcb](https://github.com/kirinnee/ferretry/commit/f499fcb8fbe7b6f78f3244e5b4ee2ddee08f5ef0))

## [0.118.0](https://github.com/kirinnee/ferretry/compare/v0.117.0...v0.118.0) (2026-08-04)

### Features

* make the file browser work on macOS, and fail honestly where it cannot ([#201](https://github.com/kirinnee/ferretry/issues/201)) ([ea2eeea](https://github.com/kirinnee/ferretry/commit/ea2eeea2e18828b37070e2bdb3541badfa0d65bb))

## [0.117.0](https://github.com/kirinnee/ferretry/compare/v0.116.0...v0.117.0) (2026-08-04)

### Features

* **daemon:** migrate a session when its account runs out of tokens ([#200](https://github.com/kirinnee/ferretry/issues/200)) ([10b8ab6](https://github.com/kirinnee/ferretry/commit/10b8ab624d88506a045a84794dbf76cdeaa40fbd))
* **pwa:** addressable, session-scoped references for terminals and browser pages ([#199](https://github.com/kirinnee/ferretry/issues/199)) ([ef4794d](https://github.com/kirinnee/ferretry/commit/ef4794dce2f74ed66a0b0643433dbebceac69938))
* **pwa:** separate pairing and connection routes ([#196](https://github.com/kirinnee/ferretry/issues/196)) ([446b13d](https://github.com/kirinnee/ferretry/commit/446b13d7294bb5339ba81837a66e62348cbca48f))

## [0.116.0](https://github.com/kirinnee/ferretry/compare/v0.115.0...v0.116.0) (2026-08-04)

### Features

* **pwa:** rebuild onboarding around three entry paths ([#195](https://github.com/kirinnee/ferretry/issues/195)) ([255e1ac](https://github.com/kirinnee/ferretry/commit/255e1ac242510be24ed5456684d1428f96d76530))

## [0.115.0](https://github.com/kirinnee/ferretry/compare/v0.114.0...v0.115.0) (2026-08-04)

### Features

* **pwa:** assemble the session workspace ([#194](https://github.com/kirinnee/ferretry/issues/194)) ([567425b](https://github.com/kirinnee/ferretry/commit/567425be5077a68fc9ca6e19ae26e2493ca2d90c)), closes [#session-workspace](https://github.com/kirinnee/ferretry/issues/session-workspace)

## [0.114.0](https://github.com/kirinnee/ferretry/compare/v0.113.0...v0.114.0) (2026-08-04)

### Features

* **daemon:** make cost tracking report actual cost ([#191](https://github.com/kirinnee/ferretry/issues/191)) ([7e556a5](https://github.com/kirinnee/ferretry/commit/7e556a51500b6c667bc76d305af1014f843bd600))

## [0.113.0](https://github.com/kirinnee/ferretry/compare/v0.112.0...v0.113.0) (2026-08-04)

### Features

* **pwa:** make the setup screen sleek, visual and ADHD-friendly ([#193](https://github.com/kirinnee/ferretry/issues/193)) ([ffb0f99](https://github.com/kirinnee/ferretry/commit/ffb0f999464d6e4af29a705a3c1c6db5bdcc9bbb))

## [0.112.0](https://github.com/kirinnee/ferretry/compare/v0.111.0...v0.112.0) (2026-08-04)

### Features

* **daemon:** mint terminal stream tickets so a phone can open a terminal ([#189](https://github.com/kirinnee/ferretry/issues/189)) ([fee8557](https://github.com/kirinnee/ferretry/commit/fee8557a8ed392158b7f9765529c256d4eb83caf)), closes [#184](https://github.com/kirinnee/ferretry/issues/184)

### Fixes

* **daemon:** let a pane name itself, and refuse a cross-family migration ([#190](https://github.com/kirinnee/ferretry/issues/190)) ([a8cf4cd](https://github.com/kirinnee/ferretry/commit/a8cf4cdd98da39c756b59e5fa8060c63b5bdbc26))

## [0.111.0](https://github.com/kirinnee/ferretry/compare/v0.110.0...v0.111.0) (2026-08-04)

### Features

* **pwa:** add four-step onboarding ([#188](https://github.com/kirinnee/ferretry/issues/188)) ([5f26d78](https://github.com/kirinnee/ferretry/commit/5f26d78ac7830a8aa76ecff8a691fdab0487a6e5)), closes [#ferretry-portrait-gate](https://github.com/kirinnee/ferretry/issues/ferretry-portrait-gate) [#fy-portrait-gate](https://github.com/kirinnee/ferretry/issues/fy-portrait-gate)
* **relay:** end-to-end rendezvous over Workers and Durable Objects ([#187](https://github.com/kirinnee/ferretry/issues/187)) ([5bfd802](https://github.com/kirinnee/ferretry/commit/5bfd80233754f1d42eed24981ec4da22c99418d9))

## [0.110.0](https://github.com/kirinnee/ferretry/compare/v0.109.0...v0.110.0) (2026-08-03)

### Features

* **pwa:** rewrite landing agent OS pitch ([#185](https://github.com/kirinnee/ferretry/issues/185)) ([dfad55a](https://github.com/kirinnee/ferretry/commit/dfad55a7df55e3a64ad41c839380f0e72f31f0fd))

## [0.109.0](https://github.com/kirinnee/ferretry/compare/v0.108.1...v0.109.0) (2026-08-03)

### Features

* **daemon:** let a paired device authenticate a live socket ([#184](https://github.com/kirinnee/ferretry/issues/184)) ([d395332](https://github.com/kirinnee/ferretry/commit/d3953324c4f028784cdd81778ac86d4fd0dda4be))

## [0.108.1](https://github.com/kirinnee/ferretry/compare/v0.108.0...v0.108.1) (2026-08-03)

### Fixes

* **release:** ship daemon binary ([#183](https://github.com/kirinnee/ferretry/issues/183)) ([2056e0d](https://github.com/kirinnee/ferretry/commit/2056e0dd1613c465b90a0844c5e146066e26ae7a))

## [0.108.0](https://github.com/kirinnee/ferretry/compare/v0.107.0...v0.108.0) (2026-08-03)

### Features

* **pwa:** add static landing page ([#182](https://github.com/kirinnee/ferretry/issues/182)) ([d4cbd42](https://github.com/kirinnee/ferretry/commit/d4cbd42d8d78cfe725ee440f2f2b4dd873147f16))

## [0.107.0](https://github.com/kirinnee/ferretry/compare/v0.106.1...v0.107.0) (2026-08-03)

### Features

* **pwa:** install the Fleet Grid mark as the app's favicon, PWA icon and header mark ([#181](https://github.com/kirinnee/ferretry/issues/181)) ([e292ed4](https://github.com/kirinnee/ferretry/commit/e292ed4cce4635924cdfe8685127ba18543c9e2e))

## [0.106.1](https://github.com/kirinnee/ferretry/compare/v0.106.0...v0.106.1) (2026-08-03)

### Fixes

* **release:** push Gemfury packages to the kirinnee97 account ([#180](https://github.com/kirinnee/ferretry/issues/180)) ([0410c62](https://github.com/kirinnee/ferretry/commit/0410c629e01f82a85b7362e594ae71256c5a1a0e))

## [0.106.0](https://github.com/kirinnee/ferretry/compare/v0.105.0...v0.106.0) (2026-08-03)

### Features

* **cli:** pair a device with a QR in the terminal ([#179](https://github.com/kirinnee/ferretry/issues/179)) ([b2e8e38](https://github.com/kirinnee/ferretry/commit/b2e8e389fdb00b83a42144685598ccd4d580a686))

## [0.105.0](https://github.com/kirinnee/ferretry/compare/v0.104.0...v0.105.0) (2026-08-03)

### Features

* **daemon:** add secure device pairing ([#178](https://github.com/kirinnee/ferretry/issues/178)) ([6194413](https://github.com/kirinnee/ferretry/commit/6194413d390da03e87c1565affe478efc82d997c))

## [0.104.0](https://github.com/kirinnee/ferretry/compare/v0.103.1...v0.104.0) (2026-08-03)

### Features

* **pwa:** make pairing one action, scanned not pasted ([#177](https://github.com/kirinnee/ferretry/issues/177)) ([3c2e313](https://github.com/kirinnee/ferretry/commit/3c2e313089d240dd4013a7f4cfd4c60d8aa3b953))

## [0.103.1](https://github.com/kirinnee/ferretry/compare/v0.103.0...v0.103.1) (2026-08-03)

### Fixes

* **pages:** run wrangler through the devshell and create the project on first deploy ([#174](https://github.com/kirinnee/ferretry/issues/174)) ([940f4dd](https://github.com/kirinnee/ferretry/commit/940f4dddeaf744169c158a109c77cfb0b4dd3852)), closes [.#ci](https://github.com/kirinnee/./issues/ci)

## [0.103.0](https://github.com/kirinnee/ferretry/compare/v0.102.0...v0.103.0) (2026-08-03)

### Features

* **pwa:** deploy static app to pages ([#172](https://github.com/kirinnee/ferretry/issues/172)) ([fb3e13b](https://github.com/kirinnee/ferretry/commit/fb3e13b41a9f183e02946ebc346cd91410ed8955))

## [0.102.0](https://github.com/kirinnee/ferretry/compare/v0.101.0...v0.102.0) (2026-08-03)

### Features

* **pwa:** assemble the application root ([#173](https://github.com/kirinnee/ferretry/issues/173)) ([0381154](https://github.com/kirinnee/ferretry/commit/0381154edeae654965ffd8f5cc5e8d79d3e37f9b))

## [0.101.0](https://github.com/kirinnee/ferretry/compare/v0.100.0...v0.101.0) (2026-08-01)

### Features

* **pwa:** connect sessions and unified browser surfaces ([#170](https://github.com/kirinnee/ferretry/issues/170)) ([6a08139](https://github.com/kirinnee/ferretry/commit/6a08139fb101aeaf9b8c971b99f20363f831af07))

## [0.100.0](https://github.com/kirinnee/ferretry/compare/v0.99.0...v0.100.0) (2026-08-01)

### Features

* **daemon:** mount learning mining ([#168](https://github.com/kirinnee/ferretry/issues/168)) ([e45769b](https://github.com/kirinnee/ferretry/commit/e45769bf7c1df692eeacbaf9199be9ceb7d999ac))

## [0.99.0](https://github.com/kirinnee/ferretry/compare/v0.98.0...v0.99.0) (2026-08-01)

### Features

* **daemon:** serve attach and fleet events ([#167](https://github.com/kirinnee/ferretry/issues/167)) ([504626e](https://github.com/kirinnee/ferretry/commit/504626eafdfe3d738c9b31c771d4dca6feb154e9))

## [0.98.0](https://github.com/kirinnee/ferretry/compare/v0.97.0...v0.98.0) (2026-08-01)

### Features

* **daemon:** persist final frames and turn logs ([#166](https://github.com/kirinnee/ferretry/issues/166)) ([2a38d64](https://github.com/kirinnee/ferretry/commit/2a38d6490aefc910c197b288a4e2e9f0629778e2))

## [0.97.0](https://github.com/kirinnee/ferretry/compare/v0.96.0...v0.97.0) (2026-08-01)

### Features

* **cli:** add daemon-scoped operator reads ([#164](https://github.com/kirinnee/ferretry/issues/164)) ([d303ae4](https://github.com/kirinnee/ferretry/commit/d303ae4b0b7a423419b017ad5e927d92118ed660))

## [0.96.0](https://github.com/kirinnee/ferretry/compare/v0.95.0...v0.96.0) (2026-08-01)

### Features

* **daemon:** serve the warden sweep runtime and mount fleet supervision ([#163](https://github.com/kirinnee/ferretry/issues/163)) ([76e62eb](https://github.com/kirinnee/ferretry/commit/76e62eb98e34481b8d9f5749f1e9ee127fb2b1c6))

## [0.95.0](https://github.com/kirinnee/ferretry/compare/v0.94.0...v0.95.0) (2026-08-01)

### Features

* **daemon:** add terminal reap safety policy ([#156](https://github.com/kirinnee/ferretry/issues/156)) ([bad02f1](https://github.com/kirinnee/ferretry/commit/bad02f10a52f0c7e17c8e43d1b5f8a9676c46086))

## [0.94.0](https://github.com/kirinnee/ferretry/compare/v0.93.0...v0.94.0) (2026-08-01)

### Features

* **cli:** expose daemon capabilities ([#162](https://github.com/kirinnee/ferretry/issues/162)) ([88274e8](https://github.com/kirinnee/ferretry/commit/88274e8e88f89a2b9a058b3ed36f734ef7d0d0ee))
* **daemon:** mount scratch garbage collection ([#154](https://github.com/kirinnee/ferretry/issues/154)) ([e4726ee](https://github.com/kirinnee/ferretry/commit/e4726ee6ec9ca7527b76e63064b3493568b80e42))

## [0.93.0](https://github.com/kirinnee/ferretry/compare/v0.92.2...v0.93.0) (2026-08-01)

### Features

* **daemon:** wake a declared wait on a per-daemon monitor tick ([#161](https://github.com/kirinnee/ferretry/issues/161)) ([fe842eb](https://github.com/kirinnee/ferretry/commit/fe842ebcd6b014092df605e9e4d50e4d7191586e))

## [0.92.2](https://github.com/kirinnee/ferretry/compare/v0.92.1...v0.92.2) (2026-08-01)

### Fixes

* **daemon:** draw free callsigns uniformly ([#160](https://github.com/kirinnee/ferretry/issues/160)) ([8af35a7](https://github.com/kirinnee/ferretry/commit/8af35a7cf53adc14166bf5d5bf8e50d76cf6145b))

## [0.92.1](https://github.com/kirinnee/ferretry/compare/v0.92.0...v0.92.1) (2026-08-01)

### Fixes

* **daemon:** fail closed on damaged durable state ([#159](https://github.com/kirinnee/ferretry/issues/159)) ([3cf756b](https://github.com/kirinnee/ferretry/commit/3cf756bdcea6f8d52ccc06bdc1f1f6e6ae57df1f))

## [0.92.0](https://github.com/kirinnee/ferretry/compare/v0.91.0...v0.92.0) (2026-08-01)

### Features

* **daemon:** confine the session working-tree read by descriptor ([#158](https://github.com/kirinnee/ferretry/issues/158)) ([19b3607](https://github.com/kirinnee/ferretry/commit/19b36075317cb28c90b3c61bc9296a711335c135)), closes [#150](https://github.com/kirinnee/ferretry/issues/150)

## [0.91.0](https://github.com/kirinnee/ferretry/compare/v0.90.2...v0.91.0) (2026-08-01)

### Features

* **daemon:** record session transcript provenance and mount the reader ([#152](https://github.com/kirinnee/ferretry/issues/152)) ([e871482](https://github.com/kirinnee/ferretry/commit/e871482c8c9b84f4bb689138b555139a81d4137a))
* **daemon:** serve send and interrupt, and end a peer's declared wait ([#153](https://github.com/kirinnee/ferretry/issues/153)) ([01beebe](https://github.com/kirinnee/ferretry/commit/01beebea83b33d65a89aac93cf35d2efd7cbd240))

## [0.90.2](https://github.com/kirinnee/ferretry/compare/v0.90.1...v0.90.2) (2026-08-01)

### Fixes

* **daemon:** bound initial attachment decoding ([#150](https://github.com/kirinnee/ferretry/issues/150)) ([148550d](https://github.com/kirinnee/ferretry/commit/148550d1afa1c301439f740bfc78658514084fab))
* **daemon:** preserve observed model in migration windows ([#151](https://github.com/kirinnee/ferretry/issues/151)) ([ce453d0](https://github.com/kirinnee/ferretry/commit/ce453d0839a856a215b9a8b329435dde1e059e93))

## [0.90.1](https://github.com/kirinnee/ferretry/compare/v0.90.0...v0.90.1) (2026-08-01)

### Fixes

* **daemon:** release the speech worker when it goes idle ([#149](https://github.com/kirinnee/ferretry/issues/149)) ([fcede99](https://github.com/kirinnee/ferretry/commit/fcede9927a5bbdb70598b59c549bfa39187a22f2))

## [0.90.0](https://github.com/kirinnee/ferretry/compare/v0.89.0...v0.90.0) (2026-08-01)

### Features

* **daemon:** prove a turn reached the pane, and map the tmux/browser/stt gaps ([#147](https://github.com/kirinnee/ferretry/issues/147)) ([f5a8a71](https://github.com/kirinnee/ferretry/commit/f5a8a71e53b550c8c8e3bda633c27537620446e3))
* **daemon:** serve the session signal surface ([#145](https://github.com/kirinnee/ferretry/issues/145)) ([33c41fd](https://github.com/kirinnee/ferretry/commit/33c41fd400034259dc5a54a3db5c7d5a9c31399f))
* **pwa:** hold live clock during selection ([#143](https://github.com/kirinnee/ferretry/issues/143)) ([adb5f34](https://github.com/kirinnee/ferretry/commit/adb5f3412880eab396678aed73ddf3edf8311a9a))
* **pwa:** port composer autocomplete providers ([#146](https://github.com/kirinnee/ferretry/issues/146)) ([833dd55](https://github.com/kirinnee/ferretry/commit/833dd5598b1526f35ac710c01f43ddb701a56af4))

## [0.89.0](https://github.com/kirinnee/ferretry/compare/v0.88.0...v0.89.0) (2026-08-01)

### Features

* **pwa:** port sessions dashboard and migration sheets ([#144](https://github.com/kirinnee/ferretry/issues/144)) ([c316918](https://github.com/kirinnee/ferretry/commit/c316918616c040504bdd18f0942969f631f8d2f5))

## [0.88.0](https://github.com/kirinnee/ferretry/compare/v0.87.0...v0.88.0) (2026-08-01)

### Features

* **pwa:** port thinking indicator ([#141](https://github.com/kirinnee/ferretry/issues/141)) ([afb88db](https://github.com/kirinnee/ferretry/commit/afb88db3ede25d1e68acf2bb3144dfe38e95929f))

## [0.87.0](https://github.com/kirinnee/ferretry/compare/v0.86.0...v0.87.0) (2026-08-01)

### Features

* **pwa:** port the skills, usage and project-scope surfaces ([#142](https://github.com/kirinnee/ferretry/issues/142)) ([653d20d](https://github.com/kirinnee/ferretry/commit/653d20ddd5c126d70a9ecf38e85d6d39781307f4)), closes [#135](https://github.com/kirinnee/ferretry/issues/135) [#135](https://github.com/kirinnee/ferretry/issues/135)

## [0.86.0](https://github.com/kirinnee/ferretry/compare/v0.85.0...v0.86.0) (2026-08-01)

### Features

* **pwa:** port the Files tab, attachments, the terminal pane and the in-app browser ([#137](https://github.com/kirinnee/ferretry/issues/137)) ([60fb362](https://github.com/kirinnee/ferretry/commit/60fb36229c84ad1e84ac264cfcedd4715fd59d12)), closes [#123](https://github.com/kirinnee/ferretry/issues/123) [#127](https://github.com/kirinnee/ferretry/issues/127)

## [0.85.0](https://github.com/kirinnee/ferretry/compare/v0.84.0...v0.85.0) (2026-08-01)

### Features

* **daemon:** add atomic warden report writes ([#138](https://github.com/kirinnee/ferretry/issues/138)) ([a1cf683](https://github.com/kirinnee/ferretry/commit/a1cf683fe8f7ba5e1e1525d7b91d09905b5a8a22))
* **pwa:** port the runtime controls, the agent sidebar and the chat page model ([#140](https://github.com/kirinnee/ferretry/issues/140)) ([b997c84](https://github.com/kirinnee/ferretry/commit/b997c849daeee5b257a72339f229056da6c4652d)), closes [#129](https://github.com/kirinnee/ferretry/issues/129)

### Fixes

* **pwa:** distinguish missing warden reports ([#139](https://github.com/kirinnee/ferretry/issues/139)) ([19bae20](https://github.com/kirinnee/ferretry/commit/19bae20c6f70c9f9718d9f33414dcb9356b0900d))

## [0.84.0](https://github.com/kirinnee/ferretry/compare/v0.83.0...v0.84.0) (2026-08-01)

### Features

* **daemon:** serve skills and project catalogs ([#136](https://github.com/kirinnee/ferretry/issues/136)) ([e342573](https://github.com/kirinnee/ferretry/commit/e3425733f520e25d8444a22d2dec96a2adb38647))

## [0.83.0](https://github.com/kirinnee/ferretry/compare/v0.82.0...v0.83.0) (2026-08-01)

### Features

* **pwa:** port lineage and harden session analytics ([#135](https://github.com/kirinnee/ferretry/issues/135)) ([0e036a5](https://github.com/kirinnee/ferretry/commit/0e036a58b76d10f390377abbae80805103dff7c3))

## [0.82.0](https://github.com/kirinnee/ferretry/compare/v0.81.0...v0.82.0) (2026-08-01)

### Features

* **pwa:** port the dictation UI, daemon-bound ([#134](https://github.com/kirinnee/ferretry/issues/134)) ([209ea05](https://github.com/kirinnee/ferretry/commit/209ea05af366e2e7fedf0f54dae396957d96933b)), closes [#126](https://github.com/kirinnee/ferretry/issues/126)
* **pwa:** port visual viewport and density hooks ([#133](https://github.com/kirinnee/ferretry/issues/133)) ([7fe9708](https://github.com/kirinnee/ferretry/commit/7fe970820e0d002eec8183bae2b07602f06b4678))

## [0.81.0](https://github.com/kirinnee/ferretry/compare/v0.80.0...v0.81.0) (2026-08-01)

### Features

* **pwa:** port browser, analytics, and learning surfaces ([#132](https://github.com/kirinnee/ferretry/issues/132)) ([f4f3884](https://github.com/kirinnee/ferretry/commit/f4f3884d855ff2cb03d3f4a5c603c21b63eb7fe3))

## [0.80.0](https://github.com/kirinnee/ferretry/compare/v0.79.0...v0.80.0) (2026-08-01)

### Features

* **pwa:** port browser interaction hooks ([#131](https://github.com/kirinnee/ferretry/issues/131)) ([b1a9bc4](https://github.com/kirinnee/ferretry/commit/b1a9bc4962b91a875c71553c8f8fc918c8857114))
* **pwa:** port the chat surface machinery — markdown, references, quoting, system blocks ([#129](https://github.com/kirinnee/ferretry/issues/129)) ([463b9e5](https://github.com/kirinnee/ferretry/commit/463b9e521c5471d095903994c67dc9ee25134bd8))

## [0.79.0](https://github.com/kirinnee/ferretry/compare/v0.78.0...v0.79.0) (2026-08-01)

### Features

* **pwa:** port lineage safety primitives ([#130](https://github.com/kirinnee/ferretry/issues/130)) ([18b717d](https://github.com/kirinnee/ferretry/commit/18b717d31e9e41206007580be127bc12bee0f0a2))

## [0.78.0](https://github.com/kirinnee/ferretry/compare/v0.77.0...v0.78.0) (2026-08-01)

### Features

* **pwa:** add attachment contracts ([#127](https://github.com/kirinnee/ferretry/issues/127)) ([a480135](https://github.com/kirinnee/ferretry/commit/a4801351084d22a5cbaa48f964f60b6cd47b39c4))
* **pwa:** add daemon-scoped settings page ([#128](https://github.com/kirinnee/ferretry/issues/128)) ([6aaaa39](https://github.com/kirinnee/ferretry/commit/6aaaa3955382cdfa469d566e39a957ad6587dc9d))
* **pwa:** port the dictation and speech-to-text subsystem, daemon-bound ([#126](https://github.com/kirinnee/ferretry/issues/126)) ([732e957](https://github.com/kirinnee/ferretry/commit/732e957cf8ab65fd007d830ba487e5ff44edff40)), closes [#32](https://github.com/kirinnee/ferretry/issues/32)

## [0.77.0](https://github.com/kirinnee/ferretry/compare/v0.76.0...v0.77.0) (2026-08-01)

### Features

* **pwa:** add daemon-scoped new session page ([#125](https://github.com/kirinnee/ferretry/issues/125)) ([ffdbe5a](https://github.com/kirinnee/ferretry/commit/ffdbe5a46ea83d35b58e4123fdf5a7be3ff696ff))

## [0.76.0](https://github.com/kirinnee/ferretry/compare/v0.75.0...v0.76.0) (2026-08-01)

### Features

* **pwa:** port daemon-scoped files tree foundation ([#123](https://github.com/kirinnee/ferretry/issues/123)) ([56be222](https://github.com/kirinnee/ferretry/commit/56be222755eb7d9511703431a5a9927cde59adef))
* **pwa:** port the fleet grouping, task projections and fleet-view hook ([#124](https://github.com/kirinnee/ferretry/issues/124)) ([d4c4393](https://github.com/kirinnee/ferretry/commit/d4c4393afd3ebfb0ba91281bd6ca4033458006fe))

## [0.75.0](https://github.com/kirinnee/ferretry/compare/v0.74.0...v0.75.0) (2026-08-01)

### Features

* **pwa:** add daemon-scoped pin and attention hooks ([#122](https://github.com/kirinnee/ferretry/issues/122)) ([461da82](https://github.com/kirinnee/ferretry/commit/461da823095ec2ab29898df9e4da2b3c5132a52d))

## [0.74.0](https://github.com/kirinnee/ferretry/compare/v0.73.0...v0.74.0) (2026-08-01)

### Features

* **pwa:** add warden attention surface ([#121](https://github.com/kirinnee/ferretry/issues/121)) ([f89e835](https://github.com/kirinnee/ferretry/commit/f89e8355b0759275367d052df05caa4fdc7fd505))

## [0.73.0](https://github.com/kirinnee/ferretry/compare/v0.72.0...v0.73.0) (2026-08-01)

### Features

* **daemon:** request the child grant a --board-access start asks for ([#120](https://github.com/kirinnee/ferretry/issues/120)) ([c6854c2](https://github.com/kirinnee/ferretry/commit/c6854c264569384d86161b38ba004c35c4835d49))
* **pwa:** paint markdown syntax behind the composer, and port its trigger engine ([#119](https://github.com/kirinnee/ferretry/issues/119)) ([1c3becc](https://github.com/kirinnee/ferretry/commit/1c3becc674a985a53e6180733c9a294c78a9a807))

## [0.72.0](https://github.com/kirinnee/ferretry/compare/v0.71.0...v0.72.0) (2026-08-01)

### Features

* **pwa:** scope attachment blob cache by daemon ([#118](https://github.com/kirinnee/ferretry/issues/118)) ([217ee18](https://github.com/kirinnee/ferretry/commit/217ee18eda178db93d57475d98a7daea92d258ed))

## [0.71.0](https://github.com/kirinnee/ferretry/compare/v0.70.0...v0.71.0) (2026-08-01)

### Features

* **pwa:** port the send ledger's transcript row ([#117](https://github.com/kirinnee/ferretry/issues/117)) ([3147e7f](https://github.com/kirinnee/ferretry/commit/3147e7f902787907899eb823528c7df9e7adac46))

## [0.70.0](https://github.com/kirinnee/ferretry/compare/v0.69.0...v0.70.0) (2026-08-01)

### Features

* **pwa:** add daemon pairing screen ([#116](https://github.com/kirinnee/ferretry/issues/116)) ([5d049d9](https://github.com/kirinnee/ferretry/commit/5d049d93891b950d693e321096861ea303118396))

## [0.69.0](https://github.com/kirinnee/ferretry/compare/v0.68.0...v0.69.0) (2026-08-01)

### Features

* **daemon:** mount the dictation surface, and stop the invocation gate matching a field name inside a string ([#114](https://github.com/kirinnee/ferretry/issues/114)) ([2cf3ec7](https://github.com/kirinnee/ferretry/commit/2cf3ec7f83aa983468afe92671dfdf985eea9e34))
* **pwa:** port the transcript's tool runs ([#115](https://github.com/kirinnee/ferretry/issues/115)) ([edd53e9](https://github.com/kirinnee/ferretry/commit/edd53e9c3e352c5bb019418dec6b28e3a2e8377f))

## [0.68.0](https://github.com/kirinnee/ferretry/compare/v0.67.0...v0.68.0) (2026-08-01)

### Features

* **pwa:** port the fleet navigation rail ([#113](https://github.com/kirinnee/ferretry/issues/113)) ([46bb127](https://github.com/kirinnee/ferretry/commit/46bb127b277c93b0120eed5317d498142acc3e8f))
* **pwa:** render task name context ([#112](https://github.com/kirinnee/ferretry/issues/112)) ([390fcc3](https://github.com/kirinnee/ferretry/commit/390fcc351bfbeffdacc849c17faf1e7b33705177))

## [0.67.0](https://github.com/kirinnee/ferretry/compare/v0.66.0...v0.67.0) (2026-08-01)

### Features

* **pwa:** add daemon-scoped notification data layer ([#111](https://github.com/kirinnee/ferretry/issues/111)) ([16b1a6d](https://github.com/kirinnee/ferretry/commit/16b1a6dc8eb0864883eb5ba615165b7e45b514f7))

## [0.66.0](https://github.com/kirinnee/ferretry/compare/v0.65.0...v0.66.0) (2026-08-01)

### Features

* **daemon:** resolve a task's assignee by the teammate name a human typed ([#110](https://github.com/kirinnee/ferretry/issues/110)) ([40e1537](https://github.com/kirinnee/ferretry/commit/40e1537e6c89e6147f4dee6d88fdfef94f9a79b6)), closes [#5](https://github.com/kirinnee/ferretry/issues/5) [#5](https://github.com/kirinnee/ferretry/issues/5)
* **pwa:** add dictation shortcut settings ([#109](https://github.com/kirinnee/ferretry/issues/109)) ([f0c5c91](https://github.com/kirinnee/ferretry/commit/f0c5c916408ce86a9b048ea208f83653695826e5))
* **pwa:** port the sidebar's destructive path — row menu, gesture, bulk stop confirmation ([#108](https://github.com/kirinnee/ferretry/issues/108)) ([2b67e53](https://github.com/kirinnee/ferretry/commit/2b67e5371972c3161afb473b690e087f8a7c5656))

## [0.65.0](https://github.com/kirinnee/ferretry/compare/v0.64.0...v0.65.0) (2026-08-01)

### Features

* **daemon:** mount the human browser-login window ([#106](https://github.com/kirinnee/ferretry/issues/106)) ([2ab7816](https://github.com/kirinnee/ferretry/commit/2ab781693b772e32b654883624b47d2d01761ea7)), closes [#15](https://github.com/kirinnee/ferretry/issues/15)

### Fixes

* **pwa:** preserve learning proposal controls ([#107](https://github.com/kirinnee/ferretry/issues/107)) ([c5dd85b](https://github.com/kirinnee/ferretry/commit/c5dd85b0bfc4e00a3d30aa953156196e15016708))

## [0.64.0](https://github.com/kirinnee/ferretry/compare/v0.63.1...v0.64.0) (2026-08-01)

### Features

* **pwa:** add daemon-scoped pins board ([#105](https://github.com/kirinnee/ferretry/issues/105)) ([685cf3d](https://github.com/kirinnee/ferretry/commit/685cf3d0759491b90254de49446bfbd0e2c2d65e))

## [0.63.1](https://github.com/kirinnee/ferretry/compare/v0.63.0...v0.63.1) (2026-08-01)

### Fixes

* **pwa:** reset transcript state per daemon ([#104](https://github.com/kirinnee/ferretry/issues/104)) ([26481fc](https://github.com/kirinnee/ferretry/commit/26481fc60d93348c8008b5652e019bf6ecd34b19))

## [0.63.0](https://github.com/kirinnee/ferretry/compare/v0.62.0...v0.63.0) (2026-08-01)

### Features

* **pwa:** add pins ledger trigger ([#103](https://github.com/kirinnee/ferretry/issues/103)) ([77350a1](https://github.com/kirinnee/ferretry/commit/77350a186b1337abe6fbccd770f56775ee62f704))

## [0.62.0](https://github.com/kirinnee/ferretry/compare/v0.61.0...v0.62.0) (2026-08-01)

### Features

* **daemon:** mount the task board membership lifecycle ([#102](https://github.com/kirinnee/ferretry/issues/102)) ([d3622b9](https://github.com/kirinnee/ferretry/commit/d3622b9c9bfab712588f4b52f8483f63e0b950cb))

## [0.61.0](https://github.com/kirinnee/ferretry/compare/v0.60.0...v0.61.0) (2026-07-31)

### Features

* **pwa:** port session task projections ([#101](https://github.com/kirinnee/ferretry/issues/101)) ([345df1f](https://github.com/kirinnee/ferretry/commit/345df1ff48480521e09acb7049773a3be08ce564))

## [0.60.0](https://github.com/kirinnee/ferretry/compare/v0.59.0...v0.60.0) (2026-07-31)

### Features

* **pwa:** port the agent sidebar's action, stop-scope and decision model ([#99](https://github.com/kirinnee/ferretry/issues/99)) ([59efa03](https://github.com/kirinnee/ferretry/commit/59efa037d4f3fe0b2c3e0ab05a82d8c354d887d7))

### Fixes

* **pwa:** keep remote browser source text-safe ([#100](https://github.com/kirinnee/ferretry/issues/100)) ([f330f2f](https://github.com/kirinnee/ferretry/commit/f330f2f47b9028e9fcae8c5fd801f1e24222f931))
* **pwa:** keep remote browser source text-safe ([#98](https://github.com/kirinnee/ferretry/issues/98)) ([9679da4](https://github.com/kirinnee/ferretry/commit/9679da49068a3b3b06dea649483c949507d22edf))

## [0.59.0](https://github.com/kirinnee/ferretry/compare/v0.58.0...v0.59.0) (2026-07-31)

### Features

* **pwa:** add notification settings surface ([#96](https://github.com/kirinnee/ferretry/issues/96)) ([73c61d1](https://github.com/kirinnee/ferretry/commit/73c61d147bf2e71440c3ed16dc7f30648c49425d))

## [0.58.0](https://github.com/kirinnee/ferretry/compare/v0.57.0...v0.58.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped data layer ([#97](https://github.com/kirinnee/ferretry/issues/97)) ([40f5f5f](https://github.com/kirinnee/ferretry/commit/40f5f5f8c40b85b377fba818a9f8c8ce2fba620a))
* **pwa:** make the remote browser drivable — chrome, daemon-scoped state, and input ([#95](https://github.com/kirinnee/ferretry/issues/95)) ([1df3282](https://github.com/kirinnee/ferretry/commit/1df3282ce6a33dfe59e948b0fdf36f41d18080ea))

## [0.57.0](https://github.com/kirinnee/ferretry/compare/v0.56.0...v0.57.0) (2026-07-31)

### Features

* **pwa:** add attention ledger ([#91](https://github.com/kirinnee/ferretry/issues/91)) ([876e4d4](https://github.com/kirinnee/ferretry/commit/876e4d42552653bd6774b7c095c9b2e5e6127623))
* **pwa:** port the command palette ([#92](https://github.com/kirinnee/ferretry/issues/92)) ([d74f741](https://github.com/kirinnee/ferretry/commit/d74f7410ebffe20b72e57f3bfd41273eb70fc28a))

### Fixes

* **daemon:** bound git runner timeouts ([#94](https://github.com/kirinnee/ferretry/issues/94)) ([1ec9d2e](https://github.com/kirinnee/ferretry/commit/1ec9d2e9867ac58d2c41ab0f4f0d966311abc91e))

## [0.56.0](https://github.com/kirinnee/ferretry/compare/v0.55.0...v0.56.0) (2026-07-31)

### Features

* **daemon:** hand a started agent the files its opening message attached ([#88](https://github.com/kirinnee/ferretry/issues/88)) ([97b93f1](https://github.com/kirinnee/ferretry/commit/97b93f12b9ef49484850eb6294df79393895d4a6)), closes [#12](https://github.com/kirinnee/ferretry/issues/12) [#13](https://github.com/kirinnee/ferretry/issues/13)
* **daemon:** mint a per-session credential and carry it through the tmux launch seam ([#89](https://github.com/kirinnee/ferretry/issues/89)) ([ebcdd2f](https://github.com/kirinnee/ferretry/commit/ebcdd2f496b2556a67640cac3515cf8a25612f73)), closes [#5](https://github.com/kirinnee/ferretry/issues/5)
* **pwa:** add daemon-bound global analytics ([#87](https://github.com/kirinnee/ferretry/issues/87)) ([5fda1b4](https://github.com/kirinnee/ferretry/commit/5fda1b45d279418516228e549d2b53cf1ac55315))
* **pwa:** add encrypted attachment unlock prompt ([#90](https://github.com/kirinnee/ferretry/issues/90)) ([0f552b1](https://github.com/kirinnee/ferretry/commit/0f552b1217ad4129bc3b2994650ad22ee83e0a55))
* **pwa:** port the theme picker and its preference model ([#86](https://github.com/kirinnee/ferretry/issues/86)) ([62aadcd](https://github.com/kirinnee/ferretry/commit/62aadcdfbeea141559ad29a8bfc1be53cb3c97f8))

### Fixes

* **pwa:** give the query-starter row a role its aria-label supports ([575c6f0](https://github.com/kirinnee/ferretry/commit/575c6f079f039272b92cfcee5c3f47441043c1ab))

## [0.55.0](https://github.com/kirinnee/ferretry/compare/v0.54.0...v0.55.0) (2026-07-31)

### Features

* **pwa:** add structured question form ([#84](https://github.com/kirinnee/ferretry/issues/84)) ([797167e](https://github.com/kirinnee/ferretry/commit/797167e198b89d2e339b1103b7255fd1ca099ea7))
* **pwa:** add task dependency graph ([#85](https://github.com/kirinnee/ferretry/issues/85)) ([0b346e4](https://github.com/kirinnee/ferretry/commit/0b346e45704b58fd0e29bbb0e351f62494b2258d))

## [0.54.0](https://github.com/kirinnee/ferretry/compare/v0.53.0...v0.54.0) (2026-07-31)

### Features

* **pwa:** add learning status header ([#76](https://github.com/kirinnee/ferretry/issues/76)) ([41247ca](https://github.com/kirinnee/ferretry/commit/41247ca2e695b7a34beb84e47df32e0dbebf87d9))

## [0.53.0](https://github.com/kirinnee/ferretry/compare/v0.52.0...v0.53.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped data foundations ([#82](https://github.com/kirinnee/ferretry/issues/82)) ([b3794b7](https://github.com/kirinnee/ferretry/commit/b3794b731ae4d27ea86d091b6be2cc0ed459594b)), closes [#48](https://github.com/kirinnee/ferretry/issues/48) [#login](https://github.com/kirinnee/ferretry/issues/login) [#login](https://github.com/kirinnee/ferretry/issues/login)

## [0.52.0](https://github.com/kirinnee/ferretry/compare/v0.51.0...v0.52.0) (2026-07-31)

### Features

* **pwa:** show composer quota ([#83](https://github.com/kirinnee/ferretry/issues/83)) ([f6d2daf](https://github.com/kirinnee/ferretry/commit/f6d2daf29c51da9808c292f4def5e99335314c49))

## [0.51.0](https://github.com/kirinnee/ferretry/compare/v0.50.0...v0.51.0) (2026-07-31)

### Features

* **pwa:** join optimistic sends to the durable ledger ([#81](https://github.com/kirinnee/ferretry/issues/81)) ([736a924](https://github.com/kirinnee/ferretry/commit/736a9249c2191ea86ba599d25d1bd0e75ae5644e))

## [0.50.0](https://github.com/kirinnee/ferretry/compare/v0.49.0...v0.50.0) (2026-07-31)

### Features

* **pwa:** add learning proposal review ([#80](https://github.com/kirinnee/ferretry/issues/80)) ([48aeba0](https://github.com/kirinnee/ferretry/commit/48aeba062fb92da1775e3603bf5a151c31c7798e))

## [0.49.0](https://github.com/kirinnee/ferretry/compare/v0.48.0...v0.49.0) (2026-07-31)

### Features

* **pwa:** port the session header ([#77](https://github.com/kirinnee/ferretry/issues/77)) ([6ff3d12](https://github.com/kirinnee/ferretry/commit/6ff3d1223676c1379c7f2c5c92a4cf11f2f801fa))
* **pwa:** port web terminals and the send ledger read model ([#78](https://github.com/kirinnee/ferretry/issues/78)) ([d843282](https://github.com/kirinnee/ferretry/commit/d84328227ab6c6e7151eddd522ca07b0a3219056))

## [0.48.0](https://github.com/kirinnee/ferretry/compare/v0.47.0...v0.48.0) (2026-07-31)

### Features

* **pwa:** add analytics query completion ([#75](https://github.com/kirinnee/ferretry/issues/75)) ([5d610b0](https://github.com/kirinnee/ferretry/commit/5d610b05fd4d1f3ccc18462e3c6c14f3ff234a2a))
* **pwa:** add markdown composer settings ([#74](https://github.com/kirinnee/ferretry/issues/74)) ([33c5237](https://github.com/kirinnee/ferretry/commit/33c5237e66e6e6f9127bd48194c25a3cdcf04528))

## [0.47.0](https://github.com/kirinnee/ferretry/compare/v0.46.0...v0.47.0) (2026-07-31)

### Features

* **pwa:** port PWA side pane shell ([#73](https://github.com/kirinnee/ferretry/issues/73)) ([6228154](https://github.com/kirinnee/ferretry/commit/622815499c6dfcce7e3a11df7a612f2adca7970d))
* **pwa:** port the conversation-width control ([#72](https://github.com/kirinnee/ferretry/issues/72)) ([115ff59](https://github.com/kirinnee/ferretry/commit/115ff595aeeaaee7d94cfa70555bbae011967ce5))

## [0.46.0](https://github.com/kirinnee/ferretry/compare/v0.45.0...v0.46.0) (2026-07-31)

### Features

* **pwa:** add analytics time-series charts ([#70](https://github.com/kirinnee/ferretry/issues/70)) ([84d368c](https://github.com/kirinnee/ferretry/commit/84d368c17b83065f85985dd32a171ad039d88d72))

## [0.45.0](https://github.com/kirinnee/ferretry/compare/v0.44.0...v0.45.0) (2026-07-31)

### Features

* **pwa:** port the shared session marks, context menu and chunk error boundary ([#69](https://github.com/kirinnee/ferretry/issues/69)) ([cffc1fb](https://github.com/kirinnee/ferretry/commit/cffc1fb0ace78a1d1de916642f44057280bccbb5)), closes [#menu](https://github.com/kirinnee/ferretry/issues/menu)

## [0.44.0](https://github.com/kirinnee/ferretry/compare/v0.43.0...v0.44.0) (2026-07-31)

### Features

* **pwa:** show daemon session quota ([#67](https://github.com/kirinnee/ferretry/issues/67)) ([3b6d066](https://github.com/kirinnee/ferretry/commit/3b6d066c741c3a36241cb5ed51ab5fe395d9647c))

## [0.43.0](https://github.com/kirinnee/ferretry/compare/v0.42.0...v0.43.0) (2026-07-31)

### Features

* **daemon:** mount the revive and the start recovery read ([#64](https://github.com/kirinnee/ferretry/issues/64)) ([9141857](https://github.com/kirinnee/ferretry/commit/91418570eeab5abac6b439f02ca058f4dcbd5239))
* **pwa:** port analytics result ledger ([#66](https://github.com/kirinnee/ferretry/issues/66)) ([b5132cf](https://github.com/kirinnee/ferretry/commit/b5132cf77ca5eb7425a7ed42af78e2715b433def))
* **pwa:** port warden feature surfaces ([#65](https://github.com/kirinnee/ferretry/issues/65)) ([cd70fe0](https://github.com/kirinnee/ferretry/commit/cd70fe0ed78c474226ed76d28a9c0f5acc6191b2))

## [0.42.0](https://github.com/kirinnee/ferretry/compare/v0.41.0...v0.42.0) (2026-07-31)

### Features

* **pwa:** improve session screen status cues ([#63](https://github.com/kirinnee/ferretry/issues/63)) ([4ce9b90](https://github.com/kirinnee/ferretry/commit/4ce9b902517a2a09b5034858a2194bf933905928))

## [0.41.0](https://github.com/kirinnee/ferretry/compare/v0.40.0...v0.41.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped remote browser viewer ([#62](https://github.com/kirinnee/ferretry/issues/62)) ([f0bd262](https://github.com/kirinnee/ferretry/commit/f0bd26256ad5fa96a8671fcb650adb4b37a95d18))

## [0.40.0](https://github.com/kirinnee/ferretry/compare/v0.39.0...v0.40.0) (2026-07-31)

### Features

* **daemon:** port STT audio capture, models, and enhancement ([#17](https://github.com/kirinnee/ferretry/issues/17)) ([fa33747](https://github.com/kirinnee/ferretry/commit/fa337470e32b2349eef9010fe5e2804e7dc67c5e))

## [0.39.0](https://github.com/kirinnee/ferretry/compare/v0.38.0...v0.39.0) (2026-07-31)

### Features

* **pwa:** port the app shell, side-pane chrome and layout primitives ([#61](https://github.com/kirinnee/ferretry/issues/61)) ([642805b](https://github.com/kirinnee/ferretry/commit/642805bb33583c1a21b37495d8f6db1db6716ff8)), closes [#46](https://github.com/kirinnee/ferretry/issues/46)

## [0.38.0](https://github.com/kirinnee/ferretry/compare/v0.37.0...v0.38.0) (2026-07-31)

### Features

* **daemon:** claim the callsign a start asks for ([#59](https://github.com/kirinnee/ferretry/issues/59)) ([e078f9d](https://github.com/kirinnee/ferretry/commit/e078f9de25592d554863fd6e9bcad31cfad21411)), closes [#9](https://github.com/kirinnee/ferretry/issues/9)
* **pwa:** add daemon-scoped browser transport ([#60](https://github.com/kirinnee/ferretry/issues/60)) ([f8d7123](https://github.com/kirinnee/ferretry/commit/f8d7123874b7ae0dd223f109e661f4fd7b5c1a2a))

## [0.37.0](https://github.com/kirinnee/ferretry/compare/v0.36.0...v0.37.0) (2026-07-31)

### Features

* **daemon:** mount session start and stop over the reconciled document ([#57](https://github.com/kirinnee/ferretry/issues/57)) ([1525b85](https://github.com/kirinnee/ferretry/commit/1525b8544ef41b0ce381c9d340c4de05edee7e40))
* **pwa:** port browser login banner ([#58](https://github.com/kirinnee/ferretry/issues/58)) ([b4d770a](https://github.com/kirinnee/ferretry/commit/b4d770aac507aaaeeeff46789d4b0535aa231349))

## [0.36.0](https://github.com/kirinnee/ferretry/compare/v0.35.0...v0.36.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped pin cache ([#56](https://github.com/kirinnee/ferretry/issues/56)) ([9404a4a](https://github.com/kirinnee/ferretry/commit/9404a4a6bd3ba80fa6a75fccd6abc8dd9e8522f4))
* **pwa:** port session context controls ([#55](https://github.com/kirinnee/ferretry/issues/55)) ([bdadaee](https://github.com/kirinnee/ferretry/commit/bdadaeec3234ba8c43018c5384e758211c72e244))

## [0.35.0](https://github.com/kirinnee/ferretry/compare/v0.34.0...v0.35.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped attention cache ([#54](https://github.com/kirinnee/ferretry/issues/54)) ([47dcbb6](https://github.com/kirinnee/ferretry/commit/47dcbb6a861cf3078f0ad0c22bd2e5e77d84c14c))
* **pwa:** port the task surfaces and the warden fleet-checks strip ([#53](https://github.com/kirinnee/ferretry/issues/53)) ([e211a7a](https://github.com/kirinnee/ferretry/commit/e211a7aa8c9bdbb3279bf291ae764ddf320b6ab4))

## [0.34.0](https://github.com/kirinnee/ferretry/compare/v0.33.0...v0.34.0) (2026-07-31)

### Features

* **daemon:** mount the self-check behind the health route the CLI parses ([#52](https://github.com/kirinnee/ferretry/issues/52)) ([7ff6108](https://github.com/kirinnee/ferretry/commit/7ff6108c27c429f058ccfdb35b8c91ec9de5dde9)), closes [#19](https://github.com/kirinnee/ferretry/issues/19)

## [0.33.0](https://github.com/kirinnee/ferretry/compare/v0.32.0...v0.33.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped model catalogs ([#50](https://github.com/kirinnee/ferretry/issues/50)) ([01225f1](https://github.com/kirinnee/ferretry/commit/01225f15ff07b4aa5199412fcd1266435efcf454))

## [0.32.0](https://github.com/kirinnee/ferretry/compare/v0.31.0...v0.32.0) (2026-07-31)

### Features

* **pwa:** port the app shell — primitives, side-pane tab chrome, and the modal shell ([#49](https://github.com/kirinnee/ferretry/issues/49)) ([06aa3a4](https://github.com/kirinnee/ferretry/commit/06aa3a4a40ddba88fe59b3c83df15d15cdc0cd0e)), closes [#46](https://github.com/kirinnee/ferretry/issues/46)

## [0.31.0](https://github.com/kirinnee/ferretry/compare/v0.30.0...v0.31.0) (2026-07-31)

### Features

* **daemon:** mount the team recommender and verify every remaining blocker ([#48](https://github.com/kirinnee/ferretry/issues/48)) ([28f2616](https://github.com/kirinnee/ferretry/commit/28f261647f919ecb49d73b7b8cccee3649488edd))
* **pwa:** add session screen components ([#46](https://github.com/kirinnee/ferretry/issues/46)) ([df8e844](https://github.com/kirinnee/ferretry/commit/df8e8444daa20a6577d9f014c05f0bfc67ff1180))

### Fixes

* **pwa:** clear the four lint errors that turned main red ([1e81b27](https://github.com/kirinnee/ferretry/commit/1e81b27d5153e890e09bbcb0e096d7afc9f00fbe)), closes [#45](https://github.com/kirinnee/ferretry/issues/45) [#46](https://github.com/kirinnee/ferretry/issues/46)

## [0.30.0](https://github.com/kirinnee/ferretry/compare/v0.29.0...v0.30.0) (2026-07-31)

### Features

* **pwa:** add daemon-scoped page shells ([#45](https://github.com/kirinnee/ferretry/issues/45)) ([af54547](https://github.com/kirinnee/ferretry/commit/af54547d94d96f58f2c3140fc0a9f766922df695))
* **pwa:** add ticketed event transport ([#44](https://github.com/kirinnee/ferretry/issues/44)) ([34a3b0b](https://github.com/kirinnee/ferretry/commit/34a3b0b955983efcd2bec315c6afd4c458067656))

## [0.29.0](https://github.com/kirinnee/ferretry/compare/v0.28.0...v0.29.0) (2026-07-31)

### Features

* **pwa:** port initial hooks and audio worklet ([#41](https://github.com/kirinnee/ferretry/issues/41)) ([c41f9d6](https://github.com/kirinnee/ferretry/commit/c41f9d6867a8ab9dc957150b125c4fcc47e80b1e))

## [0.28.0](https://github.com/kirinnee/ferretry/compare/v0.27.0...v0.28.0) (2026-07-31)

### Features

* **daemon:** mount session read surface ([#43](https://github.com/kirinnee/ferretry/issues/43)) ([b9e2044](https://github.com/kirinnee/ferretry/commit/b9e2044cfcdb7f6519826feec190eb32199c73ae))
* **pwa:** add daemon-bound API client ([#42](https://github.com/kirinnee/ferretry/issues/42)) ([440dd2a](https://github.com/kirinnee/ferretry/commit/440dd2a88815ba8b37bf6dd93df28b1bf7c040e5))

## [0.27.0](https://github.com/kirinnee/ferretry/compare/v0.26.0...v0.27.0) (2026-07-31)

### Features

* **pwa:** persist drafts by daemon scope ([#40](https://github.com/kirinnee/ferretry/issues/40)) ([83c1259](https://github.com/kirinnee/ferretry/commit/83c12597d0e0ccecdae98bca4cf40c25b119e529))

## [0.26.0](https://github.com/kirinnee/ferretry/compare/v0.25.0...v0.26.0) (2026-07-31)

### Features

* **pwa:** add multi-daemon connection seam ([#39](https://github.com/kirinnee/ferretry/issues/39)) ([3212ef9](https://github.com/kirinnee/ferretry/commit/3212ef9da870a557f97751646989706d4d59ac1b))

## [0.25.0](https://github.com/kirinnee/ferretry/compare/v0.24.0...v0.25.0) (2026-07-31)

### Features

* **daemon:** mount the learning review board and retire the dead task-title duplicate ([#38](https://github.com/kirinnee/ferretry/issues/38)) ([46ca99b](https://github.com/kirinnee/ferretry/commit/46ca99bdd3a35c6d04b16ee9c477d0f6501f7401))

## [0.24.0](https://github.com/kirinnee/ferretry/compare/v0.23.0...v0.24.0) (2026-07-31)

### Features

* **daemon:** add the WebSocket seam and mount terminal streaming ([#37](https://github.com/kirinnee/ferretry/issues/37)) ([b772ae8](https://github.com/kirinnee/ferretry/commit/b772ae81c07918d76bbc18a24ea687f649c14a42))

## [0.23.0](https://github.com/kirinnee/ferretry/compare/v0.22.0...v0.23.0) (2026-07-31)

### Features

* **cli:** port the learning, dictation, worktree and fleet command groups ([#36](https://github.com/kirinnee/ferretry/issues/36)) ([b6f48e3](https://github.com/kirinnee/ferretry/commit/b6f48e321ac9bfae859e0689b3fe1fa80cc4da0d))

## [0.22.0](https://github.com/kirinnee/ferretry/compare/v0.21.0...v0.22.0) (2026-07-31)

### Features

* **daemon:** mount the task boards, analytics, terminals and callsigns ([#35](https://github.com/kirinnee/ferretry/issues/35)) ([94e6558](https://github.com/kirinnee/ferretry/commit/94e65587e2a927c0c81d2b2012d58b9740e240fa)), closes [#10](https://github.com/kirinnee/ferretry/issues/10) [#10](https://github.com/kirinnee/ferretry/issues/10) [#6](https://github.com/kirinnee/ferretry/issues/6) [#6](https://github.com/kirinnee/ferretry/issues/6) [#21](https://github.com/kirinnee/ferretry/issues/21) [#21](https://github.com/kirinnee/ferretry/issues/21) [#9](https://github.com/kirinnee/ferretry/issues/9)

## [0.21.0](https://github.com/kirinnee/ferretry/compare/v0.20.0...v0.21.0) (2026-07-31)

### Features

* **daemon:** stamp warden lineage at spawn and port the Codex harness quirks ([#33](https://github.com/kirinnee/ferretry/issues/33)) ([05e94c6](https://github.com/kirinnee/ferretry/commit/05e94c60ce46cd80dc222d46a6f3caa9334f0ca0))

## [0.20.0](https://github.com/kirinnee/ferretry/compare/v0.19.0...v0.20.0) (2026-07-31)

### Features

* **daemon:** port session resume/revive and daemon wedge/health detection ([#34](https://github.com/kirinnee/ferretry/issues/34)) ([301c072](https://github.com/kirinnee/ferretry/commit/301c072759def9948d83e7887b1ca1490bbefd19))

## [0.19.0](https://github.com/kirinnee/ferretry/compare/v0.18.0...v0.19.0) (2026-07-31)

### Features

* **cli:** port the daemon control command group ([#31](https://github.com/kirinnee/ferretry/issues/31)) ([d080ab4](https://github.com/kirinnee/ferretry/commit/d080ab4bbdf4cfe6db537b06549b0765cb6861fb))
* **daemon:** complete the daemon composition root and mount the pin and attention boards ([#32](https://github.com/kirinnee/ferretry/issues/32)) ([576c9e8](https://github.com/kirinnee/ferretry/commit/576c9e88af2a525200b1c1c8f7224c90ad91130d)), closes [#14](https://github.com/kirinnee/ferretry/issues/14)

## [0.18.0](https://github.com/kirinnee/ferretry/compare/v0.17.0...v0.18.0) (2026-07-31)

### Features

* **cli:** port the browser and bulk stop command groups ([#29](https://github.com/kirinnee/ferretry/issues/29)) ([290622e](https://github.com/kirinnee/ferretry/commit/290622ea5f12d9eaefb113eee5628a0e6562dca0))

## [0.17.0](https://github.com/kirinnee/ferretry/compare/v0.16.0...v0.17.0) (2026-07-31)

### Features

* **cli:** port the task and task-board command groups ([#27](https://github.com/kirinnee/ferretry/issues/27)) ([5a3771f](https://github.com/kirinnee/ferretry/commit/5a3771fd903026836c0cffdeff7669d8cd3c7dbf))

## [0.16.0](https://github.com/kirinnee/ferretry/compare/v0.15.0...v0.16.0) (2026-07-31)

### Features

* **cli:** add the session command group — start, ps/status, send/reply/answer, name ([#30](https://github.com/kirinnee/ferretry/issues/30)) ([cb68ff6](https://github.com/kirinnee/ferretry/commit/cb68ff6beb80e8eb78f4fae068d1a8748b366697))

## [0.15.0](https://github.com/kirinnee/ferretry/compare/v0.14.0...v0.15.0) (2026-07-31)

### Features

* **cli:** port the attention, pin and analytics command groups ([#28](https://github.com/kirinnee/ferretry/issues/28)) ([2d0f9b0](https://github.com/kirinnee/ferretry/commit/2d0f9b07950eafc02ba31b6fa2d4ffe5d0edafe3))

## [0.14.0](https://github.com/kirinnee/ferretry/compare/v0.13.0...v0.14.0) (2026-07-31)

### Features

* **daemon:** add transcript ingestion ([#23](https://github.com/kirinnee/ferretry/issues/23)) ([30964c5](https://github.com/kirinnee/ferretry/commit/30964c5d24203aa0db18338978b1bc70ad191878))
* **daemon:** serve the HTTP API — routing, authorization and the usage/metrics feeds ([#26](https://github.com/kirinnee/ferretry/issues/26)) ([e10db2a](https://github.com/kirinnee/ferretry/commit/e10db2a1d070dd84d7fe78b6a00f3bd1e90199b8))

## [0.13.0](https://github.com/kirinnee/ferretry/compare/v0.12.0...v0.13.0) (2026-07-31)

### Features

* **daemon:** port the core recommendation engine and the usage feed ([#24](https://github.com/kirinnee/ferretry/issues/24)) ([d691d06](https://github.com/kirinnee/ferretry/commit/d691d06fcc184eef52a75a5e2f8c39705c903ee9))

## [0.12.0](https://github.com/kirinnee/ferretry/compare/v0.11.1...v0.12.0) (2026-07-31)

### Features

* **daemon:** add destructive migration preflight ([#20](https://github.com/kirinnee/ferretry/issues/20)) ([69253d4](https://github.com/kirinnee/ferretry/commit/69253d4ad7d5b941a3be3eee7d9fcaa04754f81a))

## [0.11.1](https://github.com/kirinnee/ferretry/compare/v0.11.0...v0.11.1) (2026-07-31)

### Fixes

* **gates:** unbreak main by allowlisting the unwired terminal modules ([f1d52da](https://github.com/kirinnee/ferretry/commit/f1d52daeedecf84ccd86fd1feadd99a679975a4a)), closes [#21](https://github.com/kirinnee/ferretry/issues/21) [#21](https://github.com/kirinnee/ferretry/issues/21)

## [0.11.0](https://github.com/kirinnee/ferretry/compare/v0.10.0...v0.11.0) (2026-07-31)

### Features

* **daemon:** add session lifecycle service ([#22](https://github.com/kirinnee/ferretry/issues/22)) ([8ef1bd0](https://github.com/kirinnee/ferretry/commit/8ef1bd0fd01f256883c5b8eadedf769d8c16e2fe))
* **daemon:** establish terminal IO policies ([#21](https://github.com/kirinnee/ferretry/issues/21)) ([16302e2](https://github.com/kirinnee/ferretry/commit/16302e2996a267839faa47873dd26f30784ed197))

## [0.10.0](https://github.com/kirinnee/ferretry/compare/v0.9.0...v0.10.0) (2026-07-31)

### Features

* **daemon:** port the browser transport, worker client, and frame governor ([#18](https://github.com/kirinnee/ferretry/issues/18)) ([47ae59f](https://github.com/kirinnee/ferretry/commit/47ae59f0338f876c9a43bcb2babb28ab2146851b))

## [0.9.0](https://github.com/kirinnee/ferretry/compare/v0.8.0...v0.9.0) (2026-07-31)

### Features

* **daemon:** add boot readiness runtime ([#16](https://github.com/kirinnee/ferretry/issues/16)) ([e549633](https://github.com/kirinnee/ferretry/commit/e5496330221b5a5c16a5c065a091daef7f5789e4))

## [0.8.0](https://github.com/kirinnee/ferretry/compare/v0.7.0...v0.8.0) (2026-07-31)

### Features

* **daemon:** port warden supervision — detection, verdicts, failover and provenance ([#19](https://github.com/kirinnee/ferretry/issues/19)) ([a29cbc4](https://github.com/kirinnee/ferretry/commit/a29cbc431afe6d12a47b958a7259daf1c57c6a9e))

## [0.7.0](https://github.com/kirinnee/ferretry/compare/v0.6.0...v0.7.0) (2026-07-31)

### Features

* **daemon:** add analytics ingestion and query ([#6](https://github.com/kirinnee/ferretry/issues/6)) ([f94f2a9](https://github.com/kirinnee/ferretry/commit/f94f2a9bb2fba970decc325a8f2402cf1dbe9a42))
* **daemon:** add bounded docx extraction ([#12](https://github.com/kirinnee/ferretry/issues/12)) ([d8c173b](https://github.com/kirinnee/ferretry/commit/d8c173bc220866303306b175c723a1936d5c268c))
* **daemon:** add browser session control ([#15](https://github.com/kirinnee/ferretry/issues/15)) ([658d890](https://github.com/kirinnee/ferretry/commit/658d890c092554c745cc2868455986aa6df450fb))
* **daemon:** add learning evidence pipeline ([#13](https://github.com/kirinnee/ferretry/issues/13)) ([9be10df](https://github.com/kirinnee/ferretry/commit/9be10df0383c7bbb1c7629ebc89b56203d5e824e))
* **daemon:** add pin domain service ([#14](https://github.com/kirinnee/ferretry/issues/14)) ([dcf48f2](https://github.com/kirinnee/ferretry/commit/dcf48f285ad56bb03ace140335b7364e33566916))
* **daemon:** complete attention lifecycle ([#11](https://github.com/kirinnee/ferretry/issues/11)) ([f513f27](https://github.com/kirinnee/ferretry/commit/f513f27942917814ab571b5dd1c6230755969128))
* **tasks:** port the task record system and its file store ([#10](https://github.com/kirinnee/ferretry/issues/10)) ([60eb311](https://github.com/kirinnee/ferretry/commit/60eb311731ab492ed5a95d9b3adad602fcdd529a))

## [0.6.0](https://github.com/kirinnee/ferretry/compare/v0.5.0...v0.6.0) (2026-07-31)

### Features

* **daemon:** complete task board membership lifecycle ([#5](https://github.com/kirinnee/ferretry/issues/5)) ([4489432](https://github.com/kirinnee/ferretry/commit/44894321d8b9107afc784b78117eea4342892aa5))

## [0.5.0](https://github.com/kirinnee/ferretry/compare/v0.4.0...v0.5.0) (2026-07-31)

### Features

* **daemon:** add the callsign name pool, managed worktrees, and the Git adapter ([#9](https://github.com/kirinnee/ferretry/issues/9)) ([d37fe8a](https://github.com/kirinnee/ferretry/commit/d37fe8a79e6c604ba3a669f53be8dbbfe4b24a2e))
* **daemon:** port the tmux controller ([#7](https://github.com/kirinnee/ferretry/issues/7)) ([1d2ebd8](https://github.com/kirinnee/ferretry/commit/1d2ebd8f1f9939d0034bc417716f0dacfbb420d9))
* **fleet:** port the fleet provisioner, manifest, and usage collector ([#8](https://github.com/kirinnee/ferretry/issues/8)) ([1231649](https://github.com/kirinnee/ferretry/commit/1231649d73e66d32f3c06c21a52dfb14537a26d1))
* **protocol:** add wire schemas and the typed client SDK ([#2](https://github.com/kirinnee/ferretry/issues/2)) ([1a9e7d1](https://github.com/kirinnee/ferretry/commit/1a9e7d14977e6640bd214ad03af5de35d5bc2017))

## [0.4.0](https://github.com/kirinnee/ferretry/compare/v0.3.0...v0.4.0) (2026-07-31)

### Features

* **test:** add isolated E2E harness ([#4](https://github.com/kirinnee/ferretry/issues/4)) ([ae66ac5](https://github.com/kirinnee/ferretry/commit/ae66ac56860fab840abd427cb4944cd7749fba6c))

## [0.3.0](https://github.com/kirinnee/ferretry/compare/v0.2.1...v0.3.0) (2026-07-31)

### Features

* **daemon:** add the state home and storage foundation ([#3](https://github.com/kirinnee/ferretry/issues/3)) ([43bc58d](https://github.com/kirinnee/ferretry/commit/43bc58d99eb2932f7c53e11c36d980a53f5233e8))

## [0.2.1](https://github.com/kirinnee/ferretry/compare/v0.2.0...v0.2.1) (2026-07-30)

### Fixes

* **release:** make CD reruns idempotent with release mode replace ([b96cb3f](https://github.com/kirinnee/ferretry/commit/b96cb3f0f49de52c13c5571bff4d36562ca2cfb2))

## [0.2.0](https://github.com/kirinnee/ferretry/compare/v0.1.0...v0.2.0) (2026-07-30)

### Features

* **release:** add Gemfury apt/yum channel for deb/rpm packages ([9ec53e4](https://github.com/kirinnee/ferretry/commit/9ec53e40090b992bd2c6bd881432d12f45bf7555))
