// The sky behind the pulsar, as a long exposure through a large reflector
// records it. See src/pulsar.js for the whole scene.
//
// The map. Painted once into a map of the whole sky (and, on the full
// scene, a sharper one of the part the resting view shows): clouds of dust
// lit blue by the young stars inside them (reflection nebulae), mottled and
// drawn into strands along the galaxy's magnetic field, thinning into wisps.
// Where the dust lies in front of the stars that light it, it is seen dark
// against the rest, with crisp edges; elsewhere it glows, brightest on the
// faces turned to the stars. Behind it all, a faint band of unresolved
// starlight along the galaxy's plane, split by soft, fraying dust of its
// own. The map also keeps how much dust is in front of each point of the
// sky, for the stars to read.
//
// The stars. Tens of thousands of points coloured by their temperature (as a
// camera records it: pale, mostly white, pale yellow and pale orange, the few
// hot blue-white ones over-represented among the brightest), very many faint
// and few bright, crowded toward the galaxy's plane. Behind dust they are
// dimmed and warmed, so few show through a dark lane. Tight clusters of hot
// young stars sit inside the bright clouds and light them. The brightest
// show the four thin spikes the telescope's mirror supports put on every
// bright point, longer the brighter the star.

import { FULL_FRAME } from './gl.js';
import { TAU, DEG, STAR_SPRITE, STAR_BLUR, lights, PALETTE, rng, strips, thing, RAY } from './pulsar-common.js';

const LIGHT = lights({
  nebula: 0.5, // the dust where its stars light it fully
  rim: 0.9, // the faces of clouds and lanes turned to the stars
  glow: 0.05, // the wide faint glow round each cloud
  band: 0.016, // the galaxy's unresolved starlight
});

const SKY_PEAK = 2; // the map stores √(light / this)
const DUST_PEAK = 5; // and the dust's optical depth / this

// A direction in the sky, from how far right of the resting view's centre it
// is and how far up, in degrees.
const skyward = (right, up) => [
  Math.sin(right * DEG) * Math.cos(up * DEG),
  Math.sin(up * DEG),
  -Math.cos(right * DEG) * Math.cos(up * DEG),
];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
};
const vec3 = (v) => `vec3(${v.map((x) => x.toFixed(5)).join(', ')})`;

// The clouds of gas: [right, up, radius (all degrees), brightness]. The first
// few are composed for the resting view: a bank of cloud behind the right of
// the disc that climbs to the top of the frame, and a smaller one high on the
// left. The rest are for whoever turns the view round.
const CLOUDS = [
  [25, -5, 13, 0.72],
  [17, 9, 9, 0.55],
  [33, 12, 11, 0.45],
  [13, -15, 9, 0.45],
  [-33, 14, 9, 0.6],
  [-22, 20, 7, 0.3],
  [-75, -8, 16, 0.6],
  [95, 20, 18, 0.6],
  [150, -25, 20, 0.7],
  [-140, 30, 18, 0.55],
  [40, 62, 16, 0.45],
  [-20, -70, 18, 0.5],
];

// The young stars inside the clouds, which light them: [right, up, core
// radius (degrees), stars, how brightly they light the dust, how far their
// light reaches before it has fallen to a half (degrees)].
const CLUSTERS = [
  [23, -3, 0.45, 90, 1.0, 5],
  [15, 10, 0.35, 40, 0.75, 3.5],
  [-21, 11, 0.25, 14, 0.55, 8],
  [11, -14, 0.3, 28, 0.6, 3.5],
  [-74, -6, 0.5, 50, 0.8, 5],
  [94, 18, 0.5, 50, 0.8, 5],
  [148, -24, 0.6, 60, 0.85, 6],
  [-138, 28, 0.5, 45, 0.7, 5],
  [38, 60, 0.45, 35, 0.6, 5],
  [-22, -68, 0.5, 40, 0.6, 5],
];

// The galaxy's plane: a great circle that comes up from behind the cloud
// bank on the right and leaves the top of the frame right of the copy.
const PLANE = { pole: unit(cross(skyward(25, -5), skyward(-20, 17))), width: 5.5, rift: 1.2 };

// Value noise read from a small texture of random values. Each texel holds
// the four corners of a cell of one layer of the lattice, and the layer
// above is the texel 37 across and 17 up (after Iñigo Quilez), so each
// octave is two reads, blended at full precision: the hardware's own
// blending steps in 256ths of a texel, which on a slow octave is as coarse
// as the map's texels and would put steps in every sharp edge.
function noiseTexture(g, rand) {
  const size = 256;
  const r = Uint8Array.from({ length: size * size }, () => Math.floor(rand() * 256));
  const at = (x, y) => r[(y & 255) * size + (x & 255)];
  const data = new Uint8Array(size * size * 4);
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i += 4) {
      data[i] = at(x, y);
      data[i + 1] = at(x + 1, y);
      data[i + 2] = at(x, y + 1);
      data[i + 3] = at(x + 1, y + 1);
    }
  }
  return g.texture(size, size, { wrapS: 'repeat', wrapT: 'repeat', data });
}

// The loops' lengths come from a uniform (uOctaves: 3, 5 and 8 octaves), so
// the compiler keeps each loop as it is instead of writing its body out once
// per octave at every call: the program compiles in half the time, and its
// compiling is what holds up the first frame.
const OCTAVES = [3, 5, 8];
const NOISE_READ = /* glsl */ `
  uniform sampler2D uNoise;
  uniform vec3 uOctaves;
  // The finest noise the map being painted can hold, in cells per radian:
  // noise drawn finer than its texels would alias into jagged edges.
  uniform float uFinest;
  float noise(vec3 x) {
    vec3 p = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    ivec2 cell = ivec2(p.xy + vec2(37.0, 17.0) * p.z);
    vec4 c = mix(texelFetch(uNoise, cell & 255, 0), texelFetch(uNoise, (cell + ivec2(37, 17)) & 255, 0), f.z);
    return mix(mix(c.x, c.y, f.x), mix(c.z, c.w, f.x), f.y);
  }
  float fbmOf(vec3 p, float octaves) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (float i = 0.0; i < octaves; i += 1.0) {
      sum += amp * noise(p);
      norm += amp;
      p = p * 2.03 + 17.1;
      amp *= 0.5;
    }
    return sum / norm;
  }
  float fbm3(vec3 p) {
    return fbmOf(p, uOctaves.x);
  }
  float fbm5(vec3 p) {
    return fbmOf(p, uOctaves.y);
  }
  // Noise down to the finest the map holds, its small scales kept strong.
  // "base" is how fine its first octave is, its squeeze across the field included.
  float fbmFine(vec3 p, float base) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (float i = 0.0; i < uOctaves.z; i += 1.0) {
      if (base > uFinest && i > 0.0) break;
      base *= 2.03;
      sum += amp * noise(p);
      norm += amp;
      p = p * 2.03 + 17.1;
      amp *= 0.58;
    }
    return sum / norm;
  }
  // Thin ridges, for strands.
  float ridged(vec3 p, float base) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (float i = 0.0; i < uOctaves.z - 2.0; i += 1.0) {
      if (base > uFinest && i > 0.0) break;
      base *= 2.07;
      float n = 1.0 - abs(2.0 * noise(p) - 1.0);
      n *= n;
      sum += amp * n * n;
      norm += amp;
      p = p * 2.07 + 11.3;
      amp *= 0.62;
    }
    return sum / norm;
  }
`;

// The maps are painted the first time the sky is drawn, not when it is made,
// so that their program compiles in the background while the rest of the
// scene is built. Returns the function that paints them, once. Each map is
// [target, longitudes, latitudes (radians)].
function mapPainter(g, fragment, noise, maps) {
  const program = g.program(FULL_FRAME, fragment);
  return () => {
    const gl = g.gl;
    const into = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const viewport = gl.getParameter(gl.VIEWPORT);
    g.blend('none');
    for (const [target, lon, lat] of maps) {
      // A cell of noise at least two and a half texels across.
      const finest = target.width / (lon[1] - lon[0]) / 2.5;
      g.bind(target);
      program.use({ uNoise: noise, uOctaves: OCTAVES, uLon: lon, uLat: lat, uFinest: finest });
      g.fullFrame.draw(program);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, into);
    gl.viewport(...viewport);
    gl.deleteTexture(noise.texture);
  };
}

// The part of the sky the resting view shows on any screen, give or take the
// sway and the pointer's pull, in degrees right and up. The full scene gives
// it a map of its own about as sharp as the screen, blended into the whole
// sky's over its last few degrees.
const REGION = { right: [-56, 40], up: [-36, 22], perDegree: 26, blend: 4 };

function makeSky(g, emit, tier, rand) {
  const full = tier === 'full';
  const width = full ? 4096 : 2048;
  const map = g.target(width, width / 2, { wrapS: 'repeat' });
  const span = (range) => range.map((v) => v * DEG);
  const detail = full ? g.target((REGION.right[1] - REGION.right[0]) * REGION.perDegree, (REGION.up[1] - REGION.up[0]) * REGION.perDegree) : null;
  const noise = noiseTexture(g, rand);
  const maps = [[map, [-Math.PI, Math.PI], [-Math.PI / 2, Math.PI / 2]]];
  if (detail) maps.push([detail, span(REGION.right), span(REGION.up)]);
  const clouds = CLOUDS.map(([right, up, radius, light]) => {
    const k = 1 / (1 - Math.cos(radius * DEG));
    return `mass += ${light.toFixed(3)} * exp(-(1.0 - dot(d, ${vec3(skyward(right, up))})) * ${k.toFixed(3)});`;
  }).join('\n        ');
  const lamps = CLUSTERS.map(([right, up, , , light, reach]) => {
    const k = 2 / (reach * DEG) ** 2;
    return `{
          vec3 c = ${vec3(skyward(right, up))};
          float i = ${light.toFixed(3)} / (1.0 + (1.0 - dot(d, c)) * ${k.toFixed(2)});
          illum += i;
          toward += i * i * (c - d * dot(c, d));
        }`;
  }).join('\n        ');
  const planeK = 1 / (2 * (PLANE.width * DEG) ** 2);

  let paintNow = mapPainter(
    g,
    /* glsl */ `
      varying vec2 vUv;
      uniform vec2 uLon;
      uniform vec2 uLat;
      ${PALETTE}
      const vec3 POLE = ${vec3(PLANE.pole)};
      ${NOISE_READ}
      float hash(vec2 p) {
        p = fract(p * vec2(0.1031, 0.1030));
        p += dot(p, p.yx + 33.33);
        return fract((p.x + p.y) * p.x);
      }
      // The colour of light scattered by dust, by how bright it is: deep
      // blue where faint, paler as it brightens, white at the brightest.
      vec3 tint(float level) {
        vec3 c = mix(COBALT, AZURE, smoothstep(0.03, 0.3, level));
        c = mix(c, ICE, smoothstep(0.25, 1.0, level));
        return mix(c, WHITE, smoothstep(0.9, 2.5, level));
      }
      // Striations run along the galaxy's magnetic field, which lies in its
      // plane: noise squeezed across the plane draws them out along it.
      vec3 alongField(vec3 p, float k) {
        return p + (k - 1.0) * dot(p, POLE) * POLE;
      }
      // How much dust there is at p, where "cover" says a cloud may be: in
      // soft clumps that thin out into the dark.
      float dustAt(vec3 p, vec3 fold, float cover) {
        float big = fbm5(p * 2.2 + 0.8 * fold + 2.0);
        return smoothstep(0.35, 0.75, big + 0.65 * cover - 0.33) * smoothstep(0.0, 0.15, cover);
      }
      // An edge as crisp as the map can hold: a texel or so wide, never less.
      float crisp(float edge, float x) {
        float e = max(fwidth(x), 1e-4);
        return smoothstep(edge - e, edge + e, x);
      }
      void main() {
        float lon = mix(uLon.x, uLon.y, vUv.x);
        float lat = mix(uLat.x, uLat.y, vUv.y);
        vec3 d = vec3(sin(lon) * cos(lat), sin(lat), -cos(lon) * cos(lat));
        // A little noise, so the 8-bit steps of a dark gradient never line up.
        float grain = (hash(gl_FragCoord.xy) + hash(gl_FragCoord.yx + 71.0) - 1.0) / 255.0;

        // The galaxy's plane, and where the clouds are.
        float b = dot(d, POLE);
        float plane = exp(-b * b * ${planeK.toFixed(2)});
        float mass = 0.0;
        ${clouds}
        if (mass < 0.012 && plane < 0.02) {
          gl_FragColor = vec4(vec3(max(grain, 0.0)), 0.0);
          return;
        }

        // The light of the young stars, and which way it comes from.
        float illum = 0.06;
        vec3 toward = vec3(0.0);
        ${lamps}
        float spread = length(toward);
        toward = spread > 1e-7 ? toward / spread : vec3(0.0);

        // Billows: noise looked up through noise, twice over.
        vec3 w = vec3(fbm3(d * 1.6 + 7.0), fbm3(d * 1.6 + 19.0), fbm3(d * 1.6 + 31.0)) - 0.5;
        vec3 p = d + 0.5 * w;
        vec3 fold = vec3(fbm3(p * 5.0 + 3.0), fbm3(p * 5.0 + 13.0), fbm3(p * 5.0 + 23.0)) - 0.5;
        vec3 q = p + 0.07 * fold;

        vec3 light = vec3(0.0);
        float tau = 0.0; // the dust's optical depth, for the stars behind it

        // The band of unresolved starlight, clumped into star clouds and
        // split along its middle by dust. The dust thickens gradually, frays
        // into fingers drawn out along the field, and is opaque only in its
        // cores, so the band and its stars thin out toward it rather than
        // stopping at an edge.
        if (plane >= 0.02) {
          float clumps = fbm5(q * 3.2 + 60.0);
          float glow = plane * (0.3 + 2.4 * clumps * clumps * clumps) + 0.3 * plane * plane;
          float off = (b * 57.29578 - ${PLANE.rift.toFixed(2)}) / 2.2;
          float middle = exp(-off * off);
          float fingers = fbmFine(alongField(q, 5.0) * 6.0 + 2.0 * fold + 140.0, 30.0) - 0.5;
          float dust = fbmFine(alongField(q, 4.0) * 3.0 + 1.3 * fold + 90.0, 12.0) + 0.22 * middle - 0.1 + 0.16 * fingers;
          float rift = smoothstep(0.44, 0.66, dust);
          float core = smoothstep(0.62, 0.72, dust);
          float t = (1.1 * rift * rift + 1.4 * core + 0.25) * plane;
          tau += t;
          light += vec3(0.5, 0.7, 1.0) * glow * ${LIGHT.band} * exp(-t);
        }

        if (mass >= 0.012) {
          float cover = min(mass, 1.0);
          // The cloud's bulk: soft clumps, mottled, brighter where it thickens
          // away from its stars (the face turned to them).
          vec3 qs = alongField(q, 2.0);
          float body = dustAt(qs, fold, cover);
          float rim = max(body - dustAt(qs + 0.03 * toward, fold, cover), 0.0);
          float detail = fbmFine(qs * 6.0 + 1.5 * fold + 9.0, 12.0);
          float diffuse = body * (0.25 + 1.1 * detail * detail);
          // Strands drawn out along the field, and fainter wisps that reach
          // out past the body into the dark.
          vec3 qf = alongField(q, 3.5);
          float strands = ridged(qf * 9.0 + 2.0 * fold, 31.5);
          float wisps = ridged(qf * 17.0 + 3.0 * fold + 7.0, 60.0);
          // Dense filaments, sharp-edged, with a bright rim on the side that
          // faces the stars.
          vec3 at = alongField(q, 3.0) * 2.4 + 1.2 * fold + 50.0;
          float rough = 0.18 * (fbmFine(at * 2.5 + 4.0, 18.0) - 0.5);
          float fil = fbm5(at) + rough;
          float reach = smoothstep(0.05, 0.4, cover);
          float dense = crisp(0.6, fil) * (1.0 + 2.0 * smoothstep(0.6, 0.68, fil)) * reach;
          // Lit from the side the stars are on, it glows softly; seen
          // against them, its edges are sharp.
          float glowing = smoothstep(0.56, 0.78, fil) * reach;
          float denseLit = max(crisp(0.6, fil) - crisp(0.6, fbm5(at + 0.02 * toward) + rough), 0.0) * reach;
          // Where the dust lies in front of the stars that light it, it is
          // seen dark against the rest.
          float front = smoothstep(0.42, 0.58, fbm3(q * 2.0 + 200.0));

          float level = illum * ${LIGHT.nebula} * (diffuse * (0.4 + 1.3 * strands) + 0.7 * glowing * (0.5 + strands) * (1.0 - front))
                      + illum * illum * ${LIGHT.rim} * (rim * (0.3 + strands) + 0.4 * denseLit);
          level += illum * ${LIGHT.nebula} * 0.35 * smoothstep(0.0, 0.25, cover) * (1.0 - body) * wisps * wisps;
          float shade = exp(-front * (2.6 * dense + 0.6 * diffuse));
          level *= shade;
          vec3 neb = tint(level) * level + NAVY * cover * illum * ${LIGHT.glow} * shade;

          // A few wisps nearer than the dense dust, across it.
          float nearer = smoothstep(0.6, 0.8, fbm3(q * 2.2 + 120.0)) * cover;
          float nearLevel = nearer * wisps * illum * ${LIGHT.nebula} * 0.5;
          neb += tint(nearLevel) * nearLevel;

          // All of it is in front of the band and the stars beyond.
          float t = 2.2 * dense + 0.5 * diffuse;
          tau += t;
          light = light * exp(-t) + neb;
        }

        gl_FragColor = vec4(sqrt(light / ${SKY_PEAK.toFixed(1)}) + grain, min(tau / ${DUST_PEAK.toFixed(1)}, 1.0));
      }
    `,
    noise,
    maps,
  );

  // Seen through one read of the map, or where the sharper one covers the
  // view, of that (both, as one gives way to the other).
  const [r0, r1] = span(REGION.right);
  const [u0, u1] = span(REGION.up);
  const sky = thing(g, {
    blend: 'none',
    mesh: g.fullFrame,
    values: { uMap: map, uDetail: detail ?? map },
    vertex: RAY,
    defines: detail ? { DETAIL: 1 } : {},
    fragment: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uDetail;
      varying vec3 vRay;
      ${emit}
      void main() {
        vec3 d = normalize(vRay);
        vec2 lonLat = vec2(atan(d.x, -d.z), asin(clamp(d.y, -1.0, 1.0)));
        // Looked up without the mip level, which would jump where the map's ends meet.
        vec2 uv = lonLat / vec2(6.2831853, 3.1415927) + 0.5;
        #ifdef DETAIL
          vec2 at = (lonLat - vec2(${r0.toFixed(5)}, ${u0.toFixed(5)})) / vec2(${(r1 - r0).toFixed(5)}, ${(u1 - u0).toFixed(5)});
          vec2 edge = min(at, 1.0 - at) * vec2(${((r1 - r0) / (REGION.blend * DEG)).toFixed(3)}, ${((u1 - u0) / (REGION.blend * DEG)).toFixed(3)});
          float sharp = clamp(min(edge.x, edge.y), 0.0, 1.0);
          vec3 stored;
          if (sharp >= 1.0) stored = textureLod(uDetail, at, 0.0).rgb;
          else if (sharp <= 0.0) stored = textureLod(uMap, uv, 0.0).rgb;
          else stored = mix(textureLod(uMap, uv, 0.0).rgb, textureLod(uDetail, at, 0.0).rgb, sharp);
        #else
          vec3 stored = textureLod(uMap, uv, 0.0).rgb;
        #endif
        gl_FragColor = vec4(emit(stored * stored * ${SKY_PEAK.toFixed(1)}), 1.0);
      }
    `,
  });
  const draw = sky.draw;
  sky.draw = (shared) => {
    if (paintNow) paintNow();
    paintNow = null;
    draw(shared);
  };
  return { sky, map };
}

// --- Stars -------------------------------------------------------------------

// The colour of a black body at temperature t (kelvin) in linear sRGB: its
// light weighed by the eye's three responses (the CIE 1931 curves, as fitted
// by Wyman, Sloan and Shirley).
const lobe = (x, mu, below, above) => Math.exp(-0.5 * ((x - mu) / (x < mu ? below : above)) ** 2);
function blackbody(t) {
  let X = 0;
  let Y = 0;
  let Z = 0;
  for (let nm = 380; nm <= 780; nm += 5) {
    const b = 1 / (nm ** 5 * (Math.exp(1.4388e7 / (nm * t)) - 1));
    X += b * (1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2));
    Y += b * (0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1));
    Z += b * (1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8));
  }
  return [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z];
}

// What a camera records of a star at each temperature from 2,800 K to
// 30,000 K: balanced so that one a little hotter than the sun is white, as
// bright to the eye whatever its colour, and paler than the light itself.
const WHITE_AT = 6600;
const STAR_COLOURS = (() => {
  const white = blackbody(WHITE_AT);
  return Array.from({ length: 64 }, (_, i) => {
    const t = 2800 * (30000 / 2800) ** (i / 63);
    const c = blackbody(t).map((v, k) => Math.max(v / white[k], 0));
    const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    // Hot stars keep a little more of their colour than cool ones.
    const keep = t > WHITE_AT ? 0.62 : 0.42;
    return c.map((v) => 1 + (v / y - 1) * keep);
  });
})();
const STEPS_PER_E = 63 / Math.log(30000 / 2800);
function starColour(t, out) {
  const x = Math.log(t / 2800) * STEPS_PER_E;
  const i = Math.min(Math.max(Math.floor(x), 0), 62);
  const f = Math.min(Math.max(x - i, 0), 1);
  const a = STAR_COLOURS[i];
  const b = STAR_COLOURS[i + 1];
  for (let k = 0; k < 3; k++) out[k] = a[k] + (b[k] - a[k]) * f;
  return out;
}

// How hot a star of brightness `flux` is likely to be. By number most are
// like the sun or cooler; the hot blue-white ones are rare but so luminous
// that they are many of the brightest. Cool stars are kept faint, so the sky
// stays blue.
function temperature(rand, flux) {
  const bright = Math.min(Math.max((Math.log10(flux) + 1) / 1.6, 0), 1); // 0 at 0.1, 1 at 4
  const hot = 0.07 + 0.45 * bright * bright;
  const cool = 0.42 * (1 - Math.min(bright * 1.6, 1));
  const u = rand();
  if (u < hot) return 8500 * (22000 / 8500) ** rand();
  if (u < hot + cool) return 3400 + 1900 * rand();
  return 5300 + 700 * bright + (2200 - 700 * bright) * rand();
}

// Where the dust in the map dims a star: how far into the dust it is ("depth",
// 0 in front of all of it, 1 behind), dimmer and a little warmer the more
// dust there is in front of it.
const EXTINCTION = /* glsl */ `
  uniform sampler2D uMap;
  vec3 seen(vec3 direction, vec4 light) {
    vec3 d = normalize(direction);
    vec2 uv = vec2(atan(d.x, -d.z) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.1415927 + 0.5);
    float tau = textureLod(uMap, uv, 0.0).a * ${DUST_PEAK.toFixed(1)} * light.a;
    return light.rgb * exp(-tau * vec3(0.85, 0.95, 1.1));
  }
`;

const FAINTEST = 0.004; // light fainter than this is not drawn
const SPIKE = { from: 2.5, near: 0.3, reach: 6 }; // spikes: the faintest star with them, their light at the star (× its own), CSS px over which it halves

// Where the copy sits in the resting view, give or take its sway, in degrees
// right and up: the headline on a wide screen, the cards along its foot, and
// the middle of a tall one. A photographer frames the shot so that no bright
// star lands there; the faint ones stay.
const behindCopy = (right, up) => (up < 0 && right > -44 && right < 10) || (up < -15 && right > -44 && right < 30);

// Stars in the field, how faint the faintest are, and the share crowded toward the plane.
const FIELD = { full: [45000, 0.011, 0.55], lite: [22000, 0.012, 0.5], pocket: [7000, 0.025, 0.3] };

function makeStars(g, map, rand, tier, emit) {
  const [count, faintest, crowded] = FIELD[tier];
  const scale = { full: 1, lite: 0.8, pocket: 0.5 }[tier];
  const total = count + CLUSTERS.reduce((sum, [, , , n]) => sum + Math.round(n * scale), 0);
  const position = new Float32Array(total * 3);
  const color = new Float32Array(total * 4);
  const tint = [0, 0, 0];
  let n = 0;
  const add = (x, y, z, flux, t, depth) => {
    starColour(t, tint);
    position[n * 3] = x * 100;
    position[n * 3 + 1] = y * 100;
    position[n * 3 + 2] = z * 100;
    color[n * 4] = tint[0] * flux;
    color[n * 4 + 1] = tint[1] * flux;
    color[n * 4 + 2] = tint[2] * flux;
    color[n * 4 + 3] = depth;
    n++;
  };

  // The field: a dust of faint stars and a few bright ones (ten times
  // brighter, about ten times fewer), many of them crowded toward the plane.
  const pole = PLANE.pole;
  const [e1, e2] = (() => {
    const a = unit(cross(pole, [0, 1, 0]));
    return [a, cross(pole, a)];
  })();
  for (let i = 0; i < count; i++) {
    let x, y, z;
    if (rand() < crowded) {
      const lon = rand() * TAU;
      const lat = (rand() < 0.5 ? 5 : -5) * DEG * Math.log(1 - rand());
      const c = Math.cos(lat);
      const s = Math.sin(lat);
      const cl = c * Math.cos(lon);
      const sl = c * Math.sin(lon);
      x = cl * e1[0] + sl * e2[0] + s * pole[0];
      y = cl * e1[1] + sl * e2[1] + s * pole[1];
      z = cl * e1[2] + sl * e2[2] + s * pole[2];
    } else {
      z = rand() * 2 - 1;
      const a = rand() * TAU;
      const r = Math.sqrt(1 - z * z);
      x = r * Math.cos(a);
      y = r * Math.sin(a);
    }
    let flux = Math.min(faintest * (1 - rand()) ** (-1 / 1.1), 12);
    if (flux > 0.6 && behindCopy(Math.atan2(x, -z) / DEG, Math.asin(y) / DEG)) flux = faintest + (0.6 - faintest) * rand() ** 3;
    const u = rand();
    // Most are behind the dust; a few are nearer than it, or in it.
    const depth = u < 0.12 ? 0 : u < 0.25 ? rand() : 1;
    add(x, y, z, flux, temperature(rand, flux), depth);
  }

  // Tight clusters of hot young stars inside the clouds they formed from,
  // the brightest near the middle.
  for (const [right, up, core, stars, light] of CLUSTERS) {
    const centre = skyward(right, up);
    const a1 = unit(cross(centre, [0, 1, 0]));
    const a2 = cross(centre, a1);
    for (let i = 0; i < Math.round(stars * scale); i++) {
      // Plummer's profile: a dense core and a sparse halo.
      const r = Math.min(core / Math.sqrt(Math.max(rand(), 0.02) ** (-2 / 3) - 1), core * 7) * DEG;
      const a = rand() * TAU;
      const [x, y, z] = unit([0, 1, 2].map((k) => centre[k] + r * (Math.cos(a) * a1[k] + Math.sin(a) * a2[k])));
      const lead = i < (stars < 30 ? 1 : 3);
      const flux = lead ? light * (2.5 + 5 * rand()) * (1 - 0.25 * i) : Math.min(0.15 * (1 - rand()) ** -0.9, 2.4);
      const t = lead || rand() < 0.75 ? 9000 * (25000 / 9000) ** rand() : temperature(rand, flux);
      // In the front of their cloud, mostly: the light that shows the cloud comes from them.
      add(x, y, z, flux, t, 0.05 + 0.15 * rand());
    }
  }

  const points = thing(g, {
    values: { uMap: map },
    mesh: g.mesh({
      attributes: { position: [position, 3], aColor: [color, 4] },
      mode: g.gl.POINTS,
      count: total,
    }),
    vertex: /* glsl */ `
      attribute vec3 position;
      attribute vec4 aColor;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vSize;
      ${EXTINCTION}
      void main() {
        vColor = seen(position, aColor);
        float peak = max(max(vColor.r, vColor.g), vColor.b);
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + position, 1.0);
        // The blur is drawn out to where it fades below what shows.
        float reach = ${STAR_BLUR.toFixed(2)} * sqrt(2.0 * log(max(peak, ${FAINTEST}) / ${FAINTEST}));
        vSize = max(${STAR_SPRITE.toFixed(1)}, 2.0 * reach + 1.0);
        gl_PointSize = vSize * uPixelRatio;
        if (peak < ${FAINTEST}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vColor;
      varying float vSize;
      ${emit}
      void main() {
        vec2 d = (gl_PointCoord - 0.5) * vSize;
        float r = length(d) / (0.5 * vSize);
        float blur = exp(-dot(d, d) * ${(0.5 / STAR_BLUR ** 2).toFixed(4)}) * (1.0 - smoothstep(0.8, 1.0, r));
        gl_FragColor = vec4(emit(vColor * blur), 1.0);
      }
    `,
  });

  // The brightest: four thin spikes, as a telescope's mirror supports make.
  // Each is a thin strip along a screen axis.
  const fluxOf = (i) => Math.max(color[i * 4], color[i * 4 + 1], color[i * 4 + 2]);
  let chosen = Array.from({ length: position.length / 3 }, (_, i) => i).filter((i) => fluxOf(i) >= SPIKE.from);
  if (tier === 'pocket') chosen = chosen.sort((a, b) => fluxOf(b) - fluxOf(a)).slice(0, 20);
  const spike = { direction: [], color: [], axis: [] };
  for (const i of chosen) {
    for (const axis of [0, 1]) {
      spike.direction.push(...position.slice(i * 3, i * 3 + 3));
      spike.color.push(...color.slice(i * 4, i * 4 + 4));
      spike.axis.push(axis);
    }
  }
  const spikes = thing(g, {
    values: { uMap: map },
    mesh: strips(g, spike.axis.length, 1, {
      aDirection: [new Float32Array(spike.direction), 3],
      aColor: [new Float32Array(spike.color), 4],
      aAxis: [new Float32Array(spike.axis), 1],
    }),
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute vec3 aDirection;
      attribute vec4 aColor;
      attribute float aAxis;
      uniform float uPixelRatio;
      uniform vec2 uViewport;
      varying vec3 vColor;
      varying vec2 vAt; // CSS pixels from the star: along the spike, across it
      varying float vLength;
      ${EXTINCTION}
      void main() {
        vColor = seen(aDirection, aColor);
        float peak = max(max(vColor.r, vColor.g), vColor.b);
        // The spike's light falls as the square of the distance; it is drawn
        // out to where it fades below what shows.
        vLength = ${SPIKE.reach.toFixed(1)} * sqrt(max(peak * ${SPIKE.near} / ${FAINTEST}, 1.0));
        vAt = vec2((position.x * 2.0 - 1.0) * vLength, position.y * 2.5);
        vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + aDirection, 1.0);
        clip.xy += (aAxis < 0.5 ? vAt : vAt.yx) * uPixelRatio * 2.0 / uViewport * clip.w;
        gl_Position = peak < ${(SPIKE.from * 0.3).toFixed(3)} ? vec4(2.0, 2.0, 2.0, 1.0) : clip;
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vColor;
      varying vec2 vAt;
      varying float vLength;
      ${emit}
      void main() {
        float a = abs(vAt.x);
        // Diffraction spreads red a little farther than blue, and its fringes
        // are spaced by wavelength: a hint of colour along the spike.
        vec3 reach = ${SPIKE.reach.toFixed(1)} * vec3(1.06, 1.0, 0.94);
        vec3 x = a / reach;
        vec3 along = ${SPIKE.near} / (1.0 + x * x);
        vec3 fringe = 1.0 + 0.12 * cos(a * vec3(0.78, 0.86, 0.98));
        float across = exp(-vAt.y * vAt.y * ${(0.5 / 0.55 ** 2).toFixed(3)});
        float fade = 1.0 - smoothstep(0.6 * vLength, vLength, a);
        gl_FragColor = vec4(emit(vColor * along * fringe * (across * fade)), 1.0);
      }
    `,
  });
  return [points, spikes];
}

/**
 * The sky, ready to draw: `layers` are drawn first, in order, with uTurn set
 * to the camera's frame.
 * @param {ReturnType<import('./gl.js').createGL>} g
 * @param {{ emit: string, tier: 'full' | 'lite' | 'pocket' }} options
 */
export function createSky(g, { emit, tier }) {
  const rand = rng(1919);
  const { sky, map } = makeSky(g, emit, tier, rand);
  return { layers: [sky, ...makeStars(g, map, rand, tier, emit)] };
}
