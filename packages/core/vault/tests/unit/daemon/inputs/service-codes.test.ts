import { describe, it } from 'bun:test';
import should from 'should';
import type { InputRaise, InputTargetFacts } from '../../../../contract/index.ts';
import { account, page, pageField, SESSION, SIGN_IN, site, terminal } from './grant-fixtures.ts';
import { EphemeralAwareRedactor } from '../../../../daemon/lib/inputs/ephemeral-redactor.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { NO_REDACTION } from '../../../../daemon/lib/secrets/redaction.ts';
import { OWNER, refusal, world, type WorldOptions } from './world.ts';

/**
 * A one-time code Ferretry makes from a saved 2FA key and types into a code card ("Use code from Ferretry"): who may
 * ask for it, where it may go, what is done when the code did not go through, and how a card is opened again for the
 * owner to type it. The accounts, the page and the observer are fakes; the service is the real one.
 */

const AT = '2026-10-01T00:00:00.000Z';
const SEEDED = {
  id: 'tf_0000000000a1',
  kind: 'totp',
  label: 'App',
  addedAt: AT,
  addedBy: 'owner',
  automatic: true,
  params: { algorithm: 'SHA1', digits: 6, period: 30 },
} as const;
const SMS = {
  id: 'tf_0000000000a2',
  kind: 'sms',
  label: 'Phone',
  addedAt: AT,
  addedBy: 'owner',
  automatic: false,
  endsWith: '42',
} as const;

const CODE_RAISE: InputRaise = {
  target: { kind: 'page', key: 'app' },
  prompt: 'GitHub asks for the code',
  fields: [{ id: 'code', label: 'Code', sensitivity: 'code', element: { kind: 'selector', selector: '#otp' } }],
  submit: 'owner-default',
};

const codePage = (over: Parameters<typeof pageField>[1] = {}): InputTargetFacts => page({}, [pageField('code', over)]);

const sudoSignIn = () =>
  site({ place: { kind: 'terminal', tool: 'ssh', host: 'kirin-box', dest: 'bastion' } as never, id: SIGN_IN });

const withKey = (over: WorldOptions = {}): WorldOptions => ({
  facts: codePage(),
  accounts: { accounts: [account({ factors: [SEEDED, SMS] })], signIns: [site()] },
  ...over,
});

const useCode = (body: Record<string, unknown> = {}) => ({ entry: 'GITHUB', factor: SEEDED.id, ...body });

describe('typing a code Ferretry makes', () => {
  it('should title the card by the keys of the account that signs in here, and type the code once the owner taps', async () => {
    const w = world(withKey());

    const view = await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    const result = await w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER);

    should(w.cards[0]?.title).equal('One-time code for github.com, by authenticator app or SMS');
    should(request.saved?.offers[0]?.codes).eql([{ factor: SEEDED.id, label: 'App' }]);
    should(result).match({ state: 'delivered' });
    should(w.fills).eql([{ id: 'GITHUB', role: 'totp', factor: SEEDED.id }]);
    should(w.writes.map(write => write.values)).eql([['123456']]);
    should(view.state).equal('pending');
  });

  const MADE = 'MADE-CODE-7731-NEVER-LEAKS';

  it('I34 should type a code it made only into the sign-in’s code field, and return it to no result, event or note', async () => {
    const w = world(withKey());
    w.state.fillValue = () => MADE;

    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    const result = await w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER);

    should(w.writes.map(write => write.values)).eql([[MADE]]);
    should(JSON.stringify(result)).not.containEql(MADE);
    should(JSON.stringify([w.events, w.audits, w.notes, w.told, w.cards])).not.containEql(MADE);
    // Its text is masked from every read for the redaction window.
    should(w.values.scrubAll(`the page shows ${MADE}`)).not.containEql(MADE);
  });

  it('I170 should make the code only when asked to write it, from the key the card named, and keep it out of the journal and the agent’s waits', async () => {
    const w = world(withKey());
    w.state.fillValue = () => MADE;

    const view = await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    should(w.fills).eql([]);
    const result = await w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER);
    // What the agent can read once the code exists: its wait on the card, and what the owner's listing still shows.
    const waiting = await w.service.agentView(SESSION, request.agendaItemId, 0);
    const listed = await w.service.list(OWNER, SESSION);

    should(w.fills).eql([{ id: 'GITHUB', role: 'totp', factor: SEEDED.id }]);
    should(w.writes.map(write => write.values)).eql([[MADE]]);
    for (const surface of [view, result, waiting, listed]) should(JSON.stringify(surface)).not.containEql(MADE);
    should(JSON.stringify([w.events, w.audits, w.rebuzzed])).not.containEql(MADE);
  });

  it('should name only the place on the card a ferret can read when no account signs in here', async () => {
    const w = world(withKey({ accounts: { accounts: [], signIns: [] } }));

    await w.service.raise(SESSION, CODE_RAISE);

    should(w.cards[0]?.title).equal('Needs a code');
  });

  it('should word the card for the one key a code goes to when only one key ends in a code', async () => {
    const w = world(withKey({ accounts: { accounts: [account({ factors: [SMS] })], signIns: [site()] } }));

    await w.service.raise(SESSION, { ...CODE_RAISE, factor: SMS.id });

    should(w.cards[0]?.title).equal('One-time code for github.com, by SMS');
  });

  it('S86 should refuse a key the card does not offer, a key on a card with no code field, and a sign-in that is not the account’s', async () => {
    const w = world(withKey());
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();

    const unknownKey = await refusal(
      w.service.deliver(SESSION, request.id, w.send(request, useCode({ factor: 'tf_000000000099' })), OWNER),
    );
    const otherSignIn = await refusal(
      w.service.deliver(SESSION, request.id, w.send(request, useCode({ signIn: 'si_00000000000000ff' })), OWNER),
    );
    const noAccount = await refusal(
      w.service.deliver(SESSION, request.id, w.send(request, useCode({ entry: 'NOBODY' })), OWNER),
    );

    should(unknownKey.message).containEql('is not one GITHUB makes codes from for this target');
    should(otherSignIn.message).containEql('is not one of GITHUB');
    should(noAccount.code).equal('not_found');
    should(w.writes).eql([]);
  });

  it('should refuse a key for a card that has no code field, naming that nothing was typed', async () => {
    const w = world({ facts: page(), accounts: { accounts: [account({ factors: [SEEDED] })], signIns: [site()] } });
    await w.service.raise(SESSION, {
      target: { kind: 'page', key: 'app' },
      prompt: 'GitHub login',
      fields: [
        { id: 'user', sensitivity: 'plain', element: { kind: 'selector', selector: '#login_field' } },
        { id: 'pass', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } },
      ],
      submit: 'owner-default',
    });
    const request = await w.pending();

    const error = await refusal(w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER));

    should(error.message).containEql('this input has no code field for a 2FA key to fill');
    should(w.writes).eql([]);
  });

  it('should refuse the saved accounts when they cannot be read, typing nothing', async () => {
    const w = world(withKey());
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    w.state.listingFails = true;

    const error = await refusal(w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER));

    should(error.code).equal('unavailable');
    should(w.writes).eql([]);
  });

  it('should never type a code Ferretry made into a prompt that is no longer a code program’s', async () => {
    const w = world({
      facts: terminal({
        foreground: { pid: 11, pgid: 11, comm: 'ssh', argv: 'ssh bastion' },
        program: 'ssh',
        promptLine: 'Verification code:',
      }),
      accounts: { accounts: [account({ factors: [SEEDED] })], signIns: [sudoSignIn()] },
    });
    w.state.codeProgram = true;
    await w.service.raise(SESSION, {
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'the bastion wants the 2FA code',
      sensitivity: 'code',
      submit: 'owner-default',
    });
    const request = await w.pending();
    w.state.codeProgram = false;

    const error = await refusal(w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER));
    const after = await w.pending();

    should(error.message).containEql('Ferretry never types a code it made into one');
    should(after.fields.map(field => field.sensitivity)).eql(['secret']);
    should(w.writes).eql([]);
  });

  it('should refuse a code card to the page when the target cannot be looked at again before the write', async () => {
    const w = world(withKey());
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    w.state.facts = page({}, [pageField('code', { visible: false })]);

    const error = await refusal(w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER));

    should(w.writes).eql([]);
    should(error).be.instanceOf(Error);
  });

  it('I169 should refuse a code deliver for each way it can be wrong, opening no key and typing nothing', async () => {
    const gitlab = account({ id: 'GITLAB' as never, label: 'gitlab', factors: [SEEDED] });
    const raiseCode = async (options: WorldOptions) => {
      const w = world(options);
      await w.service.raise(SESSION, CODE_RAISE);
      return { w, request: await w.pending() };
    };
    const refuseWith = async (
      { w, request }: Awaited<ReturnType<typeof raiseCode>>,
      body: Record<string, unknown> = useCode(),
    ) => {
      const error = await refusal(w.service.deliver(SESSION, request.id, w.send(request, body), OWNER));
      should([w.fills, w.writes]).eql([[], []]);
      return error;
    };

    // A key the offer does not hold.
    const wrongKey = await refuseWith(await raiseCode(withKey()), useCode({ factor: 'tf_000000000099' }));
    should(wrongKey.message).containEql('is not one GITHUB makes codes from for this target');
    // An account that signs in nowhere here: never a hand pick.
    const byHand = await refuseWith(
      await raiseCode(withKey({ accounts: { accounts: [account({ factors: [SEEDED] }), gitlab], signIns: [site()] } })),
      useCode({ entry: 'GITLAB' }),
    );
    should(byHand.message).containEql('GITLAB is not offered for this target');
    // A card with no code field.
    const login = world({ facts: page(), accounts: { accounts: [account({ factors: [SEEDED] })], signIns: [site()] } });
    await login.service.raise(SESSION, {
      target: { kind: 'page', key: 'app' },
      prompt: 'GitHub login',
      fields: [
        { id: 'user', sensitivity: 'plain', element: { kind: 'selector', selector: '#login_field' } },
        { id: 'pass', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } },
      ],
      submit: 'owner-default',
    });
    const loginCard = await login.pending();
    const noField = await refuseWith({ w: login, request: loginCard });
    should(noField.message).containEql('this input has no code field for a 2FA key to fill');
    // A forbidden target: a page that is not https is never typed a code Ferretry made.
    const plain = await raiseCode(
      withKey({
        facts: page({ secure: false, origin: 'http://github.com' }, [
          pageField('code', { frameOrigin: 'http://github.com' }),
        ]),
      }),
    );
    const forbidden = await refuseWith(plain);
    should(forbidden.message).containEql('is not offered for this target');
    // A code field that now looks like a password.
    const prompt = world({
      facts: terminal({
        foreground: { pid: 11, pgid: 11, comm: 'ssh', argv: 'ssh bastion' },
        program: 'ssh',
        promptLine: 'Verification code:',
      }),
      accounts: { accounts: [account({ factors: [SEEDED] })], signIns: [sudoSignIn()] },
    });
    prompt.state.codeProgram = true;
    await prompt.service.raise(SESSION, {
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'the bastion wants the 2FA code',
      sensitivity: 'code',
      submit: 'owner-default',
    });
    const bastion = await prompt.pending();
    prompt.state.codeProgram = false;
    const looksLikeAPassword = await refuseWith({ w: prompt, request: bastion });
    should(looksLikeAPassword.message).containEql('Ferretry never types a code it made into one');
  });
});

describe('use it now, right after the owner saved a key', () => {
  const now = (w: ReturnType<typeof world>, request: { observedDigest?: string }, over = {}) =>
    w.service.useNow((w as unknown as { id: string }).id, {
      account: 'GITHUB',
      factor: SEEDED.id,
      observedDigest: request.observedDigest ?? '',
      actor: { kind: 'host' },
      ...over,
    } as never);

  it('should type the first code into the open code card and say it was typed', async () => {
    const w = world(withKey());
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();

    const typed = await w.service.useNow(request.id, {
      account: 'GITHUB' as never,
      factor: SEEDED.id as never,
      observedDigest: request.observedDigest ?? '',
      actor: { kind: 'device', deviceId: 'd1' } as never,
    });

    should(typed).be.true();
    should(w.writes.map(write => write.values)).eql([['123456']]);
  });

  it('should type nothing for a card that is gone, a card that is not all codes, or a card redrawn since', async () => {
    const w = world(withKey());
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    const use = (id: string, digest: string) =>
      w.service.useNow(id, {
        account: 'GITHUB' as never,
        factor: SEEDED.id as never,
        observedDigest: digest,
        actor: { kind: 'host' },
      });

    should(await use('f'.repeat(32), request.observedDigest ?? '')).be.false();
    should(await use(request.id, 'e'.repeat(64))).be.false();
    should(w.writes).eql([]);
    await w.service.cancel(SESSION, request.id, OWNER);
    should(await use(request.id, request.observedDigest ?? '')).be.false();

    const login = world({ facts: page(), accounts: { accounts: [account()], signIns: [site()] } });
    await login.service.raise(SESSION, {
      target: { kind: 'page', key: 'app' },
      prompt: 'login',
      fields: [
        { id: 'user', sensitivity: 'plain', element: { kind: 'selector', selector: '#u' } },
        { id: 'pass', sensitivity: 'secret', element: { kind: 'selector', selector: '#p' } },
      ],
      submit: 'owner-default',
    });
    const card = await login.pending();
    should(
      await login.service.useNow(card.id, {
        account: 'GITHUB' as never,
        factor: SEEDED.id as never,
        observedDigest: card.observedDigest ?? '',
        actor: { kind: 'host' },
      }),
    ).be.false();
    void now;
  });

  it('should say which target an open card is about, for the 2FA key set up from it, and nothing once it ended', async () => {
    const w = world(withKey());
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();

    should(w.service.cardTarget(request.id)).eql({ matchKey: 'github.com', observedDigest: request.observedDigest });
    await w.service.cancel(SESSION, request.id, OWNER);
    should(w.service.cardTarget(request.id)).be.undefined();
    should(w.service.cardTarget('f'.repeat(32))).be.undefined();
    void SIGN_IN;
  });
});

describe('a code that did not go through', () => {
  const typedCode = async (w: ReturnType<typeof world>) => {
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    await w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER);
    await new Promise(resolve => setTimeout(resolve, 0));
    return request;
  };

  it('I172 should open the card again for the owner to type the code, and tell the agent which card to wait on', async () => {
    const w = world(withKey());
    w.state.codeWorked = false;

    const first = await typedCode(w);
    const [again] = await w.service.list(OWNER, SESSION);

    should(w.codesChecked).have.length(1);
    should(again?.id).equal(first.id);
    should(again?.state).equal('pending');
    should(again?.agendaItemId).equal('A2');
    should(w.cards[1]?.ask).startWith("The saved key's code didn't go through: type the code.");
    should(w.told.at(-1)).containEql('so the owner is asked to type it on A2. Wait on A2.');
  });

  it('should leave a code that worked, or could not be told, alone', async () => {
    const worked = world(withKey());
    worked.state.codeWorked = true;
    const unknown = world(withKey());
    unknown.state.codeWorked = undefined;

    await typedCode(worked);
    await typedCode(unknown);

    should(await worked.service.list(OWNER, SESSION)).eql([]);
    should(await unknown.service.list(OWNER, SESSION)).eql([]);
  });

  it('should not let a check that failed undo the delivery', async () => {
    const w = world(withKey());
    w.state.codeWorked = new Error('the look fell over');

    await typedCode(w);

    should(await w.service.list(OWNER, SESSION)).eql([]);
  });

  it('should not ask the observer about a code that was not submitted, or at all with no observer wired', async () => {
    const unsent = world(withKey());
    unsent.state.codeWorked = false;
    await unsent.service.raise(SESSION, CODE_RAISE);
    const request = await unsent.pending();
    await unsent.service.deliver(SESSION, request.id, unsent.send(request, useCode({ submit: false })), OWNER);
    const blind = world(withKey({ withObserver: false }));

    await typedCode(blind);

    should(unsent.codesChecked).eql([]);
    should(blind.codesChecked).eql([]);
  });

  it('I172 should only tell the agent, raising no card, when another request waits on the same target', async () => {
    const w = world(withKey());
    w.state.codeWorked = false;
    let release: () => void = () => undefined;
    w.state.codeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    await w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER);
    await w.service.raise(SESSION, CODE_RAISE);
    release();
    await new Promise(resolve => setTimeout(resolve, 0));

    should(w.cards).have.length(2);
    should(w.told.at(-1)).containEql('the code Ferretry made did not go through on %browser:app');
  });

  it('I172 should only tell the agent when the target is gone, or when the agenda takes no new card', async () => {
    const gone = world(withKey());
    gone.state.codeWorked = false;
    gone.state.onType = () => {
      gone.state.observe = () => ({ ok: false, reason: 'target_gone' });
    };
    const full = world(withKey());
    full.state.codeWorked = false;
    full.state.onType = () => {
      full.state.agendaFails = true;
    };

    await typedCode(gone);
    await typedCode(full);

    should(gone.told.at(-1)).containEql('did not go through on %browser:app');
    should(full.told.at(-1)).containEql('did not go through on %browser:app');
    should(gone.cards).have.length(1);
    should(full.cards).have.length(1);
  });

  it('should do nothing at all once the session has ended', async () => {
    const w = world(withKey());
    w.state.codeWorked = false;
    w.state.onType = () => {
      w.state.sessionEnded = true;
    };

    await typedCode(w);

    should(w.cards).have.length(1);
  });
});

describe('a code that did not go through on a terminal', () => {
  it('should open the terminal card again without a picture: only a page is pictured', async () => {
    const w = world({
      facts: terminal({
        foreground: { pid: 11, pgid: 11, comm: 'ssh', argv: 'ssh bastion' },
        program: 'ssh',
        promptLine: 'Verification code:',
      }),
      accounts: { accounts: [account({ factors: [SEEDED] })], signIns: [sudoSignIn()] },
    });
    w.state.codeProgram = true;
    w.state.codeWorked = false;
    await w.service.raise(SESSION, {
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'the bastion wants the 2FA code',
      sensitivity: 'code',
      submit: 'owner-default',
    });
    const request = await w.pending();

    await w.service.deliver(SESSION, request.id, w.send(request, useCode()), OWNER);
    await new Promise(resolve => setTimeout(resolve, 0));
    const [again] = await w.service.list(OWNER, SESSION);

    should(again?.state).equal('pending');
    should(again?.agendaItemId).equal('A2');
    should(again?.pictured).be.undefined();
  });
});

describe('W1-22: a code the owner types never reaches the ferret', () => {
  const TYPED = 'OWNER-CODE-482913-NEVER-LEAKS';
  const SENT = (w: ReturnType<typeof world>, request: Awaited<ReturnType<ReturnType<typeof world>['pending']>>) =>
    w.send(request, { fields: [{ field: 'code', padded: padInputValue(TYPED) }] });

  it('should answer the ferret that it was entered, with the value in no answer, event, audit, note or push', async () => {
    const w = world({ facts: codePage() });
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();

    const result = await w.service.deliver(SESSION, request.id, SENT(w, request), OWNER);
    const waiting = await w.service.agentView(SESSION, request.agendaItemId, 0);
    const listed = await w.service.list(OWNER, SESSION);

    should(w.writes.map(write => write.values)).eql([[TYPED]]);
    should(result).match({ state: 'delivered' });
    for (const surface of [result, waiting, listed]) should(JSON.stringify(surface)).not.containEql(TYPED);
    should(JSON.stringify([w.events, w.audits, w.notes, w.told, w.cards, w.rebuzzed])).not.containEql(TYPED);
  });

  it('should mask the typed code from the reads a terminal or a page makes, as it does a secret', async () => {
    const w = world({ facts: codePage() });
    await w.service.raise(SESSION, CODE_RAISE);
    const request = await w.pending();
    await w.service.deliver(SESSION, request.id, SENT(w, request), OWNER);

    // The redactor every terminal and browser read passes through (one pass over the original text, keyed and data too).
    const reads = new EphemeralAwareRedactor(NO_REDACTION, w.values);

    should(await reads.redact(`Verification code: ${TYPED}`)).not.containEql(TYPED);
    should(JSON.stringify(await reads.redactData({ field: { value: TYPED }, [TYPED]: 1 }))).not.containEql(TYPED);
    should(w.values.scrub(SESSION, `the page shows ${TYPED}`)).not.containEql(TYPED);
  });
});

describe('W1-22 fix 1: the card promises "the ferret never sees it" only where the reader is proved', () => {
  const NEVER = 'never sees it';
  const OTP_RAISE: InputRaise = {
    target: { kind: 'terminal', key: 'dev' },
    prompt: 'the script wants the verification code',
    sensitivity: 'code',
    submit: 'owner-default',
  };
  /** An echoing "Verification code:" prompt: a code, since a code may echo. */
  const otp = (over: Parameters<typeof terminal>[0] = {}) =>
    terminal({
      foreground: { pid: 11, pgid: 11, comm: 'bash', argv: 'bash ./get-code.sh' },
      echo: 'on',
      promptLine: 'Verification code:',
      program: 'bash',
      recognisedConsumer: false,
      ...over,
    });
  const cardOf = async (facts: InputTargetFacts, over: { codeProgram?: boolean; tainted?: boolean } = {}) => {
    const w = world({ facts, ...(over.tainted === undefined ? {} : { tainted: over.tainted }) });
    w.state.codeProgram = over.codeProgram ?? false;
    await w.service.raise(SESSION, facts.kind === 'page' ? CODE_RAISE : OTP_RAISE);
    const request = await w.pending();
    return {
      risk: request.risk ?? { level: 'red' as const, reason: 'no risk on the card' },
      ask: w.cards[0]?.ask ?? '',
    };
  };

  it('should flag a code at a terminal reader that is not a known program amber, never "never sees it"', async () => {
    const { risk, ask } = await cardOf(otp());

    should(risk.level).equal('amber');
    should(risk.reason).startWith('The program reading the terminal is a bare shell');
    should(risk.reason).not.containEql(NEVER);
    should(ask).not.containEql(NEVER);
  });

  it('should flag a code at a program it could not prove as Unverified, and one that is not reading a line as a relay', async () => {
    const unverified = await cardOf(otp({ program: undefined, trustedProgram: undefined }));
    const relay = await cardOf(otp({ recognisedConsumer: true, canonical: false }));

    should(unverified.risk.reason).startWith('Unverified: Ferretry could not prove');
    should(relay.risk.reason).startWith('The terminal is not reading a line');
    for (const card of [unverified, relay]) {
      should(card.risk.level).equal('amber');
      should(card.risk.reason).not.containEql(NEVER);
      should(card.ask).not.containEql(NEVER);
    }
  });

  it('should keep "never sees it" for a recognised reader and for a proved code program, whether the code echoes or not', async () => {
    const known = await cardOf(otp({ recognisedConsumer: true }));
    const proved = await cardOf(otp({ echo: 'off' }), { codeProgram: true });

    for (const card of [known, proved]) {
      should(card.risk).eql({ level: 'neutral', reason: 'One-time code: the ferret never sees it.' });
      should(card.ask).containEql(NEVER);
    }
  });

  it('should flag a code on a page the ferret steered amber, and keep it neutral on one it did not', async () => {
    const steered = await cardOf(codePage(), { tainted: true });
    const untouched = await cardOf(codePage(), { tainted: false });

    should(steered.risk.level).equal('amber');
    should(steered.risk.reason).startWith('The ferret used this page after asking you');
    should(steered.risk.reason).not.containEql(NEVER);
    should(steered.ask).not.containEql(NEVER);
    should(untouched.risk).eql({ level: 'neutral', reason: 'One-time code: the ferret never sees it.' });
    should(untouched.ask).containEql(NEVER);
  });
});
