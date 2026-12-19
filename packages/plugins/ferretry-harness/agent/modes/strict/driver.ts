import {
  type CompactedHistory,
  type ModeDeps,
  type ModeDriver,
  type ModelMessage,
  type ModelRequest,
  type PreparedCall,
  type PrepareCallInput,
  ProviderError,
  type SessionEnv,
  type ToolHost,
} from '../../../contract/index.ts';
import { ContextTooLongError, type Summarize, type SummaryReply, type WireMessage } from './compaction/compact.ts';
import { ingest, type Origins, render, startsWith, tokensOf, tokensOfContext } from './convert.ts';
import { skillsBlock } from './families.ts';
import type { Message } from './model.ts';
import { createStrictSession } from './session.ts';
import { strictTools } from './tools.ts';

const FINISH: Readonly<Record<string, SummaryReply['finish']>> = {
  end: 'stop',
  length: 'length',
  'context-full': 'length',
  refusal: 'content-filter',
  'tool-use': 'unknown',
};

/** Adjacent messages of one role become one: the summary request is a transcript, then the instructions for it. */
const mergeWire = (messages: readonly WireMessage[]): ModelMessage[] =>
  messages.reduce<ModelMessage[]>((out, message) => {
    const last = out.at(-1);
    if (last !== undefined && last.role === 'user' && typeof last.content === 'string') {
      out[out.length - 1] = { role: 'user', content: `${last.content}\n\n${message.content}` };
    } else {
      out.push({ role: 'user', content: message.content });
    }
    return out;
  }, []);

const escapeText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The skill list as upstream `Skill.fmt(list, { verbose: true })` writes it. */
const skillList = (skills: SessionEnv['skills']): string =>
  [
    '<available_skills>',
    ...skills
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .flatMap(skill => [
        '  <skill>',
        `    <name>${skill.name}</name>`,
        `    <description>${skill.description}</description>`,
        `    <location>${escapeText(skill.path)}</location>`,
        '  </skill>',
      ]),
    '</available_skills>',
  ].join('\n');

/** The local calendar date the environment block shows: `env.date` is an ISO date, read as a local day. */
const localDay = (iso: string, fallback: number): Date => {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return year === undefined || month === undefined || day === undefined || [year, month, day].some(Number.isNaN)
    ? new Date(fallback)
    : new Date(year, month - 1, day);
};

/**
 * The strict mode as the harness loop's collaborator. It keeps the conversation in its own shape (tool results inside
 * the call they answer, summaries as a checkpoint) and hands the loop model messages: what it returns REPLACES the
 * loop's history, so reminders and the last-step prompt it adds are taken out again before the next call.
 */
export function strictMode(deps: ModeDeps): ModeDriver {
  const origins: Origins = new Map();
  let counter = 0;
  const newId = (): string => `s${++counter}`;
  let host: ToolHost | undefined;
  let state: readonly Message[] = [];
  let handedOut: readonly ModelMessage[] = [];
  let lastSystem: string | undefined;

  const summarize: Summarize = async (request, signal) => {
    const wire: ModelRequest = {
      model: deps.model.apiId,
      system: request.system,
      messages: mergeWire(request.messages),
      tools: [],
      maxOutputTokens: request.maxTokens,
      sessionId: deps.env.sessionId,
    };
    try {
      const result = await deps.summarize(wire, signal);
      return { text: result.text, finish: FINISH[result.finish] ?? 'unknown', usage: tokensOf(result.usage) };
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'context-length')
        throw new ContextTooLongError(error.sentence);
      throw error;
    }
  };

  const toolsTokens = (): number =>
    host === undefined ? 0 : Math.round(JSON.stringify(strictTools(host).list()).length / 4);

  const session = createStrictSession({
    model: deps.model,
    env: {
      directory: deps.env.cwd,
      worktree: deps.env.git?.root ?? deps.env.cwd,
      isGitRepo: deps.env.git !== undefined,
      platform: deps.env.platform,
      now: localDay(deps.env.date, deps.now()),
    },
    ...(deps.compactAt === undefined ? {} : { compactAt: deps.compactAt }),
    ...(deps.env.skills.length === 0 ? {} : { skills: skillsBlock(skillList(deps.env.skills)) }),
    instructionParts: async () =>
      (await deps.readInstructions()).flatMap(file =>
        file.text ? [`Instructions from: ${file.path}\n${file.text}`] : [],
      ),
    summarize,
    toolsTokens,
    newId,
    now: deps.now,
  });

  /** The provider's own count for the newest assistant message, when the loop has one. */
  const measured = (
    history: readonly Message[],
    input: Pick<PrepareCallInput, 'contextTokens' | 'lastUsage'>,
  ): readonly Message[] => {
    const tokens =
      input.lastUsage !== undefined
        ? tokensOf(input.lastUsage)
        : input.contextTokens === undefined
          ? undefined
          : tokensOfContext(input.contextTokens);
    if (tokens === undefined) return history;
    const index = history.findLastIndex(message => message.role === 'assistant');
    const target = history[index];
    if (target === undefined) return history;
    return history.map((message, at) => (at === index ? { ...message, tokens } : message));
  };

  /** Forgets the origins of messages that are no longer in the conversation (a compaction replaces them). */
  const forget = (messages: readonly Message[]): void => {
    const live = new Set(messages.map(message => message.id));
    for (const id of origins.keys()) if (!live.has(id)) origins.delete(id);
  };

  const keep = (messages: readonly Message[]): readonly ModelMessage[] => {
    state = messages;
    forget(messages);
    return render(messages, origins);
  };

  return {
    async system() {
      const system = (await session.system()).join('\n\n');
      lastSystem = system;
      return system;
    },
    tools(given) {
      host = given;
      return strictTools(given);
    },
    async prepareCall(input): Promise<PreparedCall> {
      const known = startsWith(input.messages, handedOut);
      // The loop's history no longer continues what was handed out: it is read afresh, and the old origins are stale.
      if (!known) origins.clear();
      const history = ingest(
        known ? state : [],
        known ? input.messages.slice(handedOut.length) : input.messages,
        newId,
        origins,
        deps.now(),
      );
      const prepared = await session.prepareCall({
        messages: measured(history, input),
        step: input.step,
        maxSteps: input.maxSteps,
        signal: input.signal,
      });
      state = prepared.state;
      if (prepared.compaction !== undefined) forget(prepared.state);
      handedOut = render(prepared.request, origins);
      const system = prepared.system.join('\n\n');
      const changed = lastSystem !== undefined && system !== lastSystem;
      lastSystem = system;
      return {
        messages: handedOut,
        ...(changed ? { system } : {}),
        ...(prepared.lastStep ? { toolChoice: 'none' as const } : {}),
        ...(prepared.compaction === undefined ? {} : { compaction: prepared.compaction }),
      };
    },
    async afterTurn() {
      state = session.afterTurn(state).messages;
    },
    async compactNow(signal): Promise<CompactedHistory | undefined> {
      if (state.length === 0) return undefined;
      const outcome = await session.compactAfterOverflow(state, signal);
      if (outcome.status !== 'completed') return undefined;
      handedOut = keep(outcome.messages);
      return {
        messages: handedOut,
        compaction: { trigger: outcome.trigger, tokensBefore: outcome.tokensBefore, tokensAfter: outcome.tokensAfter },
      };
    },
  };
}
