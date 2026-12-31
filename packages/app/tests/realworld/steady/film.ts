/** Films a page through the browser's own screencast and lays chosen moments side by side in one picture. */
import { writeFile } from 'node:fs/promises';
import type { CDPSession, Page } from 'playwright-core';

interface Shot {
  readonly at: number;
  readonly data: string;
}

export class Film {
  readonly #shots: Shot[] = [];
  #zero = Date.now();
  constructor(private readonly cdp: CDPSession) {
    cdp.on('Page.screencastFrame', frame => {
      this.#shots.push({ at: Date.now() - this.#zero, data: frame.data });
      void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined);
    });
  }
  async start(maxHeight: number): Promise<void> {
    this.#shots.length = 0;
    this.#zero = Date.now();
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxHeight, everyNthFrame: 1 });
  }
  /** From here on the moments are counted. What was filmed before stays as the picture "before". */
  mark(): void {
    const now = Date.now();
    const shift = now - this.#zero;
    for (const [index, shot] of this.#shots.entries()) this.#shots[index] = { ...shot, at: shot.at - shift };
    this.#zero = now;
  }
  async stop(): Promise<void> {
    await this.cdp.send('Page.stopScreencast').catch(() => undefined);
  }
  /** The frame on screen at each moment (a frame stands until the next one), drawn as one sheet. */
  async sheet(page: Page, moments: readonly number[], file: string): Promise<void> {
    const cells = moments.flatMap(at => {
      const on = this.#shots.filter(shot => shot.at <= at).at(-1);
      return on === undefined ? [] : [{ at, data: on.data }];
    });
    if (cells.length === 0) return;
    const html = `<body style="margin:8px;display:flex;gap:8px;background:#777;font:14px sans-serif;width:max-content">${cells
      .map(
        cell =>
          `<figure style="margin:0"><figcaption style="color:#fff;padding:2px">${cell.at < 0 ? 'before' : `${cell.at} ms`}</figcaption><img src="data:image/jpeg;base64,${cell.data}"></figure>`,
      )
      .join('')}</body>`;
    await page.setContent(html);
    await page.waitForFunction(() => [...document.images].every(image => image.complete));
    await writeFile(file, await page.locator('body').screenshot({ type: 'jpeg', quality: 75 }));
  }
}
