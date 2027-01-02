import {
  implementCli,
  saysTerminal,
  type TerminalIo,
  type VerbHandler,
  type VerbInvocation,
} from '@ferretry/kernel/manifest';
import { ModePatchResultSchema, ModeReadingSchema } from '@ferretry/plugin-conversation/contract';
import manifest from '../manifest.ts';
import { BoardController } from './lib/board-controller.ts';
import { checkMergeGate } from './lib/merge-gate.ts';
import { mergeTasks } from './lib/task-merge.ts';
import { boardPlan } from './lib/plan-command.ts';
import { boardUnits } from './lib/units-command.ts';
import { listNotices, takeNotices } from './lib/notices-command.ts';
import { boardTrains } from './lib/trains-command.ts';
import { boardJoin } from './lib/join-command.ts';
import { extrasOf, filesOf, ownFerretOf } from './lib/context.ts';
import { CliInputError } from './lib/errors.ts';
import { ClientBoardGateway, ClientProjectGateway } from './lib/gateway.ts';
import { FollowCommands } from './lib/follow-commands.ts';
import { ClientTopicsGateway } from './lib/topics-gateway.ts';
import { TopicsController } from './lib/topics-controller.ts';
import { list, listOrUndefined, on, text, wantsJson } from './lib/invocation.ts';
import { ProjectController } from './lib/project-board.ts';
import { ClientProjectHistoryGateway, ProjectHistoryCommand } from './lib/project-history.ts';
import type { BoardOutput } from './lib/ports.ts';
import { RelatedCheck } from './lib/related.ts';
import { NodeDesignDisk } from './adapters/design-disk.ts';
import { ClientDesignCommentGateway, DesignCommentController } from './lib/design-comment-commands.ts';
import { ClientDesignGateway, DesignController } from './lib/design-commands.ts';
import { ClientSpecGateway, SpecController } from './lib/spec-commands.ts';
import { ClientWorkGateway, WorkController } from './lib/work-commands.ts';
import { boardWords, type WordPlaces } from './lib/words.ts';

/** The binary name the help texts quote; the shell single-sources it (`packages/cli/package.json` `bin`). */
const BINARY = 'fy';

const outputOf = (io: TerminalIo): BoardOutput => ({
  success: message => io.out(`${message}\n`),
  diagnostic: message => io.err(`${message}\n`),
});

/** A verb whose own refusal (`refuse(...)`) is printed and exits 1; every other failure is the shell's to print. */
const guarded =
  (io: TerminalIo, work: (invocation: VerbInvocation) => Promise<unknown>): VerbHandler =>
  async invocation => {
    try {
      const result = await work(invocation);
      return typeof result === 'number' ? result : 0;
    } catch (error) {
      if (error instanceof CliInputError) {
        io.err(`${error.message}\n`);
        return 1;
      }
      throw error;
    }
  };

/** Words after the first positional (the task id): `task block F12 waiting on infra`. */
const rest = (invocation: VerbInvocation): readonly string[] => invocation.args.slice(1);
const first = (invocation: VerbInvocation): string => invocation.args[0] ?? '';

/**
 * Board's CLI half: `fy board …` and `fy task …`. A task never asks (#1552), so there is no answer verb; `task
 * progress` writes the progress, and the agenda is where the owner is asked.
 */
export default implementCli(manifest, {
  build: context => {
    const { client, io } = context;
    const extras = extrasOf(context, io);
    const output = outputOf(io);
    const gateway = new ClientBoardGateway(client);
    const projects = new ProjectController(new ClientProjectGateway(client), output);
    const history = new ProjectHistoryCommand(new ClientProjectHistoryGateway(client), output, BINARY);
    const own = ownFerretOf(extras);
    const design = new DesignController({
      gateway: new ClientDesignGateway(client),
      output,
      disk: new NodeDesignDisk(),
      binary: BINARY,
    });
    const comments = new DesignCommentController({
      gateway: new ClientDesignCommentGateway(client),
      output,
      binary: BINARY,
    });
    const board = new BoardController({
      gateway,
      output,
      files: filesOf(extras),
      binary: BINARY,
      ownFerret: own,
      environment: extras.env !== undefined,
      related: new RelatedCheck(gateway, output, own),
      designLine: async id => await design.line(id),
    });
    const follows = new FollowCommands(client, output);
    // What is typed in a ferret's terminal is that ferret's: the call says where it was typed, and the daemon judges.
    const topics = new TopicsController(
      new ClientTopicsGateway(saysTerminal(client, extras.env?.FY_TERMINAL)),
      output,
      BINARY,
    );
    const { pluginOff } = extras;
    const work = new WorkController({
      gateway: new ClientWorkGateway(client),
      output,
      files: filesOf(extras),
      binary: BINARY,
      ownFerret: own,
      nowMs: () => context.clock?.nowMs(),
      ...(pluginOff === undefined
        ? {}
        : {
            watchesOff: async () => await pluginOff('loops'),
            agendaOff: async () => await pluginOff('agenda'),
          }),
    });
    const spec = new SpecController({
      gateway: new ClientSpecGateway(client),
      output,
      files: filesOf(extras),
      binary: BINARY,
    });
    const take = boardWords(extras, io, BINARY);
    /** `places`: where the verb takes somebody's words, which a single `-` there reads from standard input. */
    const verb = (job: (invocation: VerbInvocation) => Promise<unknown>, places?: WordPlaces): VerbHandler =>
      guarded(io, async invocation => await job(places === undefined ? invocation : await take(invocation, places)));
    const json = wantsJson;
    const target = (invocation: VerbInvocation) => ({ project: text(invocation, 'project'), json: json(invocation) });
    const withJson = (invocation: VerbInvocation) => ({ json: json(invocation) });
    const withReason = (invocation: VerbInvocation) => ({ json: json(invocation), reason: text(invocation, 'reason') });

    return {
      verbs: {
        board: verb(async invocation => {
          await board.board({
            project: text(invocation, 'project'),
            ferret: text(invocation, 'ferret'),
            mine: on(invocation, 'mine'),
            kind: text(invocation, 'kind'),
            pr: text(invocation, 'pr'),
            activity: text(invocation, 'activity'),
            state: text(invocation, 'state'),
            closed: on(invocation, 'closed'),
            private: on(invocation, 'private'),
            all: on(invocation, 'all'),
            query: text(invocation, 'query'),
            json: json(invocation),
            md: on(invocation, 'md'),
          });
        }),
        'board decisions': verb(async invocation => {
          await topics.decisions(text(invocation, 'topic'), json(invocation));
        }),
        'topic tasks': verb(async invocation => {
          await topics.tasks(first(invocation), json(invocation));
        }),
        'topic split': verb(async invocation => {
          await topics.split(first(invocation), rest(invocation), {
            title: text(invocation, 'title'),
            why: text(invocation, 'why'),
            json: json(invocation),
          });
        }),
        'topic move': verb(async invocation => {
          await topics.move(first(invocation), rest(invocation), {
            to: text(invocation, 'to'),
            agenda: text(invocation, 'agenda'),
            json: json(invocation),
          });
        }),
        'board history': verb(async invocation => {
          await history.run({
            project: text(invocation, 'project'),
            topic: text(invocation, 'topic'),
            before: text(invocation, 'before'),
            limit: text(invocation, 'limit'),
            json: json(invocation),
          });
        }),
        'board status': verb(async invocation => {
          await projects.status(target(invocation));
        }),
        // Work mode: whether a ferret may make tasks of its own (`fy agenda mode`'s twin).
        'task mode': verb(async invocation => {
          const ferret = text(invocation, 'ferret')?.trim();
          if (ferret === undefined || ferret === '') throw new CliInputError('say which ferret: --ferret <id>');
          const state = first(invocation).trim().toLowerCase();
          if (state !== '' && state !== 'on' && state !== 'off')
            throw new CliInputError(`work mode is "on" or "off", not "${first(invocation)}": leave it out to read it`);
          const params = { ferretId: ferret };
          if (state === '') {
            const mode = ModeReadingSchema.parse(await client.call('GET /v1/ferrets/:ferretId/work-mode', { params }));
            io.out(`Work mode is ${mode.enabled ? 'on' : 'off'}. ${mode.note}\n`);
            return;
          }
          const switched = ModePatchResultSchema.parse(
            await client.call('PATCH /v1/ferrets/:ferretId/work-mode', { params, body: { enabled: state === 'on' } }),
          );
          io.out(`Work mode is now ${switched.enabled ? 'on' : 'off'}. ${switched.note}\n`);
        }),
        'task new': verb(
          async invocation => {
            await board.create(invocation.args, {
              kind: text(invocation, 'kind') ?? text(invocation, 'k'),
              title: text(invocation, 'title') ?? text(invocation, 't'),
              summary: text(invocation, 'summary'),
              ask: text(invocation, 'ask'),
              askSource: text(invocation, 'askSource'),
              premise: listOrUndefined(invocation, 'premise'),
              context: listOrUndefined(invocation, 'context'),
              term: list(invocation, 'term'),
              brief: text(invocation, 'brief'),
              briefFile: text(invocation, 'briefFile'),
              howToTest: text(invocation, 'howToTest'),
              howToTestFile: text(invocation, 'howToTestFile'),
              dependsOn: list(invocation, 'dependsOn'),
              parent: text(invocation, 'parent'),
              approval: text(invocation, 'approval'),
              thread: text(invocation, 'thread'),
              assignee: text(invocation, 'assignee'),
              project: text(invocation, 'project'),
              file: list(invocation, 'file'),
              pr: list(invocation, 'pr'),
              branch: text(invocation, 'branch'),
              doc: list(invocation, 'doc'),
              related: text(invocation, 'related'),
              new: on(invocation, 'new'),
              private: on(invocation, 'private'),
              public: on(invocation, 'public'),
              broad: text(invocation, 'broad'),
              json: json(invocation),
            });
          },
          { verb: 'task new', options: ['ask'], files: ['briefFile', 'howToTestFile'] },
        ),
        'task show': verb(async invocation => {
          await board.show(first(invocation), {
            json: json(invocation),
            yaml: on(invocation, 'yaml'),
            itself: on(invocation, 'itself'),
          });
        }),
        'task triage': verb(
          async invocation => {
            await work.triage(on(invocation, 'new') === true ? undefined : first(invocation), {
              ask: text(invocation, 'ask'),
              another: text(invocation, 'another'),
              json: json(invocation),
              file: text(invocation, 'file') ?? text(invocation, 'f'),
              kind: text(invocation, 'kind'),
              size: text(invocation, 'size'),
              risk: text(invocation, 'risk'),
              tag: list(invocation, 'tag'),
              no: list(invocation, 'no'),
              goalUnclear: on(invocation, 'goalUnclear'),
              assume: list(invocation, 'assume'),
              assumeBlocking: list(invocation, 'assumeBlocking'),
              discovery: list(invocation, 'discovery'),
              emergency: on(invocation, 'emergency'),
              perf: list(invocation, 'perf'),
              perfMode: text(invocation, 'perfMode'),
              title: text(invocation, 'title'),
              lessRisk: text(invocation, 'lessRisk'),
              topic: text(invocation, 'topic'),
            });
          },
          { verb: 'task triage', options: ['ask'], files: ['file', 'f'] },
        ),
        'task answer': verb(
          async invocation => {
            await work.answer(first(invocation), {
              text: text(invocation, 'text'),
              next: list(invocation, 'next'),
              file: text(invocation, 'file') ?? text(invocation, 'f'),
              json: json(invocation),
            });
          },
          { verb: 'task answer', options: ['text'], files: ['file', 'f'] },
        ),
        'task unknown': verb(async invocation => {
          await work.unknown(first(invocation), rest(invocation).join(' '), {
            size: text(invocation, 'size'),
            json: json(invocation),
          });
        }),
        'task stage': verb(
          async invocation => {
            await work.stage(first(invocation), invocation.args[1] ?? '', {
              json: json(invocation),
              reason: text(invocation, 'reason'),
              discoveryFile: text(invocation, 'discoveryFile'),
              clear: on(invocation, 'clear'),
              settle: list(invocation, 'settle'),
            });
          },
          { verb: 'task stage', options: ['reason'], files: ['discoveryFile'] },
        ),
        'task on-merge': verb(async invocation => {
          await work.onMerge(first(invocation), invocation.args[1] ?? '', {
            json: json(invocation),
            from: text(invocation, 'from'),
            pr: text(invocation, 'pr'),
            off: on(invocation, 'off'),
          });
        }),
        'notice follow': verb(async invocation => {
          await follows.follow(first(invocation), text(invocation, 'on'), json(invocation) === true);
        }),
        'notice unfollow': verb(async invocation => {
          await follows.unfollow(first(invocation), json(invocation) === true);
        }),
        'task spec': verb(async invocation => {
          await spec.spec(first(invocation), {
            json: json(invocation),
            file: text(invocation, 'file') ?? text(invocation, 'f'),
            template: text(invocation, 'template'),
            // `--open-work all`: the shell cannot know the flag takes a value, so `all` may arrive as its value or as a second word.
            openWork: on(invocation, 'openWork') || text(invocation, 'openWork') !== undefined,
            all: text(invocation, 'openWork') === 'all' || rest(invocation).includes('all'),
          });
        }),
        'task design': verb(async invocation => {
          await design.design(first(invocation), {
            from: text(invocation, 'from'),
            draft: on(invocation, 'draft'),
            check: text(invocation, 'check'),
            get: text(invocation, 'get'),
            version: text(invocation, 'version'),
            withdraw: text(invocation, 'withdraw'),
            json: json(invocation),
          });
        }),
        'task comments': verb(
          async invocation => {
            await comments.comments(first(invocation), invocation.args[1], {
              answer: text(invocation, 'answer'),
              all: on(invocation, 'all'),
              json: json(invocation),
            });
          },
          { verb: 'task comments', from: 1 },
        ),
        'task approve': verb(
          async invocation => {
            const said = {
              json: json(invocation),
              version: text(invocation, 'version'),
              note: text(invocation, 'note'),
            };
            await (on(invocation, 'design') ? design : spec).approve(first(invocation), said);
          },
          { verb: 'task approve', options: ['note'] },
        ),
        'task supersede': verb(
          async invocation => {
            await spec.supersede(first(invocation), {
              json: json(invocation),
              words: text(invocation, 'words'),
              file: text(invocation, 'file') ?? text(invocation, 'f'),
            });
          },
          { verb: 'task supersede', options: ['words'], files: ['file', 'f'] },
        ),
        'task progress': verb(async invocation => {
          await board.progress(first(invocation), {
            now: text(invocation, 'now'),
            done: text(invocation, 'done'),
            next: text(invocation, 'next'),
            file: text(invocation, 'file'),
            json: json(invocation),
          });
        }),
        'task focus': verb(async invocation => {
          await board.focus(first(invocation), withJson(invocation));
        }),
        'task skip': verb(
          async invocation => {
            await board.skip(invocation.args, withJson(invocation));
          },
          { verb: 'task skip', from: 0 },
        ),
        'task block': verb(async invocation => {
          await board.block(first(invocation), rest(invocation), {
            ...withJson(invocation),
            kind: text(invocation, 'kind'),
            on: text(invocation, 'on'),
            freedBy: text(invocation, 'freed-by'),
            nudge: text(invocation, 'nudge'),
          });
        }),
        'task snooze': verb(async invocation => {
          await board.snooze(first(invocation), rest(invocation), {
            ...withJson(invocation),
            until: text(invocation, 'until'),
          });
        }),
        'task unblock': verb(async invocation => {
          await board.unblock(first(invocation), {
            ...withReason(invocation),
            kind: text(invocation, 'kind'),
            on: text(invocation, 'on'),
          });
        }),
        'task depend': verb(async invocation => {
          await board.depend(first(invocation), invocation.args[1] ?? '', {
            json: json(invocation),
            until: text(invocation, 'until'),
            freedBy: text(invocation, 'freed-by'),
            override: text(invocation, 'override'),
          });
        }),
        'task undepend': verb(async invocation => {
          await board.undepend(first(invocation), invocation.args[1] ?? '', withReason(invocation));
        }),
        'task drop': verb(
          async invocation => {
            await board.drop(first(invocation), withReason(invocation));
          },
          { verb: 'task drop', options: ['reason'] },
        ),
        'task bring-back': verb(
          async invocation => {
            await board.bringBack(first(invocation), withReason(invocation));
          },
          { verb: 'task bring-back', options: ['reason'] },
        ),
        'task clarify': verb(
          async invocation => {
            await board.clarify(first(invocation), rest(invocation), {
              json: json(invocation),
              source: text(invocation, 'source'),
            });
          },
          { verb: 'task clarify', from: 1 },
        ),
        'task link': verb(async invocation => {
          await board.link(first(invocation), {
            json: json(invocation),
            pr: text(invocation, 'pr'),
            branch: text(invocation, 'branch'),
            commit: text(invocation, 'commit'),
            doc: text(invocation, 'doc'),
          });
        }),
        'task assign': verb(async invocation => {
          await board.assign(first(invocation), invocation.args[1], {
            json: json(invocation),
            none: on(invocation, 'none'),
          });
        }),
        'task claim': verb(async invocation => {
          await board.claim(first(invocation), withJson(invocation));
        }),
        'task adopt': verb(async invocation => {
          await board.adopt(first(invocation), withReason(invocation));
        }),
        'task note': verb(
          async invocation => {
            await board.note(first(invocation), rest(invocation), withJson(invocation));
          },
          { verb: 'task note', from: 1 },
        ),
        'task order': verb(async invocation => {
          await board.order(first(invocation), invocation.args[1], {
            json: json(invocation),
            none: on(invocation, 'none'),
          });
        }),
        'task reparent': verb(async invocation => {
          await board.reparent(first(invocation), {
            json: json(invocation),
            parent: text(invocation, 'parent'),
            none: on(invocation, 'none'),
            reason: text(invocation, 'reason'),
          });
        }),
        'task file': verb(async invocation => {
          await board.file(first(invocation), invocation.args[1] ?? '', {
            json: json(invocation),
            remove: on(invocation, 'remove'),
            reason: text(invocation, 'reason'),
          });
        }),
        'notice ls': verb(async invocation => {
          await listNotices(client, output, gateway, { json: json(invocation) });
        }),
        'notice take': verb(
          async invocation => await takeNotices(client, output, invocation.args, { json: json(invocation) }),
        ),
        'notice wait': verb(
          async invocation =>
            await takeNotices(client, output, invocation.args, {
              json: json(invocation),
              wait: { until: text(invocation, 'until'), why: text(invocation, 'why') },
            }),
        ),
        'board plan': verb(async invocation => {
          await boardPlan(client, output, { json: json(invocation) });
        }),
        'board units': verb(async invocation => {
          await boardUnits(client, output, { json: json(invocation) });
        }),
        'board trains': verb(async invocation => {
          await boardTrains(client, output, { json: json(invocation) });
        }),
        'board join': verb(async invocation => {
          return await boardJoin(client, output, first(invocation), {
            json: json(invocation),
            replaces: text(invocation, 'replaces'),
            reason: text(invocation, 'reason'),
          });
        }),
        'task merge': verb(async invocation => {
          await mergeTasks(gateway, output, invocation.args, {
            json: json(invocation),
            into: text(invocation, 'into'),
            why: text(invocation, 'why'),
            undo: text(invocation, 'undo'),
          });
        }),
        'task merge-gate': verb(
          async invocation =>
            await checkMergeGate(
              async pr => await gateway.mergeGate(pr),
              { report: message => io.out(`${message}\n`), diagnostic: message => io.err(`${message}\n`) },
              first(invocation),
            ),
        ),
        'task edit': verb(async invocation => {
          await board.edit(first(invocation), {
            json: json(invocation),
            title: text(invocation, 'title'),
            summary: text(invocation, 'summary'),
            premise: listOrUndefined(invocation, 'premise'),
            context: listOrUndefined(invocation, 'context'),
            term: list(invocation, 'term'),
            brief: text(invocation, 'brief'),
            briefFile: text(invocation, 'briefFile'),
            howToTest: text(invocation, 'howToTest'),
            howToTestFile: text(invocation, 'howToTestFile'),
            visibility: text(invocation, 'visibility'),
          });
        }),
        'task patch': verb(async invocation => {
          await board.patch(first(invocation), {
            json: json(invocation),
            file: text(invocation, 'file') ?? text(invocation, 'f'),
          });
        }),
        'task refile': verb(async invocation => {
          await board.refile(first(invocation), {
            json: json(invocation),
            project: text(invocation, 'project'),
            reason: text(invocation, 'reason'),
          });
        }),
        // The owner's switch (V-0091, V-0092).
        'board on': verb(async invocation => {
          await projects.turn(target(invocation), true);
        }),
        'board off': verb(async invocation => {
          await projects.turn(target(invocation), false);
        }),
      },
    };
  },
});
