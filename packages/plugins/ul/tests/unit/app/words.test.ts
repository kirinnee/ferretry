import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ShownWord, UL_PROVIDED_APP_HOOKS, UL_WORDS_HOOK } from '../../../contract/index.ts';
import { ulWords } from '../../../app/words.ts';

/** A daemon that answers each text its words and counts every request: a request is the only cost the page has. */
const daemon = (answers: Record<string, readonly ShownWord[] | Error>) => {
  const asked: string[] = [];
  const hearing = new Set<(payload: { kind: string; id: string }) => void>();
  const client = {
    call: async (_route: string, init?: { readonly params?: Readonly<Record<string, string>> }) => {
      const at = `${init?.params?.kind}/${init?.params?.id}`;
      asked.push(at);
      await Promise.resolve();
      const answer = answers[at] ?? [];
      if (answer instanceof Error) throw answer;
      return { words: answer };
    },
    subscribe: (_event: unknown, listener: (payload: { kind: string; id: string }) => void) => {
      hearing.add(listener);
      return () => {
        hearing.delete(listener);
      };
    },
  } as unknown as PluginClient;
  return {
    client,
    asked,
    answers,
    hearing,
    said: (kind: string, id: string) => {
      for (const each of hearing) each({ kind, id });
    },
  };
};

const NAS: ShownWord = { term: 'NAS', aliases: ['NASes'], meaning: 'The disk at home', from: 'project' };
const BED: ShownWord = { term: 'bed', meaning: 'A strip of earth', from: 'item' };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

/** A page that comes back, and a clock that waits, by hand. */
const coming = () => {
  const again: (() => void)[] = [];
  const waiting: { at: number; run: () => void }[] = [];
  let stopped = 0;
  let time = 0;
  return {
    comingBack: (call: () => void) => {
      again.push(call);
      return () => {
        stopped += 1;
      };
    },
    now: () => time,
    after: (ms: number, run: () => void) => {
      const timer = { at: time + ms, run };
      waiting.push(timer);
      return () => {
        const at = waiting.indexOf(timer);
        if (at >= 0) waiting.splice(at, 1);
      };
    },
    waits: () => waiting.map(timer => timer.at - time),
    advance: (ms: number) => {
      time += ms;
      for (const due of waiting.filter(timer => timer.at <= time)) {
        waiting.splice(waiting.indexOf(due), 1);
        due.run();
      }
    },
    fire: () => {
      for (const call of again) call();
    },
    stopped: () => stopped,
  };
};

describe('UL words, as the shell reads them', () => {
  test('the hook it gives has the shape the shell door checks', () => {
    const value = ulWords(daemon({}).client);
    expect(UL_PROVIDED_APP_HOOKS[UL_WORDS_HOOK](value)).toBe(true);
  });

  test('one read when a text opens: its words come with the sentence that says where each comes from, the same list until they change', async () => {
    const { client, asked } = daemon({ 'item/A12': [NAS, BED] });
    const words = ulWords(client, coming());
    const changes: number[] = [];
    const stop = words.watch({ item: 'A12', stamp: '1' }, () => changes.push(1));
    expect(words.read({ item: 'A12' })).toEqual([]);
    await settle();
    expect(asked).toEqual(['item/A12']);
    expect(changes.length).toBe(1);
    expect(words.read({ item: 'A12' })).toEqual([
      { term: 'NAS', aliases: ['NASes'], meaning: 'The disk at home', from: 'From the project' },
      { term: 'bed', meaning: 'A strip of earth', from: 'From this item' },
    ]);
    expect(words.read({ item: 'A12' })).toBe(words.read({ item: 'A12' }));
    stop();
  });

  test('a second place that reads the same text asks nothing; a rewritten text (its stamp) is read again', async () => {
    const { client, asked, answers } = daemon({ 'topic/T1': [NAS] });
    const words = ulWords(client, coming());
    const one = words.watch({ topic: 'T1', stamp: '1' }, () => undefined);
    const two = words.watch({ topic: 'T1', stamp: '1' }, () => undefined);
    await settle();
    expect(asked.length).toBe(1);
    answers['topic/T1'] = [NAS, BED];
    const changes: number[] = [];
    const three = words.watch({ topic: 'T1', stamp: '2' }, () => changes.push(1));
    await settle();
    expect(asked.length).toBe(2);
    expect(words.read({ topic: 'T1' }).length).toBe(2);
    for (const stop of [one, two, three]) stop();
  });

  test('the same words again say nothing and are the same list', async () => {
    const { client } = daemon({ 'task/F1': [BED] });
    const around = coming();
    const words = ulWords(client, around);
    let changes = 0;
    const stop = words.watch({ task: 'F1' }, () => (changes += 1));
    await settle();
    const first = words.read({ task: 'F1' });
    around.advance(6000);
    around.fire();
    await settle();
    expect(changes).toBe(1);
    expect(words.read({ task: 'F1' })).toBe(first);
    stop();
  });

  test('a word set while the page stands open appears when the page comes back, and not more than once in five seconds', async () => {
    const { client, asked, answers } = daemon({ 'ferret/abc': [] });
    const around = coming();
    const words = ulWords(client, around);
    const stop = words.watch({ ferret: 'abc' }, () => undefined);
    await settle();
    answers['ferret/abc'] = [BED];
    around.advance(1000);
    around.fire();
    await settle();
    expect(asked.length).toBe(1);
    around.advance(6000);
    around.fire();
    await settle();
    expect(asked.length).toBe(2);
    expect(words.read({ ferret: 'abc' }).length).toBe(1);
    stop();
    expect(around.stopped()).toBe(1);
  });

  test('words written while the page stands open: the item named is read again, a topic rereads every open text, and nothing listens once all are closed', async () => {
    const { client, asked, answers, hearing, said } = daemon({ 'item/A1': [], 'item/A2': [], 'ferret/f': [] });
    const words = ulWords(client, coming());
    const stops = [{ item: 'A1' }, { item: 'A2' }, { ferret: 'f' }].map(shown => words.watch(shown, () => undefined));
    await settle();
    expect(asked.length).toBe(3);
    answers['item/A1'] = [BED];
    said('item', 'A1');
    await settle();
    expect(asked.slice(3)).toEqual(['item/A1']);
    expect(words.read({ item: 'A1' }).length).toBe(1);
    said('topic', 'T1');
    await settle();
    expect(asked.slice(4).sort()).toEqual(['ferret/f', 'item/A1', 'item/A2']);
    expect(hearing.size).toBe(1);
    for (const stop of stops) stop();
    expect(hearing.size).toBe(0);
  });

  test('a change heard while a read is still going is read once more when that read ends, and only once', async () => {
    const releases: (() => void)[] = [];
    const asked: string[] = [];
    const hearing = new Set<(payload: { kind: string; id: string }) => void>();
    const client = {
      call: async (_route: string, init?: { readonly params?: Readonly<Record<string, string>> }) => {
        asked.push(`${init?.params?.kind}/${init?.params?.id}`);
        await new Promise<void>(done => releases.push(done));
        return { words: [BED] };
      },
      subscribe: (_event: unknown, listener: (payload: { kind: string; id: string }) => void) => {
        hearing.add(listener);
        return () => {
          hearing.delete(listener);
        };
      },
    } as unknown as PluginClient;
    const words = ulWords(client, coming());
    const stop = words.watch({ item: 'A1' }, () => undefined);
    await settle();
    expect(asked).toEqual(['item/A1']);
    for (const each of hearing) {
      each({ kind: 'item', id: 'A1' });
      each({ kind: 'item', id: 'A1' });
    }
    await settle();
    expect(asked.length).toBe(1);
    releases.shift()?.();
    await settle();
    expect(asked.length).toBe(2);
    releases.shift()?.();
    await settle();
    expect(asked.length).toBe(2);
    expect(words.read({ item: 'A1' }).length).toBe(1);
    stop();
  });

  test('the browser’s own coming back is the tab turning visible or the window taking focus, never while hidden, and it stops listening', async () => {
    const heard = { document: new Map<string, () => void>(), window: new Map<string, () => void>() };
    const host = globalThis as Record<string, unknown>;
    const was = { document: host.document, window: host.window };
    const page = {
      visibilityState: 'hidden',
      addEventListener: (name: string, call: () => void) => heard.document.set(name, call),
      removeEventListener: (name: string) => heard.document.delete(name),
    };
    host.document = page;
    host.window = {
      addEventListener: (name: string, call: () => void) => heard.window.set(name, call),
      removeEventListener: (name: string) => heard.window.delete(name),
    };
    try {
      const { client, asked } = daemon({ 'item/A1': [] });
      let time = 0;
      const words = ulWords(client, { now: () => time });
      const stop = words.watch({ item: 'A1' }, () => undefined);
      await settle();
      expect(asked.length).toBe(1);
      time += 6000;
      heard.document.get('visibilitychange')?.();
      await settle();
      expect(asked.length).toBe(1);
      page.visibilityState = 'visible';
      heard.document.get('visibilitychange')?.();
      await settle();
      expect(asked.length).toBe(2);
      time += 6000;
      heard.window.get('focus')?.();
      await settle();
      expect(asked.length).toBe(3);
      stop();
      expect([heard.document.size, heard.window.size]).toEqual([0, 0]);
    } finally {
      for (const key of ['document', 'window'] as const) {
        if (was[key] === undefined) delete host[key];
        else host[key] = was[key];
      }
    }
  });

  test('a read that fails leaves the words read before; a text that names nothing asks nothing', async () => {
    const { client, asked, answers } = daemon({ 'item/A1': [BED] });
    const around = coming();
    const words = ulWords(client, around);
    const stop = words.watch({ item: 'A1' }, () => undefined);
    await settle();
    answers['item/A1'] = new Error('down');
    around.advance(6000);
    around.fire();
    await settle();
    expect(words.read({ item: 'A1' }).length).toBe(1);
    const none = words.watch({}, () => undefined);
    await settle();
    expect(asked.filter(each => each !== 'item/A1').length).toBe(0);
    none();
    stop();
  });

  test('the words of a closed page stay for the next open, and only fifty texts are remembered', async () => {
    const answers: Record<string, readonly ShownWord[]> = {};
    for (let n = 0; n < 60; n += 1) answers[`item/A${n}`] = [BED];
    const { client, asked } = daemon(answers);
    const words = ulWords(client, coming());
    for (let n = 0; n < 60; n += 1) {
      const stop = words.watch({ item: `A${n}` }, () => undefined);
      await settle();
      stop();
    }
    expect(words.read({ item: 'A59' }).length).toBe(1);
    expect(words.read({ item: 'A0' })).toEqual([]);
    expect(asked.length).toBe(60);
  });
});

describe('the sentence under a word of a part of the project', () => {
  test('says the part ("From Orders"), as one line; a word with no part says as before', async () => {
    const BASKET: ShownWord = { term: 'basket', meaning: 'What is picked', from: 'project', space: 'Orders' };
    const SPREAD: ShownWord = { term: 'cart', meaning: 'A cart', from: 'project', space: '  Order \n  intake ' };
    const { client } = daemon({ 'item/A12': [BASKET, SPREAD, NAS] });
    const words = ulWords(client, coming());
    const stop = words.watch({ item: 'A12' }, () => undefined);
    await settle();
    expect(words.read({ item: 'A12' }).map(term => [term.term, term.from])).toEqual([
      ['basket', 'From Orders'],
      ['cart', 'From Order intake'],
      ['NAS', 'From the project'],
    ]);
    stop();
  });
});

describe('a part’s name under a word is only ever one plain line', () => {
  const lineOf = async (word: ShownWord): Promise<string | undefined> => {
    const { client } = daemon({ 'item/A12': [word] });
    const words = ulWords(client, coming());
    const stop = words.watch({ item: 'A12' }, () => undefined);
    await settle();
    const from = words.read({ item: 'A12' })[0]?.from;
    stop();
    return from;
  };
  const WORD = { term: 'basket', meaning: 'What is picked', from: 'project' } as const;

  test('an old answer, with no key, says "From the project", and "From the topic" and "From this item" stay as they were', async () => {
    expect(await lineOf(WORD)).toBe('From the project');
    expect(await lineOf({ ...WORD, from: 'topic' })).toBe('From the topic');
    expect(await lineOf({ ...WORD, from: 'item' })).toBe('From this item');
  });

  test('a hostile name is not Markdown, not a link and not more than one line: it is shown letter for letter, whole', async () => {
    // Markdown and markup stay as written (the engine draws the line as text); control, break and format characters are blanks
    expect(await lineOf({ ...WORD, space: '[Pay](https://evil.test) **now** <b>x</b>' })).toBe(
      'From [Pay](https://evil.test) **now** <b>x</b>',
    );
    expect(await lineOf({ ...WORD, space: 'Pay\nSecond line\r\n\tthird\u0007' })).toBe('From Pay Second line third');
    expect(await lineOf({ ...WORD, space: '\u202Egnidnuf\u200B\u2066Orders' })).toBe('From gnidnufOrders');
    // blanks and nothing but invisible characters are no name: the line of an old answer
    expect(await lineOf({ ...WORD, space: ' \n\t ' })).toBe('From the project');
    expect(await lineOf({ ...WORD, space: '\u200B\u202E' })).toBe('From the project');
    // the contract's cap is 100 characters: a name of exactly that stands whole, an emoji (two code units) is never cut, and a longer one is a wrong shape, so the word is not shown at all
    expect(await lineOf({ ...WORD, space: 'x'.repeat(100) })).toBe(`From ${'x'.repeat(100)}`);
    const pairs = await lineOf({ ...WORD, space: '\u{1F33F}'.repeat(50) });
    expect(pairs).toBe(`From ${'\u{1F33F}'.repeat(50)}`);
    expect(pairs?.includes('\uFFFD')).toBe(false);
    expect(await lineOf({ ...WORD, space: 'x'.repeat(101) })).toBeUndefined();
  });
});

describe('a read that failed is tried again, a little later, while somebody watches the text', () => {
  const refused = (status: number) => Object.assign(new Error(`answered ${String(status)}`), { status });

  test('after 1, 4 and 15 seconds, then it rests; the dot comes with the first answer that holds words', async () => {
    const { client, asked, answers } = daemon({ 'task/F1': refused(503) });
    const around = coming();
    const words = ulWords(client, around);
    const changes: number[] = [];
    const stop = words.watch({ task: 'F1' }, () => changes.push(1));
    await settle();
    expect([asked.length, around.waits()]).toEqual([1, [1000]]);
    around.advance(1000);
    await settle();
    expect([asked.length, around.waits()]).toEqual([2, [4000]]);
    answers['task/F1'] = [NAS];
    around.advance(4000);
    await settle();
    expect(asked.length).toBe(3);
    expect(words.read({ task: 'F1' }).map(term => term.term)).toEqual(['NAS']);
    expect([changes.length, around.waits()]).toEqual([1, []]);
    stop();
  });

  test('three failed tries in a row and it rests until the next look; a look (the window coming back) starts the count again', async () => {
    const { client, asked } = daemon({ 'task/F1': refused(404) });
    const around = coming();
    const words = ulWords(client, around);
    const stop = words.watch({ task: 'F1' }, () => undefined);
    await settle();
    for (const ms of [1000, 4000, 15000]) {
      around.advance(ms);
      await settle();
    }
    expect([asked.length, around.waits()]).toEqual([4, []]);
    around.advance(60_000);
    await settle();
    expect(asked.length).toBe(4);
    around.fire();
    await settle();
    expect([asked.length, around.waits()]).toEqual([5, [1000]]);
    stop();
  });

  test('a refusal that waiting cannot change (403) rests at once; any other failure, a 404 and a down network included, is tried again', async () => {
    for (const [answer, retried] of [
      [refused(403), false],
      [refused(404), true],
      [refused(503), true],
      [new Error('network down'), true],
    ] as const) {
      const { client } = daemon({ 'task/F1': answer });
      const around = coming();
      const stop = ulWords(client, around).watch({ task: 'F1' }, () => undefined);
      await settle();
      expect(around.waits().length === 1).toBe(retried);
      stop();
    }
  });

  test('nobody watching, nothing is tried: closing the page gives up the retry that waited', async () => {
    const { client, asked } = daemon({ 'task/F1': refused(503) });
    const around = coming();
    const words = ulWords(client, around);
    const stop = words.watch({ task: 'F1' }, () => undefined);
    await settle();
    expect(around.waits()).toEqual([1000]);
    stop();
    expect(around.waits()).toEqual([]);
    around.advance(20_000);
    await settle();
    expect(asked.length).toBe(1);
  });

  test('a good answer ends the count: a later failure starts at one second again', async () => {
    const { client, answers } = daemon({ 'item/A1': [BED] });
    const around = coming();
    const words = ulWords(client, around);
    const stop = words.watch({ item: 'A1' }, () => undefined);
    await settle();
    answers['item/A1'] = refused(503);
    around.advance(6000);
    around.fire();
    await settle();
    expect(around.waits()).toEqual([1000]);
    around.advance(1000);
    await settle();
    expect(around.waits()).toEqual([4000]);
    answers['item/A1'] = [BED, NAS];
    around.advance(4000);
    await settle();
    answers['item/A1'] = refused(503);
    around.advance(6000);
    around.fire();
    await settle();
    expect(around.waits()).toEqual([1000]);
    stop();
  });

  test("the default clock is the browser's: a failure waits on a real timer that closing the page clears", async () => {
    const { client } = daemon({ 'task/F1': refused(503) });
    const stop = ulWords(client, { comingBack: () => () => undefined }).watch({ task: 'F1' }, () => undefined);
    await settle();
    stop();
  });
});
