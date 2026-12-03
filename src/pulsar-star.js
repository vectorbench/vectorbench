// The star, its beams and its magnetic field. See src/pulsar.js for the whole
// scene.
//
// The star is a neutron star: far too small to show a disc, so it is drawn as
// a point of light much brighter than white, which the lens spreads into its
// glare, with the same four thin spikes the telescope's mirror supports put
// on every bright star.
//
// Its magnetic axis is tipped TILT from the axis it spins about, and the two
// beams come out along the magnetic axis, so as the star turns they sweep
// round the spin axis like a lighthouse's. Light takes time to travel out
// along a beam, so the far reaches of it still point where the star pointed a
// moment ago and a turning beam bends a little, like water from a sprinkler.
// A beam that sweeps across the camera flashes.
//
// Inside MAGNETOSPHERE the field holds the gas: it is lifted out of the
// disc's inner rim and falls along the field lines onto the magnetic poles,
// in two curtains that turn with the star. Farther out its lines arch over
// the disc and come down into it, wound back into spirals because the gas
// there turns slower than the star. Those lines are lit only where the
// visitor points (uPointer) or when the star flares (uReveal).
//
// A visitor can drop a clump of gas onto the disc (drop): it spirals in,
// faster and faster, is caught by the field at the rim and falls onto a pole,
// and the star flares; the flash's light runs out through the disc (uEcho).
// Clicking the star sets off a glitch (glitch): it suddenly spins faster, as
// real pulsars do, flares, lights its whole field, and slowly settles.

import { TAU, DEG, MAGNETOSPHERE, DISC_OUTER, STAR_BLUR, lights, PALETTE, RIBBON, strips, thing, clamp, rng, gaussian } from './pulsar-common.js';
import { DISC } from './pulsar-disc.js';

const TILT = 12 * DEG; // between the spin axis and the magnetic axis
const SPIN = TAU / 10; // radians per second the star turns
const STAR_RADIUS = 0.035; // disc units: where field lines end (the star, much enlarged)

const BEAM_LENGTH = 90; // disc units
const BEAM_C = 38; // disc units per second the beam's light travels
const BEAM_CONE = 0.75 * DEG; // the cone's half-width
const PULSE_SPEED = 5.5; // disc units per second the brighter knots in a beam travel
const PULSE_SPACING = 7.5;

const LIGHT = lights({
  star: 20000, // the point's peak; its glare is the lens's
  spike: 2.2,
  beam: 2.6, // the beam's core line far from the star
  beamNear: 64, // and what is added to it at the star
  cone: 0.55, // the light the beam scatters off the gas it crosses
  funnel: 2.2,
  field: 0.5, // the closed field next to the star
  loop: 1.3, // the field over the disc, where it is lit
  clump: 9,
});

// Field lines of a dipole in the star's turning magnetic frame. uMag's
// columns are that frame's axes in the disc's frame: (across, the magnetic
// axis, across).
const DIPOLE = /* glsl */ `
  uniform mat3 uMag;
  const float STAR_R = ${STAR_RADIUS.toFixed(4)};
  // The point at angle th from the magnetic axis on the field line that
  // reaches out to L at the magnetic equator, at azimuth chi round the axis.
  vec3 dipole(float L, float th, float chi) {
    float s = sin(th);
    float r = L * s * s;
    return uMag * vec3(r * s * cos(chi), r * cos(th), r * s * sin(chi));
  }
`;

// --- The star ----------------------------------------------------------------

function makeStar(g, emit, tier) {
  const spike = tier === 'pocket' ? 9 : 14; // CSS pixels the spikes reach at the usual brightness
  return thing(g, {
    mesh: g.mesh({ attributes: { position: [new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2] }, mode: g.gl.TRIANGLE_STRIP, count: 4 }),
    vertex: /* glsl */ `
      attribute vec2 position;
      uniform float uPixelRatio;
      uniform vec2 uViewport;
      uniform float uFlare;
      uniform float uGlint;
      uniform float uStarHover;
      varying vec2 vAt; // CSS pixels from the star
      varying float vFlux;
      varying float vReach;
      void main() {
        vFlux = 1.0 + uFlare + uGlint + 0.35 * uStarHover;
        vReach = ${spike.toFixed(1)} * sqrt(vFlux);
        float size = 5.0 * vReach + 12.0;
        vAt = position * size;
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        clip.xy += position * size * uPixelRatio * 2.0 / uViewport * clip.w;
        gl_Position = clip;
      }
    `,
    fragment: /* glsl */ `
      varying vec2 vAt;
      varying float vFlux;
      varying float vReach;
      ${PALETTE}
      ${emit}
      void main() {
        float d2 = dot(vAt, vAt);
        float point_ = exp(-d2 * ${(0.5 / STAR_BLUR ** 2).toFixed(4)});
        // The hot gas right round it, too small to resolve: a faint fuzz.
        float fuzz = 1.0 / (1.0 + d2 / 6.0) * (1.0 - smoothstep(6.0, 12.0, sqrt(d2)));
        vec2 a = abs(vAt);
        float thin = 1.0 / (2.0 * 0.5 * 0.5);
        float spikes = exp(-a.x / vReach - a.y * a.y * thin) + exp(-a.y / vReach - a.x * a.x * thin);
        spikes *= 1.0 - smoothstep(3.0 * vReach, 5.0 * vReach, max(a.x, a.y));
        vec3 light = WHITE * (${LIGHT.star} * vFlux * point_ + 6.0 * vFlux * fuzz)
                   + mix(ICE, WHITE, 0.6) * (${LIGHT.spike} * vFlux * spikes);
        gl_FragColor = vec4(emit(light), 1.0);
      }
    `,
  });
}

// --- The beams ---------------------------------------------------------------

// One beam: a thin core line along the magnetic axis and the cone of light it
// scatters off the gas, widening with distance. `direction` is 1 for the beam
// that leaves the pole on the spin axis's +y side, -1 for the other.
function makeBeam(g, direction, emit) {
  const spans = [];
  for (let s = 0.02; s < BEAM_LENGTH; ) {
    const next = Math.min(s * 1.2 + 0.02, BEAM_LENGTH);
    spans.push(s, next);
    s = next;
  }
  return thing(g, {
    mesh: strips(g, spans.length / 2, 1, { aSpan: [new Float32Array(spans), 2] }),
    values: { uDirection: direction },
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute vec2 aSpan; // where along the beam this piece starts and ends
      uniform float uPixelRatio;
      uniform float uDirection;
      uniform float uSize;
      uniform vec4 uSpin;
      uniform float uSpinRate;
      varying float vAlong;
      varying float vAcross; // CSS pixels from the centre line
      varying float vCone; // the cone's half-width here, CSS pixels
      ${RIBBON}
      // Where the beam pointed when the light now s along it left the star.
      vec3 pointed(float s) {
        float psi = uSpin.w - uSpinRate * s / ${BEAM_C.toFixed(1)};
        return vec3(${Math.sin(TILT).toFixed(6)} * cos(psi), ${Math.cos(TILT).toFixed(6)}, ${Math.sin(TILT).toFixed(6)} * sin(psi)) * uDirection;
      }
      void main() {
        vec4 a = modelViewMatrix * vec4(pointed(aSpan.x) * aSpan.x, 1.0);
        vec4 b = modelViewMatrix * vec4(pointed(aSpan.y) * aSpan.y, 1.0);
        float s = mix(aSpan.x, aSpan.y, position.x);
        vec4 here = mix(a, b, position.x);
        // CSS pixels per disc unit at this depth.
        float scale = projectionMatrix[1][1] * uViewport.y * 0.5 / max(-here.z, 0.05) * uSize / uPixelRatio;
        vCone = ${Math.tan(BEAM_CONE).toFixed(6)} * s * scale;
        float halfWidth = max(4.0, 3.0 * vCone);
        gl_Position = ribbon(a, b, position.x, position.y, halfWidth * uPixelRatio);
        vAlong = s;
        vAcross = position.y * halfWidth;
      }
    `,
    fragment: /* glsl */ `
      uniform float uTime;
      uniform float uFlare;
      varying float vAlong;
      varying float vAcross;
      varying float vCone;
      ${PALETTE}
      ${emit}
      void main() {
        float d2 = vAcross * vAcross;
        float line = exp(-d2 / (2.0 * 0.46 * 0.46));
        float width = max(vCone, 0.7);
        float cone = exp(-d2 / (2.0 * width * width));
        float pulse = pow(0.5 + 0.5 * cos(6.2831853 * (vAlong - ${PULSE_SPEED.toFixed(2)} * uTime) / ${PULSE_SPACING.toFixed(2)}), 14.0);
        float far = 1.0 - smoothstep(${(BEAM_LENGTH * 0.45).toFixed(1)}, ${BEAM_LENGTH.toFixed(1)}, vAlong);
        // A flare runs out along the beam at the speed of its light.
        float flare = uFlare * 0.05;
        float power = (1.0 + 0.8 * pulse + flare) * far;
        float core = (${LIGHT.beam} + ${LIGHT.beamNear} / pow(1.0 + vAlong / 0.7, 1.5)) * power;
        // The cone's light is the beam's power spread across its width.
        float scattered = ${LIGHT.cone} * power / (0.4 + width) / (1.0 + vAlong / 25.0);
        gl_FragColor = vec4(emit(WHITE * (line * core) + mix(AZURE, ICE, 0.55) * (cone * scattered)), 1.0);
      }
    `,
  });
}

// --- The field next to the star ----------------------------------------------

// The gas the field lifts out of the disc's inner rim and drops onto the
// poles: strands along the field lines from the rim, in two curtains where
// the tipped field leans down toward the disc.
function makeFunnels(g, emit, tier) {
  const rand = rng(77);
  const count = tier === 'pocket' ? 110 : tier === 'lite' ? 200 : 320;
  const strand = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    strand.set([rand() * TAU, 1 + 0.16 * rand() ** 1.5, rand()], i * 3);
  }
  return thing(g, {
    mesh: strips(g, count, tier === 'pocket' ? 14 : 22, { aStrand: [strand, 3] }),
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute vec3 aStrand; // azimuth on the rim (from the magnetic axis's), rim radius (of MAGNETOSPHERE), a number of its own
      uniform float uPixelRatio;
      uniform vec4 uSpin;
      uniform vec4 uPointer;
      uniform float uReveal;
      uniform float uFlare;
      uniform float uTime;
      varying vec3 vLight;
      varying float vAcross;
      ${PALETTE}
      ${RIBBON}
      ${DIPOLE}
      void main() {
        float R = ${MAGNETOSPHERE.toFixed(4)} * aStrand.y;
        float phi = uSpin.w + aStrand.x;
        vec3 rim = vec3(R * cos(phi), 0.0, R * sin(phi));
        vec3 m = rim * uMag; // the rim point in the magnetic frame
        float thP = acos(clamp(m.y / R, -1.0, 1.0));
        float chi = atan(m.z, m.x);
        float sP = max(sin(thP), 0.05);
        float L = R / (sP * sP);
        float thEnd = asin(sqrt(min(STAR_R / L, 1.0)));
        if (thP > 1.5707963) thEnd = 3.1415927 - thEnd;
        // Gas falls faster as it goes, so the strand is drawn evenly in time.
        float u = position.x;
        float th = mix(thP, thEnd, u);
        vec4 here = modelViewMatrix * vec4(dipole(L, th, chi), 1.0);
        vec4 ahead = modelViewMatrix * vec4(dipole(L, mix(thP, thEnd, u + 0.02), chi), 1.0);
        gl_Position = edge(here, ahead, position.y, (0.7 + 0.5 * aStrand.z) * uPixelRatio);
        vAcross = position.y;
        // Gas leaves the rim most readily where the field dips toward it.
        float lean = abs(cos(thP)) / ${Math.sin(TILT).toFixed(6)};
        float feed = smoothstep(0.25, 0.95, lean) * (0.4 + 0.6 * aStrand.z);
        // Knots of gas running down the strand.
        float knots = pow(0.5 + 0.5 * sin(6.2831853 * (u * 4.0 - uTime * (0.9 + 0.6 * aStrand.z) + aStrand.z * 9.0)), 3.0);
        float heat = u * u * u;
        float rise = smoothstep(0.0, 0.12, u);
        vec4 clip = projectionMatrix * here;
        vec2 px = (clip.xy / clip.w * 0.5 + 0.5) * uViewport;
        float d = length(px - uPointer.xy) / uPointer.z;
        float lit = 1.0 + 1.5 * max(uPointer.w * exp(-d * d), uReveal) + 0.08 * uFlare;
        vec3 colour = mix(mix(AZURE, ICE, 0.5 + 0.5 * u), WHITE, heat);
        vLight = colour * (${LIGHT.funnel} * feed * rise * lit * (0.12 + 2.4 * heat) * (0.45 + 0.55 * knots));
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      varying float vAcross;
      ${emit}
      void main() {
        float across = 1.0 - vAcross * vAcross;
        gl_FragColor = vec4(emit(vLight * across * across), 1.0);
      }
    `,
  });
}

// The closed field right round the star, inside the rim: loops from one
// hemisphere of the star to the other, turning with it. Faint unless lit.
function makeMagnetosphere(g, emit, tier) {
  const rand = rng(31);
  const count = tier === 'pocket' ? 24 : 48;
  const line = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const L = STAR_RADIUS * 2.5 + (MAGNETOSPHERE * 0.95 - STAR_RADIUS * 2.5) * (i % 6) / 5 + 0.02 * rand();
    line.set([L, (Math.floor(i / 6) / (count / 6)) * TAU + 0.3 * rand(), rand()], i * 3);
  }
  return thing(g, {
    mesh: strips(g, count, tier === 'pocket' ? 16 : 28, { aLine: [line, 3] }),
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute vec3 aLine; // reach at the magnetic equator, azimuth, a number of its own
      uniform float uPixelRatio;
      uniform float uTime;
      uniform vec4 uPointer;
      uniform float uReveal;
      varying vec3 vLight;
      varying float vAcross;
      ${PALETTE}
      ${RIBBON}
      ${DIPOLE}
      void main() {
        float L = aLine.x;
        float th0 = asin(sqrt(min(STAR_R / L, 1.0)));
        float u = position.x;
        float th = mix(th0, 3.1415927 - th0, u);
        vec4 here = modelViewMatrix * vec4(dipole(L, th, aLine.y), 1.0);
        vec4 ahead = modelViewMatrix * vec4(dipole(L, mix(th0, 3.1415927 - th0, u + 0.02), aLine.y), 1.0);
        gl_Position = edge(here, ahead, position.y, 0.8 * uPixelRatio);
        vAcross = position.y;
        vec4 clip = projectionMatrix * here;
        vec2 px = (clip.xy / clip.w * 0.5 + 0.5) * uViewport;
        float d = length(px - uPointer.xy) / uPointer.z;
        float lit = 0.15 + max(uPointer.w * exp(-d * d), uReveal);
        // Charged particles running along it.
        float flow = pow(0.5 + 0.5 * sin(6.2831853 * (u * 3.0 - uTime * 0.5 + aLine.z * 5.0)), 4.0);
        vLight = mix(AZURE, ICE, 0.6) * (${LIGHT.field} * lit * (0.35 + 0.65 * flow));
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      varying float vAcross;
      ${emit}
      void main() {
        float across = 1.0 - vAcross * vAcross;
        gl_FragColor = vec4(emit(vLight * across * across), 1.0);
      }
    `,
  });
}

// --- The field over the disc ------------------------------------------------

// The star's field beyond the rim: lines that leave the star near a magnetic
// pole, arch out over the disc and come down into it. The disc turns slower
// than the star out there, so each line trails behind in a spiral, more the
// farther out it reaches. They turn with the star. Only the side the camera
// sees is drawn (the disc hides the other), and only where they are lit: near
// the pointer, or all at once when the star flares.
function makeFieldLines(g, emit, tier) {
  const rand = rng(4242);
  const [around, out] = tier === 'pocket' ? [10, 6] : tier === 'lite' ? [14, 8] : [18, 9];
  const count = around * out;
  const line = new Float32Array(count * 4);
  const near = MAGNETOSPHERE * 2;
  const far = DISC_OUTER * 0.8;
  for (let i = 0; i < count; i++) {
    const k = i % out;
    const j = Math.floor(i / out);
    const L = near * (far / near) ** ((k + 0.2 + 0.6 * rand()) / out);
    line.set([L, ((j + 0.35 * k + 0.4 * rand()) / around) * TAU, 0.55 + 0.6 * rand(), rand()], i * 4);
  }
  const lines = thing(g, {
    mesh: strips(g, count, tier === 'pocket' ? 26 : 44, { aLine: [line, 4] }),
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute vec4 aLine; // how far out it comes down into the disc, azimuth round the magnetic axis, light, a number of its own
      uniform float uPixelRatio;
      uniform vec4 uPointer;
      uniform float uReveal;
      uniform vec3 uCam;
      varying vec3 vLight;
      varying float vAcross;
      ${PALETTE}
      ${DISC}
      ${RIBBON}
      ${DIPOLE}
      float L, chi, side;
      vec3 at(float u) {
        float th0 = asin(sqrt(min(STAR_R / L, 1.0)));
        float th = mix(th0, 1.5707963, u);
        if (side < 0.0) th = 3.1415927 - th;
        vec3 p = dipole(L, th, chi);
        // Bring its end down onto the disc (the magnetic equator is tipped from it).
        p.y -= dipole(L, 1.5707963, chi).y * u * u;
        // Trail behind the star's turn.
        float a = -(0.35 + 0.09 * L) * pow(length(p.xz) / L, 2.0);
        float c = cos(a);
        float s = sin(a);
        p.xz = vec2(c * p.x - s * p.z, s * p.x + c * p.z);
        return lift(p);
      }
      float pointerAt(vec4 view) {
        vec4 clip = projectionMatrix * view;
        if (clip.w <= 0.0) return 0.0;
        vec2 px = (clip.xy / clip.w * 0.5 + 0.5) * uViewport;
        float d = length(px - uPointer.xy) / uPointer.z;
        return uPointer.w * exp(-d * d);
      }
      void main() {
        L = aLine.x;
        chi = aLine.y;
        side = uCam.y >= 0.0 ? 1.0 : -1.0;
        float u = position.x;
        vec4 here = modelViewMatrix * vec4(at(u), 1.0);
        vec4 ahead = modelViewMatrix * vec4(at(u + 0.01), 1.0);
        gl_Position = edge(here, ahead, position.y, 1.6 * uPixelRatio);
        vAcross = position.y;
        float lit = max(pointerAt(here), uReveal);
        // Charged particles streaming out along it.
        float flow = pow(0.5 + 0.5 * sin(6.2831853 * (u * (0.8 + 0.55 * L) - uTime * 0.7 + aLine.w * 7.0)), 4.0);
        // Where the lines crowd together at the pole they fade, so the pole is not a blot.
        float ends = smoothstep(0.02, 0.12, u) * (1.0 - 0.6 * smoothstep(0.8, 1.0, u));
        vec3 colour = mix(mix(ICE, WHITE, 0.5), mix(ICE, AZURE, 0.45), smoothstep(0.05, 0.5, u));
        vLight = colour * (${LIGHT.loop} * aLine.z * lit * ends * (0.3 + 0.7 * flow));
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      varying float vAcross;
      ${emit}
      void main() {
        float d2 = vAcross * vAcross;
        gl_FragColor = vec4(emit(vLight * (exp(-d2 * 7.0) + 0.15 * exp(-d2 * 1.5))), 1.0);
      }
    `,
  });
  // Nothing to draw while nothing lights them.
  const draw = lines.draw;
  lines.draw = (shared) => {
    if (shared.uPointer[3] > 0.004 || shared.uReveal > 0) draw(shared);
  };
  return lines;
}

// --- Clumps a visitor drops --------------------------------------------------

const CLUMPS = 4; // at once
const TRAIL = 64; // positions kept for each clump's trail
const TRAIL_RATE = 30; // positions a second

function makeClumps(g, emit) {
  const gl = g.gl;
  // Each row: a clump's positions in the disc's flat frame (xyz) and light (w),
  // newest first. Read by the vertex shaders.
  const data = new Float32Array(TRAIL * CLUMPS * 4);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TRAIL, CLUMPS, 0, gl.RGBA, gl.FLOAT, data);
  const upload = () => {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TRAIL, CLUMPS, gl.RGBA, gl.FLOAT, data);
  };

  const rows = new Float32Array(CLUMPS).map((_, i) => i);
  const read = /* glsl */ `
    precision highp sampler2D;
    uniform sampler2D uTrail;
    vec4 trailAt(float i, float row) {
      return texelFetch(uTrail, ivec2(int(clamp(i, 0.0, ${(TRAIL - 1).toFixed(1)})), int(row)), 0);
    }
  `;
  const trail = thing(g, {
    mesh: strips(g, CLUMPS, TRAIL - 1, { aRow: [rows, 1] }),
    values: { uTrail: texture },
    vertex: /* glsl */ `
      attribute vec2 position;
      attribute float aRow;
      uniform float uPixelRatio;
      varying vec3 vLight;
      varying float vAcross;
      ${PALETTE}
      ${DISC}
      ${RIBBON}
      ${read}
      void main() {
        float f = position.x * ${(TRAIL - 1).toFixed(1)};
        float i = floor(f);
        vec4 a = trailAt(i, aRow);
        vec4 b = trailAt(i + 1.0, aRow);
        vec4 p = mix(a, b, f - i);
        vec4 newer = trailAt(i - 1.0, aRow);
        if (p.w <= 0.0) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          vLight = vec3(0.0);
          vAcross = 0.0;
          return;
        }
        vec4 here = modelViewMatrix * vec4(lift(p.xyz), 1.0);
        vec4 ahead = modelViewMatrix * vec4(lift(i == 0.0 ? 2.0 * p.xyz - b.xyz : newer.xyz), 1.0);
        float fade = pow(1.0 - position.x, 1.6);
        gl_Position = edge(here, ahead, position.y, (1.0 + 2.2 * fade) * uPixelRatio);
        vAcross = position.y;
        // Hotter (whiter) the closer it has come to the star.
        float r = length(p.xyz);
        vec3 colour = mix(mix(AZURE, ICE, 0.6), WHITE, 1.0 / (1.0 + r * r * 4.0));
        vLight = colour * (${LIGHT.clump} * 0.4 * p.w * fade * (1.0 + 2.0 / (1.0 + r * 3.0)));
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      varying float vAcross;
      ${emit}
      void main() {
        float across = 1.0 - vAcross * vAcross;
        gl_FragColor = vec4(emit(vLight * across * across), 1.0);
      }
    `,
  });
  const heads = thing(g, {
    mesh: g.mesh({ attributes: { position: [rows, 1] }, mode: gl.POINTS, count: CLUMPS }),
    values: { uTrail: texture },
    vertex: /* glsl */ `
      attribute float position;
      uniform float uPixelRatio;
      varying vec3 vLight;
      ${PALETTE}
      ${DISC}
      ${read}
      void main() {
        vec4 p = trailAt(0.0, position);
        vec4 view = modelViewMatrix * vec4(lift(p.xyz), 1.0);
        gl_Position = p.w > 0.0 ? projectionMatrix * view : vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 13.0 * uPixelRatio;
        float r = length(p.xyz);
        vLight = mix(ICE, WHITE, 0.5 + 0.5 / (1.0 + r)) * (${LIGHT.clump} * p.w);
      }
    `,
    fragment: /* glsl */ `
      varying vec3 vLight;
      ${emit}
      void main() {
        vec2 d = (gl_PointCoord - 0.5) * 13.0;
        float r2 = dot(d, d);
        gl_FragColor = vec4(emit(vLight * (exp(-r2 * 0.7) + 0.1 * exp(-r2 * 0.06))), 1.0);
      }
    `,
  });
  return { data, upload, layers: [trail, heads] };
}

// --- Mount -------------------------------------------------------------------

/**
 * The star, its beams and its field, and what the star is doing.
 *
 * `step(dt, shared, still)` advances the star (spin, glitches, flares, clumps)
 * and writes its uniforms into `shared`: uSpin, uSpinRate, uMag, uFlare,
 * uEcho, uReveal, uGlint. `drop(x, z)` lets a clump of gas go at a point of
 * the disc (its flat frame); `glitch()` sets the star spinning faster.
 *
 * Drawn in this order: beams[far], (the disc), field (after the disc),
 * beams[near], star.
 */
export function createStar(g, { emit, tier }) {
  const beams = [1, -1].map((direction) => makeBeam(g, direction, emit));
  const star = makeStar(g, emit, tier);
  const clumps = makeClumps(g, emit);
  const data = clumps.data;
  const field = [makeFieldLines(g, emit, tier), makeMagnetosphere(g, emit, tier), makeFunnels(g, emit, tier), ...clumps.layers];

  const sinT = Math.sin(TILT);
  const cosT = Math.cos(TILT);
  const state = {
    phase: 0, // radians the star has turned beyond SPIN * time
    extra: 0, // radians per second it spins faster after a glitch
    flare: 0,
    reveal: 0,
    revealHold: 0,
    echo: null, // { age, strength }
  };
  const mag = new Float32Array(9);

  // The star's magnetic frame at spin phase psi (columns: across, axis, across).
  function frame(psi) {
    const c = Math.cos(psi);
    const s = Math.sin(psi);
    mag.set([cosT * c, -sinT, cosT * s, sinT * c, cosT, sinT * s, -s, 0, c]);
    return mag;
  }
  // A point of a dipole field line, in the disc's frame (see DIPOLE).
  const dipole = (L, th, chi) => {
    const s = Math.sin(th);
    const r = L * s * s;
    const x = r * s * Math.cos(chi);
    const y = r * Math.cos(th);
    const z = r * s * Math.sin(chi);
    return [mag[0] * x + mag[3] * y + mag[6] * z, mag[1] * x + mag[4] * y + mag[7] * z, mag[2] * x + mag[5] * y + mag[8] * z];
  };

  // Clumps: falling round the disc ('fall'), riding a field line ('ride'),
  // then gone, their trail fading ('fade').
  const live = Array.from({ length: CLUMPS }, () => ({ stage: 'off', since: 0, light: 0, trail: [] }));

  function drop(x, z) {
    const c = live.find((k) => k.stage === 'off') ?? live.reduce((a, b) => (a.since > b.since ? a : b));
    Object.assign(c, { stage: 'fall', r: Math.max(Math.hypot(x, z), MAGNETOSPHERE * 1.05), phi: Math.atan2(z, x), since: 0, light: 0, trail: [], tick: 0 });
  }

  function flash(strength) {
    state.flare += strength;
    state.echo = { age: 0, strength: Math.min(1 + strength / 15, 3) };
  }

  function glitch() {
    state.extra = SPIN * 2.5;
    flash(30);
    state.reveal = 1;
    state.revealHold = 0.6;
  }

  function stepClump(c, dt) {
    if (c.stage === 'off') return null;
    c.since += dt;
    let at = null;
    if (c.stage === 'fall') {
      // Round with the gas, faster and faster, and in.
      c.phi += 1.9 * c.r ** -1.5 * dt;
      c.r -= 1.25 * c.r ** 0.3 * dt;
      c.light = Math.min(c.light + dt * 4, 1);
      if (c.r <= MAGNETOSPHERE) {
        // Caught by the field: from here it follows the line it is on.
        c.r = MAGNETOSPHERE;
        const p = [c.r * Math.cos(c.phi), 0, c.r * Math.sin(c.phi)];
        const m = [mag[0] * p[0] + mag[1] * p[1] + mag[2] * p[2], mag[3] * p[0] + mag[4] * p[1] + mag[5] * p[2], mag[6] * p[0] + mag[7] * p[1] + mag[8] * p[2]];
        const th = Math.acos(clamp(m[1] / c.r, -1, 1));
        const s = Math.max(Math.sin(th), 0.05);
        c.L = c.r / (s * s);
        c.chi = Math.atan2(m[2], m[0]);
        c.th0 = th;
        const end = Math.asin(Math.sqrt(Math.min(STAR_RADIUS / c.L, 1)));
        c.th1 = th > Math.PI / 2 ? Math.PI - end : end;
        c.stage = 'ride';
        c.t = 0;
      }
      at = [c.r * Math.cos(c.phi), 0.012 + 0.01 * c.r, c.r * Math.sin(c.phi)];
    }
    if (c.stage === 'ride') {
      c.t += dt;
      const k = Math.min((c.t / 0.5) ** 2, 1);
      at = dipole(c.L, c.th0 + (c.th1 - c.th0) * k, c.chi);
      c.light = 1 + 1.5 * k;
      if (k >= 1) {
        c.stage = 'fade';
        c.t = 0;
        flash(16);
        state.reveal = Math.max(state.reveal, 0.35);
      }
    }
    if (c.stage === 'fade') {
      c.t += dt;
      c.light = 0;
      if (c.t > 1.2) {
        c.stage = 'off';
        c.trail = [];
      }
    }
    return at;
  }

  function writeClump(c, i, at, dt) {
    if (at) {
      c.tick += dt;
      if (!c.trail.length || c.tick >= 1 / TRAIL_RATE) {
        c.tick = 0;
        c.trail.unshift([...at, c.light]);
        if (c.trail.length > TRAIL) c.trail.length = TRAIL;
      } else {
        c.trail[0] = [...at, c.light];
      }
    } else if (c.stage === 'fade' && c.trail.length) {
      // The trail drains into the star.
      c.tick += dt;
      if (c.tick >= 1 / TRAIL_RATE) {
        c.tick = 0;
        c.trail.pop();
      }
    }
    const row = i * TRAIL * 4;
    data.fill(0, row, row + TRAIL * 4);
    c.trail.forEach((p, j) => data.set([p[0], p[1], p[2], c.stage === 'fade' ? 0.6 * Math.max(1 - c.t, 0) + 0.001 : Math.max(p[3], 0.001)], row + j * 4));
    // The head is drawn only while the clump is falling or riding.
    if (c.stage === 'fade' && c.trail.length) data[row + 3] = 0.001;
  }

  let touched = false;
  function step(dt, shared, still) {
    state.extra *= Math.exp(-dt / 2.5);
    if (!still) state.phase += state.extra * dt;
    const rate = SPIN + state.extra;
    const psi = SPIN * shared.uTime + state.phase;
    frame(psi);
    shared.uMag = mag;
    shared.uSpin.set([mag[3], mag[4], mag[5], psi]);
    shared.uSpinRate = rate;

    state.flare *= Math.exp(-dt / 0.35);
    if (state.flare < 0.01) state.flare = 0;
    shared.uFlare = state.flare;

    if (state.revealHold > 0) state.revealHold -= dt;
    else state.reveal *= Math.exp(-dt / 1.1);
    if (state.reveal < 0.003) state.reveal = 0;
    shared.uReveal = state.reveal;

    if (state.echo) {
      const e = state.echo;
      e.age += dt;
      const front = 7 * e.age;
      shared.uEcho.set([front, 0.25 + 0.06 * front, e.strength * Math.exp(-e.age / 1.6), 0]);
      if (front > DISC_OUTER * 1.1) {
        state.echo = null;
        shared.uEcho.fill(0);
      }
    }

    // A beam pointed right at the camera: the pulse a radio telescope sees.
    const [cx, cy, cz] = shared.uCam;
    const cl = Math.hypot(cx, cy, cz) || 1;
    const facing = Math.abs(mag[3] * cx + mag[4] * cy + mag[5] * cz) / cl;
    const off = Math.acos(Math.min(facing, 1));
    shared.uGlint = 40 * Math.exp(-((off / 0.06) ** 2));

    let any = false;
    live.forEach((c, i) => {
      if (c.stage === 'off' && !c.trail.length) return;
      any = true;
      writeClump(c, i, stepClump(c, dt), dt);
    });
    if (any || touched) clumps.upload();
    touched = any;
  }

  return { beams, star, field, step, drop, glitch };
}
