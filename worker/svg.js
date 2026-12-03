// Checks a drawing before it is stored. Drawings are only ever shown through
// <img>, where the browser runs no script and loads nothing external, and the
// file itself is served with a locked-down Content-Security-Policy. This is
// the third layer: refuse anything that has no business in a static drawing,
// because the file may also be opened on its own, downloaded, or pasted into
// a web page.
//
// It is not an XML parser. It reads the text the way the most forgiving
// reader would (an HTML parser, with character references and CSS escapes
// decoded) and checks every part of it, comments and CDATA included, so
// nothing depends on guessing which parts a browser will treat as markup.
//
// Pure functions: also used by scripts/arena.mjs under Node.

export const MAX_SVG_BYTES = 200 * 1024;

export class SvgError extends Error {}

const refused = (what) => new SvgError(`The SVG contains ${what}, which isn’t allowed. Remove it and try again.`);
const notSvg = () => new SvgError('That isn’t an SVG. It needs to start with <svg and end with </svg>.');

// Everything a drawing can be built from. Any other element is refused, so
// there is no list of dangerous ones to keep up to date.
const ELEMENTS = new Map(
  [
    'svg', 'g', 'defs', 'symbol', 'use', 'switch', 'view', 'title', 'desc', 'metadata', 'style',
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image',
    'text', 'tspan', 'textPath',
    'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker',
    'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
    'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood',
    'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feImage', 'feMerge', 'feMergeNode',
    'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
    'animate', 'animateTransform', 'animateMotion', 'mpath', 'set',
  ].map((name) => [name.toLowerCase(), name]),
);

// The usual suspects get named, whatever prefix or case they arrive in.
const KNOWN_BAD = [
  [/^script$/, 'a <script> element'],
  [/^foreignobject$/, 'a <foreignObject> element'],
  [/^(iframe|embed|object|audio|video|canvas|handler|listener)$/, 'an embedded-content element'],
  [/^a$/, 'a link'],
];

// Looked for anywhere in the text, as written and again once decoded.
const FORBIDDEN = [
  [/<\s*script\b/i, 'a <script> element'],
  [/<\s*foreignObject\b/i, 'a <foreignObject> element'],
  [/<\s*(iframe|embed|object|audio|video|canvas|handler|listener)\b/i, 'an embedded-content element'],
  [/<!ENTITY/i, 'an entity declaration'],
  [/<!(?!--|\[CDATA\[)/, 'a DOCTYPE or other declaration inside the SVG'],
  [/<\?/, 'a processing instruction'],
  // A handler can follow a space, a slash or a closing quote: <rect/onclick=…>.
  [/(?:^|[^\w.:-])on[a-z]+\s*=/i, 'an event handler attribute'],
  [/\bxml:base\b/i, 'an xml:base attribute'],
  [/@import/i, 'a CSS @import'],
  // The two CSS functions besides url() that take an address as a plain string.
  [/image-set\s*\(|\bsrc\(/i, 'a CSS image-set() or src()'],
  [/expression\(/i, 'a CSS expression'],
  [/-moz-binding|(?:^|[^\w-])behavior\s*:\s*(?:url\(|["']?#)/i, 'a CSS behavior binding'],
];
const SCRIPT_LINK = /(?:java|vb|live)script:/i;

// What an entity in a DOCTYPE can smuggle in is cut away with the DOCTYPE,
// but say so rather than store a drawing with holes in it.
const DECLARATION = /<!(?:ENTITY|ATTLIST)/i;
const UNDEFINED_ENTITY = /&(?!(?:amp|lt|gt|quot|apos);)[A-Za-z][A-Za-z0-9]*;/;

// XML allows tab and newline and no other control character. Half a
// surrogate pair has no place either.
const CONTROL = /[\0-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]|\p{Cs}/u;

// A link may point inside the file or hold an inline bitmap. Nothing else:
// this is a list of what is allowed, so there is no scheme to forget. No
// quotes, = or brackets in a fragment either: a decoy like x='href="#' would
// otherwise read as one long harmless link that swallows the real one after it.
const SAME_FILE = /^#[^"'=<>()\\]*$/;
const INLINE_BITMAP = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]*=*$/i;
const allowedTarget = (target) => SAME_FILE.test(target) || INLINE_BITMAP.test(target);

const VALUE = String.raw`\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))`;
// href under any prefix (xlink:href, x:href), and src.
const REFERENCE = new RegExp(String.raw`\b(?:href|src)${VALUE}`, 'gi');
// Which attribute an <animate> or <set> rewrites while the drawing plays.
const ANIMATED = new RegExp(String.raw`\battributeName${VALUE}`, 'gi');
// The last branch catches a url( that isn't followed by anything well formed.
const CSS_URL = /url\(\s*(?:(["'])([^"']*)\1|([^"'()\s]*))\s*\)|url\(/gi;

// The few HTML names that can spell out a link or a style rule. XML itself
// only knows the first five.
const NAMED_REFERENCES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  colon: ':', tab: '\t', newline: '\n', lpar: '(', rpar: ')', sol: '/', bsol: '\\',
  commat: '@', equals: '=', num: '#', period: '.', semi: ';', hyphen: '-', dash: '-',
};

const character = (code) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD');

/** &#106; &#x6A; &colon; and friends, read as a browser reads them. */
function decodeReferences(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));?/gi, (whole, hex, decimal, name) => {
    if (name) return NAMED_REFERENCES[name.toLowerCase()] ?? whole;
    return character(hex ? parseInt(hex, 16) : parseInt(decimal, 10));
  });
}

/** CSS escapes: u\72l( is url( and @\69mport is @import. */
function decodeCss(text) {
  return text.replace(/\\(?:([0-9a-f]{1,6})[ \t\n\f]?|\n|([^]))/gi, (whole, hex, literal) =>
    hex ? character(parseInt(hex, 16)) : (literal ?? ''));
}

// Browsers drop tabs, newlines and stray control characters from a link
// before reading its scheme, so "java&#9;script:" still runs.
const squash = (text) => text.replace(/[\s\0-\x20\x7F]+/g, '');

/** The values given to an attribute, decoded and squashed. */
function* valuesOf(attribute, svg) {
  for (const match of svg.matchAll(attribute)) yield squash(decodeReferences(match[1] ?? match[2] ?? match[3]));
}

/**
 * The text with every comment and CDATA section spaced out, so a </svg>
 * written inside one can't be taken for the end of the drawing. Same length
 * as the input, so positions carry over.
 */
function withoutAsides(text) {
  const opening = /<!--|<!\[CDATA\[/g;
  let out = '';
  let from = 0;
  for (let open; (open = opening.exec(text)); ) {
    const closing = open[0] === '<!--' ? '-->' : ']]>';
    const close = text.indexOf(closing, opening.lastIndex);
    if (close === -1) throw new SvgError('The SVG has a comment or CDATA section that is never closed.');
    const end = close + closing.length;
    out += text.slice(from, open.index) + ' '.repeat(end - open.index);
    from = opening.lastIndex = end;
  }
  return out + text.slice(from);
}

/** Where the tag that opens at `from` ends, minding quoted values. -1 if it never does. */
function tagEnd(text, from) {
  let quote = '';
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return at;
    }
  }
  return -1;
}

/**
 * Finds the drawing in what was pasted: from the first <svg to the </svg>
 * that closes it, counting nested ones. Models wrap their answer in prose and
 * code fences, and whatever sits outside the drawing is left behind.
 */
function findDrawing(input) {
  const plain = withoutAsides(input);
  const start = plain.search(/<svg[\s>/]/i);
  if (start === -1) throw notSvg();

  const edge = /<svg(?=[\s>/])|<\/svg\s*>/gi;
  edge.lastIndex = start;
  let depth = 0;
  let rootEnd = -1;
  let end = -1;
  for (let match; end === -1 && (match = edge.exec(plain)); ) {
    if (match[0][1] === '/') {
      depth -= 1;
      if (depth === 0) end = edge.lastIndex;
      continue;
    }
    const close = tagEnd(plain, match.index);
    if (close === -1) throw notSvg();
    if (match.index === start) rootEnd = close;
    edge.lastIndex = close + 1;
    if (plain[close - 1] !== '/') depth += 1;
    else if (depth === 0) throw new SvgError('That SVG is empty.');
  }
  if (end === -1) throw notSvg();
  // A stray </svg> further on means the tags don't pair up the way they look.
  if (/<\/svg[\s>]/i.test(plain.slice(end))) {
    throw new SvgError('There is more than one </svg> at the end. Paste one complete SVG.');
  }
  return { start, end, rootEnd: rootEnd - start, plain: plain.slice(start, end) };
}

/**
 * Returns the drawing ready to store, or throws SvgError with a sentence that
 * can be shown to the person who submitted it. `maxBytes` is raised only by
 * the owner's import, for a drawing let in over the limit on purpose.
 */
// How many copies of its parts a drawing may ask the browser to draw. Each
// <use>, and each url(#…) in an attribute, a style or an animation value,
// counts what it points at, and what that points at in turn; a marker is
// drawn once per vertex of the shape that names it. A few kilobytes of
// nested references can otherwise ask for billions and freeze the viewer's
// tab, even seconds after it loads (a <set> that switches a marker on).
// The most in the collection on 1 December 2026 was about 62,000.
export const MAX_COPIES = 200_000;
// A tag never spans another '<' (XML allows none in a value), which keeps
// each attempt to the next tag and the whole scan linear.
const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:[^<>"']|"[^"<]*"|'[^'<]*')*?)(\/?)>/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const LOCAL = /url\(\s*["']?\s*#([^"')\s]*)|^\s*#(\S*)\s*$/g;

/** The copies of its own parts a drawing asks for (MAX_COPIES); Infinity past the limit or too deep to follow. */
export function copies(plain) {
  const holds = new Map(); // id → [target, times] for it and everything inside it
  const open = [{ id: null, refs: [], vertices: 1 }];
  const shut = (frame) => {
    if (frame.id) holds.set(frame.id, frame.refs);
    for (const ref of frame.refs) open.at(-1).refs.push(ref);
  };
  for (const [, end, name, attributes, empty] of plain.matchAll(TAG)) {
    if (end) {
      if (open.length > 1) shut(open.pop());
      continue;
    }
    const frame = { id: null, refs: [], vertices: 1 };
    const said = [];
    for (const [, attribute, a, b] of attributes.matchAll(ATTRIBUTE)) {
      const value = decodeCss(decodeReferences(a ?? b));
      if (attribute === 'id') frame.id = value.trim();
      else if (attribute === 'd' || attribute === 'points') {
        frame.vertices = Math.max(1, Math.ceil((value.match(/\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).length / 2));
      } else if (!/(?:^|:)href$/.test(attribute) || name === 'use') said.push(value);
    }
    const marker = /marker/i.test(decodeCss(decodeReferences(attributes)));
    for (const value of said) {
      for (const [, url, bare] of value.matchAll(LOCAL)) {
        const target = (url ?? bare ?? '').trim();
        // An <animate> or <set> puts its value on the shape it sits in.
        if (target) frame.refs.push([target, marker ? (/^(?:set|animate)$/.test(name) ? open.at(-1).vertices : frame.vertices) : 1]);
      }
    }
    if (empty) shut(frame);
    else open.push(frame);
  }
  while (open.length > 1) shut(open.pop());

  const known = new Map();
  const visiting = new Set();
  const cost = (id) => {
    if (known.has(id)) return known.get(id);
    if (visiting.has(id) || !holds.has(id)) return 0; // a loop or a missing target draws nothing
    visiting.add(id);
    let n = 1;
    for (const [target, times] of holds.get(id)) if ((n += times * cost(target)) > MAX_COPIES) break;
    visiting.delete(id);
    known.set(id, n);
    return n;
  };
  let total = 0;
  try {
    for (const [target, times] of open[0].refs) if ((total += times * cost(target)) > MAX_COPIES) break;
  } catch (error) {
    if (error instanceof RangeError) return Infinity; // a chain of references too deep to follow
    throw error;
  }
  return total;
}

export function cleanSvg(input, { maxBytes = MAX_SVG_BYTES } = {}) {
  if (typeof input !== 'string') throw new SvgError('Paste the SVG code.');
  input = input.replace(/\r\n?/g, '\n');

  const { start, end, rootEnd, plain } = findDrawing(input);
  let svg = input.slice(start, end);

  const bytes = new TextEncoder().encode(svg).length;
  if (bytes > maxBytes) {
    throw new SvgError(`That SVG is ${Math.ceil(bytes / 1024)} KB. The limit is ${Math.floor(maxBytes / 1024)} KB.`);
  }
  if (CONTROL.test(svg)) {
    throw new SvgError('The SVG contains control characters, which SVG doesn’t allow. Remove them and try again.');
  }
  if (DECLARATION.test(input.slice(0, start))) throw refused('a DOCTYPE that declares entities or attributes');

  // Three readings of the same text: as written, with character references
  // decoded, and with CSS escapes decoded too.
  const decoded = decodeReferences(svg);
  const css = decodeCss(decoded);
  for (const [pattern, what] of FORBIDDEN) {
    if ([svg, decoded, css].some((reading) => pattern.test(reading))) throw refused(what);
  }
  if (SCRIPT_LINK.test(squash(decoded)) || SCRIPT_LINK.test(squash(css))) throw refused('a javascript: link');

  for (const [, name] of svg.matchAll(/<\/?([a-z_:\u0080-\uFFFF][^\s/>]*)/gi)) {
    const plainName = name.toLowerCase();
    const local = plainName.slice(plainName.lastIndexOf(':') + 1);
    const bad = KNOWN_BAD.find(([pattern]) => pattern.test(local));
    if (bad) throw refused(bad[1]);
    const proper = ELEMENTS.get(plainName);
    if (proper === name) continue;
    if (proper) throw new SvgError(`The SVG has a <${name}> tag. SVG is case-sensitive, so it has to be written <${proper}>.`);
    // Only echo a name back if it is nothing but a name.
    throw refused(/^[\w:.-]{1,40}$/.test(name) ? `a <${name}> element` : 'an element that isn’t part of SVG');
  }

  for (const target of valuesOf(REFERENCE, svg)) {
    if (target && !allowedTarget(target)) {
      throw new SvgError('The SVG links to something outside the file. Everything it uses has to be inside the SVG.');
    }
  }
  // An animation can rewrite a link or a handler after this check has passed.
  for (const attribute of valuesOf(ANIMATED, svg)) {
    if (!/^[\w:.-]*$/.test(attribute) || /href$|^on/i.test(attribute)) {
      throw refused('an animation that rewrites a link or an event handler');
    }
  }
  for (const reading of [decoded, css]) {
    for (const match of reading.matchAll(CSS_URL)) {
      if (!allowedTarget(squash(match[2] ?? match[3] ?? ''))) {
        throw new SvgError('The SVG’s styles load something outside the file. Everything it uses has to be inside the SVG.');
      }
    }
  }

  if (copies(plain.slice(start, end)) > MAX_COPIES) {
    throw refused('more nested copies (<use>, markers, masks or clip paths) than a browser can draw');
  }

  // An entity XML doesn't define stops the whole drawing from rendering.
  const entity = plain.match(UNDEFINED_ENTITY);
  if (entity) {
    throw new SvgError(`The SVG uses ${entity[0]}, which SVG doesn’t define. Write the character itself instead.`);
  }

  // The root tag needs a namespace to render as an image, and a viewBox to
  // scale into the frame. Models often leave out one or both.
  let root = svg.slice(0, rootEnd);
  if (!/\sxmlns\s*=/.test(root)) root += ' xmlns="http://www.w3.org/2000/svg"';
  if (/\bxlink:/.test(svg) && !/\sxmlns:xlink\s*=/.test(root)) root += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
  if (!/\sviewBox\s*=/i.test(root)) {
    const width = root.match(/\swidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
    const height = root.match(/\sheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
    if (width && height) root += ` viewBox="0 0 ${Number(width[1])} ${Number(height[1])}"`;
  }
  svg = root + svg.slice(rootEnd);

  return { svg, bytes: new TextEncoder().encode(svg).length };
}
