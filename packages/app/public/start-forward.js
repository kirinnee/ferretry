/* The static `/get-started/` page forwards to the app's `/start` stepper at once.

   WHY A FILE AND NOT AN INLINE SCRIPT: a classic file from our own origin keeps the page's content policy (`script-src 'self'` plus pinned
   hashes) exactly as it is, and it is part of the signed release list like every other file in the build. It runs on the static page BEFORE
   the app is there: the page has no module, no manifest and no bundle, and the forward needs none.

   WITHOUT JAVASCRIPT the page stays and shows the install line of each computer as text (stamped at build time from
   `packages/std/src/install-lines.ts`).

   `location.replace`, so Back does not return to a page that only forwards. It reads nothing from the address and carries nothing over: a
   pairing link that arrived here was already dropped by `arrival.js` (`data-drop`), which is the page's first script.

   Classic and ES5-shaped (like arrival.js) because nothing transpiles it. */

(function () {
  try {
    window.location.replace('/start');
  } catch (error) {
    /* a browser that refuses the move keeps the page and its lines */
  }
})();
