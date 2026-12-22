import type { EndpointsClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  AgentLessonToolCallSchema,
  globalLessonRules,
  type LessonsActionRequest,
  type LessonsEndpoints,
  type LessonsScanRequest,
  ProposalCategorySchema,
  type ProposalState,
  ProposalStateSchema,
  type ProposalView,
  withGlobalLessonRule,
} from '../../contract/index.ts';
import {
  renderGlobalRules,
  renderLessonsApplyPreview,
  renderLessonsConfig,
  renderLessonsPatch,
  renderLessonsScanEstimate,
  renderLessonsScanProgress,
  renderLessonSuggestion,
  renderLessonsStatus,
  renderProposalAction,
  renderProposalDetail,
  renderProposalList,
  renderRunManifest,
} from './render.ts';

const BIN = 'fy';

/** What a verb found: the protocol payload `--json` prints whole, and the words a person reads. */
type Said = readonly [payload: unknown, words: string];
type Verb = (invocation: VerbInvocation) => Promise<Said>;

const flag = ({ options }: VerbInvocation, name: string): boolean => options[name] === true;
/** A trimmed flag value, or nothing when the flag was absent or blank. */
const value = ({ options }: VerbInvocation, name: string): string | undefined => {
  const raw = options[name];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
};
const words = ({ args }: VerbInvocation, from: number): string => args.slice(from).join(' ').trim();
/** A proposal id, refused rather than sent as an empty path segment. */
const identifier = ({ args }: VerbInvocation): string => {
  const id = args[0]?.trim() ?? '';
  if (id === '') throw new Error('a proposal id is required');
  return id;
};

/**
 * `fy lesson …`: judging the lessons the daemon suggests from your corrections, writing one into its file, and, from
 * inside a ferret, filing one. The daemon's own refusal is what a person reads; a verb only checks what the daemon could
 * not say as plainly.
 */
export function lessonVerbs(api: EndpointsClient<typeof LessonsEndpoints>, io: TerminalIo) {
  const verb = (work: Verb) => async (invocation: VerbInvocation) => {
    try {
      const [payload, said] = await work(invocation);
      io.out(`${flag(invocation, 'json') ? JSON.stringify(payload, null, 2) : said}\n`);
      return 0;
    } catch (error) {
      io.err(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  };
  /** One verdict on one lesson, and the word that confirms it. */
  const judge = (said: string, action: (invocation: VerbInvocation) => LessonsActionRequest) =>
    verb(async invocation => {
      const body = action(invocation);
      const proposal = await api.judge({ params: { id: identifier(invocation) }, body });
      return [proposal, renderProposalAction(said, proposal)];
    });
  // Bare `fy lesson` and `fy lesson ls` are the one listing. Pending by default: the only state that asks anything of a person.
  const list = verb(async invocation => {
    const state = listedState(invocation);
    const proposals = await api.list(state === undefined ? {} : { query: { state } });
    return [proposals, renderProposalList(proposals, state)];
  });
  /** Read, change, write against that read's etag: how an applied Global lesson is reworded or removed. */
  const globalRule = async (invocation: VerbInvocation, rule: string | undefined): Promise<Said> => {
    const number = invocation.args[0] ?? '';
    const document = await api.global();
    const text = withGlobalLessonRule(document.text, Number(number), rule);
    if (text === undefined)
      throw new Error(
        `there is no Global rule ${number}; ${BIN} lesson global lists ${globalLessonRules(document.text).length}`,
      );
    const written = await api.writeGlobal({ body: { text, etag: document.etag } });
    const at = String(Number(number));
    return [written, rule === undefined ? `Removed Global rule ${at}.` : `Global rule ${at} now reads: ${rule}`];
  };

  return {
    lesson: list,
    'lesson ls': list,
    // The board, not a per-lesson read: only the board carries the quotes.
    'lesson show': verb(async invocation => {
      const id = identifier(invocation);
      const found = (await api.list()).find(proposal => proposal.id === id);
      if (found === undefined) throw new Error(`no lesson proposal "${id}"`);
      return [found, renderProposalDetail(found)];
    }),
    'lesson accept': judge('accepted', () => ({ action: 'accept' })),
    'lesson reject': judge('rejected', invocation => {
      const note = value(invocation, 'note');
      return { action: 'reject', ...(note === undefined ? {} : { note }) };
    }),
    'lesson edit': judge('reworded', invocation => {
      const ruleText = words(invocation, 1);
      if (ruleText === '') throw new Error('edit needs the replacement rule text');
      return { action: 'edit', ruleText };
    }),
    'lesson categorize': judge('categorized', ({ args }) => {
      const category = ProposalCategorySchema.safeParse(args[1] ?? '');
      if (!category.success)
        throw new Error(`category must be one of ${ProposalCategorySchema.options.join(', ')}, not "${args[1] ?? ''}"`);
      return { action: 'categorize', category: category.data };
    }),
    'lesson reopen': judge('reopened', () => ({ action: 'reopen' })),
    // Writes only on `--yes` to this very preview: its etag pins the write, so a file that moved in between is refused.
    'lesson apply': verb(async invocation => {
      const params = { id: identifier(invocation) };
      const preview = await api.applyPreview({ params });
      if (!flag(invocation, 'yes')) return [preview, renderLessonsApplyPreview(preview, BIN)];
      const applied: ProposalView = await api.apply({ params, body: { etag: preview.etag } });
      return [applied, renderProposalAction('applied', applied)];
    }),
    // `--estimate` (the default) costs nothing and starts nothing; `--start` is the one act that reads transcripts.
    'lesson scan': verb(async invocation => {
      const start = flag(invocation, 'start');
      if (start && flag(invocation, 'estimate')) throw new Error('scan once: pass --estimate or --start, not both');
      const body = scanRequest(invocation);
      if (start) {
        const progress = await api.startScan({ body });
        return [progress, renderLessonsScanProgress(progress)];
      }
      const estimate = await api.estimate({ body });
      return [estimate, renderLessonsScanEstimate(estimate)];
    }),
    'lesson patch': verb(async invocation => {
      const patch = await api.patch({ params: { id: identifier(invocation) } });
      return [patch, renderLessonsPatch(patch)];
    }),
    'lesson run': verb(async invocation => {
      const manifest = await api.run({ body: { spawn: flag(invocation, 'spawn') } });
      return [manifest, renderRunManifest(manifest)];
    }),
    'lesson status': verb(async () => {
      const status = await api.status();
      return [status, renderLessonsStatus(status)];
    }),
    'lesson config': verb(async () => {
      const config = await api.config();
      return [config, renderLessonsConfig(config)];
    }),
    'lesson global': verb(async () => {
      const document = await api.global();
      return [document, renderGlobalRules(document)];
    }),
    'lesson global edit': verb(async invocation => {
      const rule = words(invocation, 1);
      if (rule === '') throw new Error('give the new wording of the rule');
      return await globalRule(invocation, rule);
    }),
    'lesson global remove': verb(async invocation => await globalRule(invocation, undefined)),
    'lesson suggest': verb(async invocation => {
      const result = await api.suggest({ body: suggestion(invocation) });
      return [result, renderLessonSuggestion(result)];
    }),
  };
}

/** Which state the listing is narrowed to. A typo is refused here: an empty board would look like a real answer. */
function listedState(invocation: VerbInvocation): ProposalState | undefined {
  const requested = value(invocation, 'state');
  const all = flag(invocation, 'all');
  if (requested === undefined) return all ? undefined : 'pending';
  if (all) throw new Error('--all and --state contradict each other; pass one');
  const state = ProposalStateSchema.safeParse(requested);
  if (!state.success)
    throw new Error(`--state must be one of ${ProposalStateSchema.options.join(', ')}, not "${requested}"`);
  return state.data;
}

/** `--sessions a,b` (or `--ferrets`, what the code read before) names the ferrets; absent, every one not told to learn. */
function scanRequest(invocation: VerbInvocation): LessonsScanRequest {
  const agent = value(invocation, 'agent');
  const model = value(invocation, 'model');
  const ferretIds = (value(invocation, 'sessions') ?? value(invocation, 'ferrets') ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(id => id !== '');
  return {
    scope: ferretIds.length === 0 ? { kind: 'not-passive' } : { kind: 'ferrets', ferretIds },
    ...(agent === undefined ? {} : { agent }),
    ...(model === undefined ? {} : { model }),
  };
}

/** The lesson a ferret files. A wrong scope is said in words, not in the schema's; the schema owns what a rule may be. */
function suggestion(invocation: VerbInvocation) {
  const raw = invocation.options.scope;
  const scope = typeof raw === 'string' ? raw : '';
  if (scope !== 'global' && scope !== 'repo')
    throw new Error(
      scope === ''
        ? '--scope needs a value: global (every ferret should follow it) or repo (a fact about this project).'
        : `--scope is "global" or "repo", not "${scope}".`,
    );
  const parsed = AgentLessonToolCallSchema.safeParse({
    tool: 'lessons.suggest',
    rule: invocation.args[0] ?? '',
    scope,
  });
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error([...(issue?.path ?? []), issue?.message].join(': '));
}
