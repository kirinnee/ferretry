import { describe, it } from 'bun:test';
import should from 'should';
import {
  armInputFields,
  clearInputFields,
  describeInputDocument,
  INPUT_REFIND_MAX_CANDIDATES,
  inputFieldAttributes,
  inputFieldSelector,
  isSecureUrl,
  observeInputFields,
  originOfUrl,
  documentOrigin,
  PLAYWRIGHT_REACHED_VERSION,
  isPlaywrightAttachedTo,
  playwrightFrameIdOf,
  playwrightNodeOf,
  refindInputFields,
  PROBE_SECOND_LOOK_MS,
  probeInputFields,
  readInputText,
  shootInputFields,
  typeInputFields,
} from '../../../daemon/target/lib/fields.ts';
import {
  BROWSER_INPUT_SHOT_MARGIN,
  BROWSER_INPUT_SHOT_MAX_SIDE,
  BROWSER_INPUT_TEXT_MAX_CHARS,
  type BrowserInputClearJob,
  type BrowserInputFacts,
} from '../../../daemon/target/lib/contracts.ts';
import { type FakeElement, FakeFrame, type FakeSession, FakeWorld, PAGE_URL } from '../../support/page-world.ts';

const SECRET = 'Tr0ub4dor&3-the-secret-value';

const target = (selector: string) => ({ id: selector, target: { kind: 'selector' as const, selector } });

function loginWorld(): { world: FakeWorld; user: FakeElement; password: FakeElement } {
  const world = new FakeWorld();
  const user = world.element('#user', 11, [
    'type',
    'text',
    'name',
    'username',
    'id',
    'user',
    'autocomplete',
    'username',
  ]);
  const password = world.element('#pw', 12, ['type', 'password', 'name', 'pw', 'autocomplete', 'current-password']);
  return { world, user, password };
}

async function observed(world: FakeWorld, ids: readonly string[]): Promise<BrowserInputFacts> {
  const result = await observeInputFields(world.subject, ids.map(target));
  if (!result.ok) throw new Error(`not observed: ${JSON.stringify(result)}`);
  return result.facts;
}

/** How many field nodes a session described by their id: not the documents and frame owners looked at to find a field's frame. */
const nodesDescribed = (session: FakeSession): number =>
  session.calls.filter(
    call =>
      call.method === 'DOM.describeNode' &&
      typeof call.params.backendNodeId === 'number' &&
      call.params.backendNodeId < 8000,
  ).length;

const insertions = (world: FakeWorld): number =>
  [...world.sessions.values()].reduce((sum, session) => sum + session.count('Input.insertText'), 0);

describe('password-change account evidence in the worker write', () => {
  for (const changedAt of [1, 2, 3])
    it('binds the account and focus proof to each insert and submit, stopping at action ' + changedAt, async () => {
      const { world } = loginWorld();
      const facts = { ...(await observed(world, ['#user', '#pw'])), sessionAccount: 'octo' };
      const session = world.session('page-target');
      const send = session.send.bind(session);
      let checks = 0;
      session.send = async (method, params = {}) => {
        if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('session-bound')) {
          should(String(params.functionDeclaration)).not.containEql(SECRET);
          should(String(params.functionDeclaration)).containEql('accountNames');
          should(typeof params.objectId).equal('string');
          return { result: { value: ++checks >= changedAt ? 'refused' : 'acted' } };
        }
        return await send(method, params);
      };
      should(
        await typeInputFields(
          world.subject,
          facts,
          [
            { field: '#user', text: 'octo' },
            { field: '#pw', text: SECRET },
          ],
          true,
        ),
      ).equal(changedAt === 1 ? 'target_changed' : 'uncertain');
      should(checks).equal(changedAt);
      should(insertions(world)).equal(0);
      should(session.count('Input.dispatchKeyEvent')).equal(0);
    });
});

describe('observeInputFields', () => {
  it('describes the page and each field from what the browser reports', async () => {
    const { world } = loginWorld();
    const facts = await observed(world, ['#user', '#pw']);
    should(facts.kind).equal('page');
    should(facts.pageId).equal('pg-1');
    should(facts.origin).equal('http://localhost:3000');
    should(facts.secure).equal(true);
    should(facts.navigationId).equal('loader-1');
    should(facts.challenge).be.undefined();
    should(facts.fields.map(field => field.fieldId)).eql(['#user', '#pw']);
    const [user, password] = facts.fields;
    should(user?.backendNodeId).equal(11);
    should(user?.frameId).equal('page-target');
    should(user?.frameOrigin).equal('http://localhost:3000');
    should(user?.field).eql({ tag: 'input', type: 'text', autocomplete: 'username', name: 'username', id: 'user' });
    should(user?.box).eql({ x: 10, y: 20, w: 100, h: 24 });
    should(user?.visible).equal(true);
    should(user?.covered).be.undefined();
    should(password?.field).eql({ tag: 'input', type: 'password', autocomplete: 'current-password', name: 'pw' });
  });

  it('looks at a field all the same when its label cannot be read, and says it is UNREAD: that is not a field with no label', async () => {
    const { world } = loginWorld();
    world.session('page-target').failOn = (method, params) =>
      method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('aria-label')
        ? new Error('the world is gone')
        : undefined;

    const facts = await observed(world, ['#user']);

    should(facts.fields[0]?.field).eql({
      tag: 'input',
      type: 'text',
      autocomplete: 'username',
      name: 'username',
      id: 'user',
    });
    should(facts.fields[0]?.unread).equal(true);
    // A field the browser read, that has no label at all, is not unread.
    const clean = await observed(loginWorld().world, ['#user']);
    should(clean.fields[0]?.unread).be.undefined();
    should(clean.fields[0]?.field.label).be.undefined();
  });

  it('I110 asks the handle which node it holds, never the page, and disposes every handle', async () => {
    const { world } = loginWorld();
    await observed(world, ['#user', '#pw']);
    const session = world.session('page-target');
    should(world.described).eql([11, 12]);
    should(session.count('DOM.performSearch')).equal(0);
    // The node is described by id (the identity); the document it is in is described by object, to find its frame.
    const byNode = session.calls.filter(call => call.method === 'DOM.describeNode' && 'backendNodeId' in call.params);
    should(byNode.map(call => call.params)).eql([{ backendNodeId: 11 }, { backendNodeId: 12 }]);
    should(world.disposed.length).equal(2);
  });

  it('disposes the handle even when the look fails', async () => {
    const { world } = loginWorld();
    world.session('page-target').failOn = method => (method === 'DOM.describeNode' ? new Error('boom') : undefined);
    await observeInputFields(world.subject, [target('#user')]).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
    should(world.disposed.length).equal(1);
  });

  describe('refuses a field whose identity is not proved', () => {
    const refused = async (world: FakeWorld, pointer = '#user'): Promise<void> => {
      await observeInputFields(world.subject, [target(pointer)]).then(
        () => should.fail(undefined, undefined, 'it should reject'),
        error => should((error as Error).message).equal('the browser could not identify that field on the page'),
      );
      should(world.remembered.get('page-target')).be.undefined();
    };

    it('I113 when the handle cannot say which node it holds', async () => {
      const { world, user } = loginWorld();
      user.held = new Error('the handle is gone');
      await refused(world);
      user.held = { nodeName: 'INPUT', attributes: [] };
      await refused(world);
      user.held = { backendNodeId: 0, nodeName: 'INPUT', attributes: [] };
      await refused(world);
    });

    it('when the session the write uses describes that node differently', async () => {
      const { world, user } = loginWorld();
      user.held = { backendNodeId: 11, nodeName: 'INPUT', attributes: ['type', 'password'] };
      await refused(world);
      user.held = { backendNodeId: 11, nodeName: 'TEXTAREA', attributes: user.attributes };
      await refused(world);
    });

    it('I113 when the node is not in the session that owns the handle’s frame', async () => {
      const { world, user } = loginWorld();
      user.held = { backendNodeId: 99, nodeName: 'INPUT', attributes: user.attributes };
      await refused(world);
    });

    it('when the node has no usable id', async () => {
      const world = new FakeWorld();
      world.element('#odd', 0, ['type', 'password']);
      await refused(world, '#odd');
    });
  });

  describe('flags, never refuses, a proved field that is covered or off screen', () => {
    it('I114 the review combination: a would-be marker redirect AND a same-box overlay on top — the handle’s node, covered', async () => {
      const { world, user, password } = loginWorld();
      password.box = user.box;
      world.session('page-target').onTop = password;
      const field = (await observed(world, ['#user'])).fields[0];
      should(field?.backendNodeId).equal(11);
      should(field?.field.type).equal('text');
      should(field?.covered).equal(true);
      should(field?.visible).equal(true);
    });

    it('I114 when the hit test finds nothing at all, or DevTools cannot measure the node', async () => {
      const { world } = loginWorld();
      const session = world.session('page-target');
      session.failOn = method =>
        method === 'DOM.getNodeForLocation' ? new Error('No node found at given location') : undefined;
      should((await observed(world, ['#user'])).fields[0]?.covered).equal(true);
      session.failOn = method => (method === 'DOM.getBoxModel' ? new Error('Could not compute box model.') : undefined);
      should((await observed(world, ['#user'])).fields[0]?.covered).equal(true);
      session.failOn = undefined;
      session.quad = [1, 2, 3];
      should((await observed(world, ['#user'])).fields[0]?.covered).equal(true);
      session.quad = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
      should((await observed(world, ['#user'])).fields[0]?.covered).equal(true);
    });
  });

  it('takes the box Playwright measured for the element it holds, and hit-tests the centre DevTools measured', async () => {
    const { world, user } = loginWorld();
    user.claimedBox = { x: 10.6, y: 19.5, width: 100.9, height: 23.2 };
    const facts = await observed(world, ['#user']);
    should(facts.fields[0]?.box).eql({ x: 10.6, y: 19.5, w: 100.9, h: 23.2 });
    const session = world.session('page-target');
    should(session.calls.find(call => call.method === 'DOM.getBoxModel')?.params).eql({ backendNodeId: 11 });
    should(session.calls.find(call => call.method === 'DOM.getNodeForLocation')?.params).eql({
      x: 60,
      y: 32,
      includeUserAgentShadowDOM: false,
      ignorePointerEventsNone: true,
    });
  });

  it('hit-tests the centre of a rotated node’s border quad', async () => {
    const { world, user } = loginWorld();
    user.box = { x: 5, y: 10, width: 40, height: 30 };
    world.session('page-target').quad = [5, 20, 25, 10, 45, 30, 25, 40];
    await observed(world, ['#user']);
    should(
      world.session('page-target').calls.find(call => call.method === 'DOM.getNodeForLocation')?.params,
    ).containEql({ x: 25, y: 25 });
  });

  it('I111 names a field whose element is not on the page, for a stale ref and for a selector alike', async () => {
    const { world } = loginWorld();
    const stale = await observeInputFields(world.subject, [
      target('#user'),
      { id: 'code', target: { kind: 'ref', ref: 'e99' } },
    ]);
    should(stale).eql({ ok: false, missing: 'code' });
    const gone = await observeInputFields(world.subject, [target('#nothing')]);
    should(gone).eql({ ok: false, missing: '#nothing' });
  });

  it('reads an out-of-process frame through the frame own session', async () => {
    const { world } = loginWorld();
    const cross = new FakeFrame('https://pay.example.com/card', 'frame-target', true);
    world.element('#card', 7, ['name', 'cardnumber', 'autocomplete', 'cc-number'], cross);
    const facts = await observed(world, ['#card']);
    const field = facts.fields[0];
    should(field?.frameId).equal('frame-target');
    should(field?.frameOrigin).equal('https://pay.example.com');
    should(field?.backendNodeId).equal(7);
    should(facts.origin).equal('http://localhost:3000');
    should(nodesDescribed(world.session('frame-target'))).equal(1);
    should(nodesDescribed(world.session('page-target'))).equal(0);
    should(world.remembered.get('frame-target')).equal(world.session('frame-target'));
  });

  it('the review combination in a frame of its own: two same-sized inputs, the handle’s one is observed', async () => {
    const { world } = loginWorld();
    const cross = new FakeFrame('https://pay.example.com/card', 'frame-target', true);
    cross.offset = { x: 300, y: 200 };
    const card = world.element('#card', 7, ['name', 'cardnumber'], cross);
    const other = world.element('#other', 8, ['name', 'decoy'], cross);
    card.box = { x: 310, y: 220, width: 100, height: 24 };
    other.box = { x: 310, y: 260, width: 100, height: 24 };
    const field = (await observed(world, ['#card'])).fields[0];
    should(field?.backendNodeId).equal(7);
    should(field?.field.name).equal('cardnumber');
    should(field?.box).eql({ x: 310, y: 220, w: 100, h: 24 });
    should(field?.covered).be.undefined();
    should(
      world.session('frame-target').calls.find(call => call.method === 'DOM.getNodeForLocation')?.params,
    ).containEql({ x: 60, y: 32 });
    // The page around it is asked at the same place, for the frame.
    should(
      world.session('page-target').calls.find(call => call.method === 'DOM.getNodeForLocation')?.params,
    ).containEql({ x: 360, y: 232 });
  });

  it('falls back to the page session for a frame that shares its process', async () => {
    const { world } = loginWorld();
    const same = new FakeFrame('http://localhost:3000/inner', 'page-target');
    world.element('#inner', 9, ['name', 'inner'], same);
    const facts = await observed(world, ['#inner']);
    should(facts.fields[0]?.frameId).equal('page-target');
    should(nodesDescribed(world.session('page-target'))).equal(1);
  });

  it('lets go of a frame session a later look replaces', async () => {
    const { world } = loginWorld();
    const cross = new FakeFrame('https://pay.example.com/card', 'frame-target', true);
    world.element('#card', 7, ['name', 'cardnumber'], cross);
    await observed(world, ['#card']);
    const first = world.session('frame-target');
    world.sessions.delete('frame-target');
    await observed(world, ['#card']);
    should(first.detached).equal(true);
    world.remembered.release();
    should(world.session('frame-target').detached).equal(true);
    should(world.remembered.get('frame-target')).be.undefined();
  });

  it('reports a box of zeros and not visible for an element with no area', async () => {
    const { world, user } = loginWorld();
    user.box = null;
    const hidden = await observed(world, ['#user']);
    should(hidden.fields[0]?.box).eql({ x: 0, y: 0, w: 0, h: 0 });
    should(hidden.fields[0]?.visible).equal(false);
    should(hidden.fields[0]?.covered).equal(true);
    user.box = { x: 1, y: 2, width: 0, height: 10 };
    should((await observed(world, ['#user'])).fields[0]?.visible).equal(false);
    user.box = { x: 1, y: 2, width: 50, height: 10 };
    user.visible = false;
    should((await observed(world, ['#user'])).fields[0]?.visible).equal(false);
  });

  it('still describes a page whose title cannot be read, with no human check guessed from it', async () => {
    const { world } = loginWorld();
    const page = world.page;
    const subject = {
      ...world.subject,
      page: {
        ...page,
        title: async () => {
          throw new Error('the page is navigating');
        },
      },
    };

    const result = await observeInputFields(subject, [target('#user')]);

    should(result.ok).be.true();
    should(result.ok && result.facts.challenge).be.undefined();
  });

  it('flags a page that appears to ask for a human check', async () => {
    const { world } = loginWorld();
    world.frames.push(new FakeFrame('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile', 'x'));
    should((await observed(world, ['#user'])).challenge).eql({ provider: 'cloudflare' });
  });

  it('says a page is not secure unless it is https or on this machine', async () => {
    const { world } = loginWorld();
    world.pageUrl = 'http://example.com/login';
    should((await observed(world, ['#user'])).secure).equal(false);
    world.pageUrl = 'https://example.com/login';
    should((await observed(world, ['#user'])).secure).equal(true);
  });

  it('reads the navigation id from the main frame loader', async () => {
    const { world } = loginWorld();
    world.loaderId = 'loader-77';
    should((await observed(world, ['#user'])).navigationId).equal('loader-77');
  });
});

describe('inputFieldAttributes', () => {
  it('cuts each attribute to its bound, drops control characters and omits empty ones', () => {
    const field = inputFieldAttributes({
      nodeName: 'INPUT',
      attributes: [
        'TYPE',
        'Password',
        'name',
        'n'.repeat(300),
        'id',
        '',
        'autocomplete',
        'a\u0000b​c',
        'inputmode',
        'x'.repeat(40),
      ],
    });
    should(field).eql({
      tag: 'input',
      type: 'Password',
      autocomplete: 'abc',
      name: 'n'.repeat(128),
      inputmode: 'x'.repeat(32),
    });
  });

  it('answers a tag for a node that has none', () => {
    should(inputFieldAttributes({}).tag).equal('unknown');
  });

  it('records the maxlength as written and the label the caller read, each cut and on one line', () => {
    const node = { nodeName: 'INPUT', attributes: ['maxlength', '6'] };
    should(inputFieldAttributes(node, 'Verification\ncode')).eql({
      tag: 'input',
      maxlength: '6',
      label: 'Verificationcode',
    });
    should(inputFieldAttributes(node, 'l'.repeat(300)).label).equal('l'.repeat(128));
    should(inputFieldAttributes({ nodeName: 'INPUT', attributes: ['maxlength', '1234567890'] }).maxlength).equal(
      '12345678',
    );
  });

  it('leaves out an empty label, a blank one and a missing one', () => {
    should(inputFieldAttributes({ nodeName: 'INPUT', attributes: [] }, '')).eql({ tag: 'input' });
    should(inputFieldAttributes({ nodeName: 'INPUT', attributes: [] }, '   ')).eql({ tag: 'input' });
    should(inputFieldAttributes({ nodeName: 'INPUT', attributes: [] }, undefined)).eql({ tag: 'input' });
  });
});

describe('documentOrigin', () => {
  it('keeps a whole http(s) security origin and answers null for anything else, never clipping', () => {
    should(documentOrigin('https://a.example:8443')).equal('https://a.example:8443');
    should(documentOrigin('http://localhost:3000')).equal('http://localhost:3000');
    for (const bad of [
      undefined,
      7,
      '',
      'null',
      'file://',
      'https://a.example/path',
      'https://' + 'a'.repeat(300) + '.example',
    ])
      should(documentOrigin(bad)).equal('null');
  });
});

describe('originOfUrl and isSecureUrl', () => {
  it('answers null for an address with no origin', () => {
    should(originOfUrl('data:text/html,hi')).equal('null');
    should(originOfUrl('not a url')).equal('null');
    should(originOfUrl('https://a.example:8443/x?y#z')).equal('https://a.example:8443');
  });

  it('treats https and loopback http as secure and nothing else', () => {
    should(isSecureUrl('https://a.example/')).equal(true);
    should(isSecureUrl('http://127.0.0.1:8080/')).equal(true);
    should(isSecureUrl('http://[::1]:8080/')).equal(true);
    should(isSecureUrl('http://localhost/')).equal(true);
    should(isSecureUrl('http://a.example/')).equal(false);
    should(isSecureUrl('ftp://localhost/')).equal(false);
    should(isSecureUrl('garbage')).equal(false);
  });
});

describe('describeInputDocument', () => {
  it('answers the main frame loader and looks at no field', async () => {
    const { world } = loginWorld();
    world.loaderId = 'loader-5';
    should(await describeInputDocument(world.subject)).eql({
      navigationId: 'loader-5',
      host: new URL(PAGE_URL).host,
      origin: new URL(PAGE_URL).origin,
      pairingSeen: 0,
    });
    // The loader, then the pairing-screen look: DevTools' DOM domain only, so no page script runs and no field is looked at.
    const calls = world.session('page-target').calls.map(call => call.method);
    should(calls[0]).equal('Page.getFrameTree');
    should(calls.slice(1).every(method => method.startsWith('DOM.'))).be.true();
  });

  it('says the page carries the pairing-screen marker, and how many codes it has shown', async () => {
    const { world } = loginWorld();
    world.pairing.marked = true;
    world.pairing.seen = 2;
    should(await describeInputDocument(world.subject)).match({ pairingScreen: true, pairingSeen: 2 });
  });

  it('says marked when the browser cannot be asked (FAILS CLOSED)', async () => {
    const { world } = loginWorld();
    world.session('page-target').failOn = method => (method === 'DOM.performSearch' ? new Error('gone') : undefined);
    should(await describeInputDocument(world.subject)).match({ pairingScreen: true, pairingSeen: -1 });
  });

  it('does not ask the DOM of a page with a dialog open (it is frozen): the last look stands in, and none yet is marked', async () => {
    const { world } = loginWorld();
    let last: { marked: boolean; seen: number } | undefined;
    let frozen = false;
    const subject = {
      ...world.subject,
      hint: {
        frozen: () => frozen,
        last: () => last,
        keep: (state: { marked: boolean; seen: number }) => {
          last = state;
        },
      },
    };
    world.pairing.seen = 4;
    should(await describeInputDocument(subject)).match({ pairingSeen: 4 });
    const asked = world.session('page-target').calls.length;
    frozen = true;
    world.session('page-target').failOn = method => (method.startsWith('DOM.') ? new Error('frozen') : undefined);

    should(await describeInputDocument(subject)).match({ pairingSeen: 4 });
    should(world.session('page-target').calls.filter(call => call.method.startsWith('DOM.')).length).equal(
      world
        .session('page-target')
        .calls.slice(0, asked)
        .filter(call => call.method.startsWith('DOM.')).length,
    );

    last = undefined;
    should(await describeInputDocument(subject)).match({ pairingScreen: true, pairingSeen: -1 });
  });

  it('says marked when the page’s own session cannot be reached for the pairing-screen look (FAILS CLOSED)', async () => {
    const { world } = loginWorld();
    let reached = 0;
    const subject = {
      ...world.subject,
      cdp: {
        ...world.subject.cdp,
        page: async () => {
          reached += 1;
          if (reached > 1) throw new Error('the session is gone');
          return await world.subject.cdp.page();
        },
      },
    };
    should(await describeInputDocument(subject)).match({ pairingScreen: true, pairingSeen: -1 });
    should(reached).equal(2);
  });

  it('refuses when the document cannot be read while no dialog is open, instead of reading a frozen page', async () => {
    const { world } = loginWorld();
    const subject = {
      ...world.subject,
      cdp: {
        ...world.subject.cdp,
        page: async () => {
          throw new Error('the session is gone');
        },
      },
      hint: { frozen: () => false, last: () => undefined, keep: () => undefined },
    };
    await describeInputDocument(subject).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      (error: unknown) => should((error as Error).message).equal('the session is gone'),
    );
  });

  it('says the host the page is on, so a login’s facts can watch it leave the sign-in hosts', async () => {
    const { world } = loginWorld();
    world.pageUrl = 'https://Vercel.com/dashboard';
    should((await describeInputDocument(world.subject)).host).equal('vercel.com');
  });

  it('says no host for a page whose address will not parse', async () => {
    const { world } = loginWorld();
    world.pageUrl = '';
    should(await describeInputDocument(world.subject)).eql({ navigationId: world.loaderId, pairingSeen: 0 });
  });

  it('refuses a closed page', async () => {
    const { world } = loginWorld();
    world.closed = true;
    await describeInputDocument(world.subject).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
  });
});

describe('FINDING 6: describeInputDocument names every frame’s host (secure-clip-2 fix round 1)', () => {
  const frame = (world: FakeWorld, address: string, parent?: FakeFrame): FakeFrame => {
    const made = new FakeFrame(address, `session-${address}`);
    made.parent = parent ?? world.main;
    world.frames.push(made);
    return made;
  };

  it('should name the host of each frame inside the page, once, in lower case', async () => {
    const { world } = loginWorld();
    frame(world, 'https://Keys.Example.test/embed');
    frame(world, 'https://keys.example.test/other');
    frame(world, 'https://ads.example.test:8443/x');

    const document = await describeInputDocument(world.subject);

    should(document.frameHosts).eql(['keys.example.test', 'ads.example.test:8443']);
    should(document.framesUnreadable).equal(undefined);
  });

  it('should give a blank or srcdoc frame its parent’s host, and a blob frame the host inside the blob', async () => {
    const { world } = loginWorld();
    const outer = frame(world, 'https://keys.example.test/embed');
    frame(world, 'about:blank', outer);
    frame(world, 'about:srcdoc', outer);
    frame(world, 'blob:https://blobs.example.test/1234');

    const document = await describeInputDocument(world.subject);

    should(document.frameHosts).eql(['keys.example.test', 'blobs.example.test']);
    should(document.framesUnreadable).equal(undefined);
  });

  it('should say a frame cannot be told for a data: frame, an address with no host, or a page with a great many frames', async () => {
    for (const address of ['data:text/html,hi', 'https://', 'file:///a']) {
      const { world } = loginWorld();
      frame(world, address);
      should((await describeInputDocument(world.subject)).framesUnreadable).equal(true);
    }
    const { world } = loginWorld();
    for (let index = 0; index < 40; index += 1) frame(world, `https://f${String(index)}.example.test/`);
    should((await describeInputDocument(world.subject)).framesUnreadable).equal(true);
  });

  it('should say so when the page has a frame that is not in its list', async () => {
    const { world } = loginWorld();
    world.isFrameListWhole = false;
    should((await describeInputDocument(world.subject)).framesUnreadable).equal(true);
  });

  it('should answer a blank frame in a blank page as one that cannot be told, not as a host of nothing', async () => {
    const { world } = loginWorld();
    world.pageUrl = 'about:blank';
    // A blank frame in a blank page inherits nothing: no ancestor has a host to give it.
    const blank = frame(world, 'about:blank');
    blank.parent = new FakeFrame('about:blank', 'session-blank-parent');

    const document = await describeInputDocument(world.subject);

    should(document.framesUnreadable).equal(true);
    should(document.host).equal(undefined);
  });
});

describe('FINDING 6: readInputText reads every frame, and refuses when one cannot be read', () => {
  const embed = (world: FakeWorld, address = 'https://keys.example.test/embed'): FakeFrame => {
    const made = new FakeFrame(address, `session-${address}`);
    made.parent = world.main;
    world.frames.push(made);
    return made;
  };

  it('should include the text, the accessibility tree, the markup and the address of a child frame', async () => {
    const { world } = loginWorld();
    const inner = embed(world);
    inner.bodyText = 'Your API key: FAKE-SC-7f3a91';
    inner.markup = '<p data-x="FAKE-ATTR-12">hi</p>';

    const read = await readInputText(world.subject);

    for (const part of ['Your API key: FAKE-SC-7f3a91', 'FAKE-ATTR-12', 'https://keys.example.test/embed'])
      should(read).containEql(part);
  });

  it('should refuse the whole read when a frame cannot be read, rather than say a value is not there', async () => {
    const { world } = loginWorld();
    embed(world).unreadable = true;

    await readInputText(world.subject).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
  });

  it('should refuse when a frame came, or another took its place, while the text was read', async () => {
    for (const change of [
      (world: FakeWorld) => void embed(world, 'https://late.example.test/'),
      (world: FakeWorld) => void world.frames.splice(1, 1, new FakeFrame('https://late.example.test/', 'session-late')),
      (world: FakeWorld) => {
        world.isFrameListWhole = false;
      },
    ]) {
      const { world } = loginWorld();
      const inner = embed(world);
      inner.content = async () => {
        change(world);
        return '';
      };
      await readInputText(world.subject).then(
        () => should.fail(undefined, undefined, 'it should reject'),
        () => undefined,
      );
    }
  });

  it('should refuse a frame too big to look through, a page with too many frames, and a frame that offers no way to read it', async () => {
    const big = loginWorld().world;
    embed(big).bodyText = 'x'.repeat(BROWSER_INPUT_TEXT_MAX_CHARS + 10);
    const many = loginWorld().world;
    for (let index = 0; index < 40; index += 1) embed(many, `https://f${String(index)}.example.test/`);
    const bare = loginWorld().world;
    const noMethods = embed(bare);
    (noMethods as { locator?: unknown }).locator = undefined;

    const short = loginWorld().world;
    short.isFrameListWhole = false;

    for (const world of [big, many, bare, short])
      await readInputText(world.subject).then(
        () => should.fail(undefined, undefined, 'it should reject'),
        () => undefined,
      );
  });
});

describe('readInputText', () => {
  it('reads what a ferret could: the visible text, the accessibility snapshot and the markup', async () => {
    const { world } = loginWorld();
    const read = await readInputText(world.subject);
    for (const part of ['Welcome back', 'kirin@example.test', 'title="hello"']) should(read).containEql(part);
  });

  it('refuses a page too big to look through whole, rather than say the value is not there', async () => {
    const { world } = loginWorld();
    world.bodyText = 'x'.repeat(BROWSER_INPUT_TEXT_MAX_CHARS + 10);
    await readInputText(world.subject).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
  });

  it('refuses a document DevTools will not show', async () => {
    const { world } = loginWorld();
    world.markup = undefined;
    await readInputText(world.subject).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
  });

  it('refuses a closed page', async () => {
    const { world } = loginWorld();
    world.closed = true;
    await readInputText(world.subject).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
  });
});

describe('typeInputFields', () => {
  async function ready(): Promise<{ world: FakeWorld; facts: BrowserInputFacts }> {
    const { world } = loginWorld();
    const facts = await observed(world, ['#user', '#pw']);
    for (const session of world.sessions.values()) session.calls.length = 0;
    return { world, facts };
  }

  const values = [
    { field: '#user', text: 'alice@example.com' },
    { field: '#pw', text: SECRET },
  ];

  it('focuses, selects and inserts each value in order, and answers typed', async () => {
    const { world, facts } = await ready();
    should(await typeInputFields(world.subject, facts, values, false)).equal('typed');
    const session = world.session('page-target');
    should(session.typed).eql([
      { backendNodeId: 11, text: 'alice@example.com' },
      { backendNodeId: 12, text: SECRET },
    ]);
    const methods = session.calls.map(call => call.method);
    // Each value is focused, then everything the card was drawn from is read again, then the focus is proved, then it is typed.
    should(methods.filter(method => method === 'DOM.focus' || method === 'Input.insertText')).eql([
      'DOM.focus',
      'Input.insertText',
      'DOM.focus',
      'Input.insertText',
    ]);
    const lastReadBefore = (insert: number): number =>
      session.calls.findLastIndex(
        (call, index) => index < insert && String(call.params.functionDeclaration ?? '').includes('aria-labelledby'),
      );
    methods.forEach((method, index) => {
      if (method !== 'Input.insertText') return;
      should(lastReadBefore(index)).be.above(methods.slice(0, index).lastIndexOf('DOM.focus'));
    });
    should(session.keys).eql([]);
    should(session.pageWorld).eql([]);
  });

  it('selects with the native select in an isolated world and proves focus from that world', async () => {
    const { world, facts } = await ready();
    should(await typeInputFields(world.subject, facts, values.slice(0, 1), false)).equal('typed');
    const session = world.session('page-target');
    const created = session.calls.find(call => call.method === 'Page.createIsolatedWorld');
    should(created?.params).eql({ frameId: world.main.id, worldName: 'ferretry-input' });
    const resolved = session.calls.find(call => call.method === 'DOM.resolveNode');
    should(resolved?.params.backendNodeId).equal(11);
    const select = session.calls.find(call =>
      String(call.params.functionDeclaration ?? '').includes('p.select.call(this)'),
    );
    should(select?.params.objectId).equal('iso-node-11');
    should(String(select?.params.functionDeclaration)).containEql('HTMLInputElement.prototype');
    should(String(select?.params.functionDeclaration)).containEql('p.select.call(this)');
    const evaluated = session.calls.find(
      call => call.method === 'Runtime.evaluate' && call.params.expression !== 'document',
    );
    should(evaluated?.params.contextId).equal(resolved?.params.executionContextId);
    should(session.pageWorld).eql([]);
  });

  it('I115 makes every insert the very next call after the focus proof, and one isolated world per frame', async () => {
    const { world, facts } = await ready();
    should(await typeInputFields(world.subject, facts, values, false)).equal('typed');
    const session = world.session('page-target');
    const methods = session.calls.map(call => call.method);
    methods.forEach((method, index) => {
      if (method !== 'Input.insertText') return;
      should(methods.slice(index - 3, index)).eql(['Page.getFrameTree', 'Runtime.evaluate', 'DOM.describeNode']);
    });
    should(session.count('Page.createIsolatedWorld')).equal(1);
  });

  it('is not redirected by a page whose own select moves focus to another field', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.pageSelectMovesFocusTo = 12;
    should(await typeInputFields(world.subject, facts, values, false)).equal('typed');
    should(session.typed).eql([
      { backendNodeId: 11, text: 'alice@example.com' },
      { backendNodeId: 12, text: SECRET },
    ]);
    should(session.pageWorld).eql([]);
  });

  it('writes nothing and answers target_changed when focus moves between the select and the proof', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.failOn = method => {
      if (method === 'Runtime.callFunctionOn') session.focused = 12;
      return undefined;
    };
    should(await typeInputFields(world.subject, facts, values, true)).equal('target_changed');
    should(insertions(world)).equal(0);
    should(session.count('Input.dispatchKeyEvent')).equal(0);
  });

  it('writes nothing and answers target_changed when the page navigates between the select and the proof', async () => {
    const { world, facts } = await ready();
    world.session('page-target').failOn = method => {
      if (method === 'Runtime.callFunctionOn') world.loaderId = 'loader-2';
      return undefined;
    };
    should(await typeInputFields(world.subject, facts, values, false)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('writes nothing when nothing has focus at the proof', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    const original = session.send.bind(session);
    session.send = async (method, params) =>
      method === 'Runtime.evaluate' ? { result: { type: 'object', subtype: 'null' } } : await original(method, params);
    should(await typeInputFields(world.subject, facts, values, false)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('finds a field of a frame that shares the process in that frame own world, and proves focus from the root', async () => {
    const { world } = loginWorld();
    const inner = new FakeFrame('http://localhost:3000/inner', 'page-target');
    world.element('#inner', 9, ['name', 'inner'], inner);
    const facts = await observed(world, ['#inner']);
    const session = world.session('page-target');
    session.calls.length = 0;
    should(await typeInputFields(world.subject, facts, [{ field: '#inner', text: 'x' }], false)).equal('typed');
    should(session.typed).eql([{ backendNodeId: 9, text: 'x' }]);
    should(session.count('Page.createIsolatedWorld')).equal(2);
    const resolves = session.calls.filter(call => call.method === 'DOM.resolveNode');
    should(new Set(resolves.map(call => call.params.executionContextId)).size).equal(2);
    const proof = session.calls.filter(
      call => call.method === 'Runtime.evaluate' && call.params.expression !== 'document',
    );
    should(proof.at(-1)?.params.contextId).equal(resolves[0]?.params.executionContextId);
    should(session.pageWorld).eql([]);
  });

  describe('writes nothing and answers target_changed when no trusted world can hold the node', () => {
    const cases: readonly [string, (session: FakeSession, world: FakeWorld) => void][] = [
      [
        'the frame tree has no frame',
        session => {
          const original = session.send.bind(session);
          session.send = async (method, params) =>
            method === 'Page.getFrameTree' && session.count('Page.getFrameTree') > 0
              ? { frameTree: {} }
              : await original(method, params);
        },
      ],
      [
        'the world is made without a context',
        session => {
          const original = session.send.bind(session);
          session.send = async (method, params) =>
            method === 'Page.createIsolatedWorld' ? {} : await original(method, params);
        },
      ],
      [
        'the world cannot be made for the root frame',
        session => {
          session.failOn = method => (method === 'Page.createIsolatedWorld' ? new Error('no world') : undefined);
        },
      ],
      [
        'no frame can resolve the node',
        session => {
          session.failOn = method => (method === 'DOM.resolveNode' ? new Error('gone') : undefined);
        },
      ],
      [
        'the node resolves to no object',
        session => {
          const original = session.send.bind(session);
          session.send = async (method, params) =>
            method === 'DOM.resolveNode' ? { object: {} } : await original(method, params);
        },
      ],
    ];
    for (const [name, change] of cases)
      it(name, async () => {
        const { world, facts } = await ready();
        change(world.session('page-target'), world);
        should(await typeInputFields(world.subject, facts, values, true)).equal('target_changed');
        should(insertions(world)).equal(0);
        should(world.session('page-target').count('DOM.focus')).equal(0);
      });
  });

  it('presses Enter on the last field session only after the last value', async () => {
    const { world, facts } = await ready();
    should(await typeInputFields(world.subject, facts, values, true)).equal('typed');
    const methods = world.session('page-target').calls.map(call => call.method);
    should(methods.slice(-4)).eql([
      'Input.insertText',
      'Runtime.callFunctionOn',
      'Input.dispatchKeyEvent',
      'Input.dispatchKeyEvent',
    ]);
    should(methods.filter(method => method === 'Input.dispatchKeyEvent').length).equal(2);
    const enter = world.session('page-target').calls.filter(call => call.method === 'Input.dispatchKeyEvent');
    should(enter[0]?.params).containEql({
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      text: '\r',
    });
    should(enter[1]?.params).containEql({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    should(world.session('page-target').keys).eql(['keyDown:Enter', 'keyUp:Enter']);
  });

  it('writes each value on the session that owns its frame', async () => {
    const { world } = loginWorld();
    const cross = new FakeFrame('https://pay.example.com/card', 'frame-target', true);
    world.element('#card', 7, ['name', 'cardnumber'], cross);
    const facts = await observed(world, ['#user', '#card']);
    const outcome = await typeInputFields(
      world.subject,
      facts,
      [
        { field: '#user', text: 'alice' },
        { field: '#card', text: '4242' },
      ],
      true,
    );
    should(outcome).equal('typed');
    should(world.session('page-target').typed).eql([{ backendNodeId: 11, text: 'alice' }]);
    should(world.session('frame-target').typed).eql([{ backendNodeId: 7, text: '4242' }]);
    should(world.session('frame-target').keys).eql(['keyDown:Enter', 'keyUp:Enter']);
    should(world.session('page-target').keys).eql([]);
  });

  it('answers target_gone for a closed page and touches nothing', async () => {
    const { world, facts } = await ready();
    world.closed = true;
    should(await typeInputFields(world.subject, facts, values, false)).equal('target_gone');
    should([...world.sessions.values()].every(session => session.calls.length === 0)).equal(true);
  });

  const at = (world: FakeWorld, pointer: string): FakeElement => {
    const element = world.pointers.get(pointer);
    if (element === undefined) throw new Error(`no fake element ${pointer}`);
    return element;
  };
  const changes: readonly [string, (world: FakeWorld) => void][] = [
    [
      'the page navigated',
      world => {
        world.loaderId = 'loader-2';
      },
    ],
    [
      'the origin changed',
      world => {
        world.pageUrl = 'https://evil.example/login';
      },
    ],
    [
      'a field type changed',
      world => {
        at(world, '#pw').attributes = ['type', 'text', 'name', 'pw', 'autocomplete', 'current-password'];
      },
    ],
    [
      'a field name changed',
      world => {
        at(world, '#user').attributes = ['type', 'text', 'name', 'other', 'id', 'user', 'autocomplete', 'username'];
      },
    ],
    [
      'a field autocomplete changed',
      world => {
        at(world, '#user').attributes = ['type', 'text', 'name', 'username', 'id', 'user'];
      },
    ],
    [
      'a field id changed',
      world => {
        at(world, '#user').attributes = ['type', 'text', 'name', 'username', 'id', 'x', 'autocomplete', 'username'];
      },
    ],
    [
      'a field inputmode appeared',
      world => {
        at(world, '#user').attributes.push('inputmode', 'numeric');
      },
    ],
    [
      'a field became another element',
      world => {
        at(world, '#user').nodeName = 'TEXTAREA';
      },
    ],
    [
      'a node is gone',
      world => {
        world.elements.splice(world.elements.indexOf(at(world, '#pw')), 1);
      },
    ],
    [
      'a node cannot be described',
      world => {
        world.session('page-target').failOn = method => (method === 'DOM.describeNode' ? new Error('gone') : undefined);
      },
    ],
  ];
  for (const [name, change] of changes)
    it(`writes nothing and answers target_changed when ${name}`, async () => {
      const { world, facts } = await ready();
      change(world);
      should(await typeInputFields(world.subject, facts, values, true)).equal('target_changed');
      should(insertions(world)).equal(0);
      should(world.session('page-target').count('DOM.focus')).equal(0);
      should(world.session('page-target').count('Input.dispatchKeyEvent')).equal(0);
    });

  it('I63 writes nothing for a value whose field the owner was not shown', async () => {
    const { world, facts } = await ready();
    should(await typeInputFields(world.subject, facts, [{ field: 'other', text: 'x' }], false)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('writes nothing when no session is held for an expected frame', async () => {
    const { world, facts } = await ready();
    world.remembered.release();
    should(await typeInputFields(world.subject, facts, values, false)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('answers target_changed with nothing typed when focus lands elsewhere on the first field', async () => {
    const { world, facts } = await ready();
    world.session('page-target').focusLandsOn = 12;
    should(await typeInputFields(world.subject, facts, values, true)).equal('target_changed');
    should(insertions(world)).equal(0);
    should(world.session('page-target').count('Input.dispatchKeyEvent')).equal(0);
  });

  it('I115 answers uncertain when focus lands elsewhere after a value was typed', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.failOn = (method, params) => {
      if (method === 'DOM.focus' && params.backendNodeId === 12) session.focusLandsOn = 11;
      return undefined;
    };
    should(await typeInputFields(world.subject, facts, values, true)).equal('uncertain');
    should(session.typed).eql([{ backendNodeId: 11, text: 'alice@example.com' }]);
    should(session.count('Input.dispatchKeyEvent')).equal(0);
  });

  it('answers target_changed when the first focus itself fails, and when the first select does', async () => {
    const { world, facts } = await ready();
    world.session('page-target').failOn = method => (method === 'DOM.focus' ? new Error('not focusable') : undefined);
    should(await typeInputFields(world.subject, facts, values, false)).equal('target_changed');
    world.session('page-target').failOn = method => (method === 'Runtime.callFunctionOn' ? new Error('no') : undefined);
    should(await typeInputFields(world.subject, facts, values, false)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('I115 answers uncertain, and never retries, when the first insertion fails', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.failOn = method => (method === 'Input.insertText' ? new Error('detached') : undefined);
    should(await typeInputFields(world.subject, facts, values, true)).equal('uncertain');
    should(session.count('Input.insertText')).equal(1);
    should(session.count('Input.dispatchKeyEvent')).equal(0);
  });

  it('answers uncertain, types no more and presses no Enter when the field did not get what was inserted', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.insertLandsOn = 12;
    should(await typeInputFields(world.subject, facts, values, true)).equal('uncertain');
    should(session.count('Input.insertText')).equal(1);
    should(session.count('Input.dispatchKeyEvent')).equal(0);
    should(session.pageWorld).eql([]);
  });

  it('leaves nothing listening on the field when the write is refused after the look began', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.focusLandsOn = 12;
    should(await typeInputFields(world.subject, facts, values, true)).equal('target_changed');
    should(insertions(world)).equal(0);
    const declared = session.calls.map(call => String(call.params.functionDeclaration ?? ''));
    should(declared.filter(each => each.includes('watch the write')).length).equal(1);
    should(declared.filter(each => each.includes('did the write arrive')).length).equal(1);
  });

  it('answers typed when the page can no longer be asked whether the field got it', async () => {
    for (const arrival of [new Error('Cannot find context with specified id'), 'never'] as const) {
      const { world, facts } = await ready();
      const session = world.session('page-target');
      session.arrival = arrival;
      should(await typeInputFields(world.subject, facts, values, true)).equal('typed');
      should(session.typed.length).equal(2);
    }
  });

  it('answers uncertain when the Enter key fails after everything was typed', async () => {
    const { world, facts } = await ready();
    const session = world.session('page-target');
    session.failOn = method => (method === 'Input.dispatchKeyEvent' ? new Error('no key') : undefined);
    should(await typeInputFields(world.subject, facts, values, true)).equal('uncertain');
    should(session.typed.length).equal(2);
  });

  it('answers uncertain, not target_gone, when the page closes mid-write', async () => {
    const { world, facts } = await ready();
    world.session('page-target').failOn = method => {
      if (method !== 'Input.insertText') return undefined;
      world.closed = true;
      return new Error('closed');
    };
    should(await typeInputFields(world.subject, facts, values, false)).equal('uncertain');
  });

  it('I115 never carries a value in anything it returns, throws, or logs, even when DevTools errors echo it', async () => {
    for (const failing of [
      'Page.createIsolatedWorld',
      'DOM.resolveNode',
      'DOM.focus',
      'Runtime.callFunctionOn',
      'Runtime.evaluate',
      'Input.insertText',
      'Input.dispatchKeyEvent',
    ]) {
      const { world, facts } = await ready();
      world.session('page-target').failOn = method =>
        method === failing ? new Error(`bad text "${SECRET}" (${SECRET.length} chars)`) : undefined;
      const logged: string[] = [];
      const originals = {
        log: console.log,
        error: console.error,
        warn: console.warn,
        info: console.info,
        debug: console.debug,
      };
      for (const key of Object.keys(originals) as (keyof typeof originals)[])
        console[key] = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
      let outcome: unknown;
      let thrown: unknown;
      try {
        outcome = await typeInputFields(world.subject, facts, values, true);
      } catch (error) {
        thrown = error;
      } finally {
        Object.assign(console, originals);
      }
      should(thrown).be.undefined();
      should(['typed', 'target_changed', 'target_gone', 'uncertain']).containEql(outcome as string);
      should(JSON.stringify(outcome)).not.containEql(SECRET);
      should(JSON.stringify(outcome)).not.containEql(String(SECRET.length));
      should(logged.join('\n')).not.containEql(SECRET);
    }
  });
});

describe('shootInputFields', () => {
  const factsAt = (...boxes: { x: number; y: number; w: number; h: number }[]): BrowserInputFacts => {
    return {
      kind: 'page',
      pageId: 'pg-1',
      origin: 'http://localhost:3000',
      secure: true,
      navigationId: 'loader-1',
      fields: boxes.map((box, index) => ({
        fieldId: `f${index}`,
        frameOrigin: 'http://localhost:3000',
        frameId: 'page-target',
        backendNodeId: index + 1,
        field: { tag: 'input' },
        box,
        visible: true,
      })),
    };
  };

  it('I112 takes the union of the boxes plus the margin, as a png at scale 1', async () => {
    const world = new FakeWorld();
    const session = world.session('page-target');
    const shot = await shootInputFields(
      session,
      factsAt({ x: 100, y: 200, w: 100, h: 20 }, { x: 150, y: 240, w: 200, h: 20 }),
    );
    const m = BROWSER_INPUT_SHOT_MARGIN;
    should(shot.clip).eql({ x: 100 - m, y: 200 - m, w: 250 + 2 * m, h: 60 + 2 * m });
    should(shot.pngBase64).equal('cG5n');
    const capture = session.calls.find(call => call.method === 'Page.captureScreenshot');
    should(capture?.params).eql({
      format: 'png',
      clip: { x: 100 - m, y: 200 - m, width: 250 + 2 * m, height: 60 + 2 * m, scale: 1 },
      captureBeyondViewport: false,
    });
  });

  it('clamps to the viewport edges', async () => {
    const world = new FakeWorld();
    const shot = await shootInputFields(
      world.session('page-target'),
      factsAt({ x: 5, y: 3, w: 100, h: 20 }, { x: 700, y: 480, w: 95, h: 15 }),
    );
    should(shot.clip).eql({ x: 0, y: 0, w: 800, h: 500 });
  });

  it('clamps to the longest side', async () => {
    const world = new FakeWorld();
    world.viewport = { clientWidth: 2000, clientHeight: 2000, pageX: 0, pageY: 0 };
    const shot = await shootInputFields(world.session('page-target'), factsAt({ x: 100, y: 100, w: 1500, h: 1500 }));
    should(shot.clip.w).equal(BROWSER_INPUT_SHOT_MAX_SIDE);
    should(shot.clip.h).equal(BROWSER_INPUT_SHOT_MAX_SIDE);
  });

  it('asks for page coordinates when the page is scrolled but answers in viewport coordinates', async () => {
    const world = new FakeWorld();
    world.viewport = { clientWidth: 800, clientHeight: 500, pageX: 30, pageY: 560 };
    const session = world.session('page-target');
    const shot = await shootInputFields(session, factsAt({ x: 100, y: 200, w: 100, h: 20 }));
    const m = BROWSER_INPUT_SHOT_MARGIN;
    should(shot.clip.x).equal(100 - m);
    should(shot.clip.y).equal(200 - m);
    const clip = session.calls.find(call => call.method === 'Page.captureScreenshot')?.params.clip as {
      x: number;
      y: number;
    };
    should(clip.x).equal(100 - m + 30);
    should(clip.y).equal(200 - m + 560);
  });

  it('ignores fields with no area and refuses a shot of none', async () => {
    const world = new FakeWorld();
    const session = world.session('page-target');
    const shot = await shootInputFields(session, factsAt({ x: 0, y: 0, w: 0, h: 0 }, { x: 300, y: 300, w: 50, h: 20 }));
    should(shot.clip.x).equal(300 - BROWSER_INPUT_SHOT_MARGIN);
    await shootInputFields(session, factsAt({ x: 0, y: 0, w: 0, h: 0 })).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      error => should((error as Error).message).equal('none of the fields has a visible area to take a picture of'),
    );
  });

  it('refuses a picture of a page whose viewport has no size', async () => {
    const world = new FakeWorld();
    world.viewport = { clientWidth: 0, clientHeight: 0, pageX: 0, pageY: 0 };
    await shootInputFields(world.session('page-target'), factsAt({ x: 10, y: 10, w: 50, h: 20 })).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      error => should((error as Error).message).equal('the browser took no picture'),
    );
  });

  it('refuses a capture that came back empty', async () => {
    const world = new FakeWorld();
    const session = world.session('page-target');
    const original = session.send.bind(session);
    session.send = async (method, params) =>
      method === 'Page.captureScreenshot' ? {} : await original(method, params);
    await shootInputFields(session, factsAt({ x: 10, y: 10, w: 50, h: 20 })).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      error => should((error as Error).message).equal('the browser took no picture'),
    );
  });
});

describe('playwrightFrameIdOf', () => {
  it('should give the number of the frame, and none when Playwright does not say', () => {
    const over = (server: unknown) => ({ _connection: { toImpl: () => server } });
    should(playwrightFrameIdOf(over({ _id: 'F1' }))).equal('F1');
    for (const frame of [null, {}, over(undefined), over({ _id: 7 })])
      should(playwrightFrameIdOf(frame)).equal(undefined);
  });
});

describe('isPlaywrightAttachedTo', () => {
  it('should say so only of a frame Playwright holds a session of', () => {
    const over = (server: unknown) => ({ _connection: { toImpl: () => server } });
    should(isPlaywrightAttachedTo(over({ delegate: { _sessions: new Map([['F1', {}]]) } }), 'F1')).be.true();
    for (const page of [null, {}, over({}), over({ delegate: { _sessions: new Map() } })])
      should(isPlaywrightAttachedTo(page, 'F1')).be.false();
  });
});

describe('playwrightNodeOf', () => {
  /** A Playwright client handle over its in-process server handle and the DevTools session that holds it. */
  const handleOver = (server: unknown) => ({
    _connection: { toImpl: (object: unknown) => (object ? server : undefined) },
  });
  const sessionAnswering = (node: unknown, seen: unknown[] = [], targetId: unknown = 'page-target') => ({
    _targetId: targetId,
    _client: {
      send: async (method: string, params: unknown) => {
        seen.push({ method, params });
        return { node };
      },
    },
  });

  it('describes the remote object Playwright holds, through the session that holds it', async () => {
    const seen: unknown[] = [];
    const node = { backendNodeId: 11, nodeName: 'INPUT', attributes: ['type', 'password'] };
    const server = {
      _objectId: 'obj-1',
      _page: { delegate: { _sessionForHandle: () => sessionAnswering(node, seen) } },
    };

    should(await playwrightNodeOf(handleOver(server))).eql({ node, targetId: 'page-target' });
    should(seen).eql([{ method: 'DOM.describeNode', params: { objectId: 'obj-1' } }]);
  });

  it('I113 refuses when any part of the way to that session is missing', async () => {
    const node = { backendNodeId: 11 };
    const missing = [
      null,
      {},
      { _connection: {} },
      handleOver({ _page: { delegate: { _sessionForHandle: () => sessionAnswering(node) } } }),
      handleOver({ _objectId: 'obj-1', _page: { delegate: {} } }),
      handleOver({ _objectId: 'obj-1', _page: { delegate: { _sessionForHandle: () => ({ _client: {} }) } } }),
      handleOver({
        _objectId: 'obj-1',
        _page: { delegate: { _sessionForHandle: () => sessionAnswering(node, [], null) } },
      }),
    ];
    for (const handle of missing)
      await playwrightNodeOf(handle).then(
        () => should.fail(undefined, undefined, 'it should reject'),
        error => should((error as Error).message).equal('the browser could not identify that field on the page'),
      );
  });
});

describe('the Playwright release the identity reach was written against', () => {
  it('is the one installed: a bump must check the private reach in playwrightNodeOf again', async () => {
    const manifest = Bun.resolveSync('playwright-core/package.json', import.meta.dir);
    const installed = (JSON.parse(await Bun.file(manifest).text()) as { version: string }).version;
    // A failure here is the cue: re-read toImpl, _sessionForHandle, _targetId and _objectId in the new release,
    // then move PLAYWRIGHT_REACHED_VERSION.
    should(installed).equal(PLAYWRIGHT_REACHED_VERSION);
  });

  it('is also the release patchright-core, the stealth worker’s engine, is built from: the same private reach', async () => {
    const manifest = Bun.resolveSync('patchright-core/package.json', import.meta.dir);
    const installed = (JSON.parse(await Bun.file(manifest).text()) as { version: string }).version;
    should(installed).equal(PLAYWRIGHT_REACHED_VERSION);
  });
});

describe('review regressions: the write is bound to the target that holds the handle', () => {
  /** A cross-site frame in its own process, and the page session carrying a node with the same id and attributes. */
  function collidingWorld() {
    const world = new FakeWorld();
    const oopif = new FakeFrame('https://pay.example.com/card', 'frame-target', true);
    const decoy = world.element('#decoy', 7, ['type', 'password', 'name', 'pw']);
    return { world, oopif, decoy };
  }

  it('binds a same-process frame nested inside an out-of-process one to that frame’s target, never the page', async () => {
    const { world, oopif } = collidingWorld();
    const nested = new FakeFrame('https://pay.example.com/inner', 'frame-target');
    nested.parent = oopif;
    world.frames.push(oopif);
    world.element('#card', 7, ['type', 'password', 'name', 'pw'], nested);

    const facts = await observed(world, ['#card']);
    const field = facts.fields[0];

    should(field?.frameId).equal('frame-target');
    should(field?.frameOrigin).equal('https://pay.example.com');
    should(world.remembered.get('frame-target')).equal(world.session('frame-target'));
    should(nodesDescribed(world.session('page-target'))).equal(0);
    const outcome = await typeInputFields(world.subject, facts, [{ field: '#card', text: SECRET }], false);
    should(outcome).equal('typed');
    should(world.session('page-target').typed).eql([]);
    should(world.session('frame-target').typed).eql([{ backendNodeId: 7, text: SECRET }]);
  });

  it('I113 refuses a field whose frame’s own session cannot be attached, rather than reading the page’s colliding node', async () => {
    const { world, oopif } = collidingWorld();
    oopif.failAttach = true;
    world.element('#card', 7, ['type', 'password', 'name', 'pw'], oopif);

    await observeInputFields(world.subject, [target('#card')]).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      error => should((error as Error).message).equal('the browser could not identify that field on the page'),
    );
    should(nodesDescribed(world.session('page-target'))).equal(0);
    should(world.session('page-target').typed).eql([]);
  });

  it('lets go of a frame session that is not the target, and refuses when no session is', async () => {
    const { world, oopif } = collidingWorld();
    const card = world.element('#card', 7, ['type', 'password', 'name', 'pw'], oopif);
    card.heldTarget = 'some-other-target';

    await observeInputFields(world.subject, [target('#card')]).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      error => should((error as Error).message).equal('the browser could not identify that field on the page'),
    );
    should(world.session('frame-target').detached).equal(true);
    card.heldTarget = '';
    await observeInputFields(world.subject, [target('#card')]).then(
      () => should.fail(undefined, undefined, 'it should reject'),
      () => undefined,
    );
  });
});

describe('the write proves what the card was drawn from, read again (B5-A4 fix round)', () => {
  const FORM = { id: 'login', name: 'login-form', action: 'https://app.example.com/session' };
  const CODE = ['type', 'text', 'name', 'otp', 'autocomplete', 'one-time-code'];

  function formWorld() {
    const world = new FakeWorld();
    const code = world.element('#code', 31, CODE);
    code.form = { ...FORM };
    code.label = 'Verification code';
    return { world, code };
  }
  const typeCode = async (world: FakeWorld, facts: BrowserInputFacts) =>
    await typeInputFields(world.subject, facts, [{ field: '#code', text: '123456' }], false);

  it('reads the form that owns a field and where it sends what is typed, and nothing for a field with no form', async () => {
    const { world } = formWorld();
    const facts = await observed(world, ['#code']);
    should(facts.fields[0]?.field).containEql({
      label: 'Verification code',
      formId: 'login',
      formName: 'login-form',
      formAction: 'https://app.example.com/session',
    });
    const bare = await observed(loginWorld().world, ['#user']);
    should(bare.fields[0]?.field.formAction).be.undefined();
    should(bare.fields[0]?.field.formId).be.undefined();
  });

  it('types nothing when the form it belongs to now sends the value to another action', async () => {
    const { world, code } = formWorld();
    const facts = await observed(world, ['#code']);
    code.form = { ...FORM, action: 'https://evil.example/collect' };

    should(await typeCode(world, facts)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('types nothing when another form (a new id or name) now owns the field, or it has no form', async () => {
    const { world, code } = formWorld();
    const facts = await observed(world, ['#code']);
    code.form = { ...FORM, id: 'other' };
    should(await typeCode(world, facts)).equal('target_changed');
    code.form = { ...FORM, name: 'other' };
    should(await typeCode(world, facts)).equal('target_changed');
    code.form = null;
    should(await typeCode(world, facts)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('types nothing when the label changed to a card or code label after the look', async () => {
    const { world, code } = formWorld();
    const facts = await observed(world, ['#code']);
    code.label = 'Card number';

    should(await typeCode(world, facts)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('types nothing into a field whose label, form or frame could not be read, even when nothing changed', async () => {
    const { world, code } = formWorld();
    code.readFails = true;
    const facts = await observed(world, ['#code']);
    should(facts.fields[0]?.unread).equal(true);

    should(await typeCode(world, facts)).equal('target_changed');
    delete code.readFails;
    should(await typeCode(world, facts)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('calls a form it cannot state in the protocol bounds unread: a malformed answer, an action that did not resolve, a too-long id', async () => {
    const odd: readonly unknown[] = [
      { id: 7, name: '', action: 'https://app.example.com/' },
      { ...FORM, action: '' },
      { ...FORM, id: 'i'.repeat(200) },
    ];
    for (const form of odd) {
      const { world, code } = formWorld();
      code.form = form as never;
      const facts = await observed(world, ['#code']);

      should(facts.fields[0]?.unread).equal(true);
      should(facts.fields[0]?.field.formAction).be.undefined();
    }
  });

  describe('a destination longer than the protocol holds (E-313)', () => {
    const LONG = `https://app.example.com/${'p'.repeat(300)}`;
    const longWorld = () => {
      const made = formWorld();
      made.code.form = { ...FORM, action: LONG };
      return made;
    };

    it('reads it: the start as the display and a fingerprint of the whole, never unread', async () => {
      const { world } = longWorld();
      const facts = await observed(world, ['#code']);

      should(facts.fields[0]?.unread).be.undefined();
      should(facts.fields[0]?.field.formAction).equal(LONG.slice(0, 256));
      should(facts.fields[0]?.field.formActionDigest).match(/^[0-9a-f]{64}$/u);
    });

    it('types the value when the destination is unchanged', async () => {
      const { world } = longWorld();
      const facts = await observed(world, ['#code']);

      should(await typeCode(world, facts)).equal('typed');
      should(insertions(world)).equal(1);
    });

    it('types nothing when only the part past the cut changed: the whole destination is compared', async () => {
      const { world, code } = longWorld();
      const facts = await observed(world, ['#code']);
      code.form = { ...FORM, action: `${LONG}/elsewhere` };

      should(await typeCode(world, facts)).equal('target_changed');
      should(insertions(world)).equal(0);
    });
  });

  it('types nothing when the label can no longer be read at the write', async () => {
    const { world, code } = formWorld();
    const facts = await observed(world, ['#code']);
    code.readFails = true;

    should(await typeCode(world, facts)).equal('target_changed');
    should(insertions(world)).equal(0);
  });

  it('records the DevTools frame and its loader, not the target id, and the same read at the write types', async () => {
    const { world } = formWorld();
    const inner = new FakeFrame('http://localhost:3000/inner', 'page-target');
    inner.loaderId = 'loader-inner';
    world.element('#inner', 9, ['name', 'inner'], inner);
    const facts = await observed(world, ['#code', '#inner']);

    should(facts.fields.map(field => [field.frameId, field.ownerFrame, field.ownerLoader])).eql([
      ['page-target', world.main.id, 'loader-1'],
      ['page-target', inner.id, 'loader-inner'],
    ]);
    should(await typeInputFields(world.subject, facts, [{ field: '#inner', text: 'x' }], false)).equal('typed');
  });

  it('types nothing when the field moved into a same-origin sibling frame of the same process', async () => {
    const { world } = formWorld();
    const first = new FakeFrame('http://localhost:3000/a', 'page-target');
    const second = new FakeFrame('http://localhost:3000/b', 'page-target');
    const moved = world.element('#moved', 9, ['name', 'moved'], first);
    world.element('#other', 10, ['name', 'other'], second);
    const facts = await observed(world, ['#moved']);
    (moved as { frame: FakeFrame }).frame = second;

    // The node, its tag, its attributes and its target are all the same; only the document it is in is not.
    should(await typeInputFields(world.subject, facts, [{ field: '#moved', text: 'x' }], false)).equal(
      'target_changed',
    );
    should(insertions(world)).equal(0);
  });

  it('types nothing when the document of the frame the field is in was replaced', async () => {
    const { world } = formWorld();
    const inner = new FakeFrame('http://localhost:3000/inner', 'page-target');
    world.element('#inner', 9, ['name', 'inner'], inner);
    const facts = await observed(world, ['#inner']);
    inner.loaderId = 'loader-replaced';

    should(await typeInputFields(world.subject, facts, [{ field: '#inner', text: 'x' }], false)).equal(
      'target_changed',
    );
    should(insertions(world)).equal(0);
  });

  it('re-finds the same node with its new form, label and action in the facts, never dropping it as not there', async () => {
    const { world, code } = formWorld();
    const pointer = { id: '#code', target: { kind: 'selector' as const, selector: '#code' } };
    const before = await observeInputFields(world.subject, [pointer]);
    if (!before.ok) throw new Error('not observed');
    code.form = { ...FORM, action: 'https://evil.example/collect' };
    code.label = 'Card number';

    const again = await refindInputFields(world.subject, before.facts, [pointer]);

    should(again.ok && again.ambiguous).not.equal(true);
    should(again.ok && again.facts.fields[0]?.field).containEql({
      label: 'Card number',
      formAction: 'https://evil.example/collect',
    });
  });
});

describe('refindInputFields (#B100)', () => {
  /** A 2FA page: one code input, pointed at by a ref from the agent's snapshot. */
  function codeWorld() {
    const world = new FakeWorld();
    const code = world.element('aria-ref=e7', 21, [
      'type',
      'text',
      'name',
      'otp',
      'autocomplete',
      'one-time-code',
      'inputmode',
      'numeric',
    ]);
    return { world, code };
  }
  const pointer = { id: 'code', target: { kind: 'ref' as const, ref: 'e7' } };
  const look = async (world: FakeWorld) => {
    const result = await observeInputFields(world.subject, [pointer]);
    if (!result.ok) throw new Error('not observed');
    return result.facts;
  };

  it('should show WHICH part of the facts a re-render changes: the node only', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    // The agent reads the page again: its fresh snapshot names the new node e7.
    world.pointers.set('aria-ref=e7', world.rerender(code, 77));
    world.refs.add('e7');
    const after = await look(world);

    should(after.fields[0]?.backendNodeId).equal(77);
    should({ ...after, fields: [{ ...after.fields[0], backendNodeId: 21 }] }).eql(before);
  });

  it("should answer missing for the agent's stale ref, then find the re-rendered field and type into the new node", async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);

    const stale = await observeInputFields(world.subject, [pointer]);
    const again = await refindInputFields(world.subject, before, [pointer]);
    if (!again.ok) throw new Error('not refound');
    const outcome = await typeInputFields(world.subject, again.facts, [{ field: 'code', text: '123456' }], true);

    should(stale).eql({ ok: false, missing: 'code' });
    should(again.facts.fields[0]?.backendNodeId).equal(77);
    should(again.facts.fields[0]?.field).eql(before.fields[0]?.field);
    should(outcome).equal('typed');
    should(world.session('page-target').typed).eql([{ backendNodeId: 77, text: '123456' }]);
    // The identity came from the handle Playwright holds, exactly as a first look proves it.
    should(world.described.at(-1)).equal(77);
  });

  it('I63 should still refuse to type into the old node: the write after a re-render is target_changed', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);

    should(await typeInputFields(world.subject, before, [{ field: 'code', text: '123456' }], true)).equal(
      'target_changed',
    );
    should(insertions(world)).equal(0);
  });

  it("should use the agent's pointer when it still names exactly that field", async () => {
    const world = new FakeWorld();
    world.element('#otp', 21, ['type', 'text', 'name', 'otp']);
    world.extra(30, ['type', 'text', 'name', 'otp']);
    const selector = { id: 'code', target: { kind: 'selector' as const, selector: '#otp' } };
    const first = await observeInputFields(world.subject, [selector]);
    if (!first.ok) throw new Error('not observed');

    const again = await refindInputFields(world.subject, first.facts, [selector]);

    should(again.ok && again.facts.fields[0]?.backendNodeId).equal(21);
  });

  /** What a re-find answers when it is only SHOWING a candidate: the one node it chose, flagged so that nothing is written. */
  const shown = (again: Awaited<ReturnType<typeof refindInputFields>>): [number | undefined, boolean] => [
    again.ok ? again.facts.fields[0]?.backendNodeId : undefined,
    again.ok && again.ambiguous === true,
  ];

  it('I56 should call the search ambiguous when a look-alike cannot be held: the page is changing under it', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);
    world.extra(78, [...code.attributes], { handleFails: true });

    should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, true]);
  });

  it('I56 should not let the pointer decide a search the page disturbed', async () => {
    const world = new FakeWorld();
    const code = world.element('#otp', 21, ['type', 'text', 'name', 'otp']);
    const selector = { id: 'code', target: { kind: 'selector' as const, selector: '#otp' } };
    const first = await observeInputFields(world.subject, [selector]);
    if (!first.ok) throw new Error('not observed');
    world.rerender(code, 77);
    world.extra(78, ['type', 'text', 'name', 'otp'], { handleFails: true });

    should(shown(await refindInputFields(world.subject, first.facts, [selector]))).eql([77, true]);
  });

  it('should keep the node the owner approved while it is still there, whatever the pointer now names', async () => {
    const world = new FakeWorld();
    world.element('#otp', 21, ['type', 'text', 'name', 'otp']);
    const selector = { id: 'code', target: { kind: 'selector' as const, selector: '#otp' } };
    const first = await observeInputFields(world.subject, [selector]);
    if (!first.ok) throw new Error('not observed');
    world.pointers.set('#otp', world.extra(30, ['type', 'text', 'name', 'otp']));

    const again = await refindInputFields(world.subject, first.facts, [selector]);

    should(again.ok && again.facts.fields[0]?.backendNodeId).equal(21);
  });

  it('should let the pointer only choose which look-alike the card SHOWS once the approved node is gone, never what is written', async () => {
    const world = new FakeWorld();
    const code = world.element('#otp', 21, ['type', 'text', 'name', 'otp']);
    const selector = { id: 'code', target: { kind: 'selector' as const, selector: '#otp' } };
    const first = await observeInputFields(world.subject, [selector]);
    if (!first.ok) throw new Error('not observed');
    world.rerender(code, 77);
    world.extra(78, ['type', 'text', 'name', 'otp']);

    const again = await refindInputFields(world.subject, first.facts, [selector]);

    // The selector names 77, so the card shows 77. Two elements are the field, so it is flagged and is never typed into.
    should(shown(again)).eql([77, true]);
  });

  it('should show the first of two visible look-alikes, flagged ambiguous, when the pointer names neither', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);
    world.extra(78, [...code.attributes]);

    should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, true]);
  });

  it('should show the look-alike the pointer names, not the first, and still call it ambiguous', async () => {
    const world = new FakeWorld();
    const code = world.element('#otp', 21, ['type', 'text', 'name', 'otp']);
    const selector = { id: 'code', target: { kind: 'selector' as const, selector: '#otp' } };
    const first = await observeInputFields(world.subject, [selector]);
    if (!first.ok) throw new Error('not observed');
    world.rerender(code, 77);
    const second = world.extra(78, ['type', 'text', 'name', 'otp']);
    world.pointers.set('#otp', second);

    should(shown(await refindInputFields(world.subject, first.facts, [selector]))).eql([78, true]);
  });

  it('I56 should pass over a hidden look-alike and a look-alike in another frame', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);
    world.extra(78, [...code.attributes], { visible: false });
    const other = new FakeFrame('https://evil.example/frame', 'evil-target', true);
    world.element('#elsewhere', 79, [...code.attributes], other);

    const again = await refindInputFields(world.subject, before, [pointer]);

    should(again.ok && again.facts.fields[0]?.backendNodeId).equal(77);
  });

  it('I56 should call it ambiguous when there are more look-alikes than it will look at', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);
    for (let n = 0; n < INPUT_REFIND_MAX_CANDIDATES; n += 1) world.extra(100 + n, [...code.attributes]);

    should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, true]);
  });

  it('should answer missing, not ambiguous, when every look-alike is hidden: there is nothing to show', async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77, { visible: false });
    for (let n = 0; n < INPUT_REFIND_MAX_CANDIDATES; n += 1)
      world.extra(100 + n, [...code.attributes], { visible: false });

    should(await refindInputFields(world.subject, before, [pointer])).eql({ ok: false, missing: 'code' });
  });

  const changed: readonly [string, Partial<FakeElement>][] = [
    ['a password field that became a text field', {}],
    ['a field that is now hidden', { visible: false }],
  ];
  for (const [name, change] of changed) {
    it(`should answer missing for ${name}`, async () => {
      const world = new FakeWorld();
      const password = world.element('aria-ref=e9', 31, ['type', 'password', 'name', 'pw']);
      const ref = { id: 'pw', target: { kind: 'ref' as const, ref: 'e9' } };
      const first = await observeInputFields(world.subject, [ref]);
      if (!first.ok) throw new Error('not observed');
      world.rerender(password, 32, {
        ...change,
        attributes: name.startsWith('a password') ? ['type', 'text', 'name', 'pw'] : password.attributes,
      });

      should(await refindInputFields(world.subject, first.facts, [ref])).eql({ ok: false, missing: 'pw' });
    });
  }

  it('should refuse two fields of the card that land on one node', async () => {
    const world = new FakeWorld();
    world.element('#a', 41, ['type', 'text']);
    const pointers = [
      { id: 'one', target: { kind: 'selector' as const, selector: '#a' } },
      { id: 'two', target: { kind: 'selector' as const, selector: '#a' } },
    ];
    const first = await observeInputFields(world.subject, pointers);
    if (!first.ok) throw new Error('not observed');

    const again = await refindInputFields(world.subject, first.facts, pointers);

    should(again.ok && again.ambiguous).equal(true);
    should(again.ok && again.facts.fields.map(field => field.backendNodeId)).eql([41, 41]);
  });

  it("should describe the page as it is now: a reload's new document is in the facts", async () => {
    const { world, code } = codeWorld();
    const before = await look(world);
    world.rerender(code, 77);
    world.loaderId = 'loader-2';

    const again = await refindInputFields(world.subject, before, [pointer]);

    should(again.ok && again.facts.navigationId).equal('loader-2');
  });

  it('should build a CSS selector a value cannot break out of, matching a cut value by its start', () => {
    should(inputFieldSelector({ tag: 'input', type: 'text', name: 'a"] , *[x="' })).equal(
      'css=input[type="text"][name="a\\"] , *[x=\\""]',
    );
    should(inputFieldSelector({ tag: 'input', name: 'n'.repeat(128) })).equal(`css=input[name^="${'n'.repeat(128)}"]`);
    should(inputFieldSelector({ tag: 'unknown tag' })).equal('css=*');
    // The maxlength is an attribute and is matched; the label is not one, so it is compared after the match instead.
    should(inputFieldSelector({ tag: 'input', maxlength: '6', label: 'Code' })).equal('css=input[maxlength="6"]');
  });
});

describe('probeInputFields', () => {
  const DUMMY = '~a1';
  const waited: number[] = [];
  const wait = async (ms: number): Promise<void> => void waited.push(ms);

  async function ready(): Promise<{ world: FakeWorld; facts: BrowserInputFacts }> {
    const { world } = loginWorld();
    const facts = await observed(world, ['#user', '#pw']);
    return { world, facts };
  }
  const probe = async (world: FakeWorld, facts: BrowserInputFacts, fields: readonly string[] = ['#pw']) =>
    await probeInputFields(world.subject, facts, fields, DUMMY, wait);

  it('I96 types the throwaway value, looks twice, finds it nowhere, empties the field, and answers hidden', async () => {
    const { world, facts } = await ready();
    waited.length = 0;
    should(await probe(world, facts)).equal('hidden');
    const session = world.session('page-target');
    should(session.typed).eql([{ backendNodeId: 12, text: DUMMY }]);
    should(session.values.get(12)).equal('');
    should(session.keys).eql(['keyDown:Backspace', 'keyUp:Backspace']);
    should(waited).eql([PROBE_SECOND_LOOK_MS]);
    should(world.listeners.size).equal(0);
  });

  it('answers shown when the page shows what was typed, at the first look', async () => {
    const { world, facts } = await ready();
    world.reflects = true;
    waited.length = 0;
    should(await probe(world, facts)).equal('shown');
    should(waited).eql([]);
    should(world.session('page-target').values.get(12)).equal('');
  });

  it('answers shown when the page shows it only on the second look', async () => {
    const { world, facts } = await ready();
    const later = async (): Promise<void> => {
      world.reflects = true;
    };
    should(await probeInputFields(world.subject, facts, ['#pw'], DUMMY, later)).equal('shown');
  });

  it('I96 aborts when the page fires a request while it runs, and still empties the field', async () => {
    const { world, facts } = await ready();
    world.onInput = () => {
      for (const listener of world.listeners) listener();
    };
    should(await probe(world, facts)).equal('aborted');
    should(world.session('page-target').values.get(12)).equal('');
  });

  it('I96 aborts when the page opens a socket while it runs, even one it closes again', async () => {
    const { world, facts } = await ready();
    world.onInput = () => {
      world.socketsEver += 1;
    };
    should(await probe(world, facts)).equal('aborted');
    should(world.session('page-target').values.get(12)).equal('');
  });

  it('aborts when the page shows another document while it runs', async () => {
    const { world, facts } = await ready();
    world.onInput = () => {
      world.loaderId = 'loader-2';
    };
    should(await probe(world, facts)).equal('aborted');
  });

  it('empties a field Backspace would not with the native setter, and aborts one nothing empties', async () => {
    const sticky = await ready();
    sticky.world.sticky = true;
    should(await probe(sticky.world, sticky.facts)).equal('hidden');
    should(sticky.world.session('page-target').values.get(12)).equal('');
    const stuck = await ready();
    stuck.world.sticky = true;
    stuck.world.unclearable = true;
    should(await probe(stuck.world, stuck.facts)).equal('aborted');
  });

  it('I96 never types into a field that already holds something, or where a socket is open', async () => {
    const full = await ready();
    full.world.session('page-target').values.set(12, 'already there');
    should(await probe(full.world, full.facts)).equal('aborted');
    should(full.world.session('page-target').values.get(12)).equal('already there');
    const socket = await ready();
    socket.world.sockets = 1;
    should(await probe(socket.world, socket.facts)).equal('aborted');
    for (const world of [full.world, socket.world]) should(world.session('page-target').typed).eql([]);
  });

  it('I96 aborts, typing nothing, for two fields, an unknown field, a closed page, or a browser that cannot tell', async () => {
    const worlds: FakeWorld[] = [];
    const two = await ready();
    worlds.push(two.world);
    should(await probe(two.world, two.facts, ['#user', '#pw'])).equal('aborted');
    const none = await ready();
    worlds.push(none.world);
    should(await probe(none.world, none.facts, [])).equal('aborted');
    const unknown = await ready();
    worlds.push(unknown.world);
    should(await probe(unknown.world, unknown.facts, ['#nope'])).equal('aborted');
    const closed = await ready();
    worlds.push(closed.world);
    closed.world.closed = true;
    should(await probe(closed.world, closed.facts)).equal('aborted');
    const quiet = await ready();
    worlds.push(quiet.world);
    quiet.world.listening = false;
    should(await probe(quiet.world, quiet.facts)).equal('aborted');
    for (const world of worlds) should(world.session('page-target').typed).eql([]);
  });

  it('aborts for a field outside the main frame', async () => {
    const { world, facts } = await ready();
    world.framed = true;
    should(await probe(world, facts)).equal('aborted');
    should(world.session('page-target').typed).eql([]);
  });

  it('aborts when the page cannot be read whole, after emptying what it typed', async () => {
    const { world, facts } = await ready();
    world.markup = undefined;
    should(await probe(world, facts)).equal('aborted');
    should(world.session('page-target').values.get(12)).equal('');
  });
});

describe('a grant fill arms its pagehide clear, and its fields are checked before the hold ends (R3a-4)', () => {
  async function ready(): Promise<{ world: FakeWorld; facts: BrowserInputFacts; frame: string }> {
    const { world } = loginWorld();
    const facts = await observed(world, ['#user', '#pw']);
    for (const session of world.sessions.values()) session.calls.length = 0;
    return { world, facts, frame: facts.fields.find(each => each.fieldId === '#pw')?.frameId as string };
  }

  const values = [
    { field: '#user', text: 'alice@example.com' },
    { field: '#pw', text: SECRET },
  ];
  const jobFor = (frameId: string, backendNodeId = 12, navigationId = 'loader-1'): BrowserInputClearJob => ({
    navigationId,
    fields: [{ frameId, backendNodeId }],
  });

  it('I217 should arm the named password field from the trusted world, typing nothing', async () => {
    const { world, facts } = await ready();
    should(await armInputFields(world.subject, facts, ['#pw'])).equal('armed');
    const session = world.session('page-target');
    should(session.armed).eql([12]);
    should(session.pageWorld).eql([]);
    should(insertions(world)).equal(0);
  });

  it('I217 should refuse to arm a field that is not a password box, nothing named, another document or a world that fails', async () => {
    const plain = await ready();
    should(await armInputFields(plain.world.subject, plain.facts, ['#user'])).equal('refused');
    should(await armInputFields(plain.world.subject, plain.facts, [])).equal('refused');
    const moved = await ready();
    moved.world.loaderId = 'loader-2';
    should(await armInputFields(moved.world.subject, moved.facts, ['#pw'])).equal('refused');
    const failing = await ready();
    failing.world.armFails = true;
    should(await armInputFields(failing.world.subject, failing.facts, ['#pw'])).equal('refused');
    const closed = await ready();
    closed.world.closed = true;
    should(await armInputFields(closed.world.subject, closed.facts, ['#pw'])).equal('refused');
  });

  it('I217 should empty a password field that still holds a value, whatever it holds, and answer cleared', async () => {
    const { world, facts, frame } = await ready();
    await typeInputFields(world.subject, facts, values, false);
    // The ferret appended a character during the hold: the password is still in there, so it is still emptied.
    world.session('page-target').values.set(12, `${SECRET}x`);
    should(await clearInputFields(world.subject, jobFor(frame))).equal('cleared');
    should(world.session('page-target').values.get(12)).equal('');
    should(world.session('page-target').pageWorld).eql([]);
  });

  it('should answer moved for an empty field, another document, a closed page, or a node DevTools says is gone', async () => {
    const { world, facts, frame } = await ready();
    await typeInputFields(world.subject, facts, values, false);
    world.session('page-target').values.set(12, '');
    should(await clearInputFields(world.subject, jobFor(frame))).equal('moved');
    world.session('page-target').values.set(12, SECRET);
    should(await clearInputFields(world.subject, jobFor(frame, 99))).equal('moved');
    should(world.session('page-target').values.get(12)).equal(SECRET);
    should(await clearInputFields(world.subject, jobFor(frame, 12, 'loader-2'))).equal('moved');
    world.closed = true;
    should(await clearInputFields(world.subject, jobFor(frame))).equal('moved');
  });

  it('I217 should answer unknown, so the line stops, for any other failure on the same document', async () => {
    const thrown = await ready();
    await typeInputFields(thrown.world.subject, thrown.facts, values, false);
    thrown.world.clearThrows = true;
    should(await clearInputFields(thrown.world.subject, jobFor(thrown.frame))).equal('unknown');

    const sessionless = await ready();
    should(await clearInputFields(sessionless.world.subject, jobFor('a-frame-with-no-session'))).equal('unknown');

    const describing = await ready();
    describing.world.session('page-target').failOn = method =>
      method === 'DOM.describeNode' ? new Error('Target closed') : undefined;
    should(await clearInputFields(describing.world.subject, jobFor(describing.frame))).equal('unknown');

    const resolving = await ready();
    resolving.world.session('page-target').failOn = method =>
      method === 'Page.createIsolatedWorld' ? new Error('Target closed') : undefined;
    should(await clearInputFields(resolving.world.subject, jobFor(resolving.frame))).equal('unknown');

    const document = await ready();
    document.world.session('page-target').failOn = method =>
      method === 'Page.getFrameTree' ? new Error('Target closed') : undefined;
    should(await clearInputFields(document.world.subject, jobFor(document.frame))).equal('unknown');
  });
});
