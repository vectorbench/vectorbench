// The little WebGL2 the pulsar needs, and nothing else: programs whose
// uniforms are set by name, buffers of points and instanced strips, render
// targets, and the few matrices the camera uses. It replaces three.js, which
// was most of the homepage's script (about 500 KB) for about a dozen draws.
//
// Shaders are written in GLSL ES 1 style (attribute, varying, texture2D,
// gl_FragColor) and compiled as GLSL ES 3, so they can still use textureLod,
// textureGrad and dFdx.

const VERTEX_HEAD = `#version 300 es
precision highp float;
precision highp int;
#define attribute in
#define varying out
#define texture2D texture
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelViewMatrix;
uniform vec3 cameraPosition;
`;

const FRAGMENT_HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
#define varying in
#define texture2D texture
out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
`;

// One triangle that covers the screen: every full-frame pass draws it.
export const FULL_FRAME = /* glsl */ `
  attribute vec2 position;
  varying vec2 vUv;
  void main() {
    vUv = position * 0.5 + 0.5;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

/**
 * The canvas's WebGL2 context, or null. A canvas has only one: asked for
 * again, the same one comes back. The GPU sets a new one up in the
 * background, but the first call that needs an answer from it waits until
 * that is done (100 to 200 ms, cold), so src/main.js asks early and calls
 * createGL a little later.
 */
export const contextFor = (canvas, { preserveDrawingBuffer = false } = {}) =>
  canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: 'default',
    preserveDrawingBuffer,
  });

export function createGL(canvas, { preserveDrawingBuffer = false } = {}) {
  const gl = contextFor(canvas, { preserveDrawingBuffer });
  if (!gl) return null;

  const has = (name) => !!gl.getExtension(name);
  const floatTargets = has('EXT_color_buffer_float') || has('EXT_color_buffer_half_float');
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);

  const programs = [];

  function shader(type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  }

  /**
   * A program, linked in the background where the driver allows. `defines`
   * become #defines. Uniforms are set with `set(name, value)`; a texture value
   * is a target or a { texture } object.
   */
  function program(vertex, fragment, defines = {}, { raw = false } = {}) {
    const defs = Object.entries(defines)
      .map(([k, v]) => `#define ${k} ${v}\n`)
      .join('');
    const vs = shader(gl.VERTEX_SHADER, raw ? vertex : VERTEX_HEAD + defs + vertex);
    const fs = shader(gl.FRAGMENT_SHADER, raw ? fragment : FRAGMENT_HEAD + defs + fragment);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'position');
    gl.linkProgram(p);
    const entry = { p, vs, fs, uniforms: null, values: {} };

    // Locations are read only once linking is done, so linking can run in
    // the background meanwhile.
    function ready() {
      if (entry.uniforms) return entry;
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        const log = gl.getShaderInfoLog(vs) || gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(p);
        throw new Error(`pulsar shader: ${log}`);
      }
      entry.uniforms = {};
      let unit = 0;
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const info = gl.getActiveUniform(p, i);
        const name = info.name.replace(/\[0\]$/, '');
        entry.uniforms[name] = {
          type: info.type,
          location: gl.getUniformLocation(p, info.name),
          unit: info.type === gl.SAMPLER_2D ? unit++ : -1,
        };
      }
      entry.attributes = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i < n; i++) {
        const info = gl.getActiveAttrib(p, i);
        entry.attributes[info.name] = gl.getAttribLocation(p, info.name);
      }
      return entry;
    }

    entry.ready = ready;
    entry.done = () => !parallel || gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR);
    entry.use = (values = {}) => {
      ready();
      gl.useProgram(p);
      for (const [name, u] of Object.entries(entry.uniforms)) {
        const value = name in values ? values[name] : entry.values[name];
        if (value === undefined) continue;
        setUniform(u, value);
      }
      return entry;
    };
    programs.push(entry);
    return entry;
  }

  function setUniform(u, v) {
    const l = u.location;
    switch (u.type) {
      case gl.FLOAT:
        return typeof v === 'number' ? gl.uniform1f(l, v) : gl.uniform1fv(l, v);
      case gl.FLOAT_VEC2:
        return gl.uniform2fv(l, v);
      case gl.FLOAT_VEC3:
        return gl.uniform3fv(l, v);
      case gl.FLOAT_VEC4:
        return gl.uniform4fv(l, v);
      case gl.FLOAT_MAT3:
        return gl.uniformMatrix3fv(l, false, v);
      case gl.FLOAT_MAT4:
        return gl.uniformMatrix4fv(l, false, v);
      case gl.SAMPLER_2D:
        gl.activeTexture(gl.TEXTURE0 + u.unit);
        gl.bindTexture(gl.TEXTURE_2D, v.texture ?? v);
        return gl.uniform1i(l, u.unit);
    }
  }

  /** Wait until every program so far has linked (in the background if possible). */
  function compiled() {
    return new Promise((resolve) => {
      const check = () => (programs.every((e) => e.done()) ? resolve() : requestAnimationFrame(check));
      check();
    });
  }

  // --- Textures and targets ----------------------------------------------------

  function texture(width, height, { float = false, filter = 'linear', mip = false, wrapS = 'clamp', wrapT = 'clamp', data = null } = {}) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    const wrap = { clamp: gl.CLAMP_TO_EDGE, repeat: gl.REPEAT };
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap[wrapS]);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap[wrapT]);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    const result = { texture: t, width, height, float, mip };
    result.resize = (w, h) => {
      result.width = w;
      result.height = h;
      gl.bindTexture(gl.TEXTURE_2D, t);
      if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    };
    result.resize(width, height);
    result.anisotropy = (n) => {
      if (!aniso) return;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(n, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    };
    return result;
  }

  /** A texture that can be drawn into. */
  function target(width, height, options = {}) {
    const t = texture(Math.max(width, 1), Math.max(height, 1), options);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    t.framebuffer = fb;
    const resize = t.resize;
    t.setSize = (w, h) => {
      w = Math.max(Math.round(w), 1);
      h = Math.max(Math.round(h), 1);
      if (w !== t.width || h !== t.height) resize(w, h);
    };
    t.dispose = () => {
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(t.texture);
    };
    return t;
  }

  /** Draw into a target (or the canvas, with null) at its full size. */
  function bind(into) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, into ? into.framebuffer : null);
    if (into) gl.viewport(0, 0, into.width, into.height);
    else gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  // --- Geometry ----------------------------------------------------------------

  const buffers = new Map(); // one GPU buffer per typed array

  function buffer(array, kind = gl.ARRAY_BUFFER) {
    if (buffers.has(array)) return buffers.get(array);
    const b = gl.createBuffer();
    gl.bindBuffer(kind, b);
    gl.bufferData(kind, array, gl.STATIC_DRAW);
    buffers.set(array, b);
    return b;
  }

  /**
   * Geometry: `attributes` is { name: [Float32Array, size, perInstance?] }.
   * `position` is always attribute 0. Arrays are bound to a program on first draw.
   */
  function mesh({ attributes, index = null, mode = gl.TRIANGLES, count, instances = 0 }) {
    const vaos = new Map();
    const m = { attributes, index, mode, count, instances };
    m.draw = (entry) => {
      let vao = vaos.get(entry);
      if (!vao) {
        vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        for (const [name, [array, size, perInstance]] of Object.entries(attributes)) {
          const loc = name === 'position' ? 0 : entry.attributes[name];
          if (loc === undefined || loc < 0) continue;
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer(array));
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
          gl.vertexAttribDivisor(loc, perInstance ? 1 : 0);
        }
        if (index) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer(index, gl.ELEMENT_ARRAY_BUFFER));
        vaos.set(entry, vao);
      }
      gl.bindVertexArray(vao);
      if (index) {
        if (m.instances) gl.drawElementsInstanced(m.mode, index.length, gl.UNSIGNED_SHORT, 0, m.instances);
        else gl.drawElements(m.mode, index.length, gl.UNSIGNED_SHORT, 0);
      } else if (m.instances) gl.drawArraysInstanced(m.mode, 0, m.count, m.instances);
      else gl.drawArrays(m.mode, 0, m.count);
      gl.bindVertexArray(null);
    };
    return m;
  }

  const fullFrame = mesh({ attributes: { position: [new Float32Array([-1, -1, 3, -1, -1, 3]), 2] }, count: 3 });

  /** How what is drawn is added to what is there. */
  function blend(mode) {
    if (mode === 'none') return gl.disable(gl.BLEND);
    gl.enable(gl.BLEND);
    if (mode === 'add') gl.blendFunc(gl.ONE, gl.ONE);
    else if (mode === 'over') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  return { gl, floatTargets, program, compiled, texture, target, bind, mesh, fullFrame, blend };
}

// --- Matrices (column-major, as GL wants them) ---------------------------------

/**
 * A perspective projection whose frame is shifted by (shiftX, shiftY) of its
 * own width and height, so the point it looks at sits off center. Returns the
 * matrix and the four numbers that turn a screen position into a view ray.
 */
export function perspective(fovDeg, aspect, near, far, shiftX = 0, shiftY = 0) {
  const top = near * Math.tan((fovDeg * Math.PI) / 360);
  const height = 2 * top;
  const width = aspect * height;
  const left = -0.5 * width + shiftX * width;
  const t = top - shiftY * height;
  const r = left + width;
  const b = t - height;
  const x = (2 * near) / (r - left);
  const y = (2 * near) / (t - b);
  const a = (r + left) / (r - left);
  const c = (t + b) / (t - b);
  const m = new Float32Array(16);
  m[0] = x;
  m[5] = y;
  m[8] = a;
  m[9] = c;
  m[10] = -(far + near) / (far - near);
  m[11] = -1;
  m[14] = (-2 * far * near) / (far - near);
  return { matrix: m, ray: new Float32Array([x, y, a, c]) };
}

/** The view matrix of a camera at `eye` looking at the origin, and its turn (a 3x3). */
export function lookAtOrigin(eye) {
  let [zx, zy, zz] = eye;
  const zl = Math.hypot(zx, zy, zz) || 1;
  zx /= zl;
  zy /= zl;
  zz /= zl;
  // x = up × z, with up = (0, 1, 0)
  let xx = zz,
    xz = -zx;
  const xl = Math.hypot(xx, xz) || 1;
  xx /= xl;
  xz /= xl;
  const yx = zy * xz,
    yy = zz * xx - zx * xz,
    yz = -zy * xx;
  const turn = new Float32Array([xx, 0, xz, yx, yy, yz, zx, zy, zz]); // camera → world
  const v = new Float32Array(16);
  v[0] = xx;
  v[4] = 0;
  v[8] = xz;
  v[1] = yx;
  v[5] = yy;
  v[9] = yz;
  v[2] = zx;
  v[6] = zy;
  v[10] = zz;
  v[12] = -(xx * eye[0] + xz * eye[2]);
  v[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  v[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  v[15] = 1;
  return { view: v, turn };
}

/** The turn (3x3, column-major) that takes unit vector a to unit vector b. */
export function turnBetween(a, b) {
  const [ax, ay, az] = a;
  const [bx, by, bz] = b;
  let kx = ay * bz - az * by,
    ky = az * bx - ax * bz,
    kz = ax * by - ay * bx;
  const s = Math.hypot(kx, ky, kz);
  const c = ax * bx + ay * by + az * bz;
  if (s < 1e-9) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  kx /= s;
  ky /= s;
  kz /= s;
  const t = 1 - c;
  return new Float32Array([
    t * kx * kx + c,
    t * kx * ky + s * kz,
    t * kx * kz - s * ky,
    t * kx * ky - s * kz,
    t * ky * ky + c,
    t * ky * kz + s * kx,
    t * kx * kz + s * ky,
    t * ky * kz - s * kx,
    t * kz * kz + c,
  ]);
}

/** a (4x4) times b (4x4). */
export function multiply(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++)
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  return out;
}

/** A 4x4 from a 3x3 turn and a uniform scale. */
export function scaledTurn(turn, scale) {
  const m = new Float32Array(16);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = turn[c * 3 + r] * scale;
  m[15] = 1;
  return m;
}

/** 3x3 (column-major) applied to a vector, or its transpose (= inverse, for a turn). */
export const apply3 = (m, [x, y, z]) => [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z];
export const applyT3 = (m, [x, y, z]) => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];

/** The transpose of a times b, both 3x3. */
export function transposeTimes(a, b) {
  const out = new Float32Array(9);
  for (let col = 0; col < 3; col++) {
    const [x, y, z] = applyT3(a, [b[col * 3], b[col * 3 + 1], b[col * 3 + 2]]);
    out.set([x, y, z], col * 3);
  }
  return out;
}
