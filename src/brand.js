// The VectorBench mark: a pulsar's hot core with its two beams. One source for
// the header wordmark, favicon.svg and every raster icon.

const glyph = `
  <defs>
    <radialGradient id="vb-halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#f6f9ff"/>
      <stop offset="0.16" stop-color="#a9c8ff" stop-opacity="0.85"/>
      <stop offset="0.5" stop-color="#3d5bff" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#3d5bff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="vb-beam" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#f6f9ff"/>
      <stop offset="0.45" stop-color="#a9c8ff" stop-opacity="0.7"/>
      <stop offset="1" stop-color="#a9c8ff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <g transform="rotate(-36 32 32)">
    <path id="vb-ray" d="M32 30.9 62 27v10L32 33.1z" fill="url(#vb-beam)"/>
    <use href="#vb-ray" transform="rotate(180 32 32)"/>
  </g>
  <circle cx="32" cy="32" r="14" fill="url(#vb-halo)"/>
  <circle cx="32" cy="32" r="3.4" fill="#f6f9ff"/>
`;

/**
 * @param {{ tile?: 'rounded' | 'square' | false, scale?: number, attrs?: string }} options
 *   tile: black backing; 'square' for platforms that apply their own mask.
 *   scale: glyph size inside the tile, for icon safe zones.
 */
export function markSvg({ tile = false, scale = 1, attrs = '' } = {}) {
  const backing =
    tile === 'rounded' ? '<rect width="64" height="64" rx="14" fill="#000"/>' :
    tile === 'square' ? '<rect width="64" height="64" fill="#000"/>' : '';
  const offset = 32 * (1 - scale);
  const body = scale === 1 ? glyph : `<g transform="translate(${offset} ${offset}) scale(${scale})">${glyph}</g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" ${attrs}>${backing}${body}</svg>`
    .replace(/\s*\n\s*/g, '');
}
