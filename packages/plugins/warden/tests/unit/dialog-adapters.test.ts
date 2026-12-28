import { describe, it } from 'bun:test';
import should from 'should';
import { CLAUDE_DIALOG_RULES, CODEX_DIALOG_RULES } from '../support/dialog-rules.ts';
import type { FerretHarness, FerretsApi, FormKey } from '@ferretry/core-ferrets/contract';
import {
  ApiError,
  type CallContext,
  type ConfigPort,
  type ConfigWriteOutcome,
  type StatePort,
} from '@ferretry/kernel/contract';
import { type DialogRule, DialogProposalSchema, WARDEN_DIALOG_RULES } from '../../contract/dialog-rules.ts';
import { agendaDialogNotices } from '../../daemon/dialogs.ts';
import { dialogRuleSource, ferretClearPane, hintSendId } from '../../daemon/dialog-clear.ts';
import { knownWords, UNREADABLE } from '../../daemon/lib/dialog-clear.ts';
import { dialogLearnService, dialogRulesView } from '../../daemon/dialog-learn.ts';
import { wardenRoutes } from '../../daemon/routes.ts';
import type { WardenDialogs, WardenSubsystem } from '../../daemon/subsystem.ts';
import { DialogLearnRefused, isTeachable, type DialogNotice, teachSentence } from '../../daemon/lib/index.ts';
import { WardenConfigMoved, WardenConfigRefused } from '../../daemon/adapters/index.ts';

/** The adapters under the dialog clearer and the teaching flow: Ferrets' form seam, the config writer, the routes, the card's words. */

const TAUGHT: DialogRule = {
  id: 'learned-x',
  harness: 'codex',
  kind: 'other',
  title: '^x',
  action: { press: 'escape' },
};

const BUILT_IN = { rules: () => [...CLAUDE_DIALOG_RULES, ...CODEX_DIALOG_RULES] };

describe('the rules in effect', () => {
  it('should be the built-in tables, then the ones the owner taught, and only the built-ins while none is taught', async () => {
    // Act
    const taught = await dialogRuleSource(
      { file: () => ({ rules: [TAUGHT] }) } as unknown as Pick<ConfigPort, 'file'>,
      BUILT_IN,
    ).rules();
    const bare = await dialogRuleSource(
      { file: () => undefined } as unknown as Pick<ConfigPort, 'file'>,
      BUILT_IN,
    ).rules();

    // Assert
    should(bare).eql([...CLAUDE_DIALOG_RULES, ...CODEX_DIALOG_RULES]);
    should(taught.at(-1)).eql(TAUGHT);
    should(taught).have.length(bare.length + 1);
  });

  it('should know a rule as built-in by the rule itself, never by its id: a taught copy of a built-in id is not one', async () => {
    // Arrange
    const copy = { ...(CLAUDE_DIALOG_RULES[0] as DialogRule) };
    const source = dialogRuleSource(
      { file: () => ({ rules: [copy, TAUGHT] }) } as unknown as Pick<ConfigPort, 'file'>,
      BUILT_IN,
    );

    // Act
    const none = [CLAUDE_DIALOG_RULES[0] as DialogRule].map(source.isBuiltIn);
    const rules = await source.rules();

    // Assert: nothing is built-in before the first read; after it, the provided ones are and the taught ones never are.
    should(none).eql([false]);
    should(rules.filter(rule => source.isBuiltIn(rule))).eql([...CLAUDE_DIALOG_RULES, ...CODEX_DIALOG_RULES]);
    should(source.isBuiltIn(copy)).equal(false);
    should(source.isBuiltIn(TAUGHT)).equal(false);
  });
});

/** A ferret's form seam: what a capture answers, and every key pressed. */
function formOf(options: { capture?: unknown; key?: boolean } = {}) {
  const pressed: FormKey[] = [];
  const harness = {
    form: {
      capture: async () => options.capture ?? { ok: true, value: { visible: 'the screen', blocking: 'dialog' } },
      key: async (key: FormKey) => {
        pressed.push(key);
        return options.key === false ? { ok: false, error: { refused: 'held' } } : { ok: true, value: undefined };
      },
    },
  } as unknown as FerretHarness;
  return { pressed, ferrets: { harness: async () => harness } as unknown as Pick<FerretsApi, 'harness'> };
}

describe('a ferret’s own pane', () => {
  it('should read the visible frame and say whether the runner sees a dialog or prompt blocking it', async () => {
    // Arrange
    const shown = ferretClearPane(formOf().ferrets);
    const open = ferretClearPane(
      formOf({ capture: { ok: true, value: { visible: 'prompt', blocking: undefined } } }).ferrets,
    );

    // Assert
    should(await shown.frame('f1')).eql({ visible: 'the screen', blocking: 'dialog' });
    should(await open.frame('f1')).eql({ visible: 'prompt', blocking: false });
  });

  it('should say a hint ONCE through the verified send, never type or queue it itself, and never reject', async () => {
    // Arrange
    const said: { sessionId: string; text: string; sendId: string }[] = [];
    const harness = async (): Promise<never> => Promise.reject(new Error('the pane is not the hint\u2019s to touch'));
    const ferrets = { harness } as unknown as Pick<FerretsApi, 'harness'>;
    const settle = async () => await new Promise(resolve => setTimeout(resolve, 5));
    const say = async (sessionId: string, text: string, sendId: string) => {
      said.push({ sessionId, text, sendId });
    };

    // Act
    const pane = ferretClearPane(ferrets, undefined, say);
    pane.nudge('f1', 'one', 'q1');
    pane.nudge('f1', 'one', 'q1');
    pane.nudge('f1', 'two', 'q2');
    await settle();

    // Assert: the same question is the same send id (the ledger drops the repeat), another question another id
    should(said.map(each => each.sendId)).eql([hintSendId('f1', 'q1'), hintSendId('f1', 'q1'), hintSendId('f1', 'q2')]);
    should(said.map(each => each.text)).eql(['one', 'one', 'two']);
  });

  it('should never say a second copy after the first was not confirmed, and never reject for a dead ferret', async () => {
    // Arrange
    const calls: string[] = [];
    const settle = async () => await new Promise(resolve => setTimeout(resolve, 5));
    const ferrets = {} as unknown as Pick<FerretsApi, 'harness'>;
    const unconfirmed = async (_id: string, text: string) => {
      calls.push(text);
      return { ok: false, error: { unconfirmed: true, stranded: true } };
    };
    const dead = async (_id: string, text: string) => {
      calls.push(`${text}-dead`);
      return Promise.reject(new Error('no such ferret'));
    };
    const absent = ferretClearPane(ferrets, undefined);

    // Act
    ferretClearPane(ferrets, undefined, unconfirmed).nudge('f1', 'a', 'k');
    ferretClearPane(ferrets, undefined, dead).nudge('f1', 'b', 'k');
    absent.nudge('f1', 'c', 'k');
    await settle();

    // Assert: ONE call each; with no verified send wired nothing is typed at all
    should(calls).eql(['a', 'b-dead']);
  });

  it('should give a hint with no key one send id of its own, so two hints are two messages and neither is a repeat', async () => {
    const ids: string[] = [];
    const pane = ferretClearPane(
      {} as unknown as Pick<FerretsApi, 'harness'>,
      undefined,
      async (_id, _text, sendId) => {
        ids.push(sendId);
      },
    );
    pane.nudge('f1', 'x');
    pane.nudge('f1', 'x');
    await new Promise(resolve => setTimeout(resolve, 5));
    should(ids).have.length(2);
    should(new Set(ids).size).equal(2);
  });

  it('should answer nothing for a refused or failed read, and for a ferret with no harness seam', async () => {
    // Assert
    should(
      await ferretClearPane(formOf({ capture: { ok: false, error: { refused: 'no_pane' } } }).ferrets).frame('f1'),
    ).equal(undefined);
    const throws = {
      harness: async () => ({
        form: {
          capture: async () => Promise.reject(new Error('gone')),
          key: async () => Promise.reject(new Error('gone')),
        },
      }),
    };
    should(await ferretClearPane(throws as unknown as Pick<FerretsApi, 'harness'>).frame('f1')).equal(undefined);
    should(
      await ferretClearPane(throws as unknown as Pick<FerretsApi, 'harness'>).key('f1', 'Enter', () => true),
    ).equal(false);
    const none = ferretClearPane({} as Pick<FerretsApi, 'harness'>);
    should(await none.frame('f1')).equal(undefined);
    should(await none.key('f1', 'Enter', () => true)).equal(false);
  });

  it('should press a key through the form, and say false when the runner refuses it', async () => {
    // Arrange
    const ok = formOf();
    const refused = formOf({ key: false });

    // Assert
    should(await ferretClearPane(ok.ferrets).key('f1', 'Escape', () => true)).equal(true);
    should(ok.pressed).eql(['Escape']);
    should(await ferretClearPane(refused.ferrets).key('f1', 'Escape', () => true)).equal(false);
  });

  it('should answer true for a key that MAY have been typed (a rejected write, an unconfirmed one), false only for a proved refusal', async () => {
    const seamOf = (key: () => Promise<unknown>) => ({
      harness: async () => ({
        form: { capture: async () => ({ ok: true, value: { visible: 'the screen', blocking: 'dialog' } }), key },
      }),
    });
    const keyOf = async (key: () => Promise<unknown>): Promise<boolean> =>
      await ferretClearPane(seamOf(key) as unknown as Pick<FerretsApi, 'harness'>).key('f1', 'Enter', () => true);
    should(await keyOf(async () => Promise.reject(new Error('send-keys timed out')))).equal(true);
    should(await keyOf(async () => ({ ok: false, error: { unconfirmed: true, stranded: false } }))).equal(true);
    should(await keyOf(async () => ({ ok: false, error: { refused: 'held' } }))).equal(false);
    should(await keyOf(async () => ({ ok: true, value: undefined }))).equal(true);
  });

  it('should answer the same for the launch-bound key: a rejection or an unconfirmed result is true, a proved refusal false', async () => {
    const paneOf = (keyOnly: () => Promise<unknown>) =>
      ferretClearPane({
        harness: async () => ({
          form: { capture: async () => ({ ok: true, value: { visible: 'the screen', blocking: 'dialog' } }), keyOnly },
        }),
      } as unknown as Pick<FerretsApi, 'harness'>);
    const only = { launch: 'l1', confirm: async () => true };
    should(await paneOf(async () => Promise.reject(new Error('timed out'))).key('f1', 'Enter', () => true, only)).equal(
      true,
    );
    should(
      await paneOf(async () => ({ ok: false, error: { unconfirmed: true, stranded: false } })).key(
        'f1',
        'Enter',
        () => true,
        only,
      ),
    ).equal(true);
    should(
      await paneOf(async () => ({ ok: false, error: { refused: 'launch_changed', reason: 'x' } })).key(
        'f1',
        'Enter',
        () => true,
        only,
      ),
    ).equal(false);
  });

  it('should re-read the pane at the write, and press nothing unless the frame it reads passes the guard', async () => {
    // Arrange
    const guarded = formOf();
    const seen: unknown[] = [];

    // Act
    const declined = await ferretClearPane(guarded.ferrets).key('f1', 'Escape', frame => {
      seen.push(frame);
      return false;
    });

    // Assert
    should(declined).equal(false);
    should(guarded.pressed).eql([]);
    should(seen).eql([{ visible: 'the screen', blocking: 'dialog' }]);
  });

  it('should press nothing when the write-time read fails', async () => {
    // Arrange
    const blind = formOf({ capture: { ok: false, error: { refused: 'no_pane' } } });

    // Assert
    should(await ferretClearPane(blind.ferrets).key('f1', 'Escape', () => true)).equal(false);
    should(blind.pressed).eql([]);
  });
});

describe('a ferret’s dialog words: a read that failed is unreadable, never empty', () => {
  const wordsOf = async (prompt: () => Promise<unknown>) =>
    await ferretClearPane({ prompt } as unknown as Pick<FerretsApi, 'harness' | 'prompt'>).words('f1');

  it('should answer unreadable when Ferrets says it could not read the state, when the read throws, and for a ferret it does not know', async () => {
    should(await wordsOf(async () => ({ unreadable: true }))).equal(UNREADABLE);
    should(
      await wordsOf(async () => {
        throw new Error('no');
      }),
    ).equal(UNREADABLE);
    should(await wordsOf(async () => undefined)).equal(UNREADABLE);
  });

  it('should answer none only for a read that succeeded and shows no dialog, and the words when it shows one', async () => {
    should(await wordsOf(async () => ({}))).equal(undefined);
    const dialog = {
      id: 'aaaaaaaaaaaaaaaa',
      harness: 'codex',
      kind: 'hooks-review',
      title: 'Hooks need review',
      options: [],
    };
    should(await wordsOf(async () => ({ dialog }))).eql({ ...dialog, options: [] });
    should(knownWords(UNREADABLE)).equal(undefined);
    should(knownWords(undefined)).equal(undefined);
  });

  it('should answer none from a Ferrets that offers no prompt read at all', async () => {
    should(await ferretClearPane({} as Pick<FerretsApi, 'harness' | 'prompt'>).words('f1')).equal(undefined);
  });

  it('should hand the runner the caller’s last look, and press nothing when the runner says no', async () => {
    const calls: { last?: () => boolean }[] = [];
    const harness = {
      form: {
        capture: async () => ({ ok: true, value: { visible: 'the screen', blocking: 'dialog' } }),
        keyOnly: async (_key: FormKey, only: { last?: () => boolean; confirm: () => Promise<boolean> }) => {
          calls.push(only);
          return (await only.confirm()) && only.last?.() !== false
            ? { ok: true }
            : { ok: false, error: { refused: 'confirmation_declined', reason: 'declined' } };
        },
      },
    } as unknown as FerretHarness;
    const pane = ferretClearPane({ harness: async () => harness } as unknown as Pick<FerretsApi, 'harness'>);
    let armed = true;
    should(
      await pane.key('f1', 'Enter', () => true, { launch: 'l1', last: () => armed, confirm: async () => true }),
    ).equal(true);
    armed = false;
    should(
      await pane.key('f1', 'Enter', () => true, { launch: 'l1', last: () => armed, confirm: async () => true }),
    ).equal(false);
    should(calls).have.length(2);
    // A caller with no last look hands the runner none.
    await pane.key('f1', 'Enter', () => true, { launch: 'l1', confirm: async () => true });
    should(calls[2]?.last).equal(undefined);
  });
});

/** The teaching flow's ports: Ferrets, the config writer (answering what the test says), the state, the masker. */
function teachStand(outcome: ConfigWriteOutcome | 'throws' = { kind: 'written', etag: 'e', loosened: [] }) {
  const writes: unknown[] = [];
  const frames: { name: string | undefined; text: unknown }[] = [];
  let members: Record<string, readonly string[]> = {};
  const config = {
    file: () => ({ rules: [{ ...TAUGHT, id: 'learned-old' }, TAUGHT] }),
    write: async (_def: unknown, _name: unknown, edit: unknown) => {
      writes.push(edit);
      if (outcome === 'throws') throw new Error('no');
      return outcome;
    },
  } as unknown as ConfigPort;
  const state = {
    write: async (_def: unknown, text: unknown, name?: string) => {
      frames.push({ name, text });
    },
  } as unknown as StatePort;
  const dialog = {
    id: 'cccccccccccccccc',
    harness: 'claude',
    kind: 'other',
    title: 'LSP plugin recommendation',
    options: [
      { number: 1, label: 'Yes, install', grantsTrust: true },
      { number: 2, label: 'No, not now', grantsTrust: false },
    ],
  };
  const prompts: Record<string, unknown> = {
    'f/1': { dialog },
    perm: { permissionRequest: { id: 'dddddddddddddddd', tool: 'Bash', question: 'Do you want to proceed?' } },
    none: {},
  };
  const { ferrets: pane } = formOf();
  const proposals = {
    read: async () => members,
    write: async (next: Record<string, readonly string[]>) => {
      members = next;
    },
  };
  const service = dialogLearnService({
    ferrets: { ...pane, prompt: async (id: string) => prompts[id] } as unknown as Pick<
      FerretsApi,
      'harness' | 'prompt'
    >,
    config,
    state,
    mask: async text => text,
    proposals,
    record: () => undefined,
  });
  return { service, writes, frames, members: () => members, proposals, config };
}

describe('teaching a screen over the daemon’s ports', () => {
  it('should propose from the ferret’s recorded dialog, keep its frame under a plain name, and save on the yes', async () => {
    // Arrange
    const { service, writes, frames, members } = teachStand();

    // Act
    const proposed = await service.learn('f/1');
    const saved = await service.confirm('f/1');

    // Assert
    should(proposed.proposal.rule?.action).eql({ choose: 'No, not now' });
    should(frames).eql([{ name: 'f_1', text: 'the screen' }]);
    should(saved.saved).equal(true);
    should(members()).eql({});
    const patch = (writes[0] as { patch: { rules: DialogRule[] } }).patch;
    should(patch.rules.map(rule => rule.id)).eql(['learned-old', 'learned-x', proposed.proposal.rule?.id]);
  });

  it('should read a tool prompt as a dialog it will not teach, and refuse a ferret with no dialog', async () => {
    // Arrange
    const { service } = teachStand();

    // Assert
    should((await service.learn('perm')).proposal.note).containEql('never taught');
    await service.learn('none').then(
      () => should.fail(undefined, undefined, 'learned'),
      (error: unknown) => should(error).be.instanceOf(DialogLearnRefused),
    );
  });

  it('should answer what the kernel holds for the owner, and refuse a write the kernel refuses or that raced', async () => {
    // Assert
    const held = teachStand({ kind: 'held', etag: 'e', id: 'x', sentences: ['waits for you'] });
    await held.service.learn('f/1');
    should((await held.service.confirm('f/1')).heldFor).eql(['waits for you']);

    const refused = teachStand({
      kind: 'refused',
      reason: 'schema',
      issues: [{ message: 'bad rule' }],
    } as unknown as ConfigWriteOutcome);
    await refused.service.learn('f/1');
    await refused.service.confirm('f/1').then(
      () => should.fail(undefined, undefined, 'saved'),
      (error: unknown) => should(error).be.instanceOf(WardenConfigRefused),
    );

    const raced = teachStand({ kind: 'conflict' });
    await raced.service.learn('f/1');
    await raced.service.confirm('f/1').then(
      () => should.fail(undefined, undefined, 'saved'),
      (error: unknown) => should(error).be.instanceOf(WardenConfigMoved),
    );
  });

  it('should list the built-in rules, the taught ones and the proposals that wait', async () => {
    // Arrange
    const { service, proposals, config } = teachStand();
    await service.learn('f/1');

    // Act
    const view = await dialogRulesView(config, proposals, BUILT_IN);

    // Assert
    should(view.builtIn.map(rule => rule.id)).containEql('claude-dangerous-rm');
    should(view.builtIn.find(rule => rule.id === 'claude-dangerous-rm')?.does).equal('presses Esc');
    should(view.builtIn.find(rule => rule.id === 'codex-update')?.does).equal('chooses “Skip”');
    should(view.taught.map(rule => rule.id)).eql(['learned-old', 'learned-x']);
    should(view.pending).have.length(1);
    should(DialogProposalSchema.safeParse(view.pending[0]).success).equal(true);
  });

  it('should list no taught rule when the file has none, and skip a proposal it cannot read', async () => {
    // Arrange
    const config = { file: () => undefined } as unknown as ConfigPort;
    const proposals = { read: async () => ({ f1: ['{"nonsense":true}'], f2: [] }), write: async () => undefined };

    // Act
    const view = await dialogRulesView(config, proposals, { rules: () => [] });

    // Assert
    should(view.taught).eql([]);
    should(view.pending).eql([]);
    should(WARDEN_DIALOG_RULES.file).equal('warden-dialogs.yaml');
  });
});

describe('the dialog notice says how to teach Ferretry the screen', () => {
  const notice = (context: string): DialogNotice => ({
    sessionId: 'f1',
    dialogId: 'aaaaaaaaaaaaaaaa',
    ref: 'warden-dialog:aaaaaaaaaaaaaaaa',
    subject: 'ada is stopped',
    why: 'It waits.',
    howToResolve: 'Open the terminal.',
    context,
  });

  async function raised(context: string): Promise<string> {
    let how = '';
    const port = agendaDialogNotices({
      noticeOutcome: async (_session: string, entry: { howToResolve: string }) => {
        how = entry.howToResolve;
        return { write: 'created' };
      },
      closeNotice: async () => undefined,
    } as unknown as Parameters<typeof agendaDialogNotices>[0]);
    await port.raise(notice(context));
    return how;
  }

  it('should add the button and the command to a screen that can be taught, with the ferret’s id and nothing from the pane', async () => {
    // Act
    const how = await raised('Screen: `other`');

    // Assert
    should(how).containEql('Look at its screen').and.containEql('fy warden dialog learn f1');
    should(how).equal(`Open the terminal. ${teachSentence('f1')}`);
  });

  it('should say nothing of teaching for a tool prompt or a spent login', async () => {
    // Assert
    should(await raised('Screen: `permission`')).equal('Open the terminal.');
    should(await raised('Screen: `usage-limit`')).equal('Open the terminal.');
    should(isTeachable('Screen: `mcp-servers`')).equal(true);
  });
});

describe('the teaching routes', () => {
  const callOf = (body?: unknown): CallContext =>
    ({
      request: {
        method: 'POST',
        path: '/v1/warden/dialog/learn',
        query: new Map(),
        headers: new Map([['content-type', 'application/json']]),
        text: async () => (body === undefined ? '' : JSON.stringify(body)),
      },
      params: new Map(),
    }) as unknown as CallContext;

  const dialogs = (learn: WardenDialogs['learn']): WardenDialogs => ({
    rules: async () => ({ builtIn: [], taught: [], pending: [] }),
    learn,
  });
  const routesOf = (taught?: WardenDialogs) => wardenRoutes({} as WardenSubsystem, { mayTouch: () => true }, taught);

  it('should answer the rules, and the proposal for a ferret, as the owner’s call', async () => {
    // Arrange
    const asked: unknown[] = [];
    const routes = routesOf(
      dialogs(async request => {
        asked.push(request);
        return { proposal: { ferret: 'ada', title: 't', rows: [], held: false }, saved: false, heldFor: [] };
      }),
    );

    // Act
    const rules = await routes['GET /v1/warden/dialog/rules'](callOf());
    const learned = await routes['POST /v1/warden/dialog/learn'](callOf({ ferret: 'ada', confirm: true, row: 2 }));

    // Assert
    should(JSON.parse(String(rules.body))).eql({ builtIn: [], taught: [], pending: [] });
    should(JSON.parse(String(learned.body)).saved).equal(false);
    should(asked).eql([{ ferret: 'ada', confirm: true, row: 2 }]);
  });

  it('should refuse a screen that cannot be taught with its own sentence (409), a bad body (400), and no service (503)', async () => {
    // Arrange
    const refusing = routesOf(
      dialogs(async () => {
        throw new DialogLearnRefused('that ferret is not parked on a dialog right now.');
      }),
    );

    // Assert
    await refusing['POST /v1/warden/dialog/learn'](callOf({ ferret: 'ada' })).then(
      () => should.fail(undefined, undefined, 'answered'),
      (error: unknown) => {
        should(error).be.instanceOf(ApiError);
        should(error).have.property('status', 409);
        should(error).have.property('code', 'warden_dialog_not_learnable');
      },
    );
    await refusing['POST /v1/warden/dialog/learn'](callOf({ nonsense: 1 })).then(
      () => should.fail(undefined, undefined, 'answered'),
      (error: unknown) => should(error).have.property('status', 400),
    );
    await routesOf()
      ['GET /v1/warden/dialog/rules'](callOf())
      .then(
        () => should.fail(undefined, undefined, 'answered'),
        (error: unknown) => should(error).have.property('status', 503),
      );
  });
});
