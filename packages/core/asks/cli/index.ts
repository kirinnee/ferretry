import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { callOnce, MAY_HAVE_APPLIED_WORDS } from '../contract/index.ts';
import { AsksController } from './lib/controller.ts';
import { agendaAll, ALL_BUDGET_MS, ALL_GRACE_MS } from './lib/all.ts';
import { itemVerbs } from './lib/item-verbs.ts';
import { composeNoticeRequest } from './lib/notify.ts';
import { RequestsController } from './lib/requests.ts';
import { TopicsController } from './lib/topics.ts';

const text = (value: string | boolean | readonly string[] | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/**
 * Asks' CLI half: every `fy agenda` item verb (`add`, `answer`, `show`, `patch`, `ls`, `history`, `snooze`, `unsnooze`, `done`, `dismiss`) and
 * `fy notify`. The v4 verbs `edit rest log merge split step needs-info discuss surface send-now` are gone in 5.0: the shell
 * refuses them as it refuses any word that is no verb (exit 2), and the routes answer their requests 410 "removed in 5.0".
 * They speak Asks' own board routes, so a ferret can raise, follow and answer its owner with the Agenda plugin off; the
 * Agenda plugin adds only its own views (`fy agenda`, `open`, `mode`, `clear`). `fy ask` is the shell's own list-and-answer.
 */
export default implementCli(manifest, {
  build(ctx) {
    const { client, io } = ctx;
    const { item } = itemVerbs(ctx, (...deps) => new AsksController(...deps));
    // The two objects (`fy topic …`, `fy topic agenda …`) and the Requests (`fy request …`). A failure is its sentence with exit 1.
    const terminal = {
      success: (message: string) => io.out(`${message}\n`),
      readFile: async (path: string) => {
        if (ctx.readText === undefined) throw new Error(`${path} cannot be read here`);
        return await ctx.readText(path);
      },
    };
    const sentence =
      <Controller>(make: () => Controller) =>
      (run: (c: Controller, invocation: VerbInvocation) => Promise<void>) =>
      async (invocation: VerbInvocation) => {
        try {
          await run(make(), invocation);
          return 0;
        } catch (error) {
          io.err(`${error instanceof Error ? error.message : String(error)}\n`);
          return 1;
        }
      };
    // Inside a ferret (`FY_SESSION_ID`) `topic ls` puts its own topics first; at the owner's terminal it prints the whole list.
    const ferret = text(ctx.env?.FY_SESSION_ID);
    const topics = sentence(() => new TopicsController(client as never, terminal, ferret === undefined, ferret));
    const requests = sentence(() => new RequestsController(client as never, terminal));
    const failed = (message: string): number => {
      io.err(`${message}\n`);
      return 1;
    };
    const id = (invocation: VerbInvocation): string => invocation.args[0] as string;
    const word = (invocation: VerbInvocation, name: string): string | undefined => text(invocation.options[name]);
    return {
      verbs: {
        'topic new': topics((c, v) => c.newTopic(word(v, 'file'))),
        'topic show <id>': topics((c, v) => c.showTopic(id(v), v.options.yaml === true, v.options.changes === true)),
        'topic put <id>': topics((c, v) => c.putTopic(id(v), word(v, 'file'))),
        'topic ls': topics(c => c.listTopics()),
        'topic autonomy <id> <value>': topics((c, v) => c.changeTopic(id(v), 'autonomy', v.args[1] as string)),
        'topic pin <id> <text>': topics((c, v) => c.changeTopic(id(v), 'pin', v.args[1] as string)),
        'topic unpin <id> <pin-id>': topics((c, v) => c.changeTopic(id(v), 'unpin', v.args[1] as string)),
        'topic agenda new': topics((c, v) => c.newAgenda(word(v, 'file'))),
        'topic agenda show <id>': topics((c, v) =>
          c.showAgenda(id(v), v.options.yaml === true, v.options.changes === true),
        ),
        'topic agenda put <id>': topics((c, v) => c.putAgenda(id(v), word(v, 'file'))),
        'topic agenda ls': topics((c, v) => c.listAgendas(word(v, 'topic'), word(v, 'state'), word(v, 'before'))),
        'topic agenda answer <id>': topics((c, v) =>
          c.answerAgenda(id(v), {
            ...(word(v, 'etag') === undefined ? {} : { etag: word(v, 'etag') as string }),
            ...(word(v, 'reply') === undefined ? {} : { reply: word(v, 'reply') as string }),
            ...(word(v, 'choice') === undefined ? {} : { choice: word(v, 'choice') as string }),
            ...(word(v, 'text') === undefined ? {} : { text: word(v, 'text') as string }),
            ...(word(v, 'match') === undefined ? {} : { match: word(v, 'match') as string }),
            ...(word(v, 'values') === undefined ? {} : { values: word(v, 'values') as string }),
            ...(v.options.later === true
              ? { later: true as const }
              : word(v, 'later') === undefined
                ? {}
                : { later: word(v, 'later') as string }),
          }),
        ),
        'request ls': requests(c => c.list()),
        'request end <id>': requests((c, v) => c.end(id(v), word(v, 'reason'))),
        'agenda add [ask...]': item('add', async (c, args, f) => void (await c.add(args, f))),
        'agenda answer <id> <text...>': item(
          'answer',
          async (c, [id, ...words], f) => void (await c.answer(id as string, words, f)),
        ),
        'agenda show <id>': item('show', async (c, [id], f) => void (await c.show(id as string, f))),
        'agenda patch <id>': item('patch', async (c, [id], f) => void (await c.patch(id as string, f))),
        'agenda all': async () => {
          const own = text(ctx.env?.FY_SESSION_ID);
          if (own === undefined)
            return failed('`fy agenda all` prints the topics and items of the ferret it runs inside: run it there');
          if (ctx.clock === undefined) return failed('this fy has no clock to read a time against');
          // ONE deadline for the whole page. At ALL_BUDGET_MS the reads are aborted and the page prints what it has and names what
          // it has not (only when not even the topic list was read does it fail, and the hook prints today's sentence). The page
          // never waits on a read that ignores the signal (the plugin list of a daemon that is down is waited out for a minute),
          // but a second, short grace stops the verb waiting on the page itself. The shell then ends the process (bin/fy.ts).
          const reads = new AbortController();
          const done = new AbortController();
          const grace = new Promise<never>((_resolve, reject) => {
            void ctx.sleep?.(milliseconds(ALL_BUDGET_MS), done.signal).then(
              () => {
                reads.abort();
                return ctx.sleep?.(milliseconds(ALL_GRACE_MS), done.signal).then(
                  () => reject(new Error('the daemon did not answer in time')),
                  () => undefined,
                );
              },
              () => undefined,
            );
          });
          const page = agendaAll(client, {
            ferret: own,
            helper: text(ctx.env?.FY_SUB_FERRET) === '1',
            nowMs: ctx.clock.nowMs(),
            signal: reads.signal,
          });
          // Whoever loses the race must not leave an unhandled rejection behind.
          page.catch(() => undefined);
          grace.catch(() => undefined);
          try {
            io.out(`${await Promise.race([page, grace])}\n`);
            return 0;
          } catch (error) {
            return failed(error instanceof Error ? error.message : String(error));
          } finally {
            done.abort();
          }
        },
        'agenda ls': item('ls', async (c, _args, f) => void (await c.list(f))),
        'agenda history': item('history', async (c, _args, f) => void (await c.history(f))),
        'agenda snooze <id>': item('snooze', async (c, [id], f) => void (await c.snooze(id as string, f))),
        'agenda unsnooze <id>': item('unsnooze', async (c, [id], f) => void (await c.unsnooze(id as string, f))),
        'agenda done <id>': item('done', async (c, [id], f) => void (await c.resolve(id as string, f))),
        'agenda dismiss <id>': item('dismiss', async (c, [id], f) => void (await c.dismiss(id as string, f))),
        notify: async invocation => {
          const fail = (message: string): number => {
            io.err(`${message}\n`);
            return 1;
          };
          // `-s, --session` is the declared flag; `--ferret` is its former spelling. Neither: the ferret this fy runs inside.
          const ferret =
            text(invocation.options.session) ??
            text(invocation.options.s) ??
            text(invocation.options.ferret) ??
            text(ctx.env?.FY_SESSION_ID);
          if (ferret === undefined) return fail('no ferret id — run inside a ferret or pass --session <id>');
          const buzzes = invocation.options.buzz === true;
          let request: ReturnType<typeof composeNoticeRequest>;
          try {
            request = composeNoticeRequest(invocation.args, {
              body: text(invocation.options.body),
              buzz: buzzes,
            });
          } catch (error) {
            return fail(error instanceof Error ? error.message : String(error));
          }
          // One id per call, on every send of it: the daemon applies a request once per id.
          const headers = { 'x-fy-request-id': crypto.randomUUID() };
          const sent = await callOnce(
            () =>
              client.call('POST /v1/ferrets/:ferretId/agenda', {
                params: { ferretId: ferret },
                body: request,
                headers,
              }),
            () => client.call('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId: ferret } }),
            { pause: async ms => void (await ctx.sleep?.(milliseconds(ms))) },
          );
          if (sent.kind === 'may-have-applied') {
            io.err(`${MAY_HAVE_APPLIED_WORDS}\n`);
            io.out(`${JSON.stringify(sent.reconciled).slice(0, 2_000)}\n`);
            return 1;
          }
          io.out(`Sent. The owner sees it in this ferret's agenda${buzzes ? ' and their phone buzzes' : ''}.\n`);
          return 0;
        },
      },
    };
  },
});
