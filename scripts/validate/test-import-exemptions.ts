import { dirname, resolve } from 'node:path';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';
import { acpFerretsDoorExemption } from './acp-ferrets-door-exemption.ts';
import { acpSeamExemption } from './acp-seam-exemption.ts';
import { boardPerfExemption } from './board-perf-exemption.ts';
import { copilotDeliveryExemption } from './copilot-delivery-exemption.ts';
import { daemonOptionsExemption } from './daemon-options-exemption.ts';
import { durianSceneExemption } from './durian-scene-exemption.ts';
import { heldWholeSaveExemption } from './held-whole-save-exemption.ts';
import { identityJourneyExemption } from './identity-journey-exemption.ts';
import { importPasskeyProofExemption } from './import-passkey-proof-exemption.ts';
import { kiroLoginExemption } from './kiro-login-exemption.ts';
import { mcpCodexRealExemption } from './mcp-codex-real-exemption.ts';
import { mergeGrantStoresExemption } from './merge-grant-stores-exemption.ts';
import { noticeWordsExemption } from './notice-words-exemption.ts';
import { ownerWordsDoorsExemption } from './owner-words-doors-exemption.ts';
import { secureCopyOriginExemption } from './secure-copy-origin-exemption.ts';
import { modelSwitchOwnerPathExemption } from './model-switch-owner-path-exemption.ts';
import { isMoveRelayFixtureImport } from './move-relay-imports.ts';
import { registryRunInstalledExemption } from './registry-run-installed-exemption.ts';
import { wardenRealMailboxExemption } from './warden-real-mailbox-exemption.ts';
import { wardenSettingsRouteExemption } from './warden-settings-route-exemption.ts';
import { registryRunPublishExemption } from './registry-run-publish-exemption.ts';
import { registryRunNpmExemption } from './registry-run-npm-exemption.ts';
import { standingWakeExemption } from './standing-wake-exemption.ts';
import { streamingRealRedactionExemption } from './streaming-real-redaction-exemption.ts';
import { tailBrokenIdExemption } from './tail-broken-id-exemption.ts';
import { tailFenceExemption } from './tail-fence-exemption.ts';
import { tailHostExemption } from './tail-host-exemption.ts';
import { wardenBootRecoveryExemption } from './warden-boot-recovery-exemption.ts';
import { wardenWorktreeTrashExemption } from './warden-worktree-trash-exemption.ts';
import { wardenMoveApprovalExemption } from './warden-move-approval-exemption.ts';
import { packStartPrinterExemption } from './pack-start-printer-exemption.ts';
import { queuedLaunchExemption } from './queued-launch-exemption.ts';
import { dddWithUlExemption } from './ddd-with-ul-exemption.ts';
import { loginsRealAsksExemption } from './logins-real-asks-exemption.ts';
import { moveRuntimesSceneExemption } from './move-runtimes-scene-exemption.ts';
import { ulRealAsksExemption } from './ul-real-asks-exemption.ts';
import { usageArchivedExemption } from './usage-archived-exemption.ts';
import { rulesItemSceneExemption } from './rules-item-scene-exemption.ts';
import { valueWindowExemption } from './value-window-exemption.ts';

/**
 * THE NARROW TEST-IMPORT EXEMPTIONS of `context-imports`, as a table. Each row is one named, reasoned exception: a test (or one
 * named file) that may reach into another package for a proof only the real half can give. `context-imports.ts` asks the table
 * once; a new lane adds ONE ROW here and never grows that script (its declared size limit may not). A row sees an edge whose
 * target is another package (the script has already judged the rest).
 */
interface Edge {
  readonly edge: ImportEdge;
  readonly from: ImportEdge['fromArea'];
  readonly to: Area;
  readonly toPkg: NonNullable<ImportEdge['toPkg']>;
}
type Row = (it: Edge) => boolean;

/** The packages whose tests drive Onboarding's real setup flow (see the second row). */
const FLOW_DRIVING_TESTS: ReadonlySet<string> = new Set([
  '@ferretry/plugin-claude-code',
  '@ferretry/plugin-codex',
  '@ferretry/plugin-warden',
  '@ferretry/plugin-voice',
]);

/** A file's path inside its own package. */
const inside = (edge: ImportEdge): string => edge.from.slice(edge.fromPkg.dir.length + 1);

const ROWS: readonly Row[] = [
  // Whether a task stands for a reason is the Board's one answer, and the Warden's words follow from it over hours: with a stand-in for the
  // Board the walk would prove a copy of the rule. Only this one test may, through the Board's own barrel and its test support.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    inside(edge) === 'tests/unit/why-stands-walk.test.ts' &&
    toPkg.name === '@ferretry/plugin-board' &&
    [
      ['daemon/lib/board/index.ts', 'daemon'],
      ['tests/support/board.ts', 'tests'],
    ].some(
      ([target, area]) => to === area && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, target!),
    ),
  ({ edge }) => rulesItemSceneExemption(edge), // One real Agenda page and Asks slot registration in the cold rules-item Chrome proof
  // Piece 20: only the named Warden proof and its child launcher may compose MCP's real wrapper.
  // A contract fake cannot prove that a real wrapper keeps serving after the provider expires its token.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    toPkg.name === '@ferretry/plugin-mcp' &&
    [
      ['tests/support/mcp-wrapper.ts', 'daemon/adapters/wrapper-process.ts', 'daemon'],
      ['tests/support/mcp-wrapper.ts', 'daemon/lib/wrapper/lane.ts', 'daemon'],
    ].some(
      ([source, target, area]) =>
        inside(edge) === source &&
        to === area &&
        resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, target!),
    ),
  // FT-13: one linked native-key proof needs the actual Claude translator, never a guessed transcript key.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-mailbox' &&
    inside(edge) === 'tests/unit/daemon/tail-channel-link-key.test.ts' &&
    toPkg.name === '@ferretry/plugin-claude-code' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'tail/index.ts'),
  // What is approved is shown whole: random texts are drawn by BOTH readers a page may have, and a stand-in for Conversation's reader would
  // prove nothing about what it hides. Only this one test may, and only through Conversation's own drawing helper.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    inside(edge) === 'tests/unit/app/approved-random.test.tsx' &&
    toPkg.name === '@ferretry/plugin-conversation' &&
    to === 'tests' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'tests/unit/app/hypermedia/chat-draw.tsx'),
  // One launch test asks the real rules source, so the pane and the rules a ferret is told cannot read different switches.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-ferrets' &&
    inside(edge) === 'tests/unit/daemon/ferrets/launch-login-env.test.ts' &&
    toPkg.name === '@ferretry/plugin-runtimes' &&
    to === 'daemon' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'daemon/lib/own-rules.ts'),
  // Warden proof limits-10: one scenario file composes MCP's real launch parts and its real sign-in request reconciler, because a
  // contract fake cannot prove that a missing token never blocks a start and raises exactly one request. Two exact files, no glob.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    toPkg.name === '@ferretry/plugin-mcp' &&
    to === 'daemon' &&
    inside(edge) === 'tests/unit/proof/scenarios/limits-10.test.ts' &&
    ['daemon/lib/launch-parts.ts', 'daemon/features/sign-in-asks/index.ts'].some(
      target => resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, target),
    ),
  // The cutover proof must use the shipped translators, then Conversation's real live/page history and projection.
  // Only this named integration test may reach these five tail composition entry points.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    inside(edge) === 'tests/integration/daemon/producer-chat.test.ts' &&
    ['claude-code', 'codex', 'copilot', 'opencode', 'acp'].some(
      name =>
        toPkg.name === `@ferretry/plugin-${name}` &&
        resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'tail/index.ts'),
    ),
  // A Codex send whose answer is lost is followed through Codex's real send part, the real Mailbox and Codex's real transcript reader to the
  // words the chat shows: a stand-in for either Codex half would invent the very id that proves the message arrived. Only this one test may.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    inside(edge) === 'tests/integration/daemon/codex-lost-reply.test.ts' &&
    toPkg.name === '@ferretry/plugin-codex' &&
    ['daemon/harness/parts/inject.ts', 'daemon/lib/app-server/view.ts', 'tail/lib/translator.ts'].some(
      file => resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    ),
  // The ACP record file's proof reads what the real fold writes with the real Tail host and today's readers (dsh's and Ferretry's own
  // agent's) side by side: parity needs those exact files and no other part of any of them. Only this one test may; the route-switch test
  // adds the real supervisor for the one case it proves (a file switch waits for the runner's last write).
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-acp' &&
    ['tests/integration/tail-proof.test.ts', 'tests/integration/route-switch.test.ts'].includes(inside(edge)) &&
    [
      ['@ferretry/core-ferrets', 'tail/lib/process.ts'],
      ['@ferretry/core-ferrets', 'tail/lib/supervisor.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/daemon/tail/masking.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/daemon/tail-log/support.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/tail/support.ts'],
      ['@ferretry/plugin-dsh', 'daemon/lib/transcript.ts'],
      ['@ferretry/plugin-ferretry-harness', 'daemon/lib/transcript.ts'],
    ].some(
      ([name, file]) =>
        toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file!),
    ),
  // What the chat is given for a gap in the ACP record file is the conversation's own projection of the real Tail host's records.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-acp' &&
    inside(edge) === 'tests/integration/gap-rows.test.ts' &&
    [
      ['@ferretry/core-ferrets', 'tail/lib/process.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/daemon/tail/masking.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/daemon/tail-log/support.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/tail/support.ts'],
      ['@ferretry/plugin-conversation', 'daemon/lib/tail/rows.ts'],
    ].some(
      ([name, file]) =>
        toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file!),
    ),
  // The worker-consent boot proof must open real Vault-sealed records; a fake cannot prove authentication of stored bytes.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-proxies' &&
    inside(edge) === 'tests/integration/worker-approval.test.ts' &&
    to === 'daemon' &&
    toPkg.name === '@ferretry/core-vault' &&
    edge.specifier === '@ferretry/core-vault/daemon',
  // One source-path regression needs the daemon's real redaction and Vault values to prove checkpoints stay safe.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-ferrets' &&
    inside(edge) === 'tests/unit/tail/source-paths.test.ts' &&
    [
      ['@ferretry/core-vault', 'daemon/lib/secrets/read-scope.ts'],
      ['@ferretry/kernel', 'host/hosted/lib/mask-handler.ts'],
    ].some(
      ([name, file]) =>
        toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file!),
    ),
  // The one-gap regression needs the shipped Codex cursor decoder together with Ferrets' real tail runtime.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-ferrets' &&
    inside(edge) === 'tests/unit/tail/data-unreadable-gap.test.ts' &&
    toPkg.name === '@ferretry/plugin-codex' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'tail/lib/translator.ts'),
  // FT-13 R1: this adapter proof needs the real state port's per-member damage policy; the testing port cannot report subsystem damage.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-mailbox' &&
    inside(edge) === 'tests/integration/adapters/attempt-damage.test.ts' &&
    toPkg.name === '@ferretry/kernel' &&
    ['host/state/memory-fs.ts', 'host/state/state-port.ts'].some(
      file => resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    ),
  // These exact composition proofs read real Conversation records for accounting, bounded cold reads, and the Time timeline
  // (a Claude and a Codex transcript through the real reader; a 60 MB fold; what one read of each usage page costs; the budget
  // counting a Claude and a Codex conversation).
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-usage' &&
    (edge.from === `${edge.fromPkg.dir}/tests/integration/context-transcript-accounting.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/integration/archived-reads.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/integration/budget/archive-look.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/integration/time-route.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/perf/time/fold-60mb.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/perf/context/cold-read.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/integration/budget/budget-counts-real-shapes.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/perf/budget/first-read.test.ts` ||
      edge.from === `${edge.fromPkg.dir}/tests/perf/pages/page-read-cost.test.ts`) &&
    toPkg.name === '@ferretry/plugin-conversation' &&
    to === 'daemon' &&
    edge.specifier === '@ferretry/plugin-conversation/daemon',

  // The Calls page and the call meter are two pull requests that must fit: a transcript on a real disk goes through the real Tail host
  // (the real Claude and Codex translators and file reader), the meter's client, loop and rows store (only /proc is made up) and
  // out of Usage's real route as a CPU and memory figure. A fake on either side hid a key that did not fit (a 22-character file token
  // against the meter's 16), so only this one test may reach these exact files.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-usage' &&
    inside(edge) === 'tests/integration/call-meter-fit.test.ts' &&
    [
      ['@ferretry/core-ferrets', 'tail/lib/process.ts'],
      ['@ferretry/core-ferrets', 'tail/adapters/transcript-files.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/daemon/tail/masking.ts'],
      ['@ferretry/core-ferrets', 'tests/unit/daemon/tail-log/support.ts'],
      ['@ferretry/plugin-claude-code', 'tail/index.ts'],
      ['@ferretry/plugin-codex', 'tail/index.ts'],
      ['@ferretry/plugin-terminals', 'daemon/adapters/call-meter/client.ts'],
      ['@ferretry/plugin-terminals', 'daemon/adapters/call-meter/serve.ts'],
      ['@ferretry/plugin-terminals', 'daemon/adapters/call-meter/wire.ts'],
      ['@ferretry/plugin-terminals', 'daemon/lib/call-meter/rows-store.ts'],
      ['@ferretry/plugin-terminals', 'daemon/lib/call-meter/meter.ts'],
      ['@ferretry/plugin-terminals', 'daemon/lib/call-meter/rule.ts'],
    ].some(
      ([name, file]) =>
        toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file!),
    ),
  // ...and that same test, like the others of this package, reads the real Conversation reader.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-usage' &&
    inside(edge) === 'tests/integration/call-meter-fit.test.ts' &&
    toPkg.name === '@ferretry/plugin-conversation' &&
    to === 'daemon' &&
    edge.specifier === '@ferretry/plugin-conversation/daemon',

  // Codex's pinned send SIT composes the real Mailbox executor, mutation lane and harness facade. Only these
  // three exact imports can show whether a protocol send waits on the exclusive lane it already holds.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-codex' &&
    resolve(edge.from) === resolve(edge.fromPkg.dir, 'tests/sit/protocol-turns.test.ts') &&
    to === 'daemon' &&
    [
      ['@ferretry/core-mailbox', 'daemon/tail-delivery.ts'],
      ['@ferretry/core-ferrets', 'daemon/lib/ferrets/serial.ts'],
      ['@ferretry/core-ferrets', 'daemon/lib/ferrets/harness-facade.ts'],
    ].some(
      ([name, file]) =>
        toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file!),
    ),

  // ONE EXEMPTION: the send path is one path split by ownership (Conversation keeps the files, the Mailbox the rules), and
  // its integration proof drives the real halves together. Only Conversation's tests may reach the Mailbox's daemon half.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    toPkg.name === '@ferretry/core-mailbox' &&
    to === 'daemon',

  // A copy that stopped part-way must be proved through the real audit log's fold window and kept store: a recorder cannot show
  // that a record is folded away. Only this one Vault test may reach the Gate's audit service, and only that file.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-vault' &&
    inside(edge) === 'tests/unit/daemon/secrets/clone-audit-log.test.ts' &&
    to === 'daemon' &&
    toPkg.name === '@ferretry/core-gate' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'daemon/lib/audit/service.ts'),

  // Usage's one accounting composition proof reads real Conversation records through both Usage views (carried from PR 3902,
  // which moves this row into the table too).
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-usage' &&
    edge.from === `${edge.fromPkg.dir}/tests/integration/context-transcript-accounting.test.ts` &&
    toPkg.name === '@ferretry/plugin-conversation' &&
    to === 'daemon' &&
    edge.specifier === '@ferretry/plugin-conversation/daemon',

  // SECOND EXEMPTION: a step page's behaviour (a skip is recorded on the machine and drops the page for the run; Back, Later and
  // busy live in the frame) exists only in Onboarding's setup flow, so the Claude Code and Codex import pages' tests
  // drive the real flow screen. Only those two packages' tests may reach Onboarding's app half and its manifest, and only for that.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    FLOW_DRIVING_TESTS.has(edge.fromPkg.name) &&
    toPkg.name === '@ferretry/plugin-onboarding' &&
    (to === 'app' || to === 'manifest'),

  // The closing page's rows are only true if the plugins' REAL default pages are drawn through the real flow: a stand-in always writes, and
  // the rows are exactly about whether a page wrote. One named test file of Onboarding may reach those four pages and the support they stand on.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-onboarding' &&
    inside(edge) === 'tests/unit/app/closing-rows-real-pages.test.tsx' &&
    [
      '@ferretry/plugin-layouts',
      '@ferretry/plugin-lessons',
      '@ferretry/plugin-shells',
      '@ferretry/plugin-voice',
    ].includes(toPkg.name) &&
    (to === 'app' || to === 'tests'),

  // An answer on an agenda item stands in the chat from the press on: that no draw is without it, or has it twice, is only true of the two REAL
  // halves together (Agenda's outbox and the chat's join). One named test file of Conversation may reach that outbox.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    inside(edge) === 'tests/unit/app/chat/chat-screen.test.tsx' &&
    toPkg.name === '@ferretry/plugin-agenda' &&
    to === 'app',

  // THIRD EXEMPTION: Gate's loosening judge decides what a remote device's import may put into effect, and the proof that one
  // import is ONE act on one passkey (C59 O5-10b) needs that judge over the REAL halves that write (Runtimes, Claude Code).
  // Only Gate's tests may load halves, and only through the generated daemon registry, never a half's own path.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-gate' &&
    toPkg.id === 'kernel' &&
    to === 'generated' &&
    /\/src\/generated\/plugins\.ts$/u.test(edge.specifier),

  // FOURTH EXEMPTION: the same proof needs Gate's PRODUCTION admission over Access's REAL step-up service, and a stand-in
  // witness could not tell a passkey proved for the named act from any other, nor a spent window from a held one (C59 O5-10b
  // R1). Only Gate's tests may reach exactly two Access files: the witness adapter Access itself provides to Gate, and the
  // step-up fixture Access's own tests build the real service with.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-gate' &&
    toPkg.id === 'access' &&
    /\/access\/(daemon\/step-up-provider|tests\/support\/daemon\/step-up-fixture)\.ts$/u.test(edge.specifier),

  // FIFTH EXEMPTION: Projects' "where it works" panel hands the New ferret page ONE value (the folder a start sends), and the
  // proof that what the panel SHOWS is what the page SENDS needs the REAL page around the REAL panel: a stand-in page
  // cannot tell a folder left over from the other mode from the one the person sees (O9-9). Only Projects' tests may reach
  // exactly two Ferrets app files: the page and the client type it takes. Runtimes' tests are the same case for the runtime
  // field: the page keeps what the picker proposes in state, and only the REAL page around the REAL picker can show that the
  // two settle (a picker that proposed a new object on every draw drew the page for ever, U6b).
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    (edge.fromPkg.name === '@ferretry/plugin-projects' || edge.fromPkg.name === '@ferretry/plugin-runtimes') &&
    toPkg.name === '@ferretry/core-ferrets' &&
    to === 'app' &&
    /\/app\/(features\/new-ferret\/new-ferret-page|lib\/client)\.ts(x)?$/u.test(edge.specifier),

  // SIXTH EXEMPTION: a question card is the Agenda's own record, and whether it survives a refused answer (Asks applies the
  // source BEFORE it records, inside its board mutation, and leaves the card open when the source refuses) exists only in the
  // real Asks half. Only Conversation's tests may reach the one harness Asks' own tests mount that half with.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    toPkg.id === 'asks' &&
    /\/asks\/tests\/support\/daemon\/asks-half\.ts$/u.test(edge.specifier),

  // SEVENTH EXEMPTION: E-276's import goldens and threading proof must use the REAL harness kits, just as the settings
  // sources supply them. Only these named Runtimes tests may import exactly the two kit entry points; no other half.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-runtimes' &&
    [
      'tests/unit/golden/host-import.golden.test.ts',
      'tests/unit/lib/import-kit-threading.test.ts',
      'tests/unit/daemon/host-harness-scan.test.ts',
      'tests/unit/daemon/host-harness-scan-projects.test.ts',
      'tests/integration/host-harness-scan.test.ts',
      'tests/integration/daemon/host-harness-scan-roots.test.ts',
      'tests/integration/daemon/file-deps.test.ts',
      'tests/unit/daemon/composed-daemon.test.ts',
      'tests/unit/daemon/generic-runtime.test.ts',
      'tests/unit/daemon/import-fresh-home.test.ts',
      'tests/unit/lib/account-import.test.ts',
      'tests/unit/lib/account-import-skip.test.ts',
      'tests/unit/lib/account-import-retry.test.ts',
      'tests/unit/lib/account-import-login-env.test.ts',
      'tests/unit/lib/account-import-branches.test.ts',
      'tests/unit/daemon/setup-service.test.ts',
      'tests/unit/golden/credentials.golden.test.ts',
      'tests/unit/golden/support/world.ts',
      'tests/support/real-kits.ts',
    ].includes(inside(edge)) &&
    to === 'daemon' &&
    ['@ferretry/plugin-claude-code', '@ferretry/plugin-codex'].includes(toPkg.name) &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, 'daemon/lib/runtimes-kit/index.ts'),

  // EIGHTH EXEMPTION: E-276 PR 12 moved Codex-only modules into the Codex plugin, and one frozen Runtimes golden
  // still exercises two of them. Only that named golden test may import only these named modules, by path; no glob.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-runtimes' &&
    to === 'daemon' &&
    toPkg.name === '@ferretry/plugin-codex' &&
    (
      {
        'tests/unit/golden/supervision.golden.test.ts': [
          'daemon/lib/runtimes-kit/codex-runtime.ts',
          'daemon/lib/runtimes-kit/runtime-end-supervision.ts',
        ],
      } as Readonly<Record<string, readonly string[]>>
    )[inside(edge)]?.some(module => resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, module)) ===
      true,

  // NINTH EXEMPTION: E-276 PR 15 made Ferrets read a harness's transcript format, history pool and footer flag from its
  // own `HarnessFacts`, and the one frozen Ferrets golden that pins those answers must be given the REAL facts of the two
  // shipped harnesses (not copies that could drift). Only that one named test may import exactly those two facts files.
  ({ edge, from, to, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/core-ferrets' &&
    inside(edge) === 'tests/unit/golden/transcript-harness.test.ts' &&
    to === 'daemon' &&
    [
      ['@ferretry/plugin-claude-code', 'daemon/lib/harness/facts.ts'],
      ['@ferretry/plugin-codex', 'daemon/lib/facts.ts'],
    ].some(
      ([name, file]) =>
        toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file!),
    ),

  // Antigravity's one delivery test drives Terminals' REAL tmux delivery with its own screen reader.
  ({ edge, from }) =>
    from === 'tests' &&
    edge.from.endsWith('/antigravity/tests/unit/delivery.test.ts') &&
    /\/terminals\/daemon\/(adapters|lib)\/tmux\/(pane-delivery|contracts|harness-screen)\.ts$/u.test(edge.specifier),

  // A followed conversation survives a stop and a revive only if the REAL Tail mirror and its REAL window sit under the sync feed
  // (FT-14 blocker 2): a stand-in window cannot tell a parked window from a dropped one. Only Conversation's tests may reach that one file.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    toPkg.name === '@ferretry/core-ferrets' &&
    /\/ferrets\/tail\/lib\/mirror\.ts$/u.test(edge.specifier),

  // A send to a ferret just moved onto another Claude login is proved through the REAL mailbox and conversation halves over the
  // REAL Claude Code harness: only the harness's own transcript read can show the mailbox's first look finds the message in the
  // copy the move resumed. Only that one Conversation test may reach exactly two Claude Code adapters: the harness and its pane directory.
  ({ edge, from, toPkg }) =>
    from === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    edge.from.endsWith('/conversation/tests/integration/daemon/moved-ferret-send.test.ts') &&
    toPkg.name === '@ferretry/plugin-claude-code' &&
    /\/claude-code\/daemon\/adapters\/(claude-harness|tmux-pane)\.ts$/u.test(edge.specifier),

  // The exemptions named in their own files, each with its own reason.
  ({ edge }) => registryRunInstalledExemption(edge), // Exact registry proof seam
  ({ edge }) => wardenSettingsRouteExemption(edge), // The Warden settings answer over a real daemon's route
  ({ edge }) => registryRunPublishExemption(edge), // Exact registry proof seam
  ({ edge }) => registryRunNpmExemption(edge), // Exact registry proof seam
  ({ edge }) => importPasskeyProofExemption(edge), // The exact-selection import passkey proof over real halves
  ({ edge }) => identityJourneyExemption(edge),
  ({ edge }) => isMoveRelayFixtureImport(edge),
  ({ edge }) => copilotDeliveryExemption(edge), // the eleventh exemption
  ({ edge }) => kiroLoginExemption(edge), // Kiro's launch SIT login
  ({ edge }) => acpSeamExemption(edge), // the fy acp slim root's seam
  ({ edge }) => acpFerretsDoorExemption(edge), // the id of a message through Ferrets' real door to the real ACP runner
  ({ edge }) => mcpCodexRealExemption(edge), // MCP's real-Codex proof
  ({ edge }) => tailBrokenIdExemption(edge), // A broken transcript id through the real Claude translator, runtime and log writer
  ({ edge }) => durianSceneExemption(edge), // The shell's Durian build proofs read the one pin and the one Bun seam of Conversation
  ({ edge }) => tailFenceExemption(edge), // The Tail host fences its own harness homes with the kernel's pinner
  ({ edge }) => tailHostExemption(edge), // The Tail link's daemon end and the Tail host's own database, named in its own file
  ({ edge }) => boardPerfExemption(edge), // Board's perf tests boot Asks' real daemon half
  ({ edge }) => ulRealAsksExemption(edge), // UL's one integration file over the real Asks
  ({ edge }) => moveRuntimesSceneExemption(edge), // Runtimes' Chrome scene: the real Move page with the real list in its account slot
  ({ edge }) => wardenRealMailboxExemption(edge), // The Warden's one support file over the real Mailbox: what a letter without proof is answered
  ({ edge }) => loginsRealAsksExemption(edge), // Logins' one integration file over the real Asks: who raised the item and its key
  ({ edge }) => dddWithUlExemption(edge), // ddd's one integration file with the real UL beside it
  ({ edge }) => wardenMoveApprovalExemption(edge), // One real Asks/Warden approval-race integration test
  ({ edge }) => wardenBootRecoveryExemption(edge), // Warden's boot handoff proof drives core's real boot job
  ({ edge }) => streamingRealRedactionExemption(edge), // Live replies' real-redaction test
  ({ edge }) => mergeGrantStoresExemption(edge), // The merge grant over the real Board, Asks and Loops stores (D18)
  ({ edge }) => secureCopyOriginExemption(edge), // Secure copy's page-host proof over the Vault's real input service (W2-4a2)
  ({ edge }) => modelSwitchOwnerPathExemption(edge), // The owner's model-switch path: control, Claude's switch and the tmux runner together
  ({ edge }) => valueWindowExemption(edge), // The scene that asks Chrome whether a box and its Send are in sight draws the real Requests window
  ({ edge }) => usageArchivedExemption(edge), // Insights keep an archived ferret: the real Ferrets archive beside the real Usage half
  ({ edge }) => packStartPrinterExemption(edge), // the Pack card reads what the real `fy new` printed
  ({ edge }) => queuedLaunchExemption(edge), // A restored queued start over the real required LaunchGate and Packs admission
  ({ edge }) => noticeWordsExemption(edge), // The sentence a person reads in place of a notice, held against the notice as the Warden and the Agenda write it
  ({ edge }) => ownerWordsDoorsExemption(edge), // One Board test walks every door that reads the owner's words, over the real Conversation reader and Asks rules
  ({ edge }) => heldWholeSaveExemption(edge), // A waiting config change is not released by a whole-text save: real route, admission, step-up and savers
  ({ edge }) => daemonOptionsExemption(edge), // The walks' compiled daemon has the engine options of a real one, from their one place
  ({ edge }) => standingWakeExemption(edge), // The answer that wakes a ferret: Asks' real outbox and drainer over the real Mailbox
  ({ edge }) => wardenWorktreeTrashExemption(edge), // The hourly worktree cleanup's data-safety proof: Warden's feature over Tidy's verdict and Core's trash
];

/** Whether a narrow exemption lets this edge through. `to` and `toPkg` are the edge's target, known by the caller. */
export const exemptTestImport = (edge: ImportEdge, to: Area, toPkg: Edge['toPkg']): boolean =>
  ROWS.some(row => row({ edge, from: edge.fromArea, to, toPkg }));
