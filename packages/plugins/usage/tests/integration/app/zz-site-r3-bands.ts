/** THROWAWAY (website pictures, round 3): measures the air of a picture. The ground is its top-left pixel; the air on a side is the distance
 * (in CSS px, the picture is at dpr 2) from that edge to the first pixel that is not the ground: a stray line in the air shows as a small number. */
import type { BrowserContext } from 'playwright-core';

export const air = async (ctx: BrowserContext, png: Buffer): Promise<string> => {
  const page = await ctx.newPage();
  try {
    return (await page.evaluate(async (data: string) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const at = (x: number, y: number): number[] => {
        const i = (y * c.width + x) * 4;
        return [d[i]!, d[i + 1]!, d[i + 2]!];
      };
      const ground = at(0, 0);
      const off = (p: readonly number[]): boolean =>
        Math.abs(p[0]! - ground[0]!) + Math.abs(p[1]! - ground[1]!) + Math.abs(p[2]! - ground[2]!) > 9;
      const firstRow = (from: number, step: number): number => {
        for (let y = from; y >= 0 && y < c.height; y += step)
          for (let x = 0; x < c.width; x++) if (off(at(x, y))) return y;
        return -1;
      };
      const firstCol = (from: number, step: number): number => {
        for (let x = from; x >= 0 && x < c.width; x += step)
          for (let y = 0; y < c.height; y++) if (off(at(x, y))) return x;
        return -1;
      };
      const top = firstRow(0, 1);
      const bottom = firstRow(c.height - 1, -1);
      const left = firstCol(0, 1);
      const right = firstCol(c.width - 1, -1);
      // the rows of the top and bottom air that are not the ground anywhere (a line): their count from the edge
      const lineRows = (from: number, step: number, until: number): number => {
        let n = 0;
        for (let y = from; step > 0 ? y < until : y > until; y += step) {
          let other = 0;
          for (let x = 0; x < c.width; x++) if (off(at(x, y))) other++;
          if (other > c.width / 2) n++;
        }
        return n;
      };
      return JSON.stringify({
        px: [c.width, c.height],
        ground,
        airCss: { top: top / 2, bottom: (c.height - 1 - bottom) / 2, left: left / 2, right: (c.width - 1 - right) / 2 },
        fullLinesInsideAir: { top: lineRows(0, 1, top === 0 ? 0 : Math.max(0, top - 2)), bottom: lineRows(c.height - 1, -1, bottom === c.height - 1 ? c.height - 1 : Math.min(c.height - 1, bottom + 2)) },
      });
    }, png.toString('base64'))) as string;
  } finally {
    await page.close();
  }
};
