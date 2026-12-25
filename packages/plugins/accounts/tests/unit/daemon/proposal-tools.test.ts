import { describe, it } from 'bun:test';
import { type OwnerReachView } from '@ferretry/core-vault/contract';
import type { ToolHandler } from '@ferretry/kernel/manifest';
import should from 'should';
import { LoginEntryError } from '../../../daemon/lib/accounts.ts';
import { IdentityLinkError } from '../../../daemon/lib/identity-links.ts';
import { type ProposalToolDeps, proposalTools } from '../../../daemon/lib/proposal-tools.ts';
import { RecipeValueError } from '../../../daemon/lib/secrets/login-recipes.ts';

/** The asking tool over recording fakes: what each one tells a ferret, who may call it, and what it never says. */

const SENTINEL = 'FAKE-PROPOSE-9c41e2';
const SIGN_IN = 'si_000000000000000a';
const PROPOSAL = 'rp_0123456789abcdef';
const FERRET = { credential: { tokenClass: 'ferret', ferret: 'F1' } } as never;
const PERSON = { credential: { tokenClass: 'admin' } } as never;

interface Options {
  readonly proposed?: 'pending' | 'applied';
  readonly recipeError?: unknown;
  readonly linksError?: unknown;
  readonly linkFiled?: 'pending' | 'known';
  readonly noLinks?: boolean;
  readonly redact?: (text: string) => Promise<string>;
  /** What the one rule says of the ferret (default: the owner's own, allowed). */
  readonly reach?: OwnerReachView | 'unreadable' | 'throws';
  /** The sign-in's own switch applies the recipe at once with no card (default: it asks, which is a card). */
  readonly autoApply?: true;
  /** Ferretry's own item for a ferret with nobody above: it works (the default) or fails. */
  readonly pass?: 'fails';
}

function world(options: Options = {}) {
  const seen = {
    recipes: [] as unknown[][],
    links: [] as unknown[],
    reach: [] as string[],
    passed: [] as { ferret: string; question: string }[],
  };
  const deps: ProposalToolDeps = {
    recipes: {
      propose: async (...args) => {
        // What the real service does first: tell the door whether this recipe applies at once or asks the owner, and let it refuse.
        await args[6]?.(options.autoApply === true ? 'applies' : 'asks');
        seen.recipes.push(args);
        if (options.recipeError !== undefined) throw options.recipeError;
        return {
          id: PROPOSAL,
          login: 'GITHUB_A',
          signIn: SIGN_IN,
          state: options.proposed ?? 'pending',
          ...((options.proposed ?? 'pending') === 'pending' ? { agendaItemId: 'A7' } : {}),
        } as never;
      },
    },
    ...(options.noLinks === true
      ? {}
      : {
          links: {
            propose: async ask => {
              seen.links.push(ask);
              if (options.linksError !== undefined) throw options.linksError;
              return options.linkFiled ?? 'pending';
            },
          },
        }),
    passToOwner: async (ferret: string, question: string) => {
      if (options.pass === 'fails') throw new Error('the agenda is paused');
      seen.passed.push({ ferret, question });
    },
    redact: options.redact ?? (async text => text),
    ownerReach: async (ferret: string) => {
      seen.reach.push(ferret);
      if (options.reach === 'throws') throw new Error('the rule is down');
      if (options.reach === 'unreadable') return undefined;
      return options.reach ?? { allowed: true as const };
    },
  };
  const tools = proposalTools(deps);
  const run = async (tool: ToolHandler, input: unknown, caller: never = FERRET) => await tool(caller, input as never);
  return { tools, seen, run };
}

const PROPOSE = { signIn: SIGN_IN, recipe: '1. Open the page.\n2. Press sign in.', why: 'the button moved' };

describe('account_propose', () => {
  it('should file a recipe on the sign-in as the calling ferret and say the owner decides, without waiting', async () => {
    const { tools, seen, run } = world();

    const answer = await run(tools.account_propose, PROPOSE);

    should(answer.isError).not.equal(true);
    should(seen.recipes.map(args => args.slice(0, 5))).eql([
      ['F1', { signIn: SIGN_IN }, PROPOSE.recipe, PROPOSE.why, undefined],
    ]);
    should(answer.text)
      .containEql('Proposed a recipe')
      .and.containEql('(^A7)')
      .and.containEql('You do not need to wait');
    should(answer.data).eql({ recipe: { id: PROPOSAL, login: 'GITHUB_A', state: 'pending', agendaItemId: 'A7' } });
  });

  it('should say a recipe was updated at once when the owner allows that for the sign-in', async () => {
    const { tools, run } = world({ proposed: 'applied' });

    const answer = await run(tools.account_propose, PROPOSE);

    should(answer.text).containEql('was updated').and.not.containEql('(!');
    should((answer.data as { recipe: { state: string } }).recipe.state).equal('applied');
  });

  it('should refuse a standing-rule suggestion: the tool no longer takes preapprove (W1-12b), alone or with a recipe', async () => {
    const { tools, seen, run } = world();

    for (const call of [
      { signIn: SIGN_IN, preapprove: true, why: 'every deploy' },
      { ...PROPOSE, preapprove: true },
    ]) {
      const answer = await run(tools.account_propose, call);
      should(answer.isError).equal(true);
      should(answer.text).containEql('preapprove');
    }
    should(seen.recipes).eql([]);
  });

  it('should refuse a call that asks for neither a recipe nor a rule, naming the field', async () => {
    const { tools, seen, run } = world();

    const answer = await run(tools.account_propose, { signIn: SIGN_IN, why: 'nothing' });

    should(answer.isError).equal(true);
    should(answer.text).containEql('recipe: suggest a recipe, the browser identity it lives in, or both');
    should(seen.recipes).eql([]);
  });

  it('should hold "S lives in I" for the owner when only an identity is named, filing no recipe and no rule', async () => {
    const { tools, seen, run } = world();

    const answer = await run(tools.account_propose, {
      signIn: SIGN_IN,
      identity: 'work',
      why: 'the login lives there',
    });

    should(answer.isError).not.equal(true);
    should(seen.links).eql([{ signIn: SIGN_IN, identity: 'work', why: 'the login lives there' }]);
    should(seen.recipes).eql([]);
    should(answer.text)
      .containEql(`[${SIGN_IN}] lives in browser identity 'work'`)
      .and.containEql('saved for the owner to decide later')
      .and.not.containEql('the owner decides');
  });

  it('should say an edge the graph already holds is known, and say both when a recipe comes with it', async () => {
    const known = world({ linkFiled: 'known' });
    should(
      (await known.run(known.tools.account_propose, { signIn: SIGN_IN, identity: 'work', why: 'x' })).text,
    ).containEql('already known to live in browser identity');

    const both = world();
    const answer = await both.run(both.tools.account_propose, { ...PROPOSE, identity: 'work' });
    should(answer.text).containEql('Proposed a recipe').and.containEql('lives in browser identity');
    should(both.seen.links).have.length(1);
  });

  it('should refuse an identity key that could leave the profile folder, naming the field, and touch nothing', async () => {
    const { tools, seen, run } = world();
    const answer = await run(tools.account_propose, { signIn: SIGN_IN, identity: '../agent', why: 'x' });
    should(answer.isError).equal(true);
    should(answer.text).startWith('identity:');
    should(seen.links).eql([]);
  });

  it('should tell a refusal of the identity proposal as its own sentence, and a failure it does not own as the fixed one', async () => {
    const refused = world({
      linksError: new IdentityLinkError('not_found', 'Name a sign-in that account_hint lists.'),
    });
    const said = await refused.run(refused.tools.account_propose, { signIn: SIGN_IN, identity: 'work', why: 'x' });
    should(said).match({ isError: true, text: 'Name a sign-in that account_hint lists.' });

    const broken = world({ linksError: new Error('ENOENT /home/someone/secret-path') });
    const fixed = await broken.run(broken.tools.account_propose, { signIn: SIGN_IN, identity: 'work', why: 'x' });
    should(fixed.isError).equal(true);
    should(fixed.text).not.containEql('ENOENT');

    const none = world({ noLinks: true });
    should((await none.run(none.tools.account_propose, { signIn: SIGN_IN, identity: 'work', why: 'x' })).isError).equal(
      true,
    );
  });

  it('should refuse a call that is not an object the schema takes, as a sentence', async () => {
    const { tools, run } = world();

    const answer = await run(tools.account_propose, undefined);

    should(answer.isError).equal(true);
    should(answer.text).containEql('signIn');
  });

  it('should refuse a call that is not a ferret’s, and touch no service', async () => {
    const { tools, seen, run } = world();

    const answer = await run(tools.account_propose, PROPOSE, PERSON);

    should(answer.isError).equal(true);
    should(answer.text).containEql('Only an agent');
    should(seen.recipes).eql([]);
  });

  it('should say a refused recipe in the service’s own words, whether the sign-in is unknown or the recipe holds a value', async () => {
    for (const error of [
      new LoginEntryError('unknown_sign_in', 'no such sign-in'),
      new RecipeValueError('a recipe never holds a value'),
    ]) {
      const { tools, run } = world({ recipeError: error });

      const answer = await run(tools.account_propose, PROPOSE);

      should(answer.isError).equal(true);
      should(answer.text).equal(error.message);
    }
  });

  it('should never quote an error it does not own: a recipe that fails for another reason is a fixed sentence', async () => {
    const { tools, run } = world({ recipeError: new Error(`the store said ${SENTINEL}`) });

    const answer = await run(tools.account_propose, PROPOSE);

    should(answer.isError).equal(true);
    should(answer.text).equal('The recipe could not be filed right now; try again later.');
    should(JSON.stringify(answer)).not.containEql(SENTINEL);
  });

  it('should mask every word through the redactor, and say nothing at all when the redactor cannot run', async () => {
    const masking = world({ redact: async text => text.replaceAll('GITHUB_A', '[masked]') });
    const masked = await masking.run(masking.tools.account_propose, PROPOSE);
    should(masked.text).containEql('[masked]').and.not.containEql('GITHUB_A');

    const broken = world({
      redact: async () => {
        throw new Error(SENTINEL);
      },
    });
    const refused = await broken.run(broken.tools.account_propose, PROPOSE);
    should(refused.isError).equal(true);
    should(refused.text).equal('The owner could not be asked right now; nothing was changed.');
    should(JSON.stringify(refused)).not.containEql(SENTINEL);
  });
});

describe('the tool set', () => {
  it('should hold the one asking tool: no plan tool, under either name', () => {
    const { tools } = world();

    should(Object.keys(tools)).eql(['account_propose']);
  });
});

describe('a failure no step owns', () => {
  it('is told as the fixed refusal, never as its own words', async () => {
    const { tools, run } = world();
    const input = {
      get signIn(): string {
        throw new Error(`the input could not be read ${SENTINEL}`);
      },
    };
    const said = await run(tools.account_propose, input);
    should(said.isError).equal(true);
    should(said.text).not.containEql(SENTINEL);
  });
});

describe('a ferret that works by itself does not propose a recipe to the owner', () => {
  const byItself: OwnerReachView = {
    allowed: false,
    sentence:
      'You work by yourself, so you do not ask the owner. Tell your lead, with the whole question: fy send lead-1 "…"',
    lead: 'lead-1',
    interactiveAbove: true,
  };

  it("is refused with the lead's command and the words to say, and files nothing", async () => {
    const w = world({ reach: byItself });
    const answer = await w.run(w.tools.account_propose, PROPOSE);
    should(answer.isError).equal(true);
    should(answer.text).containEql('fy send lead-1');
    should(answer.text).containEql(SIGN_IN);
    should(answer.text).containEql('the button moved');
    should(w.seen.recipes).eql([]);
    should(w.seen.links).eql([]);
  });

  it('is refused with no lead above', async () => {
    const w = world({
      reach: {
        allowed: false,
        sentence: 'You work by yourself, and no ferret above you can pass it on.',
        interactiveAbove: false,
      },
    });
    const answer = await w.run(w.tools.account_propose, PROPOSE);
    should(answer.isError).equal(true);
    should(w.seen.recipes).eql([]);
  });

  it("passes the recipe on as Ferretry's own item with no lead above, tells the ferret so, and files nothing", async () => {
    const w = world({
      reach: { allowed: false, sentence: 'No ferret above you can pass it on.', interactiveAbove: false },
    });
    const answer = await w.run(w.tools.account_propose, PROPOSE);
    should(answer.isError).equal(true);
    should(answer.text).equal('No ferret above you can pass it on.');
    should(w.seen.passed).have.length(1);
    should(w.seen.passed[0]?.question).containEql(SIGN_IN);
    should(w.seen.recipes).eql([]);
    const lead = world({ reach: byItself });
    await lead.run(lead.tools.account_propose, PROPOSE);
    should(lead.seen.passed).eql([]);
  });

  it('is refused when the rule cannot be read: an answer of nothing, or a rule that throws', async () => {
    for (const reach of ['unreadable', 'throws'] as const) {
      const w = world({ reach });
      const answer = await w.run(w.tools.account_propose, PROPOSE);
      should(answer.isError).equal(true);
      should(w.seen.recipes).eql([]);
    }
  });

  it("applies a recipe the owner's own switch allows, as before, for a ferret that works by itself: no refusal, no question to the rule", async () => {
    const w = world({ reach: byItself, autoApply: true, proposed: 'applied' });
    const answer = await w.run(w.tools.account_propose, PROPOSE);
    should(answer.isError).not.equal(true);
    should(w.seen.recipes).have.length(1);
    should(w.seen.reach).eql([]);
  });

  it('refuses a recipe together with an identity, filing neither', async () => {
    const w = world({ reach: byItself });
    const answer = await w.run(w.tools.account_propose, { ...PROPOSE, identity: 'work' });
    should(answer.isError).equal(true);
    should(w.seen.recipes).eql([]);
    should(w.seen.links).eql([]);
  });

  it("lets the owner's own ferret propose, and lets an identity-only proposal through (it raises no card)", async () => {
    const own = world({ reach: { allowed: true } });
    should((await own.run(own.tools.account_propose, PROPOSE)).isError).not.equal(true);
    const quiet = world({ reach: byItself });
    const filed = await quiet.run(quiet.tools.account_propose, {
      signIn: SIGN_IN,
      identity: 'work',
      why: 'it lives there',
    });
    should(filed.isError).not.equal(true);
    should(quiet.seen.reach).eql([]);
  });
});
