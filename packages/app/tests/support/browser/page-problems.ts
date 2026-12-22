import type { Page } from 'playwright-core';

/** The failed dev socket of a scene server's Vite client: `WebSocket connection to 'ws://127.0.0.1:<port>/?token=<vite token>' failed`. */
const VITE_DEV_SOCKET = /^WebSocket connection to 'ws:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+' failed/u;
/** The same client's own summary of it. */
const VITE_DEV_SUMMARY = /^\[vite\] failed to connect to websocket\./u;

/**
 * Everything a page did wrong while a case ran, as sentences: an uncaught error, a console error, a request the server
 * answered 4xx/5xx (named by its URL). The only things left out are the two lines a scene server's own Vite client prints
 * about ITS dev socket (exact shape, on 127.0.0.1 with Vite's `?token=`); the app's own broken connection has another
 * address and still counts. Read the returned array when the case ends.
 */
export const watchPageProblems = (tab: Page): string[] => {
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(`uncaught: ${error.message}`));
  tab.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // A failed load names no URL in its text: the response listener below names it instead.
    if (text.startsWith('Failed to load resource')) return;
    if (VITE_DEV_SOCKET.test(text) || VITE_DEV_SUMMARY.test(text)) return;
    problems.push(`console: ${text}`);
  });
  tab.on('response', response => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  return problems;
};
