/**
 * THE FIRST WORDS OF THE WORKER, before the face's own: every place where two faces, or a face and the app, could leave something for
 * each other is taken away, and so is the way to start another Worker. Safari lets a sealed Worker open a cache store; the policy
 * governs only what goes out. A Worker has one realm and no way to make a second, so what is gone from its global object and
 * from everything that object inherits cannot be fetched again.
 *
 * WHY THIS IS TEXT, AND ONLY SYNTAX. It stands in ONE script with the face's code, and the declarations of a script are made
 * before its first line runs: a face that says `function Object() {}` has replaced `Object` by now. So nothing here is
 * called: `this`, `delete`, `in` and `throw` cannot be replaced. A face that put something in the way (`function caches() {}`, or its
 * own `__proto__`) leaves a name standing, and then the whole script ends here: the face does not start.
 */
const TAKEN = [
  'caches',
  'indexedDB',
  'cookieStore',
  'BroadcastChannel',
  'Worker',
  'SharedWorker',
  'ShadowRealm',
  // Storage, locks and service workers hang on it, and a face needs none of the rest.
  'navigator',
  // The graphics chip and the picture and film decoders are shared with the whole browser, and no `terminate()` stops them at once.
  'OffscreenCanvas',
  'createImageBitmap',
  'ImageDecoder',
  'VideoDecoder',
  'VideoEncoder',
  // Each refused try writes a line for the page's own thread to show, and nobody counts those.
  'console',
  'fetch',
  'importScripts',
  'EventSource',
  'WebSocket',
  'WebTransport',
  'XMLHttpRequest',
  'webkitRequestFileSystem',
  'webkitRequestFileSystemSync',
  'webkitResolveLocalFileSystemURL',
  'webkitResolveLocalFileSystemSyncURL',
];

const without = (names: readonly string[]): string => `{
  const names = ${JSON.stringify(names)};
  for (let at = this; at; at = at.__proto__) for (let n = 0; n < ${names.length}; n += 1) delete at[names[n]];
  for (let n = 0; n < ${names.length}; n += 1) if (names[n] in this) throw 'this face stands in the way of ' + names[n];
}
`;

export const TAKE_AWAY = without(TAKEN);
/**
 * THE HELPER AROUND THE ONLY WAY OUT. `postMessage` is fetched and taken away before one line of the helper runs, because the helper calls
 * names (`Map`) that a face may have replaced: a function of the face would still find it there. It stays an ARROW, and strict: Chrome tells a
 * function who called it (`Error.prepareStackTrace`), and any other kind would then give away what was handed to it.
 */
export const aroundPost = (helper: string): string => `((FY_POST) => { "use strict";
${without(['postMessage', 'webkitPostMessage'])}${helper}
})(this.postMessage);
`;
