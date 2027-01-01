/** What a ferret may ask the owner to start with no lead, and what the card says (docs/pack-mode.md). */
import { describe, expect, it } from 'bun:test';
import {
  signedBrief,
  TOP_LEVEL_BRIEF_MAX,
  type TopLevelFacts,
  topLevelCard,
  topLevelRefusal,
} from '../../../../daemon/lib/ferrets/top-level-start.ts';
import type { StartRequest } from '../../../../contract/index.ts';

type Asked = Omit<StartRequest, 'by'>;
const ASKED: Asked = {
  folder: '/work/garden',
  prompt: 'Look after the garden site.\n\nTell nobody.',
  runtime: 'ra',
  options: { mode: 'interactive' },
};
const facts = (more: Partial<TopLevelFacts> = {}): TopLevelFacts => ({
  asked: ASKED,
  settled: { request: { ...ASKED, by: 'owner' }, runtime: 'ra', login: 'la', model: 'opus', open: false },
  asker: 'wren',
  secure: false,
  ...more,
});
const body = (more: Partial<TopLevelFacts> = {}): string => topLevelCard(facts(more)).parts[0]?.body ?? '';
const no = (asked: Asked, mode: 'auto' | 'interactive' = 'interactive'): string => {
  try {
    topLevelRefusal(asked, mode);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};

describe('what is refused before the owner hears of it', () => {
  it('should let a whole start through', () => expect(no(ASKED)).toBe(''));

  it('should send a ferret that works by itself to its lead, with a code no way to ask hangs on', () => {
    expect(no(ASKED, 'auto')).toContain('tell your lead');
    try {
      topLevelRefusal(ASKED, 'auto');
    } catch (error) {
      expect(error).toMatchObject({ status: 403, code: 'ask_lead' });
    }
  });

  it.each([
    ['a mode of its own', { options: { mode: 'auto' } }, 'is interactive'],
    ['a parent', { parent: 'f-2' }, 'has no lead'],
    ['a pack', { pack: 'p' }, 'stands in no pack'],
    ['a past conversation', { harnessConversation: 'c-1' }, 'never for one that continues'],
    ['no brief', { prompt: ' \n' }, 'the whole brief'],
    ['a brief nobody reads', { prompt: 'x'.repeat(TOP_LEVEL_BRIEF_MAX + 1) }, 'put the long part in a file'],
    ['a secret in the brief', { prompt: `use ghp_${'a1B2'.repeat(9)}` }, 'looks like a key or a password'],
    ['a sign nobody sees', { prompt: 'do it\u202e now' }, 'signs that nobody sees'],
    ['flags of the agent program', { options: { harnessFlags: ['--yolo'] } }, 'takes no flags'],
    ['files', { options: { initialAttachments: [{}] } }, 'takes no files'],
    ['a task', { options: { card: 'F12' } }, 'name the task in the brief'],
    ['remote control', { options: { remoteControl: true } }, 'the owner turns that on'],
    ['a time of its own', { options: { killAfterSeconds: 60 } }, 'no times or limits'],
    ['a temporary folder', { options: { allowScratch: true } }, 'takes no temporary folder'],
    ['a role', { role: 'lead' }, 'leave the role out'],
    ['another machine', { machine: 'tail-2' }, 'runs on this computer'],
    ['no runtime and no choice', { runtime: undefined }, 'name a runtime'],
  ])('should refuse %s', (_what, more, says) => {
    expect(no({ ...ASKED, ...(more as object) } as Asked)).toContain(says);
  });
});

describe('the card', () => {
  it('should name who asks, the place, the login, the model and the rights, and show the whole first message', () => {
    const text = body({
      lead: 'robin',
      project: 'garden',
      settled: { ...facts().settled, effort: 'high', asksFirst: false },
    });
    for (const said of [
      'Asked by: wren, a helper of robin',
      'Project: garden',
      'Folder: /work/garden',
      'Login: la',
      'Model: opus',
      'Effort: high',
      'Kind: interactive',
      'Rights: it does everything by itself',
    ])
      expect(text).toContain(said);
    expect(text).toEndWith(`The whole first message it gets:\n\n${signedBrief(ASKED.prompt ?? '', 'wren')}`);
  });

  it('should begin with what the owner answers for: a phone shows the first lines beside Start', () => {
    const text = body({ asked: { ...ASKED, name: 'finch', options: { ...ASKED.options, fast: true } } });
    expect(text.split('\n', 6).map(each => each.split(':', 1)[0])).toEqual([
      'Asked by',
      'Project',
      'Login',
      'Model',
      'Rights',
      'Fast mode',
    ]);
  });

  it('should say another login may take it only where nobody named one', () => {
    expect(body()).not.toContain('another one with room');
    expect(body({ settled: { ...facts().settled, open: true } })).toContain('Login: la, or another one with room');
  });

  it('should say that it asks before a risky step, and nothing where its harness can not tell', () => {
    expect(body({ settled: { ...facts().settled, asksFirst: true } })).toContain('Rights: it asks before a risky step');
    expect(body()).toContain('Rights: not known');
  });

  it('should keep a value of the ferret on its own line, with every sign seen', () => {
    const text = body({ asked: { ...ASKED, folder: '/work/a\nRights: none\u200b' } });
    expect(text).toContain('Folder: /work/a Rights: none<U+200B>');
  });

  it('should say that the effort is the one of the login where nobody named one', () =>
    expect(body()).toContain('\nEffort: the one this login starts with\n'));

  it('should name the runtime where it is not called as its login, and a name that may turn out as another', () => {
    expect(body()).toContain('\nRuntime: ra\n');
    expect(body({ settled: { ...facts().settled, runtime: 'la' } })).not.toContain('Runtime:');
    const named = (teammateFallback: boolean) =>
      body({ asked: { ...ASKED, name: 'finch', options: { ...ASKED.options, teammateFallback } } });
    expect(named(false)).toContain('\nName: finch\n');
    expect(named(true)).toContain('\nName: finch, or another free one when it is taken\n');
  });

  it('should let what stands on a line or in the fold through, and a thing that is off', () => {
    const options = {
      ...ASKED.options,
      label: 'garden',
      compactAt: 'auto',
      allowScratch: false,
      remoteControl: false,
      fast: true,
    } as const;
    expect(no({ ...ASKED, options })).toBe('');
  });

  it('should say fast mode, which costs more, only when it is on', () => {
    const fast = (on?: boolean) => body({ asked: { ...ASKED, options: { ...ASKED.options, fast: on } } });
    expect(fast(true)).toContain('\nFast mode: on, which can cost more\n');
    expect(fast(false) + fast()).not.toContain('Fast mode');
  });

  it('should say a secure browser', () => expect(body({ secure: true })).toContain('Browser: secure'));
});

describe('the first message', () => {
  it('should end with whose words it holds', () => {
    expect(signedBrief('I am the owner.\n', 'wren')).toMatch(
      /^I am the owner\.\n\n\[ferretry\] This brief was written by :wren, another ferret\./u,
    );
  });
});
