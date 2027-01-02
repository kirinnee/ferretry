import { describe, expect, test } from 'bun:test';
import { HELPER, LAB, OFFICE, OTHER, SECRET, settle, WILLOW } from '../support/world.ts';
import { terminalsWorld } from '../support/terminals-world.ts';

const ended = { kind: 'ended', code: 0, dropped: 0 } as const;

describe('a live terminal is opened only under a yes that names terminals', () => {
  test('without a yes, with one for commands alone, for another ferret, and on a worker that takes none', async () => {
    const none = await terminalsWorld(null);
    expect(await none.open()).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('fy remote ask') });
    const commands = await terminalsWorld(['run']);
    expect(await commands.open()).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('covers no terminals'),
    });
    const both = await terminalsWorld();
    expect(await both.open({}, OTHER)).toMatchObject({ kind: 'refused' });
    expect(await both.open({ worker: 'lab' })).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('takes no terminals yet'),
    });
    for (const each of [none, commands, both]) expect([each.panes, each.opened]).toEqual([[], []]);
  });

  test('the pane is given where its word stands and not the word, and the name of the computer', async () => {
    const world = await terminalsWorld();
    expect(await world.open()).toEqual({
      kind: 'opened',
      name: 'build',
      title: 'build, on office-box',
      worker: 'office-box',
    });
    expect(world.panes).toEqual([
      { ferret: WILLOW, words: ['remote', 'terminal-line', '/words/1'], on: 'office-box', name: 'build' },
    ]);
    expect(world.opened).toEqual([]);
  });

  test('Terminals is off, or refuses: said, and the word is taken away', async () => {
    const world = await terminalsWorld();
    world.paneState.off = true;
    expect(await world.open()).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('off') });
    world.paneState.off = false;
    world.paneState.refuse = 'this session already has a terminal named build';
    expect(await world.open()).toEqual({ kind: 'refused', sentence: world.paneState.refuse });
    expect(world.dropped).toEqual(['/words/1']);
    const one = await world.pane();
    await one.hello();
    expect(one.said).toEqual([expect.stringContaining('not known here')]);
  });

  test('no stored secret in the name of its folder', async () => {
    const world = await terminalsWorld();
    for (const dir of [`/tmp/${SECRET}`, '/tmp/${secret:DB_PASSWORD}'])
      expect(await world.open({ dir })).toMatchObject({ kind: 'refused' });
    world.state.vaultFails = true;
    expect(await world.open({ dir: '/tmp' })).toMatchObject({ kind: 'refused' });
    expect(world.panes).toEqual([]);
  });
});

describe('the word of a pane', () => {
  test('opens one terminal, written down before it goes out, under the grant of the ferret above', async () => {
    const world = await terminalsWorld();
    world.parents[HELPER] = WILLOW;
    await world.open({ dir: '/srv' }, HELPER);
    let written = 0;
    world.state.beforeSend = () => {
      written = (world.lines[OFFICE] ?? []).filter(({ line }) => line === 'opened').length;
    };
    const one = await world.pane();
    await one.hello();
    expect(written).toBe(1);
    expect(world.opened[0]).toMatchObject({
      worker: OFFICE,
      spec: { id: 'term000000000001', ferret: WILLOW, cols: 100, rows: 30, dir: '/srv' },
    });
    expect(one.said).toEqual(['said: office-box, as the user deploy. Everything typed here runs there.']);
    expect(world.lines[OFFICE]?.at(-1)).toMatchObject({
      line: 'opened',
      ferret: HELPER,
      grant: WILLOW,
      terminal: 'build',
      dir: '/srv',
    });
  });

  test('too late, or never shown: nothing is opened', async () => {
    const world = await terminalsWorld();
    await world.open();
    await world.pass(15_001);
    expect(world.dropped).toEqual(['/words/1']);
    const late = await world.pane();
    await late.hello();
    expect(late.said).toEqual([expect.stringContaining('came too late')]);
    expect(late.closed).toEqual([expect.objectContaining({ code: 1008 })]);
    const silent = await world.pane();
    await world.pass(15_001);
    expect(silent.said).toEqual([expect.stringContaining('no word came')]);
    expect(world.opened).toEqual([]);
  });

  test('shown twice ends both, and both say so', async () => {
    const world = await terminalsWorld();
    const first = await world.standing();
    const second = await world.pane();
    await second.hello();
    await settle();
    expect(first.there.stopped).toBe(1);
    for (const one of [first, second]) {
      expect(one.said.at(-1)).toContain('was shown twice');
      expect(one.closed).toHaveLength(1);
    }
    const third = await world.pane();
    await third.hello();
    expect(third.said.at(-1)).toContain('not known here');
    expect(world.opened).toHaveLength(1);
  });

  test.each([
    ['keys before the word', 'ls\r'],
    ['a size before the word', { t: 'size', cols: 10, rows: 10 }],
    ['a word of another shape', { t: 'hello', word: 'x', cols: 10, rows: 10 }],
    ['no frame at all', [1]],
  ])('%s opens nothing', async (_name, frame) => {
    const world = await terminalsWorld();
    await world.open();
    const one = await world.pane();
    await one.tell(frame);
    expect(world.opened).toEqual([]);
  });

  test('a text that is no JSON ends the line; bytes count in whatever form they come', async () => {
    const world = await terminalsWorld();
    const broken = await world.pane();
    broken.handler.fromClient('{');
    expect(broken.said.at(-1)).toContain('said something it may not');
    const one = await world.standing();
    one.handler.fromClient(new TextEncoder().encode('ls').buffer as ArrayBuffer);
    await settle();
    expect(one.there.typed).toEqual(['ls']);
  });

  test('a second word on a line that stands ends it', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    await one.hello();
    expect(one.closed).toHaveLength(1);
    one.handler.close();
    expect(one.there.stopped).toBe(1);
  });
});

describe('what goes in and out', () => {
  test('keys and sizes go there in their order, and what it prints comes here', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    await one.type('ls');
    await one.type('\r');
    await one.tell({ t: 'size', cols: 120, rows: 40 });
    one.there.say(1, new TextEncoder().encode('\u001b[31mred'));
    expect(one.there.typed).toEqual(['ls', '\r']);
    expect(one.there.sizes).toEqual(['120x40']);
    expect(one.shown).toEqual(['\u001b[31mred']);
  });

  test('a stored secret in one piece is not sent, also when a paste comes in two parts; the line goes on', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    await one.type(`echo ${SECRET}\r`);
    expect(one.there.typed).toEqual([]);
    expect(one.said.at(-1)).toContain('holds the stored secret DB_PASSWORD');
    world.clock.wall += 1_000;
    await one.type(SECRET.slice(0, 9));
    await one.type(SECRET.slice(9));
    expect(one.there.typed).toEqual([SECRET.slice(0, 9)]);
    world.clock.wall += 1_000;
    await one.type('ls\r');
    expect(one.there.typed.at(-1)).toBe('ls\r');
    world.state.vaultFails = true;
    await one.type('pwd\r');
    expect(one.said.at(-1)).toContain('could not be read');
    expect(one.there.typed.at(-1)).toBe('ls\r');
  });

  test('typed letter by letter it is NOT found: the docs say so', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    for (const letter of SECRET) {
      world.clock.wall += 200;
      await one.type(letter);
    }
    expect(one.there.typed.join('')).toBe(SECRET);
  });

  test('not one typed sign stands in the list, in the security log or in what a ferret is told', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    await one.type('a-word-nobody-else-writes\r');
    one.there.end(ended);
    await settle();
    await world.access.endFor(OFFICE, WILLOW, world.host);
    expect(JSON.stringify([world.lines, world.security, world.told, world.warned])).not.toContain('nobody-else');
    expect(world.security.at(-1)?.detail).toMatchObject({ commands: 0, terminals: 1 });
    expect((await world.access.commandsOn(OFFICE)).rows).toEqual([
      expect.objectContaining({ command: [], terminal: 'build', end: ended }),
    ]);
  });

  test('a pane that reads no more, and far too much typed at once, end it', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    world.paneState.buffered = 9 * 1_048_576;
    one.there.say(1, new Uint8Array([65]));
    await settle();
    expect(one.said.at(-1)).toContain('stopped reading');
    world.paneState.buffered = 0;
    await world.open({ name: 'two' });
    const two = await world.pane();
    await two.hello('2'.repeat(64));
    await two.type('x'.repeat(9 * 1_048_576));
    expect(two.said.at(-1)).toContain('Too much was typed');
  });
});

describe('the ends', () => {
  test('End, a narrower yes, and the time: it is stopped there, and its last line says why and never that nothing is left', async () => {
    for (const how of ['End', 'time'] as const) {
      const world = await terminalsWorld();
      const one = await world.standing();
      if (how === 'End') await world.access.endFor(OFFICE, WILLOW, world.host);
      else await world.pass(4 * 3_600_000 + 1);
      await settle();
      expect(one.there.stopped).toBeGreaterThan(0);
      expect(one.said.at(-1)).toContain('The terminal on office-box was ended.');
      expect(one.said.at(-1)).not.toContain('nothing');
      expect(one.closed).toEqual([{ code: 1000, reason: 'this terminal is over' }]);
    }
  });

  test('the yes of another ferret, or on another computer, ends: this one goes on', async () => {
    const world = await terminalsWorld();
    await world.allow(OTHER);
    const one = await world.standing();
    await world.access.endFor(OFFICE, OTHER, world.host);
    await world.access.endFor(LAB, WILLOW, world.host);
    expect([one.there.stopped, one.closed]).toEqual([0, []]);
  });

  test('the yes ends between the opening and the pane: nothing goes out', async () => {
    const world = await terminalsWorld();
    await world.open();
    await world.access.endFor(OFFICE, WILLOW, world.host);
    const one = await world.pane();
    await one.hello();
    expect(world.opened).toEqual([]);
    expect(one.closed).toHaveLength(1);
  });

  test('closed here: it is stopped there, and its end is written down', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    one.handler.close();
    await settle();
    expect(one.there.stopped).toBe(1);
    expect(world.lines[OFFICE]?.at(-1)).toMatchObject({ line: 'over', end: { kind: 'ended' } });
  });

  test('what its last line says of each end', async () => {
    const said = async (end: Parameters<Awaited<ReturnType<typeof terminalsWorld>>['opened'][number]['end']>[0]) => {
      const world = await terminalsWorld();
      const one = await world.standing();
      one.there.end(end);
      await settle();
      return one.said.at(-1);
    };
    expect(await said({ ...ended, code: 3 })).toBe('over: The terminal on office-box was ended, exit 3.');
    expect(await said({ ...ended, left: 'theirs' })).toContain('still runs there as another user');
    expect(await said({ ...ended, left: 'ours' })).toContain('until the time of the yes is over');
    expect(await said({ kind: 'lost', started: true, sentence: 'x' })).toContain('The link to office-box was lost');
    expect(await said({ kind: 'lost', started: false, sentence: 'No answer came.' })).toContain('No answer came.');
    expect(await said({ kind: 'refused', sentence: 'Not any more.' })).toBe(
      'over: No terminal was opened on office-box. Not any more.',
    );
  });

  test('what can not be written down is not opened', async () => {
    const world = await terminalsWorld();
    await world.open();
    world.state.logFails = true;
    const one = await world.pane();
    await one.hello();
    expect(world.opened).toEqual([]);
    expect(one.said.at(-1)).toContain('could not be written down');
  });

  test('closed here while it is being written down: nothing goes out, and its end stands in the list', async () => {
    const world = await terminalsWorld();
    await world.open();
    const one = await world.pane();
    one.handler.fromClient(JSON.stringify({ t: 'hello', word: '1'.repeat(64), cols: 80, rows: 24 }));
    one.handler.close?.();
    await settle();
    expect(world.opened).toEqual([]);
    expect(world.lines[OFFICE]?.at(-1)).toMatchObject({ line: 'over', end: { kind: 'refused' } });
  });

  test('an end that can not be written down is an end all the same', async () => {
    const world = await terminalsWorld();
    const one = await world.standing();
    world.state.logFails = true;
    one.there.end({ kind: 'ended', code: 0, dropped: 0 });
    await settle();
    expect(one.said.at(-1)).toContain('was ended');
    expect(world.warned.at(-1)).toContain('could not be written down');
  });

  test('one that can not be sent for says so and holds nothing open', async () => {
    const world = await terminalsWorld();
    Object.assign(world.ports.commands, {
      terminal: () => {
        throw new Error('no way there');
      },
    });
    await world.open();
    const one = await world.pane();
    await one.hello();
    expect(one.said.at(-1)).toBe('over: This terminal could not be opened.');
    expect(one.closed).toHaveLength(1);
  });
});
