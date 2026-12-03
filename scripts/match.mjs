// Checks that a piece of SVG code really is the drawing shown in an X post:
// renders the code in Chrome and compares it with the picture attached to
// the post. Used before a drawing with a post is let into the arena
// (scripts/arena.mjs), so nobody can pair someone's post with different code.
//
// "The same" can't mean identical bytes: X re-compresses pictures, people
// export at different sizes and on different backgrounds, and some post a
// screenshot with the drawing somewhere inside it. So the check first finds
// where the drawing sits in the picture, then asks one strict question of
// the two aligned images: is any region a different colour? A recoloured,
// moved, added or removed shape shows up as a changed region; compression
// noise and soft edges don't. PASS was set by measuring the fixture drawings
// (see test/match.test.mjs for the cases it has to tell apart).

import { chromium } from 'playwright-core';

// changed: the most of the picture, as a fraction, that may differ in colour.
// structure: the least the two may agree in overall structure (SSIM).
export const PASS = { changed: 0.002, structure: 0.8 };

/** X's embed data for a post: the same public endpoint its own embed widget reads. */
export async function postPictures(id) {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const response = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${token}&lang=en`);
  if (!response.ok) throw new Error(`X didn't return the post's pictures (${response.status}).`);
  const data = await response.json();
  return (data.mediaDetails ?? []).filter((media) => media.type === 'photo').map((media) => media.media_url_https);
}

/** Downloads a picture, largest size X will serve. */
export async function download(url) {
  const full = /pbs\.twimg\.com\/media\//.test(url) && !url.includes('name=') ? `${url}${url.includes('?') ? '&' : '?'}name=large` : url;
  const response = await fetch(full);
  if (!response.ok) throw new Error(`Couldn't download ${url} (${response.status}).`);
  return { bytes: Buffer.from(await response.arrayBuffer()), type: response.headers.get('content-type') ?? 'image/jpeg' };
}

/** Runs in the page. Returns { changed, structure, placed } for the best line-up found. */
async function compareInPage({ svg, pictures }) {
  const FINE = 256; // long side of the final comparison
  const COARSE = 96; // long side while searching for the drawing in the picture
  const LIMIT = 40; // a channel has to differ by more than this (of 255) to count as changed

  const load = (src) =>
    new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('undecodable'));
      image.src = src;
    });
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const pixels = (c) => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;

  /** The drawing at w x h on a backdrop, as pixels. */
  function drawn(drawing, w, h, backdrop) {
    const c = canvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(drawing, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  }

  /** A region of the picture (in its own pixels, may be fractional) at w x h, as pixels. */
  function region(picture, box, w, h) {
    const c = canvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(picture, box.x, box.y, box.w, box.h, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  }

  /** Mean channel difference between two same-size pixel arrays, 0..255. */
  function difference(a, b) {
    let sum = 0;
    for (let p = 0; p < a.length; p += 4) sum += Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2]);
    return sum / ((a.length / 4) * 3);
  }

  /** 3x3 average, to take out compression speckle before looking for changed regions. */
  function soften(d, w, h) {
    const out = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, n = 0;
        for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
          for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
            const p = (j * w + i) * 4;
            r += d[p]; g += d[p + 1]; b += d[p + 2]; n++;
          }
        }
        const q = (y * w + x) * 3;
        out[q] = r / n; out[q + 1] = g / n; out[q + 2] = b / n;
      }
    }
    return out;
  }

  /** Share of pixels in `a` with no similar-coloured pixel within `reach` of the same spot in `b`. */
  function unmatched(a, b, w, h, reach) {
    let count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = (y * w + x) * 3;
        let found = false;
        for (let j = Math.max(0, y - reach); j <= Math.min(h - 1, y + reach) && !found; j++) {
          for (let i = Math.max(0, x - reach); i <= Math.min(w - 1, x + reach); i++) {
            const r = (j * w + i) * 3;
            if (Math.abs(a[q] - b[r]) <= LIMIT && Math.abs(a[q + 1] - b[r + 1]) <= LIMIT && Math.abs(a[q + 2] - b[r + 2]) <= LIMIT) {
              found = true;
              break;
            }
          }
        }
        if (!found) count++;
      }
    }
    return count / (w * h);
  }

  /** Mean SSIM over 8x8 blocks of brightness. */
  function structure(a, b, w, h) {
    const la = new Float32Array(w * h), lb = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      la[i] = 0.299 * a[i * 4] + 0.587 * a[i * 4 + 1] + 0.114 * a[i * 4 + 2];
      lb[i] = 0.299 * b[i * 4] + 0.587 * b[i * 4 + 1] + 0.114 * b[i * 4 + 2];
    }
    const C1 = 6.5025, C2 = 58.5225, B = 8;
    let total = 0, blocks = 0;
    for (let y = 0; y + B <= h; y += B) {
      for (let x = 0; x + B <= w; x += B) {
        let ma = 0, mb = 0;
        for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) { ma += la[(y + j) * w + x + i]; mb += lb[(y + j) * w + x + i]; }
        ma /= B * B; mb /= B * B;
        let va = 0, vb = 0, cov = 0;
        for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) {
          const da = la[(y + j) * w + x + i] - ma, db = lb[(y + j) * w + x + i] - mb;
          va += da * da; vb += db * db; cov += da * db;
        }
        va /= B * B - 1; vb /= B * B - 1; cov /= B * B - 1;
        total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
        blocks++;
      }
    }
    return total / blocks;
  }

  const drawing = await load(URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
  const ratio = drawing.naturalWidth / drawing.naturalHeight;
  let best = { changed: 1, structure: 0, placed: null };

  for (const source of pictures) {
    const picture = await load(source);
    const PW = picture.naturalWidth, PH = picture.naturalHeight;
    const corner = pixels(Object.assign(canvas(1, 1), {})).length && (() => {
      const c = canvas(1, 1);
      c.getContext('2d').drawImage(picture, 0, 0, 1, 1, 0, 0, 1, 1);
      return pixels(c);
    })();
    // A drawing with no background of its own was posted on some colour.
    const backdrops = ['#fff', '#000', `rgb(${corner[0]},${corner[1]},${corner[2]})`];

    /* 1. Where is the drawing in the picture? Usually it IS the picture; in a
          screenshot it sits somewhere inside. Slide a small copy over a small
          copy of the picture at a range of sizes and keep the closest fit. */
    const scale = COARSE / Math.max(PW, PH);
    const cw = Math.max(8, Math.round(PW * scale)), ch = Math.max(8, Math.round(PH * scale));
    const small = region(picture, { x: 0, y: 0, w: PW, h: PH }, cw, ch);
    // Largest size at which the drawing fits inside the picture.
    const fitW = Math.min(cw, ch * ratio), fitH = fitW / ratio;
    let found = { cost: Infinity };
    for (const backdrop of backdrops) {
      for (let k = 1; k >= 0.4; k -= 0.04) {
        const w = Math.round(fitW * k), h = Math.round(fitH * k);
        if (w < 12 || h < 12) break;
        const ours = drawn(drawing, w, h, backdrop);
        for (let oy = 0; oy + h <= ch; oy++) {
          for (let ox = 0; ox + w <= cw; ox++) {
            let sum = 0;
            // Every other pixel is plenty to rank placements.
            for (let y = 0; y < h; y += 2) {
              for (let x = 0; x < w; x += 2) {
                const p = (y * w + x) * 4, q = ((oy + y) * cw + ox + x) * 4;
                sum += Math.abs(ours[p] - small[q]) + Math.abs(ours[p + 1] - small[q + 1]) + Math.abs(ours[p + 2] - small[q + 2]);
              }
            }
            // Slightly prefer the larger placement when two are as close.
            const cost = sum / (Math.ceil(w / 2) * Math.ceil(h / 2) * 3) + (1 - k) * 0.5;
            if (cost < found.cost) found = { cost, backdrop, box: { x: ox / scale, y: oy / scale, w: w / scale, h: h / scale } };
          }
        }
      }
    }

    /* 2. Tighten that placement at full comparison size: the coarse search is
          only good to about a pixel of the small copy. */
    const W = ratio >= 1 ? FINE : Math.round(FINE * ratio), H = ratio >= 1 ? Math.round(FINE / ratio) : FINE;
    const ours = drawn(drawing, W, H, found.backdrop);
    const step = found.box.w / W; // picture pixels per comparison pixel
    let placed = { ...found.box }, closest = Infinity;
    for (const grow of [-3, -2, -1, 0, 1, 2, 3]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const box = { x: found.box.x + (dx - grow / 2) * step, y: found.box.y + (dy - grow / 2 / ratio) * step, w: found.box.w + grow * step, h: (found.box.w + grow * step) / ratio };
          if (box.x < -step || box.y < -step || box.x + box.w > PW + step || box.y + box.h > PH + step) continue;
          const cost = difference(ours, region(picture, box, W, H));
          if (cost < closest) { closest = cost; placed = box; }
        }
      }
    }

    /* 3. The strict question, both ways round so a removed shape counts as
          much as an added one. */
    const theirs = region(picture, placed, W, H);
    const a = soften(ours, W, H), b = soften(theirs, W, H);
    const result = {
      changed: Math.max(unmatched(a, b, W, H, 2), unmatched(b, a, W, H, 2)),
      structure: structure(ours, theirs, W, H),
      placed: { x: Math.round(placed.x), y: Math.round(placed.y), w: Math.round(placed.w), h: Math.round(placed.h), of: [PW, PH] },
    };
    if (result.changed < best.changed || (result.changed === best.changed && result.structure > best.structure)) best = result;
  }
  return best;
}

/** Opens Chrome once; compare as many drawings as needed; close when done. */
export async function openMatcher() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
  const page = await browser.newPage();
  return {
    /**
     * @param {string} svg cleaned SVG code
     * @param {{ bytes: Buffer, type: string }[]} pictures candidates from the post; the best match counts
     */
    async compare(svg, pictures) {
      const result = await page.evaluate(compareInPage, {
        svg,
        pictures: pictures.map((p) => `data:${p.type.split(';')[0]};base64,${p.bytes.toString('base64')}`),
      });
      return { ...result, matches: result.changed <= PASS.changed && result.structure >= PASS.structure };
    },
    close: () => browser.close(),
  };
}
