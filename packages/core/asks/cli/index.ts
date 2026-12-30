import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { readConfigText } from '@ferretry/std/yaml';
import { z } from 'zod';
import manifest from '../manifest.ts';
import { AskIdSchema, MAX_OBJECT_FILE_BYTES, stripAskReferenceSigil } from '../contract/v2/index.ts';
import { ANSWER_ON_ITEM, callOnce, MAY_HAVE_APPLIED_WORDS } from '../contract/index.ts';
import { AsksController } from './lib/controller.ts';
import { agendaAll, ALL_BUDGET_MS, ALL_GRACE_MS } from './lib/all.ts';
import { itemVerbs } from './lib/item-verbs.ts';
import { rawOf, readVerb } from './lib/verb-flags.ts';
import { namesFile, oldAddRefusal, type OpenTopic } from './lib/old-add.ts';
import { composeNoticeRequest } from './lib/notify.ts';
import { RequestsController } from './lib/requests.ts';
import { WRITING_GUIDE } from './lib/guide.ts';
import { RulesController } from './lib/rules.ts';
import { wordsTaker } from '@ferretry/std/words-from-input';
import { AgendaDocController } from './lib/agenda-doc.ts';
import { JoinItemsController } from './lib/join-items.ts';

const text = (value: string | boolean | readonly string[] | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

const OwnTopicsSchema = z.object({
  topics: z.array(z.object({ id: z.string(), topic: z.object({ title: z.string() }) })).default([]),
});

/**
 * Asks' CLI half: every `fy agenda` item verb (`add`, `put`, `show`, `ls`, `history`, `snooze`, `unsnooze`, `done`, `dismiss`, `merge`) and
 * `fy notify`. The v4 verbs `edit rest log split step needs-info discuss surface send-now` are gone in 5.0: the shell
 * refuses them as it refuses any word that is no verb (exit 2), and the routes answer their requests 410.
 * They speak Asks' own board routes, so a ferret can raise, follow and answer its owner with the Agenda plugin off; the
 * Agenda plugin adds only its own views (`fy agenda`, `open`, `mode`, `clear`). `fy ask` is the shell's own list-and-answer.
 */
export default implementCli(manifest, {
  build(ctx) {
    const { client, io } = ctx;
    // A file read once (stdin cannot be read twice): the item verbs below look at it for `type:` before the old put takes it.
    const read = new Map<string, string>();
    const readOnce =
      ctx.readText === undefined
        ? undefined
        : async (path: string): Promise<string> => {
            const had = read.get(path);
            if (had !== undefined) return had;
            const fresh = await (ctx.readText as (path: string) => Promise<string>)(path);
            read.set(path, fresh);
            return fresh;
          };
    const words = wordsTaker({ io, readText: readOnce });
    const { item, refused } = itemVerbs(
      { ...ctx, ...(readOnce === undefined ? {} : { readText: readOnce }) },
      (...deps) => new AsksController(...deps),
    );
    // The agenda written as a document (`fy topic agenda …`, `fy agenda doc …`) and the Requests (`fy request …`). A failure is its sentence with exit 1.
    const terminal = {
      success: (message: string) => io.out(`${message}\n`),
      readFile: async (path: string) => {
        if (readOnce === undefined) throw new Error(`${path} cannot be read here`);
        return await readOnce(path);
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
    const ferret = text(ctx.env?.FY_SESSION_ID);
    const topics = sentence(() => new AgendaDocController(client as never, terminal));
    // The agenda verbs run by their home's name (`fy agenda doc …`): the sentences they print name that one.
    const docs = sentence(() => new AgendaDocController(client as never, terminal, 'agenda doc'));
    const joins = sentence(() => new JoinItemsController(client as never, terminal));
    const requests = sentence(() => new RequestsController(client as never, terminal));
    // A removed verb still reads its options (an unknown one is named), then says what to run instead.
    // An old word ends with 2, the code every word that is gone has.
    const gone = (sentence: string): number => {
      refused(sentence);
      return 2;
    };
    /** The ferret's own open topics, so the new command names the one that stands already; none when they cannot be read (the refusal comes anyway). */
    const openTopics = async (): Promise<readonly OpenTopic[]> => {
      if (ferret === undefined) return [];
      try {
        const own = OwnTopicsSchema.parse(await client.call('GET /v1/agendas', { query: { ferret } }));
        return own.topics.map(({ id, topic }) => ({ id, title: topic.title }));
      } catch {
        return [];
      }
    };
    const goneVerb = (sentence: string) => async (invocation: VerbInvocation) => {
      const read = readVerb('put', invocation);
      return !read.ok && read.message.includes('unknown option') ? refused(read.message) : gone(sentence);
    };
    const failed = (message: string): number => {
      io.err(`${message}\n`);
      return 1;
    };
    const id = (invocation: VerbInvocation): string => {
      const named = text(invocation.args[0]);
      if (named === undefined)
        throw new Error('nothing is named: write its number, like A12 (a shell drops a bare # and all behind it)');
      return stripAskReferenceSigil(named);
    };
    const showOld = item('show', async (c, [id], f) => void (await c.show(id as string, f)));
    const putOld = item('put', async (c, [id], f) => void (await c.put(id as string, f)));
    /** A file with a top-level `type:` is an item (one door); anything else is the document the old put takes. */
    const isItemFile = async (path: string): Promise<boolean> => {
      try {
        const parsed = readConfigText(
          await (readOnce as (path: string) => Promise<string>)(path),
          MAX_OBJECT_FILE_BYTES,
        );
        return (
          parsed.ok &&
          parsed.read.value !== null &&
          typeof parsed.read.value === 'object' &&
          'type' in parsed.read.value
        );
      } catch {
        return false;
      }
    };
    /** `fy agenda rule …`: a ferret keeps its own rules, so these run inside one (`FY_SESSION_ID`). */
    const ruleVerb =
      (run: (c: RulesController, invocation: VerbInvocation) => Promise<void>) =>
      async (invocation: VerbInvocation) => {
        if (ferret === undefined)
          return failed('rules belong to a ferret: run this inside the ferret that was given them');
        return await sentence(() => new RulesController(client as never, io, ferret))(run)(invocation);
      };
    const word = (invocation: VerbInvocation, name: string): string | undefined => text(invocation.options[name]);
    // The verbs of an agenda written as a whole document, once, under the name they are run by (the list by topic is Topics': `fy topic items`).
    const agendaObjectVerbs = (via: typeof topics) => ({
      new: via((c, v) => c.newAgenda(word(v, 'file'), v.options.new === true, word(v, 'reason'))),
      show: via((c, v) => c.showAgenda(id(v), v.options.yaml === true, v.options.changes === true)),
      put: via((c, v) =>
        c.putAgenda(
          id(v),
          word(v, 'file'),
          (word(v, 'stillTrue') ?? word(v, 'still-true') ?? '')
            .split(',')
            .map(name => name.trim())
            .filter(name => name !== ''),
        ),
      ),
      answer: via(async (c, typed) => {
        // `--reply -` and `--text -` read standard input.
        const options = await words.flags(
          typed.options,
          ['reply', 'text'],
          `fy ${via === topics ? 'topic agenda' : 'agenda doc'} answer ${id(typed)}`,
          typed.options.values === '-' ? '--values' : undefined,
        );
        // Only a changed set of options makes a new invocation: a verb with no `-` is handed exactly what the shell gave it.
        const v = options === undefined ? typed : { ...typed, options };
        await c.answerAgenda(id(v), {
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
        });
      }),
    });
    const topicAgenda = agendaObjectVerbs(topics);
    const docAgenda = agendaObjectVerbs(docs);
    return {
      verbs: {
        'topic agenda new': topicAgenda.new,
        'topic agenda show <id>': topicAgenda.show,
        'topic agenda put <id>': topicAgenda.put,
        'topic agenda answer <id>': topicAgenda.answer,
        'agenda doc new': docAgenda.new,
        'agenda doc show <id>': docAgenda.show,
        'agenda doc put <id>': docAgenda.put,
        'agenda doc answer <id>': docAgenda.answer,
        'request ls': requests(c => c.list()),
        'request end <id>': requests((c, v) => c.end(id(v), word(v, 'reason'))),
        'agenda add': async invocation => {
          // One form for every item: a file. The flags it had before are answered with the whole new command, and nothing is written.
          const raw = rawOf(invocation);
          if (!namesFile(raw)) return gone(oldAddRefusal(raw, await openTopics()));
          const read = readVerb('add', invocation);
          if (!read.ok) return refused(read.message);
          const { file, newItem, reason, json } = read.flags;
          return await topics(c => c.addItem(text(file), newItem === true, text(reason), json === true))(invocation);
        },
        'agenda answer <id> <text...>': goneVerb(
          `\`fy agenda answer\` is gone: answer the owner by rewriting the item, ${ANSWER_ON_ITEM}: fy agenda show <id> --yaml > f, edit f, fy agenda put <id> --file f`,
        ),
        'agenda show <id>': async invocation => {
          if (
            invocation.options.yaml !== true ||
            invocation.options.json === true ||
            word(invocation, 'tab') !== undefined
          ) {
            const code = await showOld(invocation);
            if (code === 0 && invocation.options.json !== true && word(invocation, 'tab') === undefined)
              await joins(async c => await c.say(id(invocation)))(invocation);
            return code;
          }
          // The daemon's document route refuses an agenda, so today's print fails first for an item and the item is then asked for. (A daemon from before that still prints the old shape: update it.)
          const held: string[] = [];
          const quiet = itemVerbs(
            {
              ...ctx,
              // a plain pair of functions: the shell's io may be an object whose methods a spread would drop
              io: {
                out: (message: string) => io.out(message),
                err: (message: string) => void held.push(message),
              } as typeof io,
              ...(readOnce === undefined ? {} : { readText: readOnce }),
            },
            (...deps) => new AsksController(...deps),
          );
          const first = await quiet.item(
            'show',
            async (c, [shownId], f) => void (await c.show(shownId as string, f)),
          )(invocation);
          if (first === 0) return 0;
          // A refusal made before any call (the machine agenda has no document) is final: nothing is asked of the daemon.
          if (held.some(message => message.includes('machine agenda'))) {
            for (const message of held) io.err(message);
            return first;
          }
          const shown: boolean[] = [];
          await topics(async c => void shown.push(await c.showItemYaml(id(invocation))))(invocation);
          if (shown[0] === true) return 0;
          for (const message of held) io.err(message);
          return first;
        },
        'agenda patch <id>': goneVerb(
          '`fy agenda patch` is now `fy agenda put <id> --file f` (fy agenda show <id> --yaml > f first)',
        ),
        'agenda put <id>': async invocation => {
          const path = word(invocation, 'file');
          if (path !== undefined && readOnce !== undefined && (await isItemFile(path)))
            return await topics((c, v) =>
              c.putItem(
                id(v),
                path,
                (word(v, 'stillTrue') ?? word(v, 'still-true') ?? '')
                  .split(',')
                  .map(name => name.trim())
                  .filter(name => name !== ''),
              ),
            )(invocation);
          return await putOld(invocation);
        },
        'agenda rule add <words...>': ruleVerb(async (c, v) =>
          c.add(await words.positional(v.args, 'fy agenda rule add')),
        ),
        'agenda rule replace <id> <words...>': ruleVerb(async (c, v) =>
          c.replace(
            v.args[0] as string,
            await words.positional(v.args.slice(1), `fy agenda rule replace ${v.args[0] as string}`),
          ),
        ),
        'agenda rule drop <id>': ruleVerb((c, v) => c.drop(v.args[0] as string)),
        'agenda rules': ruleVerb((c, v) => c.list(v.options.all === true)),
        'agenda guide': async () => {
          io.out(WRITING_GUIDE);
          return 0;
        },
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
        'agenda merge': joins(async (c, v) =>
          word(v, 'undo') === undefined
            ? await c.merge(v.args, word(v, 'into'), word(v, 'why'), v.options.same === true)
            : await c.undo(word(v, 'undo') as string),
        ),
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
              noAck: invocation.options.ack === false,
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
          // The machine names what it added; one that does not (an older one) is still the owner's to see.
          const added = AskIdSchema.safeParse(
            sent.kind === 'done' ? (sent.answer as { readonly added?: unknown } | undefined)?.added : undefined,
          );
          const where = added.success ? `It is on the agenda as ^${added.data}` : 'The owner sees it on the agenda';
          io.out(`Sent. ${where}${buzzes ? ' and their phone buzzes' : ''}.\n`);
          return 0;
        },
      },
    };
  },
});
