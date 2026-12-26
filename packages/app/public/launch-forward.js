/* A link tapped with the installed app OPEN on its front page. The installed app's start_url is `/`, the public landing
   page, which is a static document without the app's code: with `launch_handler.client_mode: focus-existing` Chrome only
   focuses that window and hands the tapped address to the page in `window.launchQueue`, and nobody there read it, so a
   device with no machine yet (the very one a connect link is for) lost the link. This script reads the queue and goes to
   the tapped address: the app's own pages (`/app/`, `/pair`, …) then take it as they take any opening, and
   `public/arrival.js` takes the part after `#` off the address there. The in-app reader is `src/shell/launch-links.ts`.

   NOT AN INLINE SCRIPT ON PURPOSE: a classic file from our own origin, so the page's content policy (`script-src 'self'`
   plus pinned hashes) stays exactly as it is.

   WHAT IT DOES. For each launch, in the order Chrome keeps them (the plain start of the app comes first, the link after
   it), it goes to the address ONLY when it is an address of THIS origin whose first path segment is one the app's front door
   opens (PLACES: the link screens, `/app/`, a machine's `/d/…` and `/settings`; a test pins the list to the `/app/ 200` lines of
   `public/_redirects`, so a new page cannot be forgotten): never the front page
   itself (`/`, with or without a query: a launch of `/` must not loop), never another origin,
   never `javascript:` or `data:` (their origin is opaque, so it never equals ours), never anything that is not an address.
   `location.replace`, so Back does not return to a page that only forwards. The latest link wins (a later replace
   supersedes an earlier one). The part after `#` is never read, logged or stored here: it goes straight into the new
   address, where `arrival.js` takes it. A browser without `launchQueue` (Firefox, Safari) is left alone.

   Classic and ES5-shaped (like arrival.js) because nothing transpiles it. */

(function () {
  var PLACES = ['pair', 'start', 'join', 'get', 'registry', 'shared', 'app', 'd', 'settings']; // = the `/app/ 200` lines of public/_redirects
  try {
    var queue = window.launchQueue;
    if (!queue || typeof queue.setConsumer !== 'function') return;
    queue.setConsumer(function (params) {
      try {
        var target = params && params.targetURL;
        if (typeof target !== 'string' || target === '') return;
        var url = new URL(target);
        if (url.origin !== window.location.origin) return;
        if (url.pathname.indexOf('//') === 0) return; // `//host/…` is another host to the address bar
        // Only what the app's front door already opens: the link screens (arrival.js's own list), the app and a machine's pages.
        var first = url.pathname.split('/')[1];
        if (PLACES.indexOf(first) < 0) return; // `/` itself is not one: no loop
        window.location.replace(url.pathname + url.search + url.hash);
      } catch (error) {
        /* a launch that cannot be read is no launch */
      }
    });
  } catch (error) {
    /* a queue that refuses a consumer leaves the page as it was */
  }
})();
