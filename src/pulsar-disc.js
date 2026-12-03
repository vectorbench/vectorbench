// The disc of gas the star is drawing in, as a long exposure would record it:
// its surface, the clumps that orbit in it as trails and condensations, and
// the haze of its thickness. See src/pulsar.js for the whole scene.
//
// What sets its look:
//
//   Light. The gas is brightest and hottest at the inner rim, where the
//   star's field takes it out of the disc (MAGNETOSPHERE), and fades outward:
//   steeply close in (as the gas's own heat, about r^-2.5) and then slowly,
//   as the star's light falling on the flared outer disc keeps it lit.
//
//   Colour. The temperature falls as r^-3/4: white-hot at the rim, pale ice
//   and azure through the middle, cobalt and navy at the cool outer edge.
//
//   Turbulence. The gas is churned by its magnetic field into clumps and
//   filaments, and the shear of the orbits (faster inside) draws them out
//   into tightly trailing spirals, broken and braided. In the outer disc two
//   spiral shocks: gas overtakes each, is compressed and lights up at once at
//   the front, and cools downstream, with a dust lane just ahead of it.
//
//   Motion. Gas coming toward the camera is brighter and a touch whiter than
//   gas going away (Doppler beaming), most of all close in where it is
//   fastest.
//
//   Absorption. Cool gas and dust absorb: dark lanes against the bright gas,
//   and the disc veils what is behind it (sky, stars, the far beam), more
//   where it is thick and seen aslant. It flares, thicker farther out.

import { TAU, DEG, DISC_INNER, DISC_OUTER, MAGNETOSPHERE, STIRS, STAR_SPRITE, lights, PALETTE, RIBBON, rng, gaussian, strips, thing, paint, RAY } from './pulsar-common.js';

const WARP = 9 * DEG; // how far the outermost rings are tipped from the innermost
const OVAL = 0.1; // how far from round the outer orbits are
const ARM_SPEED = 0.014; // radians per second the spiral shocks turn
const FLOW_PERIOD = 30; // seconds each laying of the disc's texture is carried for

const LIGHT = lights({
  gas: 4.2, // the disc's light at its rim, before turbulence
  rim: 2.0, // the bright inner edge
  wall: 4.0, // the rim's inner face, lit full on by the star
  corona: 0.012, // the hot gas round the star
  puff: 0.05, // the hot inner disc's thickness, seen through (pocket, which has no haze)
  haze: 0.42,
  lit: 1.0, // the star's light falling on the gas (flare and echo)
  ripple: 0.9,
  trail: 1.6,
  dust: 22,
});

// The disc's geometry, shared by everything drawn in it (the star's field
// lines too). The disc's own frame has y along the spin axis; "flat"
// positions are those of a disc with no warp, (r cos φ, height, r sin φ). The
// gas turns the way φ grows: from +x toward +z, clockwise seen from +y.
export const DISC = /* glsl */ `
  uniform float uTime;
  const float INNER = ${DISC_INNER.toFixed(4)};
  const float OUTER = ${DISC_OUTER.toFixed(4)};

  // Angular speed of a circular orbit, radians per second, and its slope.
  float orbit(float r) {
    return 0.5 * pow(0.45 + r, -1.3);
  }
  float orbitSlope(float r) {
    return -0.65 * pow(0.45 + r, -2.3);
  }

  vec3 about(vec3 p, vec3 k, float c, float s) {
    return p * c + cross(k, p) * s + k * (dot(k, p) * (1.0 - c));
  }
  // The ring at radius r lies in a plane tipped by .w about the line .xyz,
  // which turns with radius: a warped disc.
  vec4 tip(float r) {
    float node = 0.9 + 0.5 * log(max(r, 0.05));
    return vec4(cos(node), 0.0, sin(node), ${WARP.toFixed(5)} * smoothstep(1.2, 9.5, r));
  }
  vec3 ringNormal(float r) {
    vec4 t = tip(r);
    return about(vec3(0.0, 1.0, 0.0), t.xyz, cos(t.w), sin(t.w));
  }
  vec3 lift(vec3 level) {
    vec4 t = tip(length(level.xz));
    return about(level, t.xyz, cos(t.w), sin(t.w));
  }
  vec3 flatten(vec3 p) {
    vec4 t = tip(length(p));
    return about(p, t.xyz, cos(t.w), -sin(t.w));
  }

  // The outer orbits are slightly oval, their long axes turning with radius.
  float ovalness(float a) {
    return ${OVAL.toFixed(4)} * smoothstep(0.8, 6.5, a);
  }
  float ovalTurn(float a) {
    return 2.1 * log(max(a, 0.05)) + ${ARM_SPEED.toFixed(4)} * uTime;
  }
  // How much larger than r the orbit through (r, theta) is: an oval, with a
  // little of a two-lobed shape that turns the other way.
  float stretch(float a, float theta) {
    float at = theta - ovalTurn(a);
    return 1.0 + ovalness(a) * (cos(at) + 0.4 * cos(2.0 * at + 1.3 * log(max(a, 0.05)) + 0.8));
  }
  // Eddies the visitor has stirred into the gas: each turns what is round
  // its centre by up to .z radians, falling off over .w. way = 1 carries gas
  // to where it is stirred to, -1 finds where it came from.
  uniform vec4 uStir[${STIRS}];
  vec2 stir(vec2 q, float way) {
    for (int i = 0; i < ${STIRS}; i++) {
      vec4 s = uStir[i];
      if (s.z == 0.0) continue;
      vec2 d = q - s.xy;
      float a = way * s.z * exp(-dot(d, d) / (s.w * s.w));
      float c = cos(a);
      float n = sin(a);
      q = s.xy + vec2(c * d.x - n * d.y, n * d.x + c * d.y);
    }
    return q;
  }
  // Where a clump on the orbit of size a is when it has gone round to phi.
  vec3 onRing(float a, float phi, float height) {
    float r = a / stretch(a, phi);
    vec2 q = stir(vec2(r * cos(phi), r * sin(phi)), 1.0);
    return lift(vec3(q.x, height, q.y));
  }
`;

// How the gas shines, shared by everything drawn in the disc. Needs PALETTE
// and DISC before it.
const GAS = /* glsl */ `
  uniform float uFlare; // how much brighter than usual the star is right now
  uniform vec4 uEcho;   // a flash's light going out through the disc: front, width, strength
  const float RIM = ${MAGNETOSPHERE.toFixed(4)};
  const float PI = 3.14159265;

  // The gas's light at radius r before its turbulence, 1 at the rim: its own
  // heat close in, the star's light on the flared disc farther out.
  float glowAt(float r) {
    float x = max(r / RIM, 1.0);
    return 0.55 * pow(x, -2.5) + 0.45 * pow(x, -1.0);
  }
  // How hot the gas is on a log scale: 1 at the rim, 0 at the outer edge
  // (the temperature falls as r^-3/4).
  float heatAt(float r) {
    return 1.0 - ${(1 / Math.log(DISC_OUTER / MAGNETOSPHERE)).toFixed(5)} * log(max(r / RIM, 1.0));
  }
  // The colour of gas that hot.
  vec3 heatColour(float k) {
    vec3 c = mix(NAVY * 2.4, COBALT, smoothstep(0.0, 0.26, k));
    c = mix(c, AZURE, smoothstep(0.24, 0.52, k));
    c = mix(c, ICE, smoothstep(0.5, 0.78, k));
    return mix(c, WHITE, smoothstep(0.76, 0.97, k));
  }
  // Doppler beaming: D = 1 + beta cos(angle between the gas's velocity and
  // the line to the camera), beta 0.25 at the rim falling as r^-1/2. Its
  // light goes as D³ and it looks D times hotter. q is the flat position.
  float doppler(vec2 q, vec3 toCam) {
    float r = max(length(q), RIM);
    return 1.0 + 0.25 * sqrt(RIM / r) * dot(vec2(-q.y, q.x) / r, toCam.xz);
  }
  // The colour shift of D, on the heatAt scale.
  float dopplerHeat(float d) {
    return ${(1 / (0.75 * Math.log(DISC_OUTER / MAGNETOSPHERE))).toFixed(5)} * log(d);
  }
  // The two tidal spiral shocks, in the outer disc. The gas overtakes each
  // (it orbits faster than they turn), lights up at once at the front and
  // cools downstream; the dust just ahead of the front is a dark lane.
  // Returns (light, lane), each 0 to 1.
  vec2 shock(float r, float theta) {
    float s = fract((theta + 1.9 * log(r) - ${ARM_SPEED.toFixed(4)} * uTime) / PI);
    float lit = smoothstep(0.0, 0.03, s) * exp(-4.5 * s);
    float lane = smoothstep(0.9, 0.98, s) * (1.0 - smoothstep(0.985, 1.0, s));
    return vec2(lit, lane) * (smoothstep(1.6, 4.5, r) * (1.0 - smoothstep(10.0, 11.5, r)));
  }
  // The star's light falling on the gas at radius r: a flash lights the
  // inner disc, and its echo is the ring its light is reaching now.
  float starlit(float r) {
    float e = (r - uEcho.x) / max(uEcho.y, 1e-3);
    float echo = max(1.0 - e * e, 0.0);
    return uFlare * 0.12 / (1.0 + r * r / 1.44) + uEcho.z * 0.45 * echo * echo / (1.0 + 0.15 * r);
  }
  const vec3 STARLIGHT = vec3(0.62, 0.84, 1.0);
  // How much the disc at radius r hides of what is behind it, roughly (for
  // the glow round the star, whose far half is behind the disc).
  float discVeil(float r) {
    return 0.8 * smoothstep(RIM, RIM + 0.04, r) * (1.0 - smoothstep(OUTER * 0.7, OUTER, r));
  }
  // The hot gas round the star, inside the hole the field keeps clear,
  // thinning as 1/r³: along a line that passes the star at distance d it
  // adds up to about 2/d², fading smoothly well inside the rim, so the hole
  // is darker than the rim. The share of it beyond the disc (crossed at
  // tCross along the line) is dimmed by veil.
  vec3 corona(vec3 rd, float tCross, float veil) {
    float b = dot(uCam, rd);
    float pass = max(dot(uCam, uCam) - b * b, 0.0);
    float s = tCross + b;
    float front = tCross > 0.0 ? 0.5 + 0.5 * s * inversesqrt(pass + 0.008 + s * s) : 1.0;
    float amount = ${LIGHT.corona} * 2.0 / (pass + 0.008) * exp(-pass / 1.5) * step(b, 0.0);
    return mix(AZURE, ICE, 0.6) * (amount * (front + (1.0 - front) * (1.0 - veil)));
  }
`;

// --- The disc's texture ----------------------------------------------------

// Painted once and tiled: u runs once round the disc and v up through log
// radius, so every feature is as fine as its distance from the star is
// small. Features are drawn out along u, the way the gas flows; the reads
// wind them into spirals. Channels: (filaments, density as a log, dust
// lanes, knots).
function makePattern(g, tier) {
  const [width, height] = { full: [4096, 1024], lite: [2048, 512], pocket: [1024, 256] }[tier];
  const map = g.target(width, height, { mip: true, wrapS: 'repeat', wrapT: 'repeat' });
  map.anisotropy({ full: 8, lite: 4, pocket: 2 }[tier]);
  paint(
    g,
    map,
    /* glsl */ `
      varying vec2 vUv;
      float hash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      // A random slope for each corner of the lattice.
      vec2 slope(vec2 p) {
        return vec2(hash(p), hash(p + 41.7)) * 2.0 - 1.0;
      }
      // Gradient noise that repeats every "per" cells, so the picture tiles.
      float gnoise(vec2 x, vec2 per, float seed) {
        vec2 i = floor(x);
        vec2 f = x - i;
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        vec2 a = mod(i, per) + seed;
        vec2 b = mod(i + 1.0, per) + seed;
        float n00 = dot(slope(a), f);
        float n10 = dot(slope(vec2(b.x, a.y)), f - vec2(1.0, 0.0));
        float n01 = dot(slope(vec2(a.x, b.y)), f - vec2(0.0, 1.0));
        float n11 = dot(slope(b), f - vec2(1.0, 1.0));
        return 0.5 + 0.9 * mix(mix(n00, n10, u.x), mix(n01, n11, u.x), u.y);
      }
      float pfbm(vec2 uv, vec2 per, float seed) {
        float sum = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 5; i++) {
          sum += amp * gnoise(uv * per, per, seed);
          per *= 2.0;
          amp *= 0.5;
          seed += 7.3;
        }
        return sum / 0.96875;
      }
      void main() {
        vec2 uv = vUv;
        // A large slow distortion, so that nothing lines up with anything else.
        vec2 bend = vec2(pfbm(uv, vec2(3.0, 2.0), 11.0), pfbm(uv, vec2(3.0, 2.0), 19.0)) - 0.5;
        vec2 w = uv + bend * vec2(0.1, 0.12);
        // Density: clumps and voids, as turbulent gas has.
        float dens = pfbm(w, vec2(10.0, 6.0), 31.0);
        // Filaments: gas drawn out into streaks of every length and
        // brightness, some crossing others, all broken somewhere.
        vec2 fw = w + vec2(0.0, 0.06 * (dens - 0.5));
        float streak = smoothstep(0.44, 0.86, pfbm(fw, vec2(8.0, 9.0), 47.0));
        // (The second family winds more openly, one more turn of v per turn
        // of u, so the two cross: braids.)
        float braid = smoothstep(0.5, 0.86, pfbm(fw + vec2(0.31, 0.11 + fw.x), vec2(6.0, 12.0), 53.0));
        float gate = smoothstep(0.3, 0.7, pfbm(w, vec2(7.0, 5.0), 59.0));
        float fil = (streak * streak + 0.7 * braid * braid) * (0.3 + 0.7 * gate);
        // Dust lanes: long, thin and dark, also broken.
        float l = pfbm(w + vec2(0.0, 0.05 * bend.x), vec2(4.0, 9.0), 71.0);
        float lane = (1.0 - smoothstep(0.0, 0.1, abs(l - 0.5))) * smoothstep(0.4, 0.66, pfbm(w, vec2(5.0, 4.0), 83.0));
        // Knots: small condensations, mostly in the filaments.
        float k = gnoise(uv * vec2(160.0, 64.0), vec2(160.0, 64.0), 5.0);
        float knots = pow(clamp(k, 0.0, 1.0), 9.0) * (0.2 + 0.8 * streak);
        gl_FragColor = vec4(clamp(0.8 * fil, 0.0, 1.0), dens, lane, clamp(2.0 * knots, 0.0, 1.0));
      }
    `,
  );
  return map;
}

// Reading the pattern as the gas carries it. Two layings of it are held at
// once, half a period apart in age, each turned back by how far its gas has
// travelled since it was laid; one fades in as the other fades out, so the
// texture never winds itself up. The caller sets gTurn (angle / 2π), gLog
// (log radius), gSpin (turns per second) and gShear (how that changes with
// log radius).
const FLOW = /* glsl */ `
  uniform sampler2D uMap;
  float gTurn;
  float gLog;
  float gSpin;
  float gShear;
  #ifdef FLOW_SLOPES
    vec2 gdTurn; // how gTurn and gLog change from one pixel to the next
    vec2 gdLog;
  #endif
  // "around" copies of the pattern round the disc, "up" per e-fold of radius,
  // wound into "arms" trailing spirals.
  vec4 flow(float around, float up, float arms, vec2 offset, float shift) {
    float cycle = uTime / ${FLOW_PERIOD.toFixed(1)} + shift;
    float phase = fract(cycle);
    float w = 1.0 - abs(2.0 * phase - 1.0);
    vec4 sum = vec4(0.0);
    for (int i = 0; i < 2; i++) {
      float age = (i == 0 ? phase - 0.5 : fract(phase + 0.5) - 0.5) * ${FLOW_PERIOD.toFixed(1)};
      float laid = floor(i == 0 ? cycle : cycle + 0.5);
      float turn = gTurn - gSpin * age;
      vec2 uv = vec2(around * turn, up * gLog + arms * turn) + offset + fract(laid * vec2(0.6180, 0.4142));
      #ifdef FLOW_SLOPES
        vec2 dTurn = gdTurn - (gShear * age) * gdLog;
        vec4 s = textureGrad(uMap, uv, vec2(around * dTurn.x, up * gdLog.x + arms * dTurn.x), vec2(around * dTurn.y, up * gdLog.y + arms * dTurn.y));
      #else
        vec4 s = textureLod(uMap, uv, FLOW_LOD);
      #endif
      sum += (i == 0 ? w : 1.0 - w) * s;
    }
    // Two pictures half faded into each other have less contrast than one.
    float keep = inversesqrt(w * w + (1.0 - w) * (1.0 - w));
    sum.g = (sum.g - 0.5) * keep + 0.5;
    sum.rba *= mix(1.0, keep, 0.7);
    return sum;
  }
`;

// --- The disc's surface ------------------------------------------------------

// For each pixel, where the line of sight meets the warped disc and what the
// gas is doing there. It veils what is behind it ('over': the alpha is how
// much it hides). The pocket scene has no haze buffer, so it also works out
// the glow round the star and the inner disc's thickness here, in closed form.
function makeSurface(g, pattern, emit, tier) {
  const defines = { FLOW_SLOPES: '' };
  if (tier === 'full') defines.FULL = '';
  if (tier === 'pocket') defines.POCKET = '';
  return thing(g, {
    blend: 'over',
    mesh: g.fullFrame,
    defines,
    values: { uMap: pattern },
    vertex: RAY,
    fragment: /* glsl */ `
      uniform vec3 uCam;
      uniform vec4 uRipple; // where the last tap landed (x, z), seconds since, strength
      uniform vec4 uSpin;   // the star's magnetic axis in the disc's frame (xyz)
      varying vec3 vRay;
      ${PALETTE}
      ${DISC}
      ${GAS}
      ${FLOW}
      ${emit}

      #ifdef POCKET
        // A flattened glow exp(-(x² + z²)/R² - y²/H²) summed along the line
        // of sight, which has a closed form: (amount, where along the line
        // its middle is, how sharply it is centred there).
        vec3 lens_(vec3 rd, float R, float H) {
          vec3 k = vec3(1.0 / (R * R), 1.0 / (H * H), 1.0 / (R * R));
          float a = dot(rd * rd, k);
          float b = dot(uCam * rd, k);
          float c = dot(uCam * uCam, k);
          return vec3(sqrt(PI / a) * exp(-max(c - b * b / a, 0.0)), -b / a, sqrt(a));
        }
        // The puffed-up hot inner disc, seen through: a ring, hollow inside
        // the rim (the difference of two such glows). The share of it beyond
        // the disc is dimmed by veil.
        vec3 puff(vec3 rd, float tCross, float veil) {
          vec3 outer = lens_(rd, 0.95, 0.14);
          vec3 inner = lens_(rd, 0.42, 0.14);
          float amount = max(outer.x - inner.x, 0.0);
          float front = tCross > 0.0 ? 0.5 + 0.5 * tanh(1.13 * outer.z * (tCross - outer.y)) : 1.0;
          return mix(ICE, WHITE, 0.5) * (${LIGHT.puff} * amount * (front + (1.0 - front) * (1.0 - veil)));
        }
      #endif

      // Where the tilted magnetic field leans toward the disc (two azimuths)
      // it lifts the gas off the rim: 0 to 1 at the flat position q.
      float liftOff(vec2 q) {
        float ml = length(uSpin.xz);
        float lean = ml > 1e-4 ? dot(q, uSpin.xz) / (max(length(q), 1e-3) * ml) : 0.0;
        return min(ml * 4.0, 1.0) * lean * lean;
      }

      void main() {
        vec3 rd = normalize(vRay);
        // Where the ray meets the flat disc, then the warped one: each ring's
        // plane is tried in turn until the ray is on the ring it has reached.
        float slope = abs(rd.y) > 1e-4 ? rd.y : 1e-4;
        float t = -uCam.y / slope;
        vec2 level = (uCam + rd * t).xz;
        vec3 glow = vec3(0.0);
        #ifdef POCKET
          float veil0 = t > 0.0 ? discVeil(length(level)) : 0.0;
          glow = corona(rd, t, veil0) + puff(rd, t, veil0);
        #endif

        // The rim is puffed up, and its inner face, lit full on by the star,
        // is seen across the hole on the far side: where the line of sight
        // leaves the cylinder r = RIM, if it is low enough there and nothing
        // of the disc's surface is in front. It is gas, not a wall: soft,
        // ragged, its height churning as it turns and swelling where the
        // field lifts the gas off; seen edge-on (the hole's two ends) it fades.
        vec4 wall = vec4(0.0);
        {
          vec2 o = uCam.xz;
          float A = max(dot(rd.xz, rd.xz), 1e-6);
          float B = dot(o, rd.xz);
          float Q = B * B - A * (dot(o, o) - RIM * RIM);
          float tw = (-B + sqrt(max(Q, 0.0))) / A;
          if (Q > 0.0 && tw > 0.0 && (tw < t || length(level) < RIM || t <= 0.0)) {
            vec2 q = (uCam + rd * tw).xz;
            float at = atan(q.y, q.x) - orbit(RIM) * uTime;
            float churn = 0.55 + 0.2 * sin(5.0 * at + 1.3) + 0.15 * sin(11.0 * at + 4.0 - 0.7 * uTime) + 0.1 * sin(19.0 * at + 0.4 * uTime);
            float peel = liftOff(q);
            float y = (uCam.y + rd.y * tw) / (0.05 * (0.5 + churn) * (1.0 + 0.8 * peel));
            float face = exp(-0.5 * y * y) * smoothstep(0.05, 0.6, dot(-q / RIM, normalize(-rd.xz)));
            float dw = doppler(q, -rd);
            wall.rgb = mix(ICE, WHITE, 0.7) * (face * churn * (${LIGHT.wall} * dw * dw * dw * (1.0 + 1.2 * peel) + ${LIGHT.lit} * 1.5 * starlit(RIM)));
            wall.a = 0.5 * face;
          }
        }

        // A ray that runs along the disc, or away from it, never arrives.
        if (t <= 0.0 || length(uCam + rd * t) > OUTER * 1.6) {
          gl_FragColor = vec4(emit(wall.rgb + glow), wall.a);
          return;
        }
        for (int i = 0; i < 4; i++) {
          vec3 at = uCam + rd * t;
          vec3 n = ringNormal(length(at));
          float facing = dot(rd, n);
          t -= dot(at, n) / (abs(facing) > 0.03 ? facing : 0.03 * sign(facing + 1e-6));
        }
        vec3 p = uCam + rd * t;
        vec3 n = ringNormal(max(length(p), 1e-3));
        vec3 flat_ = flatten(p);
        vec2 here = flat_.xz;
        // The gas seen here is what the visitor's eddies have carried here.
        flat_.xz = stir(flat_.xz, -1.0);
        float r = max(length(flat_.xz), 1e-3);
        float theta = atan(flat_.z, flat_.x);

        // The pattern's coordinates and how they change across the screen
        // (worked out from the position, which has no seam).
        vec2 dx = dFdx(flat_.xz);
        vec2 dy = dFdy(flat_.xz);
        float r2 = max(dot(flat_.xz, flat_.xz), 1e-6);
        gTurn = theta / 6.2831853;
        gLog = log(r);
        gdTurn = vec2(flat_.x * dx.y - flat_.z * dx.x, flat_.x * dy.y - flat_.z * dy.x) / (r2 * 6.2831853);
        gdLog = vec2(dot(flat_.xz, dx), dot(flat_.xz, dy)) / r2;
        gSpin = orbit(r) / 6.2831853;
        gShear = orbitSlope(r) * r / 6.2831853;

        // The disc ends near the rim (see "inner edge" below); inside it is
        // only the glow.
        if (t <= 0.0 || abs(dot(p, n)) > 0.02 * r || r < RIM * 0.6 || r > OUTER) {
          gl_FragColor = vec4(emit(wall.rgb + glow), wall.a);
          return;
        }

        // The turbulence, at two or three scales (one on the pocket scene,
        // whose channels stand in for the rest).
        vec4 c = flow(1.0, 1.5, 1.0, vec2(0.13, 0.71), 0.0);
        #ifdef POCKET
          float rho = exp(3.4 * (c.g - 0.5));
          float fil = 1.3 * c.r;
          float knots = c.a;
          float lane = c.b;
        #else
          vec4 m = flow(2.0, 3.1, 3.0, vec2(0.57, 0.29), 0.33);
          float rho = exp(2.8 * (c.g - 0.5) + 1.8 * (m.g - 0.5));
          #ifdef FULL
            vec4 f = flow(5.0, 7.7, 6.0, vec2(0.31, 0.83), 0.66);
            float fil = 0.65 * c.r + 0.55 * m.r + 0.3 * f.r;
            float knots = m.a + 0.7 * f.a;
          #else
            float fil = 0.75 * c.r + 0.7 * m.r;
            float knots = m.a;
          #endif
          float lane = max(c.b, 0.8 * m.b);
        #endif

        // The inner edge is soft and ragged: turbulent gas being peeled off
        // by the field, deepest where the tilted field leans toward the disc
        // and lifts it away. It turns with the gas and churns as it goes.
        float peel = liftOff(here);
        #ifdef POCKET
          float fray = 0.22 * (c.g - 0.5) - 0.12 * fil;
        #else
          float fray = 0.2 * (c.g - 0.5) + 0.14 * (m.g - 0.5) - 0.1 * fil;
        #endif
        float rIn = RIM * (1.0 + fray + 0.12 * peel);
        float rimEdge = smoothstep(rIn - 0.035, rIn + 0.045, r);
        // The outer edge is ragged, the turbulence carrying gas out and in.
        float edge = 1.0 - smoothstep(OUTER * (0.66 + 0.12 * c.g), OUTER * (0.9 + 0.08 * c.g), r);
        // Gentle density waves, crowding where the oval orbits do.
        float a = r * stretch(r, theta);
        float waves = 1.0 + 0.13 * sin(8.3 * log(a) + 1.1) + 0.08 * sin(19.7 * log(a) + 4.2);
        // The spiral shocks, their fronts pushed about by the turbulence.
        vec2 sh = shock(r, theta + 0.35 * (c.g - 0.5));
        // Close in the gas is hot and its turbulence fine: smoother. Farther
        // out the filaments stand out more where the gas is dense.
        float contrast = (0.4 + 0.6 * smoothstep(0.6, 2.5, r)) * (0.55 + 0.6 * smoothstep(0.35, 0.65, c.g));
        float structure = mix(1.0, rho * (0.6 + 1.3 * fil) + 2.2 * knots, contrast);
        // Dust lives only where the gas is cool.
        float dusty = smoothstep(0.9, 3.0, r);
        float dark = 1.0 - (0.85 * lane * dusty + 0.7 * sh.y);

        vec3 toCam = normalize(uCam - p);
        float d = doppler(here, toCam);
        float beamed = d * d * d;
        float heat = heatAt(r) + dopplerHeat(d) + 0.06 * (rho - 1.0) + 0.08 * sh.x;

        float gas = glowAt(r) * waves * structure * (1.0 - 0.3 * smoothstep(2.0, 5.0, r) + 2.2 * sh.x) * dark;
        vec3 light = heatColour(heat) * (${LIGHT.gas} * gas * beamed);

        // The rim: the disc's bright, puffed inner edge, a little brighter
        // where the tilted field leans toward the disc and lifts the gas off.
        float rim = exp(-max(r - rIn, 0.0) / 0.07) * (1.0 + 1.2 * peel);
        light += WHITE * (${LIGHT.rim} * rim * beamed * (0.7 + 0.3 * rho));

        // The star's light on the gas: a flash, and its echo.
        light += STARLIGHT * (${LIGHT.lit} * starlit(r) * (0.35 + 0.65 * structure) * dark);

        // A tap sends a ring of light out through the gas.
        if (uRipple.w > 0.0) {
          float age = uRipple.z;
          float from_ = length(flat_.xz - uRipple.xy);
          float front = (from_ - 2.6 * age) / (0.1 + 0.3 * age);
          float ring = uRipple.w * exp(-front * front - 1.4 * age);
          light += mix(AZURE, ICE, 0.4) * (${LIGHT.ripple} * ring * (0.2 + 0.8 * structure) * (0.3 + glowAt(r) * 4.0));
        }

        // A layer seen aslant is looked through for longer. The hot inner
        // disc is thick (its light hardly depends on the angle); the outer
        // disc thinner.
        float slant = min(1.0 / max(abs(dot(rd, n)), 0.2), 4.0);
        light *= mix(1.0, slant, 0.45) * 0.5 * rimEdge * edge;
        // What it hides: more where the gas is dense, dusty, flared and seen aslant.
        float column = rho * (0.5 + 0.9 * smoothstep(0.6, 7.0, r)) * (1.0 + 2.5 * lane * dusty + 2.0 * sh.y) * mix(1.0, slant, 0.6);
        float veil = (1.0 - exp(-1.1 * column)) * 0.95 * rimEdge * edge;
        // The wall, where it is in front, hides the surface behind it.
        light = wall.rgb + (1.0 - wall.a) * light;
        veil = wall.a + (1.0 - wall.a) * veil;
        gl_FragColor = vec4(emit(light + glow * (1.0 - 0.5 * veil)), veil);
      }
    `,
  });
}

// --- Trails and condensations ------------------------------------------------

// Clumps of gas in orbit, each drawn out into an arc of light along its path.
// They travel in bundles strung along nearly the same orbit, sheared into
// short trailing spirals: the disc's filaments. They light up as they pass
// through the spiral shocks.
function makeTrails(g, rand, count, segments, emit) {
  const orbits = new Float32Array(count * 4);
  const look = new Float32Array(count * 3);
  let bundle = { left: 0 };
  for (let i = 0; i < count; i++) {
    if (bundle.left <= 0) {
      const a = 0.7 * (10.6 / 0.7) ** (rand() ** 0.7);
      bundle = {
        a,
        phase: rand() * TAU,
        spread: 0.06 + 0.6 * rand() ** 2, // radians of the orbit it is strung along
        width: a * (0.003 + 0.016 * rand() ** 2),
        light: 0.25 + 1.3 * rand() ** 3,
        left: rand() < 0.15 ? 1 : Math.round(4 + 30 * rand() ** 2),
      };
    }
    bundle.left--;
    const da = gaussian(rand) * bundle.width;
    // The outer side of a bundle lags: a trailing spiral.
    const phase = bundle.phase + gaussian(rand) * bundle.spread - (5 * da) / bundle.a;
    const arc = 0.03 + 0.3 * rand() ** 2;
    orbits.set([bundle.a + da, phase, gaussian(rand) * 0.01 * bundle.a, arc], i * 4);
    // A few are much brighter than the rest.
    look.set([bundle.light * Math.min(0.1 * (1 - rand()) ** -0.6, 3.5), rand(), 0.7 + 0.5 * rand()], i * 3);
  }
  return thing(g, {
    mesh: strips(g, count, segments, { aOrbit: [orbits, 4], aLook: [look, 3] }),
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute vec4 aOrbit; // orbit size, phase, height, arc (radians)
      attribute vec3 aLook;  // light, a number of its own, width
      uniform float uPixelRatio;
      uniform vec3 uCam;
      varying vec3 vLight;
      varying vec2 vShape; // along the trail (0 tail to 1 head), across (-1 to 1)
      ${PALETTE}
      ${DISC}
      ${GAS}
      ${RIBBON}
      void main() {
        float a = aOrbit.x;
        float phi = aOrbit.y + orbit(a) * uTime - aOrbit.w * (1.0 - position.x);
        vec3 p = onRing(a, phi, aOrbit.z);
        vec4 here = modelViewMatrix * vec4(p, 1.0);
        vec4 ahead = modelViewMatrix * vec4(onRing(a, phi + 0.004 + 0.02 * aOrbit.w, aOrbit.z), 1.0);
        float halfWidth = clamp(16.0 / -here.z, 1.0, 2.2) * aLook.z * uPixelRatio;
        gl_Position = edge(here, ahead, position.y, halfWidth);
        vShape = position.xy;
        float d = doppler(p.xz, normalize(uCam - p));
        vec2 sh = shock(a, phi);
        float glow = glowAt(a) * (0.2 + 3.0 * sh.x) * (1.0 - 0.7 * sh.y) * d * d * d;
        vec3 colour = heatColour(heatAt(a) + dopplerHeat(d) + 0.12 + 0.1 * smoothstep(1.0, 3.0, aLook.x));
        // One that passes right in front of the lens would cross the whole frame.
        vLight = (colour * (${LIGHT.trail} * aLook.x * glow) + STARLIGHT * (0.5 * starlit(a) * aLook.x))
               * smoothstep(0.5, 2.5, -here.z);
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      varying vec2 vShape;
      ${emit}
      void main() {
        float across = 1.0 - vShape.y * vShape.y;
        // Brightest at the head, trailing off behind.
        float along = smoothstep(0.0, 0.85, vShape.x) * (1.0 - smoothstep(0.93, 1.0, vShape.x));
        gl_FragColor = vec4(emit(vLight * (across * across * along)), 1.0);
      }
    `,
  });
}

// The densest clumps: sparse condensations in the gas, close to its middle
// plane, faint until they pass through a spiral shock and light up.
const KNOT_BLUR = 1.0; // CSS pixels: a little softer than a star

function makeKnots(g, rand, count, emit) {
  const orbits = new Float32Array(count * 3);
  const look = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const a = 1.1 * (10.6 / 1.1) ** (rand() ** 0.85);
    orbits.set([a, rand() * TAU, gaussian(rand) * 0.008 * a], i * 3);
    look.set([Math.min(0.04 * (1 - rand()) ** -0.7, 1.2), rand()], i * 2);
  }
  return thing(g, {
    mesh: g.mesh({ attributes: { position: [orbits, 3], aLook: [look, 2] }, mode: g.gl.POINTS, count }),
    vertex: /* glsl */ `
      attribute vec3 position;
      attribute vec2 aLook; // light, a number of its own
      uniform float uPixelRatio;
      uniform vec3 uCam;
      varying vec3 vLight;
      ${PALETTE}
      ${DISC}
      ${GAS}
      void main() {
        float a = position.x;
        float phi = position.y + orbit(a) * uTime;
        vec3 p = onRing(a, phi, position.z);
        vec4 view = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * view;
        gl_PointSize = ${(STAR_SPRITE + 2).toFixed(1)} * uPixelRatio;
        float d = doppler(p.xz, normalize(uCam - p));
        vec2 sh = shock(a, phi);
        // Each brightens and fades slowly as it is churned.
        float churn = 0.75 + 0.25 * sin(uTime * (0.05 + 0.1 * aLook.y) + aLook.y * 40.0);
        vec3 colour = heatColour(heatAt(a) + dopplerHeat(d) + 0.15);
        vLight = colour * (${LIGHT.dust} * aLook.x * churn * glowAt(a) * (0.12 + 3.0 * sh.x) * d * d * d * smoothstep(0.5, 2.5, -view.z))
               + STARLIGHT * (0.3 * starlit(a) * aLook.x);
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      ${emit}
      void main() {
        vec2 d = (gl_PointCoord - 0.5) * ${(STAR_SPRITE + 2).toFixed(1)};
        gl_FragColor = vec4(emit(vLight * exp(-dot(d, d) * ${(0.5 / KNOT_BLUR ** 2).toFixed(4)})), 1.0);
      }
    `,
  });
}

// --- The haze ----------------------------------------------------------------

// The disc's thickness: the gas of its flared layer added up along each line
// of sight, nearer gas hiding farther, with the glow of the hot gas round the
// star. Drawn on the inside of a sphere in the disc's frame, into a smaller
// buffer that the lens adds to the rest of the light.
function makeHaze(g, pattern, emit, lite) {
  return thing(g, {
    blend: 'none',
    mesh: g.fullFrame,
    defines: { FLOW_LOD: '2.0', HAZE_STEPS: lite ? 30 : 52 },
    values: { uMap: pattern },
    vertex: RAY,
    fragment: /* glsl */ `
      uniform vec3 uCam;
      uniform float uFrame;
      varying vec3 vRay;
      ${PALETTE}
      ${DISC}
      ${GAS}
      ${FLOW}
      ${emit}
      // The layer's scale height: it flares, thicker (even in proportion)
      // farther out, and is puffed up at the rim.
      float height(float r) {
        return r * (0.04 + 0.035 * smoothstep(0.5, 10.0, r)) + 0.03 * exp(-abs(r - RIM) / 0.1);
      }
      void main() {
        vec3 rd = normalize(vRay);
        float b = dot(uCam, rd);
        float c = dot(uCam, uCam);
        float tCross = -uCam.y / (abs(rd.y) > 1e-5 ? rd.y : 1e-5);
        vec3 sum = corona(rd, tCross, tCross > 0.0 ? discVeil(length((uCam + rd * tCross).xz)) : 0.0);

        float reach = b * b - (c - OUTER * OUTER);
        if (reach > 0.0) {
          float t = max(-b - sqrt(reach), 0.0);
          float end = -b + sqrt(reach);
          // Each pixel starts its samples at a different depth, in a pattern
          // a small blur removes, moved every frame.
          float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * uFrame, vec2(0.06711056, 0.00583715))));
          bool first = true;
          float clear = 1.0; // how much of the light from here on gets out through the gas in front
          for (int i = 0; i < HAZE_STEPS; i++) {
            if (t > end || clear < 0.03) break;
            vec3 p = uCam + rd * t;
            float r = length(p);
            vec3 n = ringNormal(r);
            float y = dot(p, n);
            float h = height(r);
            float out_ = abs(y) - 2.6 * h;
            float slant = max(abs(dot(rd, n)), 0.1);
            // Stride to the layer when outside it, and through it in steps
            // of a fraction of its thickness.
            float stride = max(out_, 0.0) / slant * 0.9 + min(0.42 * h / slant, 0.7);
            if (first && out_ < 0.0) {
              stride *= 0.25 + 0.75 * jitter;
              first = false;
            }
            if (out_ < 0.0 && r > RIM * 0.85 && r < OUTER) {
              vec3 flat_ = flatten(p);
              // (Measured in the disc's plane, so the layer stops at the rim
              // and does not hang over the hole.)
              float rc = length(flat_.xz);
              float theta = atan(flat_.z, flat_.x);
              gTurn = theta / 6.2831853;
              gLog = log(r);
              gSpin = orbit(r) / 6.2831853;
              float rho = exp(2.8 * (flow(1.0, 1.5, 1.0, vec2(0.13, 0.71), 0.0).g - 0.5));
              float across = exp(-0.5 * y * y / (h * h)) / (2.5066 * h);
              float d = doppler(flat_.xz, -rd);
              float amount = glowAt(r) * rho * d * d * d * smoothstep(RIM * 0.95, RIM * 1.35, rc) * (1.0 - smoothstep(OUTER * 0.7, OUTER, r));
              vec3 colour = heatColour(heatAt(r) + dopplerHeat(d) + 0.05);
              float column = across * stride;
              sum += clear * column * (colour * (${LIGHT.haze} * amount) + STARLIGHT * (0.25 * ${LIGHT.lit} * starlit(r) * rho));
              clear *= exp(-0.9 * rho * column);
            }
            t += stride;
          }
        }
        gl_FragColor = vec4(emit(sum), 1.0);
      }
    `,
  });
}

/**
 * The disc, ready to draw. `haze` is drawn into its own smaller buffer (null
 * on the pocket scene, whose surface works its thickness out itself);
 * `layers` are drawn in order into the light.
 * @param {ReturnType<import('./gl.js').createGL>} g
 * @param {{ emit: string, tier: 'full' | 'lite' | 'pocket' }} options
 */
export function createDisc(g, { emit, tier }) {
  const rand = rng(1919);
  const pattern = makePattern(g, tier);
  const surface = makeSurface(g, pattern, emit, tier);
  const [trailCount, segments, knotCount] = { full: [4000, 8, 1000], lite: [2000, 5, 500], pocket: [800, 4, 220] }[tier];
  const trails = makeTrails(g, rand, trailCount, segments, emit);
  const knots = makeKnots(g, rand, knotCount, emit);
  const haze = tier === 'pocket' ? null : makeHaze(g, pattern, emit, tier === 'lite');
  return { haze, layers: [surface, trails, knots] };
}
