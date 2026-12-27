/*
 * The ferrets answer a touch. Each ferret picture on the landing page and on the get-started page keeps its own small life
 * inside its svg (ears, blink, breathing, bobbing: `scripts/ferret-motion.ts`); this file adds the ANSWER: a click, a tap, or
 * Enter and Space on the big one makes its ears twitch, an eye blink or a free paw wave (never the whole ferret), in a small
 * bubble. The sleeping one opens its eyes.
 *
 * Rules it keeps: a ferret that is not touched costs nothing; under "reduce motion" nothing moves and the answer is the bubble
 * alone; it never covers a link or a button, because the bubble takes no pointer. It reads the page, writes `textContent` and
 * an image address on the page's own pictures only, and asks nothing of any other address.
 */
(function () {
  'use strict';
  var SELECTOR = '.pop, .sf, .perch, .big, .mess > img, .hero-ferret, .sc .fe';
  var WORDS = [
    'Squeak!',
    'Hi!',
    'Boop!',
    'Got a job?',
    'Psst, I am working.',
    'Tea break?',
    'Almost done!',
    'Hello, you.',
  ];
  var turn = 0;
  var bubbles = [];
  var reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function say(el, text) {
    var rect = el.getBoundingClientRect();
    var bubble = document.createElement('div');
    bubble.className = 'fy-say';
    bubble.setAttribute('role', 'status');
    bubble.textContent = text;
    document.body.appendChild(bubble);
    var half = bubble.offsetWidth / 2;
    var x = Math.min(Math.max(rect.left + rect.width / 2, half + 8), document.documentElement.clientWidth - half - 8);
    bubble.style.left = x + window.scrollX + 'px';
    bubble.style.top = rect.top + rect.height * 0.12 + window.scrollY + 'px';
    bubbles.push(bubble);
    while (bubbles.length > 4) {
      var old = bubbles.shift();
      if (old.parentNode) old.parentNode.removeChild(old);
    }
    window.setTimeout(function () {
      if (bubble.parentNode) bubble.parentNode.removeChild(bubble);
      var at = bubbles.indexOf(bubble);
      if (at >= 0) bubbles.splice(at, 1);
    }, 2100);
  }

  var tapped = new WeakMap();
  var sleeping = new WeakMap();

  /** The picture a touch swaps in: the same ferret, whose ears twitch, an eye blinks and a free paw waves, once. */
  function tapSrc(src) {
    return src.replace(/\.svg(#.*)?$/, '-tap.svg');
  }

  /** Swap to the touched picture once it is ready, so there is no blank frame, and back when its one move is over. */
  function playTap(img, src, ms) {
    var next = tapSrc(src);
    var probe = new Image();
    probe.src = next;
    var show = function () {
      if (tapped.has(img)) return;
      tapped.set(img, src);
      img.setAttribute('src', next);
      window.setTimeout(function () {
        if (img.getAttribute('src') === next) img.setAttribute('src', src);
        tapped.delete(img);
      }, ms);
    };
    if (probe.decode) probe.decode().then(show, show);
    else show();
  }

  function wake(img) {
    var asleep = img.getAttribute('src');
    if (!asleep || asleep.indexOf('f-sleep-') < 0 || sleeping.has(img)) return false;
    sleeping.set(img, asleep);
    img.setAttribute('src', '/landing/f-think-cinnamon.svg');
    window.setTimeout(function () {
      img.setAttribute('src', asleep);
      sleeping.delete(img);
    }, 9000);
    return true;
  }

  /**
   * A touch answers with the ferret's OWN parts: both ears twitch, an eye blinks, a free paw waves. The whole ferret never
   * jumps, turns or steps. The sleeping one opens its eyes (a thinking picture) and twitches an ear.
   */
  function answer(el) {
    var img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (img && wake(img)) {
      say(el, 'Mm? I am up!');
      if (!reduced.matches) playTap(img, '/landing/f-think-cinnamon.svg', 1300);
      return;
    }
    var n = turn++;
    say(el, WORDS[(n * 3 + 1) % WORDS.length]);
    if (reduced.matches || !img) return;
    var src = tapped.get(img) || img.getAttribute('src');
    if (src && src.indexOf('.svg') > 0 && src.indexOf('-tap.svg') < 0) playTap(img, src, 1800);
  }

  function target(node) {
    return node && node.closest ? node.closest(SELECTOR) : null;
  }

  document.addEventListener('click', function (event) {
    var el = target(event.target);
    if (el) answer(el);
  });

  var big = document.querySelector('.pop[data-big]');
  if (big) {
    big.setAttribute('tabindex', '0');
    big.setAttribute('role', 'button');
    big.setAttribute('aria-label', 'Say hi to the big ferret');
    big.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        answer(big);
      }
    });
  }

  // Get the awake picture ready before it is needed, once the page is idle.
  var ready = function () {
    new Image().src = '/landing/f-think-cinnamon.svg';
  };
  if (window.requestIdleCallback) window.requestIdleCallback(ready);
  else window.setTimeout(ready, 2500);

  // A scene with a "Watch it again" button plays once when it comes into view, and again on the button.
  document.querySelectorAll('.sc [data-replay]').forEach(function (button) {
    var scene = button.closest('.sc');
    if (!scene || reduced.matches) return;
    button.hidden = false;
    button.addEventListener('click', function () {
      scene.classList.remove('run');
      void scene.offsetWidth;
      scene.classList.add('run');
    });
  });
  // Every other scene of the chapters plays once when it comes into view (class "run"); nothing plays under reduced motion.
  var scenes = document.querySelectorAll('.sc, .u-flow, .u-pack');
  if (scenes.length && window.IntersectionObserver && !reduced.matches) {
    var watcher = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) {
            e.target.classList.add('run');
            watcher.unobserve(e.target);
          }
        });
      },
      { threshold: 0.35 },
    );
    scenes.forEach(function (scene) {
      watcher.observe(scene);
    });
  }
  // One program at a time on a phone (segment 1): a press switches the terminal; the chat below stays the same. No timer.
  document.querySelectorAll('.u-switch').forEach(function (bar) {
    var flow = bar.parentNode.querySelector('.u-flow');
    if (!flow) return;
    flow.setAttribute('data-show', 'claude');
    bar.removeAttribute('hidden');
    bar.querySelectorAll('button').forEach(function (button) {
      button.addEventListener('click', function () {
        flow.setAttribute('data-show', button.getAttribute('data-show'));
        bar.querySelectorAll('button').forEach(function (other) {
          other.setAttribute('aria-pressed', other === button ? 'true' : 'false');
        });
      });
    });
  });
})();

// One-screen parts: the feature names are tabs that switch the scene. No timer; without this file the first scene stays.
(() => {
  document.querySelectorAll('.part').forEach(part => {
    const tabs = Array.from(part.querySelectorAll('.names [role="tab"]'));
    const scenes = Array.from(part.querySelectorAll('.scene'));
    if (!tabs.length || tabs.length !== scenes.length) return;
    part.setAttribute('data-js', '');
    const show = i => {
      tabs.forEach((t, k) => {
        t.setAttribute('aria-selected', String(k === i));
        t.tabIndex = k === i ? 0 : -1;
      });
      scenes.forEach((s, k) => (k === i ? s.setAttribute('data-on', '') : s.removeAttribute('data-on')));
      // On a phone the feature names scroll sideways: the chosen one is brought in whole (16 px of room at each edge).
      const strip = tabs[i].closest('.names');
      if (strip && strip.scrollWidth > strip.clientWidth) {
        const item = tabs[i].closest('li') || tabs[i];
        const s = strip.getBoundingClientRect();
        const r = item.getBoundingClientRect();
        // The row snaps to the start of a name: to land on one, put the chosen name at the start (16 px from the edge); a name that cannot reach it stands at the end.
        if (r.left < s.left + 15 || r.right > s.right - 15)
          strip.scrollTo({ left: strip.scrollLeft + r.left - (s.left + 16), behavior: 'instant' });
      }
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => show(i));
      t.addEventListener('keydown', e => {
        const d =
          e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const n = (i + d + tabs.length) % tabs.length;
        show(n);
        tabs[n].focus();
      });
    });
  });
})();

// Part 1, scene 1: the Claude Code | Codex switch (one program at a time).
(() => {
  document.querySelectorAll('.scene.pairs').forEach(scene => {
    const buttons = Array.from(scene.querySelectorAll('.pairsw button'));
    buttons.forEach(btn =>
      btn.addEventListener('click', () => {
        scene.setAttribute('data-show', btn.dataset.k ?? 'claude');
        buttons.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      }),
    );
  });
})();
