// What every part of the pulsar shares: a few measures of the scene, its
// colours, noise, ribbons, and the helpers that make a draw. src/pulsar.js
// says what the scene is and how the parts fit together.

import { FULL_FRAME } from './gl.js';

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

// The disc of gas round the star, in scene units with the star at the origin.
export const DISC_INNER = 0.24;
export const DISC_OUTER = 11.5;
// Where the star's magnetic field takes the gas out of the disc and carries it
// along its lines to the poles (src/pulsar-star.js): the disc's inner rim.
export const MAGNETOSPHERE = 0.45;
export const STIRS = 6; // eddies the visitor can have stirring at once

// A point of light (a star, a clump of gas) has no size of its own but the lens's blur.
export const STAR_SPRITE = 5; // CSS pixels across
export const STAR_BLUR = 0.7; // the blur's standard deviation, CSS pixels

/** Light levels as GLSL literals: 1 is what the exposure turns into mid-grey (src/pulsar-lens.js). */
export const lights = (levels) => Object.fromEntries(Object.entries(levels).map(([name, value]) => [name, value.toFixed(4)]));

// --- Shader pieces -----------------------------------------------------------

// --- Shader pieces -----------------------------------------------------------

// Every colour in the scene. Blue has green in it throughout, so that it
// never leans toward violet.
export const PALETTE = /* glsl */ `
  const vec3 NAVY = vec3(0.010, 0.042, 0.33);
  const vec3 COBALT = vec3(0.035, 0.165, 1.0);
  const vec3 AZURE = vec3(0.12, 0.43, 1.0);
  const vec3 ICE = vec3(0.47, 0.78, 1.0);
  const vec3 WHITE = vec3(0.84, 0.92, 1.0);
`;

export const NOISE = /* glsl */ `
  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float vnoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(
      mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x),
          mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x),
          mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }
  float fbm(vec3 p) {
    float sum = 0.0;
    float amp = 0.5;
    for (int i = 0; i < 6; i++) {
      sum += amp * vnoise(p);
      p = p * 2.03 + 17.1;
      amp *= 0.5;
    }
    return sum / 0.984;
  }
`;

// Fine lines are drawn as flat ribbons a pixel or so wide that always face
// the camera, soft across their width.
export const RIBBON = /* glsl */ `
  uniform vec2 uViewport; // the drawing buffer's size, in pixels
  // A corner of the straight ribbon from a to b (both in view space): "end"
  // is 0 at a and 1 at b, "side" is -1 or 1, "halfWidth" is in pixels.
  vec4 ribbon(vec4 a, vec4 b, float end, float side, float halfWidth) {
    float near = -0.05; // keep both ends in front of the camera
    if (a.z > near && b.z > near) return vec4(2.0, 2.0, 2.0, 1.0);
    if (a.z > near) a = mix(b, a, (near - b.z) / (a.z - b.z));
    if (b.z > near) b = mix(a, b, (near - a.z) / (b.z - a.z));
    vec4 ca = projectionMatrix * a;
    vec4 cb = projectionMatrix * b;
    vec2 along = (cb.xy / cb.w - ca.xy / ca.w) * uViewport;
    float len = length(along);
    vec2 across = len > 1e-4 ? vec2(-along.y, along.x) / len : vec2(0.0, 1.0);
    vec4 clip = mix(ca, cb, end);
    clip.xy += across * side * halfWidth * 2.0 / uViewport * clip.w;
    return clip;
  }
  // An edge of a ribbon that follows a curve: "here" is a point of the curve
  // and "ahead" one a little farther along it, both in view space.
  vec4 edge(vec4 here, vec4 ahead, float side, float halfWidth) {
    vec4 ca = projectionMatrix * here;
    vec4 cb = projectionMatrix * ahead;
    vec2 along = (cb.xy / cb.w - ca.xy / ca.w) * uViewport;
    float len = length(along);
    vec2 across = len > 1e-5 ? vec2(-along.y, along.x) / len : vec2(0.0, 1.0);
    ca.xy += across * side * halfWidth * 2.0 / uViewport * ca.w;
    return ca;
  }
`;

export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// Smootherstep: starts and stops without a jolt.
export const smooth = (t) => {
  const u = clamp(t, 0, 1);
  return u * u * u * (u * (6 * u - 15) + 10);
};
export const wrapAngle = (a) => a - TAU * Math.round(a / TAU);

// Mulberry32: deterministic randomness so every load (and the OG capture)
// gets the same sky.
export function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rand) {
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(TAU * rand());
}

// A strip of quads per instance: x runs 0 to 1 along it, y is the side (-1 or 1).
export function strips(g, count, segments, attributes) {
  const corners = [];
  const index = [];
  for (let s = 0; s <= segments; s++) corners.push(s / segments, -1, s / segments, 1);
  for (let s = 0; s < segments; s++) index.push(s * 2, s * 2 + 2, s * 2 + 1, s * 2 + 1, s * 2 + 2, s * 2 + 3);
  const perInstance = Object.fromEntries(Object.entries(attributes).map(([name, [array, size]]) => [name, [array, size, true]]));
  return g.mesh({
    attributes: { position: [new Float32Array(corners), 2], ...perInstance },
    index: new Uint16Array(index),
    instances: count,
  });
}

// Something drawn in the scene: a program, its geometry, how it adds to what
// is behind it, and the uniforms that are its own.
export function thing(g, { vertex, fragment, defines, mesh, blend = 'add', values = {} }) {
  const program = g.program(vertex, fragment, defines);
  program.values = values;
  return {
    program,
    mesh,
    values,
    draw(shared) {
      g.blend(blend);
      program.use(shared);
      mesh.draw(program);
    },
  };
}

// The view ray through each pixel of a full-frame pass, in some frame: uRay
// holds the projection's four numbers (src/gl.js perspective) and uTurn turns
// the camera's frame into the one wanted.
export const RAY = /* glsl */ `
  attribute vec2 position;
  uniform vec4 uRay;
  uniform mat3 uTurn;
  varying vec3 vRay;
  void main() {
    vRay = uTurn * vec3((position.x + uRay.z) / uRay.x, (position.y + uRay.w) / uRay.y, -1.0);
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

// Draw one picture with a shader, into a texture that is kept.
export function paint(g, target, fragment) {
  const program = g.program(FULL_FRAME, fragment);
  g.bind(target);
  g.blend('none');
  program.use();
  g.fullFrame.draw(program);
  if (target.mip) {
    g.gl.bindTexture(g.gl.TEXTURE_2D, target.texture);
    g.gl.generateMipmap(g.gl.TEXTURE_2D);
  }
  return target;
}
