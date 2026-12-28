// A scriptable stand-in for the real browser worker: it speaks the same JSON-lines protocol with no
// browser behind it, so the client's framing, timeouts, and lifecycle can be tested for real.
//
// The endpoint argument selects a launch behaviour; individual request methods select reply
// behaviours. Nothing here touches the network, a browser, or any state outside this process.

const endpoint = process.argv[2] ?? 'ready';

if (endpoint === 'stubborn-close') {
  // A real browser worker traps SIGTERM to close Chrome cleanly. This one never finishes, which is
  // what makes SIGKILL escalation the only way out.
  process.on('SIGTERM', () => {});
  // stdin ending must not end the process either, or the escalation path is never reached.
  process.stdin.on('end', () => {});
  setInterval(() => {}, 1_000);
}

function emit(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function reply(id, ok, payload) {
  emit(ok ? { id, ok: true, result: payload } : { id, ok: false, error: payload });
}

/** A snapshot that reports which method and params arrived, through the real protocol shape. */
function snapshot(method, params) {
  const url = `https://example.test/?params=${encodeURIComponent(JSON.stringify(params ?? {}))}`;
  return {
    activePageId: 'p1',
    actedPageId: 'p1',
    pages: [{ id: 'p1', url, title: method }],
    pageState: 'ready',
    canGoBack: false,
    canGoForward: false,
    text: 'page text',
    screenshotBase64: 'AAAA',
    screenshotFormat: 'png',
  };
}

let nextAckId = 1;
const acknowledged = [];

function frame(overrides = {}) {
  return {
    type: 'screencast-frame',
    dataBase64: 'AAAA',
    width: 800,
    height: 600,
    pageId: 'p1',
    ackId: nextAckId++,
    ...overrides,
  };
}

/**
 * The worker's end of Chrome's DevTools pipe, as the launcher hands it over: requests out on fd 3, replies in
 * on fd 4, each JSON object followed by a NUL. `Bun.file` because the daemon's ends are non-blocking sockets.
 */
function chromePipe() {
  const writer = Bun.file(3).writer();
  const waiting = new Map();
  let next = 1;
  let closed = false;
  void (async () => {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of Bun.file(4).stream()) {
      pending += decoder.decode(chunk, { stream: true });
      for (let end = pending.indexOf('\0'); end !== -1; end = pending.indexOf('\0')) {
        const message = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        waiting.get(message.id)?.resolve(message);
        waiting.delete(message.id);
      }
    }
    closed = true;
    for (const call of waiting.values()) call.reject(new Error('Chrome closed its DevTools pipe'));
    waiting.clear();
  })();
  return {
    call(method) {
      if (closed) return Promise.reject(new Error('Chrome closed its DevTools pipe'));
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        writer.write(`${JSON.stringify({ id, method })}\0`);
        void writer.flush();
      });
    },
  };
}

// `pipe` is what the agent-browser launcher passes: the handshake is one request Chrome answers over the
// pipe, so this worker says "ready" only when the pipe it was handed really reaches a Chrome.
const cdp = endpoint === 'pipe' ? chromePipe() : undefined;
if (cdp !== undefined) {
  try {
    await cdp.call('Browser.getVersion');
  } catch (error) {
    emit({ type: 'fatal', error: error.message });
    process.exit(1);
  }
}

if (endpoint === 'exit-during-launch') process.exit(7);
if (endpoint === 'fatal') {
  emit({ type: 'fatal', error: 'chromium is missing\nstack line' });
} else if (endpoint === 'overflow-during-launch') {
  process.stdout.write('x'.repeat(4_096));
} else if (endpoint !== 'silent-launch') {
  // Junk before the handshake must not confuse the client.
  process.stdout.write('not json at all\n');
  emit({ type: 'unknown-record' });
  emit({ type: 'ready' });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  for (;;) {
    const newline = buffer.indexOf('\n');
    if (newline === -1) return;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.length > 0) handle(JSON.parse(line));
  }
});

/** Secure copy's read; the page id picks the answer. The value is a fixed fake, echoed with what was asked. */
function copyReply(id, params) {
  const page = params?.pageId;
  const read = {
    ok: true,
    value: `fake-${params?.part}-${params?.attribute ?? ''}-${params?.target?.ref ?? params?.target?.selector}`,
    origin: 'https://example.test',
    frameOrigin: 'https://frame.example',
    navigationId: 'loader-1',
  };
  if (page === 'missing') reply(id, true, { read: { ok: false, reason: 'missing' } });
  else if (page === 'garbled') reply(id, true, { read: { ...read, navigationId: 7 } });
  else if (page === 'huge') reply(id, true, { read: { ...read, value: 'x'.repeat(20_000) } });
  else reply(id, true, { read });
}

/** A push-number read; the page id picks the answer, so one fixture covers each path. */
function pushNumberReply(id, params) {
  const page = params?.pageId;
  const base = { origin: 'https://login.microsoftonline.com', navigationId: 'loader-1', provider: 'microsoft' };
  if (page === 'none') reply(id, true, { read: { ...base, missing: 'none-found' } });
  else if (page === 'unread') reply(id, true, {});
  else if (page === 'garbled') reply(id, true, { read: { ...base, navigationId: 7, missing: 'none-found' } });
  else if (page === 'reason') reply(id, true, { read: { ...base, missing: 'fake-gone' } });
  else if (page === 'pointed')
    reply(id, true, {
      read: {
        origin: 'https://login.example.test',
        navigationId: 'loader-1',
        number: {
          value: '17',
          from: 'pointed',
          frameOrigin: 'https://login.example.test',
        },
      },
    });
  else if (page === 'both')
    reply(id, true, {
      read: { ...base, missing: 'none-found', number: { value: '42', from: 'microsoft', frameOrigin: base.origin } },
    });
  else if (page === 'long')
    reply(id, true, { read: { ...base, number: { value: '4242424', from: 'microsoft', frameOrigin: base.origin } } });
  else if (page === 'extra')
    reply(id, true, {
      read: { ...base, number: { value: '42', from: 'microsoft', frameOrigin: base.origin }, said: 'fake-42' },
    });
  else if (page === 'source')
    reply(id, true, { read: { ...base, number: { value: '42', from: 'ferret', frameOrigin: base.origin } } });
  else reply(id, true, { read: { ...base, number: { value: '42', from: 'microsoft', frameOrigin: base.origin } } });
}

/** The input bridge's four calls; the page id picks the answer, so one fixture covers each path. */
function inputReply(id, method, params) {
  const page = params?.pageId;
  const facts = {
    kind: 'page',
    pageId: 'p1',
    origin: 'https://example.test',
    secure: true,
    navigationId: 'loader-1',
    fields: [
      {
        fieldId: 'password',
        frameOrigin: 'https://example.test',
        frameId: 'main',
        backendNodeId: 7,
        field: { tag: 'input', type: 'password' },
        box: { x: 1, y: 2, w: 3, h: 4 },
        visible: true,
      },
    ],
  };
  if (page === 'refuses') {
    reply(id, false, 'the page is gone');
    return;
  }
  if (method === 'inputDocument')
    reply(
      id,
      true,
      page === 'garbled'
        ? { document: {} }
        : page === 'hostless'
          ? { document: { navigationId: 'loader-1', pairingSeen: 0 } }
          : { document: { navigationId: 'loader-1', host: 'accounts.example.test', pairingSeen: 0 } },
    );
  else if (method === 'inputProbe')
    reply(id, true, { outcome: page === 'garbled' ? 'typed' : page === 'echoes' ? 'shown' : 'hidden' });
  else if (method === 'inputText') reply(id, true, page === 'garbled' ? { text: 5 } : { text: 'Welcome back' });
  else if (method === 'inputObserve')
    reply(
      id,
      true,
      page === 'missing'
        ? { observation: { ok: false, missing: 'password' } }
        : page === 'garbled'
          ? { observation: { ok: true, facts: { kind: 'page' } } }
          : { observation: { ok: true, facts } },
    );
  // A re-find answers like a look, and also says when several fields could be the one (#B100).
  else if (method === 'inputRefind')
    reply(
      id,
      true,
      page === 'missing'
        ? { observation: { ok: false, missing: 'password' } }
        : page === 'ambiguous'
          ? {
              observation: {
                ok: true,
                ambiguous: true,
                facts: { ...facts, fields: [{ ...facts.fields[0], backendNodeId: 9 }] },
              },
            }
          : page === 'garbled'
            ? { observation: { ok: true, facts: { kind: 'page' } } }
            : { observation: { ok: true, facts: { ...facts, fields: [{ ...facts.fields[0], backendNodeId: 9 }] } } },
    );
  else if (method === 'inputShot')
    reply(
      id,
      true,
      page === 'garbled'
        ? { shot: { pngBase64: 'not base64!', clip: { x: 0 } } }
        : { shot: { pngBase64: 'iVBORw0KGgo=', clip: { x: 0, y: 0, w: 10, h: 10 } } },
    );
  // The answer is a word; whether the values arrived is told back through the word, never by echoing them.
  else if (method === 'inputType')
    reply(
      id,
      true,
      page === 'garbled'
        ? { outcome: 'maybe' }
        : { outcome: params?.values?.length === 1 && params?.submit === true ? 'typed' : 'target_changed' },
    );
  // A grant fill arms its pagehide clear before the write: the fields to arm ride the wire, the answer is one word.
  else if (method === 'inputArm')
    reply(
      id,
      true,
      page === 'garbled'
        ? { outcome: 'maybe' }
        : {
            outcome: params?.fieldIds?.[0] === 'password' && params?.expected?.kind === 'page' ? 'armed' : 'refused',
          },
    );
  // The check before a grant fill's hold ends: nodes in, one word out, never a value either way.
  else if (method === 'inputClear')
    reply(
      id,
      true,
      page === 'garbled'
        ? { outcome: 'maybe' }
        : page === 'gone'
          ? { outcome: 'moved' }
          : { outcome: params?.job?.fields?.[0]?.backendNodeId === 7 ? 'cleared' : 'unknown' },
    );
}

// A 16 px PNG header: what the icon checks read, and nothing more.
const ICON = `data:image/png;base64,${Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8, 6,
  0, 0, 0, 0, 0, 0, 0,
]).toString('base64')}`;

/** Every start and stop of a screencast this worker was sent, in order, and every pace it was told (`pace:<page>:<ms>`). */
const castLog = [];

function handle({ id, method, params }) {
  if (method === 'startScreencast' || method === 'stopScreencast') castLog.push(method);
  if (method === 'screencastPace') castLog.push(`pace:${params.pageId}:${params.castMs}`);
  if (endpoint === 'icons' && method === 'location') {
    // The first page of an origin arrives with an icon (or not, as asked); a later page of it arrives with a reason only.
    const first = params?.pageId === undefined;
    const page = {
      id: 'p1',
      url: first ? 'https://a.test/one' : 'https://a.test/two',
      title: 'x',
      incognito: params?.pageId === 'incognito',
    };
    reply(id, true, {
      activePageId: 'p1',
      pages: [first ? { ...page, favicon: ICON } : { ...page, faviconWhy: 'unavailable' }],
      pageState: 'ready',
      canGoBack: false,
      canGoForward: false,
    });
    return;
  }
  if (endpoint === 'bad-location' && method === 'location') {
    reply(id, true, { activePageId: 'p1', pages: [] });
    return;
  }
  if (endpoint === 'no-screencast' && method === 'startScreencast') return;
  // The first start works, and no later one is ever answered.
  if (endpoint === 'one-screencast' && method === 'startScreencast' && castLog.length > 1) return;
  if (method.startsWith('input')) {
    inputReply(id, method, params);
    return;
  }
  if (method === 'copyRead') {
    copyReply(id, params);
    return;
  }
  if (method === 'pushNumberRead') {
    pushNumberReply(id, params);
    return;
  }
  // A script reports the origin of the world it ran in, chosen by its source: a page that moved, one too long to trust, none.
  if (method === 'evaluate' && (params?.source === '() => moved' || params?.source === '() => long')) {
    const scriptOrigin = params.source === '() => moved' ? 'https://gitlab.com' : `https://${'a'.repeat(3_000)}.test`;
    reply(id, true, { ...snapshot(method, params), scriptOrigin });
    return;
  }
  // A request's own argument selects the reply behaviour, so one fixture covers every path.
  switch (params?.url ?? params?.target?.selector ?? method) {
    case 'never-replies':
      return;
    case 'refuses':
      reply(id, false, 'click failed\nat locator("#missing")');
      return;
    case 'bad-snapshot':
      reply(id, true, { actedPageId: 'p1', activePageId: '' });
      return;
    case 'no-acted-page':
      reply(id, true, { activePageId: 'p1', pages: [{ id: 'p1', url: 'https://example.test/', title: 'x' }] });
      return;
    case 'overflows':
      process.stdout.write('x'.repeat(4_096));
      return;
    case 'environment':
      // Reported through the snapshot params, so the test reads it back over the real protocol.
      reply(
        id,
        true,
        snapshot(
          method,
          Object.fromEntries(Object.entries(process.env).map(([key, value]) => [key, key === 'PATH' ? 'set' : value])),
        ),
      );
      return;
    case 'crashes':
      process.exit(3);
      return;
    case 'chrome-changes-page':
      // A page script's title change: one record naming the page and carrying nothing of it, then a record with junk to drop.
      emit({ type: 'page-changed', pageId: params.pageId, title: 'secret title', url: 'https://secret.test/?token=1' });
      emit({ type: 'page-changed', pageId: '' });
      reply(id, true, snapshot(method, params));
      return;
    case 'chrome-closes-page':
      emit({ type: 'page-closed', pageId: params.pageId });
      reply(id, true, snapshot(method, params));
      return;
    case 'cdp-round-trip':
      // One more request over the pipe AFTER launch: the daemon has closed its copies by now, so an answer
      // proves the pipe runs from this worker to Chrome and through nobody else.
      cdp.call('Browser.getVersion').then(
        message => reply(id, true, snapshot(method, { chrome: message.result.product })),
        error => reply(id, false, error.message),
      );
      return;
    case 'startScreencast':
      // A real worker refuses a viewport it cannot capture.
      if (!params?.width || !params?.height) reply(id, false, 'invalid screencast viewport');
      else {
        reply(id, true, {});
        // Chrome's own first frame of a cast, and the only one a page that is not moving ever sends.
        if (endpoint === 'frame-on-start') emit(frame());
      }
      return;
    case 'ackFrame':
      acknowledged.push(params.ackId);
      reply(id, endpoint !== 'refuses-acks', endpoint === 'refuses-acks' ? 'window closed' : {});
      return;
    case 'cast-log':
      reply(id, true, snapshot(method, { castLog }));
      return;
    case 'acknowledged':
      reply(id, true, snapshot(method, { acks: acknowledged }));
      return;
    case 'emit-frames':
      emit(frame());
      // A frame with no page identity is unusable and must be dropped rather than published.
      emit(frame({ pageId: undefined }));
      emit(frame({ dataBase64: 'BBBB' }));
      reply(id, true, snapshot(method, params));
      return;
    case 'emit-stopped':
      // The worker gave up asking for the page's picture.
      emit({ type: 'screencast-stopped', pageId: 'p1' });
      emit({ type: 'screencast-stopped', pageId: 'nobody-watches-this-one' });
      reply(id, true, snapshot(method, params));
      return;
    case 'close':
      reply(id, true, {});
      if (endpoint !== 'stubborn-close') process.exit(0);
      return;
    default:
      reply(id, true, snapshot(method, params));
  }
}
