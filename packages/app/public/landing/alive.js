/*
 * The ferrets answer a touch. Each ferret picture on the landing page and on the get-started page keeps its own small life
 * inside its svg (ears, blink, breathing, bobbing: `scripts/ferret-motion.ts`); this file adds the ANSWER: a click, a tap, or
 * Enter and Space on the big one makes it jump, nod, hop twice or step aside, in turns, in a small bubble. The sleeping one wakes up.
 *
 * Rules it keeps: it moves only `translate`, `rotate` and `opacity` (never layout, never the `transform` the page's own
 * rise and sway use); a ferret that is not clicked costs nothing; under "reduce motion" nothing moves and the answer is the
 * bubble alone; it never covers a link or a button, because the bubble takes no pointer. It reads the page, writes
 * `textContent` only, and asks nothing of any other address.
 */
(function () {
  'use strict';
  var SELECTOR = '.pop, .sf, .perch, .big, .mess > img, .hero-ferret';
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

  /** The five answers; each takes the ferret's own box so a big one and a small one both move by their own size. */
  var MOVES = [
    function (el) {
      return el.animate(
        [
          { translate: '0 0', easing: 'cubic-bezier(.2,.7,.3,1)' },
          { translate: '0 -22%', offset: 0.4, easing: 'cubic-bezier(.6,0,.8,.4)' },
          { translate: '0 0', offset: 0.75 },
          { translate: '0 -6%', offset: 0.88 },
          { translate: '0 0' },
        ],
        620,
      );
    },
    function (el) {
      return el.animate(
        [
          { rotate: '0deg' },
          { rotate: '-3deg' },
          { rotate: '3deg' },
          { rotate: '-2deg' },
          { rotate: '1deg' },
          { rotate: '0deg' },
        ],
        700,
      );
    },
    function (el) {
      return el.animate(
        [
          { translate: '0 0', easing: 'ease-out' },
          { translate: '0 -14%', offset: 0.25, easing: 'ease-in' },
          { translate: '0 0', offset: 0.5, easing: 'ease-out' },
          { translate: '0 -8%', offset: 0.75, easing: 'ease-in' },
          { translate: '0 0' },
        ],
        760,
      );
    },
    function (el) {
      return el.animate(
        [
          { translate: '0 0' },
          { translate: '-5% -9%', rotate: '-2deg', offset: 0.25 },
          { translate: '5% 0', rotate: '2deg', offset: 0.5 },
          { translate: '-3% -6%', rotate: '-1deg', offset: 0.75 },
          { translate: '0 0', rotate: '0deg' },
        ],
        780,
      );
    },
  ];

  var sleeping = new WeakMap();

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

  function answer(el) {
    var img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (img && wake(img)) {
      say(el, 'Mm? I am up!');
      if (!reduced.matches) MOVES[0](el);
      return;
    }
    var n = turn++;
    say(el, WORDS[(n * 3 + 1) % WORDS.length]);
    if (reduced.matches || !el.animate) return;
    MOVES[n % MOVES.length](el);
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

  // The swarm story plays when it comes into view, once; "Watch again" plays it again.
  var swarm = document.querySelector('.swarm .stage');
  if (swarm) {
    var play = function () {
      swarm.classList.remove('run');
      void swarm.offsetWidth;
      if (!reduced.matches) swarm.classList.add('run');
    };
    var again = document.querySelector('.swarm [data-replay]');
    if (again) {
      again.hidden = false;
      again.addEventListener('click', play);
    }
    if (window.IntersectionObserver && !reduced.matches) {
      var seen = new IntersectionObserver(
        function (entries) {
          if (
            entries.some(function (e) {
              return e.isIntersecting;
            })
          ) {
            seen.disconnect();
            play();
          }
        },
        { threshold: 0.45 },
      );
      seen.observe(swarm);
    }
  }
  // Every other scene of the chapters plays once when it comes into view (class "run"); nothing plays under reduced motion.
  var scenes = document.querySelectorAll('.sc');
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
})();
