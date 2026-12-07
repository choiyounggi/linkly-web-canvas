// comparePage with stand-in captures: which capture it calls with what, that
// it compares those two results, and how blank or mismatched images fail.
import { describe, expect, it, vi } from 'vitest';
import { comparePage, decodePng, encodePng, type Captures } from './compare';
import type { Image } from './lib';

/** A `width` × `height` white image with a black square at the top left (not blank). */
function page(width: number, height: number, square = 8): Image {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < square; y++) {
    for (let x = 0; x < square; x++) data.set([0, 0, 0, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

const blank = (width: number, height: number): Image => ({
  width,
  height,
  data: new Uint8Array(width * height * 4).fill(255),
});

/** Captures returning these images, recording their calls. */
function captures(canvas: Image, app: Image) {
  const fake = {
    canvas: vi.fn(async (width: number) => {
      void width;
      return { png: encodePng(canvas), height: canvas.height };
    }),
    app: vi.fn(async (url: string, width: number, height: number) => {
      void url;
      void width;
      void height;
      return encodePng(app);
    }),
  };
  return fake satisfies Captures;
}

const where = { origin: 'http://localhost:4400', route: '/login', width: 120 };

describe('comparePage', () => {
  it('captures the canvas once and the app once at the page route, and passes the same image', async () => {
    const fake = captures(page(120, 90), page(120, 90));
    const result = await comparePage(fake, where);
    expect(fake.canvas).toHaveBeenCalledTimes(1);
    expect(fake.canvas).toHaveBeenCalledWith(120);
    expect(fake.app).toHaveBeenCalledTimes(1);
    // The app is as tall as the canvas frame, at the same width.
    expect(fake.app).toHaveBeenCalledWith('http://localhost:4400/login', 120, 90);
    expect(result).toEqual({ ok: true, diff: '0.00%', maxTile: '0.00%' });
  });

  it('compares the canvas against the app capture: a different app image fails', async () => {
    // The app's square is 40 px: 1536 more black pixels than the canvas, 14% of the image.
    const fake = captures(page(120, 90), page(120, 90, 40));
    const result = await comparePage(fake, where);
    expect(result.ok).toBe(false);
    expect(result.diff).toBe('14.22%');
    expect(result.images?.diff).toBeInstanceOf(Buffer);
    expect(decodePng(result.images?.app as Buffer)).toMatchObject({ width: 120, height: 90 });
  });

  it('fails a blank canvas or a blank app instead of comparing them', async () => {
    const both = await comparePage(captures(blank(120, 90), blank(120, 90)), where);
    expect(both).toMatchObject({ ok: false, diff: 'blank', detail: 'blank canvas, blank app' });
    const app = await comparePage(captures(page(120, 90), blank(120, 90)), where);
    expect(app).toMatchObject({ ok: false, detail: 'blank app' });
    expect(app.images?.diff).toBeUndefined();
  });

  it('fails images of different sizes, naming both', async () => {
    const result = await comparePage(captures(page(120, 90), page(120, 98)), where);
    expect(result).toMatchObject({ ok: false, maxTile: 'size' });
    expect(result.detail).toBe('size differs: canvas 120x90, app 120x98');
  });

  it('rejects when a capture fails, without calling the app capture after a canvas failure', async () => {
    const fake = captures(page(10, 10), page(10, 10));
    fake.canvas.mockRejectedValueOnce(new Error('no settled rects after 15000 ms'));
    await expect(comparePage(fake, where)).rejects.toThrow(/no settled rects/);
    expect(fake.app).not.toHaveBeenCalled();
  });
});
