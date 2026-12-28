import { describe, expect, test } from 'bun:test';
import {
  type OwnerAnswer,
  type OwnerQuestion,
  type OwnerQuestions,
  RaiseInputSchema,
} from '@ferretry/core-asks/contract/v2';
import { longerChoices } from '../../contract/tool-acts/choices.ts';
import { raiseOf } from '../../contract/tool-acts/question-text.ts';
import { ToolAsk } from '../../daemon/lib/tool-acts/ask.ts';
import { ToolAskBook } from '../../daemon/lib/tool-acts/ask-book.ts';
import type { ToolQuestion } from '../../daemon/lib/tool-acts/check.ts';

const TARGET = 'https://prod.example:6443/garden';
const facts = (over: Partial<Parameters<typeof raiseOf>[0]> = {}) => ({
  program: 'kubectl',
  args: ['scale', 'deploy/pump', '--replicas=2'],
  project: 'garden-prod',
  install: 'work',
  ferretName: 'gardener',
  kind: 'change' as const,
  words: 'This changes something.',
  target: TARGET,
  files: [],
  longer: longerChoices('kubectl', 'change', TARGET),
  ...over,
});

describe('the words of the question', () => {
  test('says what, where whole, and the buttons: once, no, and the group of long ones', () => {
    const raise = raiseOf(facts());
    expect(raise.title).toBe('Gardener wants to change something with kubectl');
    expect(raise.why).toContain('`https://prod.example:6443`');
    expect(raise.why).toContain('namespace `garden`');
    const options = raise.options ?? [];
    expect(options.slice(0, 2).map(option => option.label)).toEqual(['Allow once', 'No']);
    expect(options.slice(2).every(option => option.group === 'Allow for longer')).toBe(true);
    expect(options).toHaveLength(14);
    expect(raise.why.length).toBeLessThanOrEqual(2_048);
  });

  test('a command with backticks cannot close its own block', () => {
    const raise = raiseOf(facts({ args: ['scale', 'deploy/```x', '--replicas=2'], longer: undefined }));
    expect(raise.tabs?.[0]?.body.startsWith('````')).toBe(true);
    expect(raise.options).toHaveLength(2);
  });

  test('a file read whole is shown under its own tab; one that is not read says so and is once only', () => {
    const raise = raiseOf(
      facts({
        longer: undefined,
        files: [
          { name: 'a.yaml', bound: true, text: 'one\ntwo\nthree' },
          { name: 'dir', bound: false },
        ],
      }),
    );
    expect(raise.tabs?.map(tab => tab.name)).toEqual(['Exact command', '1. a.yaml, 3 lines']);
    expect(raise.tabs?.[1]?.body).toContain('three');
    expect(raise.why).toContain('3 lines');
    expect(raise.why).toContain('its content is not shown');
  });

  test('the project is named by its name, the first line says it plainly, and a file ending in a line break counts real lines', () => {
    const raise = raiseOf(
      facts({
        project: 'e15da84c-1e71-480f-a4b8-96d99aeb075b',
        projectName: 'garden',
        longer: undefined,
        files: [{ name: 'a.yaml', bound: true, text: 'one\ntwo\n' }],
      }),
    );
    expect(raise.why).toContain('login of the project `garden`');
    expect(raise.why).not.toContain('e15da84c');
    expect(raise.why).toContain('Allowing this lets the ferret change something.');
    expect(raise.why).toContain('2 lines');
    expect(raise.tabs?.map(tab => tab.name)).toContain('1. a.yaml, 2 lines');
  });

  test('five files and the command are six tabs: every file line that names a tab has that tab, by its exact name', () => {
    const files = ['a', 'b', 'c', 'd', 'e'].map(letter => ({
      name: `${letter}-a-quite-long-file-name-for-a-yaml-file.yaml`,
      bound: true,
      text: `one-${letter}\ntwo\n`,
    }));
    const raise = raiseOf(facts({ longer: undefined, files }));
    const names = raise.tabs?.map(tab => tab.name) ?? [];
    expect(names).toHaveLength(6);
    const named = [...raise.why.matchAll(/under the tab “([^”]+)”/gu)].map(match => match[1]);
    expect(named).toHaveLength(5);
    for (const name of named) expect(names).toContain(name ?? '');
  });

  test('files that begin alike get tabs of their own: two, five, the same file twice and two with a Secret all pass the real raise schema', () => {
    const folder = 'deploy/production/a-very-long-folder-name-for-the-rows';
    const yaml = (name: string, over: { readonly secret?: boolean } = {}) => ({
      name: `${folder}/${name}`,
      bound: true,
      text: Array.from({ length: 30 }, (_, line) => `line-${String(line)}`).join('\n'),
      ...over,
    });
    const cases = [
      [yaml('api.yaml'), yaml('web.yaml')],
      ['a', 'b', 'c', 'd', 'e'].map(letter => yaml(`${letter}.yaml`)),
      [yaml('api.yaml'), yaml('api.yaml')],
      [yaml('api.yaml', { secret: true }), yaml('web.yaml', { secret: true })],
    ];
    for (const files of cases) {
      const raise = raiseOf(facts({ longer: undefined, files }));
      const names = (raise.tabs ?? []).map(tab => tab.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names.every(name => name.length <= 32)).toBe(true);
      const parsed = RaiseInputSchema.safeParse(raise);
      expect(parsed.success, JSON.stringify(parsed.success ? [] : parsed.error.issues).slice(0, 600)).toBe(true);
      for (const [at, file] of files.entries()) {
        // The file's own name stays at the end of its tab, whatever is cut from the middle of the path.
        expect(names[at + 1]?.startsWith(`${String(at + 1)}. `)).toBe(true);
        expect(names[at + 1]).toContain(file.name.split('/').pop() ?? file.name);
      }
      for (const named of raise.why.matchAll(/under the tab “([^”]+)”/gu)) expect(names).toContain(named[1] ?? '');
    }
  });

  test('a long ferret name is cut before the deed and the tool: both always stand in the title', () => {
    for (const kind of ['look', 'change', 'keys', 'delete', 'unknown'] as const) {
      const title = raiseOf(
        facts({ kind, program: 'terraform', ferretName: 'Aurelia the second of the long names' }),
      ).title;
      expect(title.length, title).toBeLessThanOrEqual(50);
      expect(title.endsWith('with terraform'), title).toBe(true);
    }
  });

  test('where it acts could not be read: the question says so', () => {
    expect(raiseOf(facts({ target: undefined, longer: undefined })).why).toContain('could not be read');
  });
});

describe('asking the person', () => {
  const NOW = 1_800_000_000_000;
  function world(answer: OwnerAnswer, choice?: string) {
    const raised: OwnerQuestion[] = [];
    const questions = {
      ask: async (question: OwnerQuestion) => {
        raised.push(question);
        return answer;
      },
      yes: async () => (choice === undefined ? undefined : { choice, by: 'device:d1', at: NOW }),
    } as unknown as OwnerQuestions;
    const state = { read: async () => ({ ok: true, value: undefined }), update: async () => ({ ok: true }) };
    let spent = false;
    const asking = new ToolAsk({
      questions,
      // The book of one act: a yes can be spent once, as the real book keeps it (the real one has its own rows).
      book: Object.assign(
        new ToolAskBook(
          state as never,
          () => NOW,
          async () => undefined,
        ),
        {
          of: () => ({
            hold: async (next: (current: string | undefined) => Promise<string>) => ({ ask: await next(undefined) }),
            used: async () => spent,
            use: async () => {
              if (spent) return false;
              spent = true;
              return true;
            },
          }),
        },
      ),
      asks: () => undefined,
      nameOf: async () => 'gardener',
      midnight: () => NOW + 3_600_000,
      nowMs: () => NOW,
      waitMs: 1,
      mask: async (text: string) => text,
    });
    return { asking, raised };
  }
  const question = (over: Partial<ToolQuestion> = {}): ToolQuestion => ({
    run: {
      project: 'p',
      tool: 'kubectl',
      install: 'work',
      ferret: 'f1',
      program: 'kubectl',
      args: ['scale', 'deploy/x'],
    },
    kind: 'change',
    kinds: ['change'],
    words: 'This changes something.',
    target: TARGET,
    cluster: 'https://prod.example:6443',
    files: [],
    longer: true,
    ...over,
  });

  test('files too large to show whole are never asked about: the ferret reads a sentence, nothing is raised', async () => {
    const { asking, raised } = world({ yes: true, ask: 'x' } as unknown as OwnerAnswer);
    const big = (name: string) => ({ name, bound: true, text: 'x'.repeat(64_000) });
    const answer = await asking.ask(
      question({ longer: false, files: ['a', 'b', 'c', 'd'].map(letter => big(`${letter}.yaml`)) }),
    );
    expect('no' in answer && answer.no).toContain('too large to show');
    expect(raised).toEqual([]);
  });

  test('a long button pressed is a yes for longer, for whom and how long', async () => {
    const label = longerChoices('kubectl', 'change', TARGET)?.find(
      choice => choice.pick[0] === 'this project' && choice.pick[1] === '3 times',
    )?.label;
    const w = world({ yes: true, ask: 'A5' }, label);
    expect(await w.asking.ask(question())).toEqual({ yes: 'longer', scope: 'project', longer: { times: 3 } });
    expect(w.raised[0]?.kind.yes).toContain(label as string);
    expect(w.raised[0]?.mark).toBe('');
  });

  test('a once-only question is marked, a plain yes is once, a no carries its sentence', async () => {
    const once = world({ yes: true, ask: 'A5' }, 'Allow once');
    expect(await once.asking.ask(question({ longer: false }))).toEqual({ yes: 'once' });
    expect(once.raised[0]?.mark).toBe('once:');
    const no = world({ yes: false, sentence: 'The person said no.' });
    expect(await no.asking.ask(question())).toEqual({ no: 'The person said no.' });
  });

  test('a yes is spent by the run that takes it: the same press lets no second run through', async () => {
    const w = world({ yes: true, ask: 'A5' }, 'Allow once');
    const same = question({ longer: false });
    expect(await w.asking.ask(same)).toEqual({ yes: 'once' });
    const second = await w.asking.ask(same);
    expect(second).toEqual({ no: expect.stringContaining('already used') });
  });

  test('another content of the same file is another question; the same command and content is the same identity', async () => {
    const a = world({ yes: false, sentence: 'x' });
    const file = (text: string) => question({ longer: false, files: [{ name: 'a.yaml', bound: true, text }] });
    await a.asking.ask(file('one'));
    await a.asking.ask(file('one'));
    await a.asking.ask(file('two'));
    expect(a.raised[0]?.identity).toBe(a.raised[1]?.identity as string);
    expect(a.raised[2]?.identity).not.toBe(a.raised[0]?.identity as string);
  });
});

describe('what is shown of a file', () => {
  test('a file that holds a Secret is never on the agenda with its values; the yes is bound to the real text', async () => {
    const raised: OwnerQuestion[] = [];
    const questions = {
      ask: async (q: OwnerQuestion) => {
        raised.push(q);
        return { yes: false, sentence: 'x' } as OwnerAnswer;
      },
      yes: async () => undefined,
    } as unknown as OwnerQuestions;
    const state = { read: async () => ({ ok: true, value: undefined }), update: async () => ({ ok: true }) };
    const asking = new ToolAsk({
      questions,
      book: new ToolAskBook(
        state as never,
        () => 1,
        async () => undefined,
      ),
      asks: () => undefined,
      nameOf: async () => undefined,
      midnight: () => 2,
      nowMs: () => 1,
      waitMs: 1,
      mask: async text => text.replaceAll('topsecret', '***'),
    });
    const secret = (text: string): ToolQuestion => ({
      run: {
        project: 'p',
        tool: 'kubectl',
        install: 'work',
        ferret: 'f1',
        program: 'kubectl',
        args: ['apply', '-f', 'a.yaml'],
      },
      kind: 'change',
      kinds: ['change'],
      words: 'This changes something.',
      target: undefined,
      cluster: 'https://prod.example:6443',
      files: [{ name: 'a.yaml', bound: true, text }],
      longer: false,
    });
    await asking.ask(secret('kind: Secret\ndata:\n  token: topsecret\n'));
    await asking.ask(secret('kind: Secret\ndata:\n  token: topsecrex\n'));
    const [one, other] = raised;
    const everything = JSON.stringify(one?.raise);
    expect(everything).not.toContain('topsecret');
    expect(everything).toContain('(hidden, 9 characters)');
    expect(everything).toContain('which namespace it acts in is written in the file');
    expect(one?.identity).not.toBe(other?.identity as string);
  });
});
