/* The MCP sign-in callback page's whole behaviour (docs/mcp-oauth.md).

   The provider sends the browser here with an authorization code in the address. This script hands that
   address to the Ferretry tab that started the sign-in, on a same-origin BroadcastChannel, and then wipes
   it from the address bar. When nothing answers — an installed iPhone app opens links in Safari, a private
   window — it asks the person to copy the address and paste it into the sign-in sheet instead.

   A CLASSIC SAME-ORIGIN SCRIPT, NOT INLINE AND NOT A MODULE: the site policy is `script-src 'self'` plus
   hashes with `require-trusted-types-for 'script'`, so nothing here writes HTML — every word goes in
   through `textContent`. It is served unbundled from `public/`, so nothing imports or typechecks it.

   THE CHANNEL NAME IS SPELLED TWICE. Its owner is `MCP_OAUTH_CHANNEL` in
   `src/features/fleet/components/mcp-sign-in-model.ts`; `tests/unit/mcp-callback-page.test.ts` runs this
   file against that value and fails if the two drift.

   The messages: this page posts { type: 'callback', id, href }; the tab answers { type: 'received', id }
   as soon as it takes the address, then { type: 'finished', id, ok } once the daemon answered. No answer
   repeats the address.

   A PROVIDER ERROR IS HANDED OVER TOO, so the sheet can show the sentence the daemon has for it (the provider
   refusing Ferretry's return address, say). Only the error code the daemon has a sentence for, and the flow's
   `state` that lets the right tab take it, ever leave this page — never the provider's description, `iss` or
   anything else it sent. `KNOWN_ERRORS` is SPELLED TWICE: its owner is `PROVIDER_ERRORS` in
   `packages/plugins/mcp/daemon/lib/oauth/callback.ts`, and `tests/unit/app/mcp-callback-page.test.ts` fails if they drift. */

(function () {
  var CHANNEL = 'ferretry-mcp-oauth';
  /** How long to wait for a Ferretry tab before asking for the address by hand. */
  var ANSWER_MS = 4000;
  /** The provider error codes the daemon says something specific about. */
  var KNOWN_ERRORS = ['access_denied', 'invalid_scope', 'unauthorized_client'];

  var root = document.getElementById('callback');
  var title = document.getElementById('title');
  var message = document.getElementById('message');
  var copy = document.getElementById('copy');
  var note = document.getElementById('note');

  /** The address as the provider sent it, kept only in this closure once it is wiped from the bar. */
  var href = location.href;
  var query = new URLSearchParams(location.search);

  function show(state, heading, sentence) {
    root.setAttribute('data-state', state);
    title.textContent = heading;
    message.textContent = sentence;
  }

  /** Takes the code out of the address bar, history entry included. */
  function wipe() {
    try {
      history.replaceState(null, '', location.pathname);
    } catch (_) {
      // A browser that refuses still leaves a single-use code the daemon has redeemed or will refuse.
    }
  }

  if (query.has('error')) {
    var code = query.get('error');
    var flowState = query.get('state');
    wipe();
    show(
      'error',
      'Sign-in didn’t finish',
      'The provider did not finish the sign-in. Go back to Ferretry and start again.',
    );
    /* A provider that refuses Ferretry's app address has one way out, and it is on the sheet. When the sheet cannot
       be reached (an installed app opens links in a separate browser) this page says it itself, in static words. */
    var refusedAddress = code === 'unauthorized_client';
    var sayPasteWay = function () {
      show(
        'error',
        'Sign-in didn’t finish',
        'The provider does not let Ferretry sign in from this app address. Go back to the Ferretry sheet and choose “Use the paste method instead”.',
      );
    };
    if (KNOWN_ERRORS.indexOf(code) !== -1 && flowState && typeof BroadcastChannel === 'function') {
      var errorChannel = new BroadcastChannel(CHANNEL);
      var errorId = crypto.randomUUID();
      var sheetAnswered = false;
      errorChannel.onmessage = function (event) {
        var data = event.data;
        if (!data || data.id !== errorId || data.type !== 'finished') return;
        sheetAnswered = true;
        errorChannel.close();
        show(
          'failed',
          'Sign-in didn’t finish',
          'Ferretry couldn’t finish the sign-in. Go back to Ferretry to see why.',
        );
      };
      errorChannel.postMessage({
        type: 'callback',
        id: errorId,
        href:
          location.origin +
          location.pathname +
          '?error=' +
          encodeURIComponent(code) +
          '&state=' +
          encodeURIComponent(flowState),
      });
      if (refusedAddress)
        setTimeout(function () {
          if (!sheetAnswered) sayPasteWay();
        }, ANSWER_MS);
    } else if (refusedAddress) {
      sayPasteWay();
    }
    return;
  }
  if (!query.has('code')) {
    show('empty', 'Nothing to finish', 'This page finishes a sign-in Ferretry started. Open Ferretry to sign in.');
    return;
  }

  var answered = false;

  function askForPaste() {
    if (answered) return;
    show(
      'fallback',
      'Bring this address to Ferretry',
      'Ferretry isn’t open in this browser. Copy this page’s address and paste it into the sign-in sheet.',
    );
    copy.hidden = false;
  }

  copy.addEventListener('click', function () {
    var clipboard = navigator.clipboard;
    var copied = clipboard && typeof clipboard.writeText === 'function' ? clipboard.writeText(href) : null;
    if (copied === null) {
      note.textContent = 'Couldn’t copy. Select the address in the address bar and copy it.';
      return;
    }
    copied.then(
      function () {
        wipe();
        note.textContent = 'Copied. Paste it into the sign-in sheet in Ferretry.';
      },
      function () {
        note.textContent = 'Couldn’t copy. Select the address in the address bar and copy it.';
      },
    );
  });

  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
  if (channel === null) {
    askForPaste();
    return;
  }
  var id = crypto.randomUUID();
  channel.onmessage = function (event) {
    var data = event.data;
    if (!data || data.id !== id) return;
    if (data.type === 'received') {
      answered = true;
      wipe();
      copy.hidden = true;
      show('received', 'Almost done', 'Ferretry has it and is finishing the sign-in.');
    } else if (data.type === 'finished') {
      answered = true;
      channel.close();
      if (data.ok === true) show('done', 'Signed in', 'You can close this tab and go back to Ferretry.');
      else
        show(
          'failed',
          'Sign-in didn’t finish',
          'Ferretry couldn’t finish the sign-in. Go back to Ferretry to see why.',
        );
    }
  };
  channel.postMessage({ type: 'callback', id: id, href: href });
  setTimeout(askForPaste, ANSWER_MS);
})();
