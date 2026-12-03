// The camera the pulsar is seen through.
//
// The scene is drawn as light: linear, and as bright as it likes (16-bit
// floats), so a surface thirty times brighter than white is stored as thirty
// and two glows that overlap add the way light does. Here that light is put
// through a lens and exposed.
//
// Glare. No lens, and no eye, brings a point of light to a point: a few
// percent is scattered into a skirt around it whose brightness falls with
// about the cube of the angle from the source. That is why a bright star has
// a halo and a faint one does not. The picture is blurred at six scales, each
// twice the last, from 1/256 to 1/8 of the frame's height, and the blurs are
// summed with the weights that power law gives each octave. A fixed share of
// the sharp picture is traded for that sum, so no light is added or lost. The
// scales are fractions of the frame, not pixels: the glare is the same on a
// phone and a 4K screen.
//
// Vignetting. Light reaching the sensor at an angle is spread over more of
// it and partly cut off by the lens barrel: a camera's corners come out
// darker, about as cos^4 of the angle off axis. Half of that is kept, as a
// corrected lens would.
//
// Exposure. The brightest colour channel is rolled off toward 1 (x / (1 + x))
// and the colour is kept until it is nearly burnt out, then goes to white, as
// film and eyes do. The result is encoded as sRGB with a little noise to hide
// the 8-bit steps.
//
// Without float render targets (rare) there is no light to work with: each
// material exposes its own output, the layers are added as they are and there
// is no glare.

const EXPOSURE = 1;
const TOE = 0.015; // light fainter than about this is left dark
const GLARE = 0.11; // share of the light the lens scatters
const GLARE_FALLOFF = 3; // the skirt's brightness goes as angle^-this
const GLARE_ROWS = [8, 16, 32, 64, 128, 256]; // heights of the blurred pictures
const HALF_FOV = 20; // degrees: half the camera's vertical field of view (src/pulsar.js)
const VIGNETTE = 0.5; // how much of the natural cos^4 falloff is kept

/** Light to screen colour. Shared with the materials for the 8-bit path. */
export const EXPOSE = /* glsl */ `
  vec3 expose(vec3 light) {
    light *= ${EXPOSURE.toFixed(3)};
    float peak = max(max(light.r, light.g), max(light.b, 1e-6));
    float t = peak / (1.0 + peak);
    vec3 c = mix(light / peak, vec3(1.0), smoothstep(0.6, 1.0, t)) * (t * t / (t + ${TOE.toFixed(4)}));
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }
`;

/**
 * How a material hands over its light: as it is when there is a float buffer
 * to hold it, already exposed when there is not.
 */
export const emitChunk = (hdr) =>
  hdr
    ? /* glsl */ `vec3 emit(vec3 light) { return light; }`
    : /* glsl */ `${EXPOSE}
      // Layers that are exposed one by one and then added come out brighter
      // than their light added and exposed once, so each is held back.
      vec3 emit(vec3 light) { return expose(light * 0.3); }`;

const VERTEX = /* glsl */ `
  in vec2 position;
  out vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const HEAD = /* glsl */ `
  precision highp float;
  precision highp sampler2D;
  in vec2 vUv;
  out vec4 fragColor;

  // Light that is not a number (or is infinite) is taken as none. One such
  // pixel would otherwise be spread by the glare over most of the frame, and
  // exposing NaN gives black. Comparisons with NaN are false, so it fails.
  vec3 finite(vec3 c) {
    return all(lessThan(abs(c), vec3(6.0e4))) ? c : vec3(0.0);
  }
`;

// A smooth (cubic B-spline) read of a texture drawn smaller than the screen,
// as four bilinear taps.
const SMOOTH_READ = /* glsl */ `
  vec3 smoothRead(sampler2D map, vec2 size, vec2 uv) {
    vec2 st = uv * size - 0.5;
    vec2 i = floor(st);
    vec2 f = st - i;
    vec2 f2 = f * f;
    vec2 f3 = f2 * f;
    vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
    vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
    vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
    vec2 w3 = f3 / 6.0;
    vec2 g0 = w0 + w1;
    vec2 g1 = w2 + w3;
    vec2 h0 = (i - 0.5 + w1 / g0) / size;
    vec2 h1 = (i + 1.5 + w3 / g1) / size;
    return (texture(map, vec2(h0.x, h0.y)).rgb * g0.x + texture(map, vec2(h1.x, h0.y)).rgb * g1.x) * g0.y
         + (texture(map, vec2(h0.x, h1.y)).rgb * g0.x + texture(map, vec2(h1.x, h1.y)).rgb * g1.x) * g1.y;
  }
`;

// Halve a picture: thirteen taps arranged so that a single bright pixel
// cannot flicker as it moves (Jimenez 2014).
const SHRINK = /* glsl */ `
  ${HEAD}
  uniform sampler2D uMap;
  uniform vec2 uTexel; // one texel of uMap
  #ifdef FIRST
    uniform sampler2D uPlasma; // drawn in its own buffer, added here
  #endif

  vec3 tap(float x, float y) {
    vec2 uv = vUv + vec2(x, y) * uTexel;
    vec3 c = texture(uMap, uv).rgb;
    #ifdef FIRST
      c = finite(c) + finite(texture(uPlasma, uv).rgb);
    #endif
    return c;
  }

  void main() {
    vec3 sum = tap(0.0, 0.0) * 0.125
      + (tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0)) * 0.125
      + (tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, -2.0) + tap(0.0, 2.0)) * 0.0625
      + (tap(-2.0, -2.0) + tap(2.0, -2.0) + tap(-2.0, 2.0) + tap(2.0, 2.0)) * 0.03125;
    fragColor = vec4(sum, 1.0);
  }
`;

// Grow the sum of the coarser blurs to this size (a 3 x 3 tent) and add this
// scale's own share.
const GROW = /* glsl */ `
  ${HEAD}
  uniform sampler2D uCoarse;
  uniform sampler2D uMap;
  uniform vec2 uTexel; // one texel of uCoarse
  uniform vec2 uWeight; // (the coarser picture's, this one's)

  vec3 tap(float x, float y) {
    return texture(uCoarse, vUv + vec2(x, y) * uTexel).rgb;
  }

  void main() {
    vec3 coarse = tap(0.0, 0.0) * 0.25
      + (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 0.125
      + (tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0)) * 0.0625;
    fragColor = vec4(coarse * uWeight.x + texture(uMap, vUv).rgb * uWeight.y, 1.0);
  }
`;

const DEVELOP = /* glsl */ `
  ${HEAD}
  uniform sampler2D uLight;
  uniform sampler2D uPlasma;
  uniform vec2 uPlasmaSize;
  uniform vec2 uShown; // (how much of the light is let in, how much of the picture is shown)
  uniform float uAspect; // width / height
  ${SMOOTH_READ}
  #ifdef HDR
    uniform sampler2D uGlare;
    uniform vec2 uGlareSize;
    uniform float uGlareShare;
    ${EXPOSE}
  #endif

  // Two uniform values in [0, 1) per pixel (interleaved gradient noise).
  float grain(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  void main() {
    vec3 light = finite(texture(uLight, vUv).rgb) + finite(smoothRead(uPlasma, uPlasmaSize, vUv));
    // cos^4 of the angle off axis is 1 / (1 + tan^2)^2.
    vec2 q = (vUv - 0.5) * 2.0 * vec2(uAspect, 1.0) * ${Math.tan((HALF_FOV * Math.PI) / 180).toFixed(5)};
    float off = 1.0 + dot(q, q);
    float vignette = mix(1.0, 1.0 / (off * off), ${VIGNETTE.toFixed(3)});
    #ifdef HDR
      light = mix(light, smoothRead(uGlare, uGlareSize, vUv), uGlareShare);
      light = expose(light * vignette * uShown.x);
    #else
      light *= vignette;
    #endif
    // Triangular noise, one 8-bit step wide.
    float noise = (grain(gl_FragCoord.xy) + grain(gl_FragCoord.xy + 47.0) - 1.0) / 255.0;
    fragColor = vec4(light * uShown.y + noise * min(uShown.y * 8.0, 1.0), 1.0);
  }
`;

/**
 * @param {ReturnType<import('./gl.js').createGL>} g
 * @param {{ hdr?: boolean, glareRows?: number[] }} options  hdr: false forces the 8-bit path
 */
export function createLens(g, { hdr = true, glareRows = GLARE_ROWS } = {}) {
  hdr = hdr && g.floatTargets;
  const target = (width = 2, height = 2) => g.target(width, height, { float: hdr });

  // The scene is drawn into this.
  const light = target();

  const version = (source, defines = {}) =>
    `#version 300 es\n${Object.keys(defines).map((k) => `#define ${k}\n`).join('')}${source}`;
  const pass = (fragment, defines) => g.program(version(VERTEX), version(fragment, defines), {}, { raw: true });

  const shrinkFirst = pass(SHRINK, { FIRST: '' });
  const shrink = pass(SHRINK);
  const grow = pass(GROW);
  const developPass = pass(DEVELOP, hdr ? { HDR: '' } : {});

  const draw = (program, into, values) => {
    g.bind(into);
    program.use(values);
    g.fullFrame.draw(program);
  };

  // Blurred pictures from fine to coarse. `steps` are the halvings between
  // the full picture and the first of them that is kept.
  let steps = [];
  let kept = []; // { down, up, weight }: the scales that make up the glare

  function setSize(width, height) {
    light.setSize(width, height);
    for (const level of [...steps, ...kept]) {
      level.down.dispose();
      level.up?.dispose();
    }
    steps = [];
    kept = [];
    if (!hdr) return;

    const sized = (rows) => target(Math.max(Math.round((rows * width) / height), 2), rows);
    // Halve until the picture is within reach of the finest scale it can keep.
    const rows = glareRows.filter((r) => r * 1.5 <= height);
    if (!rows.length) rows.push(glareRows[0]);
    const finest = rows[rows.length - 1];
    for (let h = Math.round(height / 2); h > finest * 1.5; h = Math.round(h / 2)) {
      steps.push({ down: target(Math.max(Math.round(width / 2 ** (steps.length + 1)), 2), h) });
    }
    // Brightness as angle^-n puts angle^(2 - n) of the light in each octave.
    const weights = rows.map((r) => (1 / r) ** (2 - GLARE_FALLOFF));
    const total = weights.reduce((a, b) => a + b, 0);
    for (let i = rows.length - 1; i >= 0; i--) {
      kept.push({ down: sized(rows[i]), up: i > 0 ? sized(rows[i]) : null, weight: weights[i] / total });
    }
  }

  /**
   * Add the plasma buffer to the scene's light, spread it, expose it, and draw
   * it on the canvas. `gain` scales the light before it is exposed and `shown`
   * the finished picture: together they fade the scene up from black.
   */
  function develop(plasma, gain = 1, shown = 1) {
    g.blend('none');
    let glare = null;
    if (hdr) {
      let source = light;
      [...steps, ...kept].forEach((level, i) => {
        draw(i === 0 ? shrinkFirst : shrink, level.down, {
          uMap: source,
          uPlasma: plasma,
          uTexel: [1 / source.width, 1 / source.height],
        });
        source = level.down;
      });

      // From the coarsest scale back up to the finest that is kept.
      const coarsest = kept[kept.length - 1];
      let sum = coarsest.down;
      let weight = coarsest.weight; // applied when the next scale is added
      for (let i = kept.length - 2; i >= 0; i--) {
        const level = kept[i];
        draw(grow, level.up, {
          uCoarse: sum,
          uMap: level.down,
          uTexel: [1 / sum.width, 1 / sum.height],
          uWeight: [weight, level.weight],
        });
        sum = level.up;
        weight = 1;
      }
      glare = sum;
    }

    draw(developPass, null, {
      uLight: light,
      uPlasma: plasma,
      uPlasmaSize: [plasma.width, plasma.height],
      uGlare: glare ?? light,
      uGlareSize: glare ? [glare.width, glare.height] : [2, 2],
      uGlareShare: GLARE,
      uShown: [gain, shown],
      uAspect: light.width / light.height,
    });
  }

  return { hdr, light, setSize, develop };
}
