// A pulsar inside the disc of gas it is drawing in, as a long exposure
// through a large reflecting telescope would record it: a neutron star too
// small to see as more than a point of light, its two beams sweeping round
// its spin axis, and round it a turbulent disc of gas, hot and white at the
// rim where the star's magnetic field takes the gas, cool and deep blue
// outward, with nebulae and stars behind.
//
// What is drawn, back to front (each part's file says more):
//
//   The sky (src/pulsar-sky.js). Nebulae painted once into a map of the
//   whole sky, a faint band of the galaxy, and stars coloured by their
//   temperature, dimmed behind dust.
//
//   The disc (src/pulsar-disc.js). Gas in orbit, faster the closer in it is,
//   so its turbulence is wound into trailing filaments; brighter on the side
//   coming toward us; dust lanes that dim what is behind. Clumps in orbit as
//   trails of light, and the haze of its thickness in its own smaller buffer.
//
//   The star, its beams and its field (src/pulsar-star.js). The beams leave
//   the magnetic poles, tipped from the spin axis, so they sweep round like a
//   lighthouse's. At the disc's rim the field lifts the gas and drops it onto
//   the poles. Farther out its lines arch over the disc, lit where the
//   visitor points.
//
//   The camera (src/pulsar-lens.js). Everything is added up as light and only
//   then put through a lens and exposed: the glare round the star is the
//   lens's, not painted on. The scene fades up from black.
//
// Point at the disc to light the star's magnetic field there. Click (tap) the
// disc to drop a clump of gas: it spirals in, falls onto a pole and the star
// flares, its light running out through the disc. Click the star to set off
// a glitch: it spins up, flares and lights its whole field. Drag across the
// disc to stir eddies into its gas, which unwind again; drag the sky to
// orbit, scroll to zoom. The view eases home after a while without input.
//
// It is drawn with plain WebGL2 (src/gl.js), a couple of dozen draws a frame,
// so the cost is in the shaders. Three renders (see chooseTier): the full one
// for computers with real graphics, a lighter one for weak computers, and a
// pocket one for phones, tablets and in-app browsers, built for a small
// screen on a battery. The lighter two are held to 30 frames a second while
// nobody touches them.

import { createGL, perspective, lookAtOrigin, turnBetween, multiply, scaledTurn, apply3, applyT3, transposeTimes } from './gl.js';
import { createLens, emitChunk } from './pulsar-lens.js';
import { TAU, DEG, DISC_OUTER, STIRS, clamp, smoothstep, wrapAngle } from './pulsar-common.js';
import { createSky } from './pulsar-sky.js';
import { createDisc } from './pulsar-disc.js';
import { createStar } from './pulsar-star.js';

// --- The scene's measures ----------------------------------------------------

const HAZE_PIXELS = 500_000; // size of the buffer the haze is added up in (lite: half)
const FADE = 4.6; // seconds the scene takes to come up from black
const DOLLY = { from: 0.9, seconds: 9 }; // the camera pulls back a little as it does

const CAMERA_DISTANCE = 14;
const ZOOM_MIN = 5;
const ZOOM_MAX = 22;
const RETURN_AFTER = 8; // seconds without input before the view eases home

// --- Mount -------------------------------------------------------------------

// Where the star sits on the page: right of the copy on a wide screen, and on
// a tall one in the clear band above the headline.
const defaultAnchor = (aspect) => (aspect >= 1 ? [0.3, 0.2] : [0.2, 0.68]);

// Elements that keep their normal pointer behaviour instead of orbiting.
const NO_ORBIT = 'a, button, input, textarea, select, label, h1, h2, p, code, [data-no-orbit]';

// Graphics that struggle with the full scene: software renderers, phone GPUs
// and the integrated graphics of cheap laptops.
const WEAK_GPU = /swiftshader|llvmpipe|softpipe|mali|adreno|powervr|apple gpu|intel.*(hd|uhd) graphics|intel.*(gma|iris\(tm\) graphics [0-9]{3}\b)/i;
const PHONE_GPU = /mali|adreno|powervr|apple gpu|xclipse|immortalis|videocore/i;

// Browsers inside other apps (X, Instagram, Facebook, LinkedIn, Android web
// views), which get less of the device than the browser proper.
const IN_APP = /\b(Twitter|FBAN|FBAV|Instagram|LinkedInApp|Line\/|GSA\/|Snapchat|TikTok|musical_ly|BytedanceWebview)\b|; wv\)/i;

/**
 * Which scene to draw. `?pulsar=full|lite|pocket` forces one.
 *
 * - full: computers with real graphics.
 * - lite: weak computers. The same scene with fewer clumps and field lines,
 *   four reads of the disc's pattern instead of six, a shorter haze march,
 *   one less glare scale, at most 1.5 device pixels per CSS pixel, and 30
 *   frames a second while nobody touches it.
 * - pocket: phones, tablets and browsers inside apps. A different render,
 *   built for a small screen on a battery: no haze buffer (the disc works its
 *   thickness out as it is drawn), two reads of the pattern, a fraction of
 *   the clumps and field lines, a smaller sky, four glare scales, and 30
 *   frames a second unless a finger is down.
 */
function chooseTier(gl) {
  const forced = new URLSearchParams(location.search).get('pulsar');
  if (forced === 'full' || forced === 'lite' || forced === 'pocket') return forced;
  let gpu = '';
  try {
    gpu = gl.getParameter(gl.RENDERER) || '';
  } catch {}
  const touch = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  const saving = navigator.connection?.saveData === true;
  if (IN_APP.test(navigator.userAgent) || saving || (touch && (small || PHONE_GPU.test(gpu))) || (small && PHONE_GPU.test(gpu))) return 'pocket';
  const cores = navigator.hardwareConcurrency || 8;
  const memory = navigator.deviceMemory || 8;
  return small || touch || cores <= 4 || memory <= 4 || WEAK_GPU.test(gpu) ? 'lite' : 'full';
}

// How each scene is drawn: the most device pixels per CSS pixel, the glare's
// scales (src/pulsar-lens.js), the haze buffer's size, and whether frames
// are held to 30 a second while nobody touches the scene.
const TIERS = {
  full: { sharpest: 2, glareRows: undefined, hazePixels: HAZE_PIXELS, idleCap: false },
  lite: { sharpest: 1.5, glareRows: [8, 16, 32, 64, 128], hazePixels: HAZE_PIXELS / 2, idleCap: true },
  pocket: { sharpest: 1.5, glareRows: [16, 32, 64, 128], hazePixels: 0, idleCap: true },
};

/**
 * Mount the scene on a canvas. Returns null when WebGL2 is unavailable so the
 * page can keep its CSS fallback.
 *
 * Drag across the disc to stir its gas into eddies that unwind again; tap it
 * to set one spinning with a ring of light. Drag the sky to orbit, scroll to
 * zoom.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {{
 *   still?: boolean,       // freeze time: nothing turns or flows (reduced motion, OG capture)
 *   interactive?: boolean, // drag to stir and orbit, scroll to zoom
 *   time?: number,         // starting time in seconds
 *   anchor?: (aspect: number) => [number, number], // star position in NDC
 *   distance?: number,     // camera's resting distance from the star (the avatar comes close)
 *   hdr?: boolean,         // false: draw in 8 bits, as on a GPU without float buffers
 *   tier?: 'full' | 'lite' | 'pocket', // chosen from the device when left out (see chooseTier)
 * }} options
 */
export function mountPulsar(
  canvas,
  { still = false, interactive = true, time = 6, anchor = defaultAnchor, distance = CAMERA_DISTANCE, hdr = true, tier } = {},
) {
  const g = createGL(canvas, { preserveDrawingBuffer: still && !interactive });
  if (!g) return null;
  // A single captured frame (the OG image) always gets the full scene.
  tier ??= still && !interactive ? 'full' : chooseTier(g.gl);
  const settings = TIERS[tier];
  const params = new URLSearchParams(location.search);

  const lens = createLens(g, { hdr, glareRows: settings.glareRows });
  const emit = emitChunk(lens.hdr);

  const sky = createSky(g, { emit, tier });

  // The spin axis leans left on screen and toward the viewer, so the disc is
  // seen from above as an oval about twice as long as it is wide.
  const lean = [-Math.cos(29 * DEG) * Math.sin(24 * DEG), Math.cos(29 * DEG) * Math.cos(24 * DEG), Math.sin(29 * DEG)];
  const axisTurn = turnBetween([0, 1, 0], lean);

  const disc = createDisc(g, { emit, tier });
  const pulsar = createStar(g, { emit, tier });
  const { beams, star, field } = pulsar;

  // The haze is added up in its own, smaller buffer; the lens adds it to the rest.
  const hazeBuffer = g.target(2, 2, { float: lens.hdr });

  // --- Stirring ----------------------------------------------------------------
  //
  // An eddy is a turn of the gas about a point of the disc, strongest at its
  // centre and gone a few `reach` away. It eases toward its aim, and the aim
  // unwinds over a couple of seconds, so stirred gas swirls and then settles
  // back into its orbits. The shaders read them from uStir (see DISC).
  const eddies = Array.from({ length: STIRS }, () => ({ x: 0, z: 0, twist: 0, aim: 0, reach: 1 }));
  const stirData = new Float32Array(STIRS * 4);
  const ripple = new Float32Array(4); // the last tap: x, z, seconds since, strength
  let live = null; // the eddy a drag is carrying

  function stepEddies(dt) {
    eddies.forEach((e, i) => {
      e.aim *= Math.exp(-dt / (e === live ? 8 : 2.2));
      e.twist += (e.aim - e.twist) * (1 - Math.exp(-dt * 7));
      if (e !== live && Math.abs(e.aim) + Math.abs(e.twist) < 0.003) e.aim = e.twist = 0;
      stirData.set([e.x, e.z, e.twist, e.reach], i * 4);
    });
    if (ripple[3] > 0) {
      ripple[2] += dt;
      if (ripple[2] > 4) ripple[3] = 0;
    }
  }

  // The quietest eddy, moved to a new spot on the disc.
  function claimEddy([x, z, r]) {
    const e = eddies.reduce((a, b) => (Math.abs(b.twist) + Math.abs(b.aim) < Math.abs(a.twist) + Math.abs(a.aim) ? b : a));
    Object.assign(e, { x, z, twist: 0, aim: 0, reach: 0.3 + 0.16 * r });
    return e;
  }

  // --- Camera ------------------------------------------------------------------

  const shared = {
    projectionMatrix: new Float32Array(16),
    viewMatrix: new Float32Array(16),
    modelViewMatrix: new Float32Array(16),
    cameraPosition: new Float32Array(3),
    uTime: time,
    uFrame: 0,
    uPixelRatio: 1,
    uViewport: new Float32Array([1, 1]),
    uRay: new Float32Array(4),
    uTurn: null,
    uCam: new Float32Array(3),
    uSize: 1,
    uStir: stirData,
    uRipple: ripple,
    // What the star is doing, for everything it lights:
    uSpin: new Float32Array([0, 1, 0, 0]), // the magnetic axis in the disc's frame (xyz) and the spin phase (w, radians)
    uFlare: 0, // how much brighter than usual the star is right now (0: as usual)
    uEcho: new Float32Array(4), // a flash's light going out through the disc: front radius, width (disc units), strength, 0
    // Where the visitor is pointing: drawing-buffer pixels from the bottom left, reach (pixels), presence (0 to 1).
    uPointer: new Float32Array(4),
    // Set by the star (src/pulsar-star.js step):
    uMag: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), // its magnetic frame
    uSpinRate: 0, // radians per second
    uReveal: 0, // how much of its field is lit everywhere (0 to 1)
    uGlint: 0, // a beam pointing at the camera
    uStarHover: 0, // the pointer is over the star
  };
  // `?pulsar-debug` hands the scene's uniforms to the console (and to render checks).
  if (params.has('pulsar-debug')) window.pulsarDebug = { shared, tier };
  let cameraTurn = new Float32Array(9); // the camera's frame → the world
  let discTurn = new Float32Array(9); // the camera's frame → the disc's
  let towardBeam = 0; // which beam points at the camera (drawn in front of the disc)
  let scale = 1; // the disc's size on screen

  const view = {
    yaw: 0,
    pitch: 0,
    radius: distance,
    zoom: distance,
    vYaw: 0,
    vPitch: 0,
    dragging: null, // 'orbit' or 'stir' while a pointer is down
    pointerId: null,
    lastX: 0,
    lastY: 0,
    downX: 0,
    downY: 0,
    downAt: 0,
    lastMove: 0,
    lastInput: -Infinity,
  };
  const pointer = { x: 0, y: 0, presence: 0, target: 0 }; // for the slight sway with the mouse
  // Where the visitor points (CSS pixels), which lights the field there.
  const probe = { x: -1e4, y: -1e4, presence: 0, target: 0, overStar: 0, lastMove: -Infinity };
  const starPx = [0, 0]; // where the star is on screen, CSS pixels
  let clock = 0; // real seconds since mount, for interaction timing
  let sceneTime = time; // drives every orbit and flow; frozen when still
  let shown = still ? 1 : 0; // how far the scene has come up from black
  let lastSignature = '';

  // The haze is soft, so it is added up in about half a million pixels
  // (a quarter million on the lighter scene) however large the canvas is,
  // and in fewer if frames still run slow. If that is not enough the whole
  // picture is drawn with fewer pixels.
  let economy = 1;
  let sharpest = settings.sharpest; // the most device pixels drawn per CSS pixel
  let size = { width: 1, height: 1, pixelRatio: 1 };
  const sizeHaze = () => {
    if (!disc.haze) return;
    const pixels = size.width * size.height * size.pixelRatio ** 2;
    const quality = clamp(Math.sqrt(settings.hazePixels / pixels), 0.25, 0.8) * economy;
    hazeBuffer.setSize(Math.max(size.width * size.pixelRatio * quality, 2), Math.max(size.height * size.pixelRatio * quality, 2));
  };

  const html = document.documentElement;

  function resize() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, sharpest);
    canvas.width = Math.max(Math.round(width * pixelRatio), 1);
    canvas.height = Math.max(Math.round(height * pixelRatio), 1);
    lens.setSize(canvas.width, canvas.height);
    const aspect = width / height;
    size = { width, height, pixelRatio };
    sizeHaze();

    // Keep the camera aimed at the star but shift the frame so the star sits
    // at the anchor; orbiting and zooming then pivot on the star itself.
    const [nx, ny] = anchor(aspect);
    const { matrix, ray } = perspective(40, aspect, 0.1, 1000, -nx / 2, ny / 2);
    shared.projectionMatrix = matrix;
    shared.uRay = ray;
    scale = clamp(aspect * 0.55, 0.3, 0.62);
    shared.uSize = scale;
    shared.uPixelRatio = pixelRatio;
    shared.uViewport = new Float32Array([canvas.width, canvas.height]);
    // Where the page has nothing to scroll, a touch on the sky is all the scene's.
    html.classList.toggle('sky-fills', html.scrollHeight <= window.innerHeight + 2);
    lastSignature = '';
  }

  function placeCamera(dt) {
    const idle = clock - view.lastInput > RETURN_AFTER;
    if (view.dragging !== 'orbit') {
      view.yaw += view.vYaw * dt;
      view.pitch += view.vPitch * dt;
      const damp = Math.exp(-dt * 2.4);
      view.vYaw *= damp;
      view.vPitch *= damp;
    }
    if (idle) {
      // A very slow sway when nobody is steering; a still scene stays put.
      const homeYaw = still ? 0 : Math.sin(clock * 0.019) * 0.1;
      const homePitch = still ? 0 : Math.sin(clock * 0.013 + 1) * 0.035;
      const k = 1 - Math.exp(-dt * 0.45);
      view.yaw = wrapAngle(view.yaw);
      view.yaw += (homeYaw - view.yaw) * k;
      view.pitch += (homePitch - view.pitch) * k;
      view.zoom += (distance - view.zoom) * k;
    }
    view.pitch = clamp(view.pitch, -1.2, 1.2);
    view.radius += (view.zoom - view.radius) * (1 - Math.exp(-dt * 5));

    pointer.presence += (pointer.target - pointer.presence) * (1 - Math.exp(-dt * 4));
    const yaw = view.yaw + pointer.x * 0.05 * pointer.presence;
    const pitch = view.pitch + pointer.y * 0.035 * pointer.presence;
    const eye = [view.radius * Math.sin(yaw) * Math.cos(pitch), view.radius * Math.sin(pitch), view.radius * Math.cos(yaw) * Math.cos(pitch)];
    const { view: viewMatrix, turn } = lookAtOrigin(eye);
    shared.viewMatrix = viewMatrix;
    shared.cameraPosition.set(eye);
    shared.modelViewMatrix = multiply(viewMatrix, scaledTurn(axisTurn, scale));
    cameraTurn = turn;
    discTurn = transposeTimes(axisTurn, turn);
    // The camera as the disc's own frame sees it.
    shared.uCam.set(applyT3(axisTurn, eye).map((v) => v / scale));
    // The half of the beam that points away from the camera is behind the disc.
    towardBeam = axisTurn[3] * eye[0] + axisTurn[4] * eye[1] + axisTurn[5] * eye[2] > 0 ? 0 : 1;
    // The star on screen: the disc frame's origin, projected.
    const m = shared.modelViewMatrix;
    const p = shared.projectionMatrix;
    const w = -m[14];
    starPx[0] = ((p[0] * m[12] + p[8] * m[14]) / w * 0.5 + 0.5) * size.width;
    starPx[1] = (0.5 - (p[5] * m[13] + p[9] * m[14]) / w * 0.5) * size.height;
  }

  // The pointer, as the shaders see it.
  function placeProbe(dt) {
    const k = 1 - Math.exp(-dt * (probe.target > probe.presence ? 7 : 2.5));
    probe.presence += (probe.target - probe.presence) * k;
    probe.overStar += ((probe.over === 'star' ? 1 : 0) - probe.overStar) * (1 - Math.exp(-dt * 8));
    const r = size.pixelRatio;
    const reach = Math.min(Math.max(size.width, size.height) * 0.13, 210);
    shared.uPointer.set([probe.x * r, (size.height - probe.y) * r, reach * r, probe.presence]);
    shared.uStarHover = probe.overStar;
  }

  // `opening` is seconds since the first frame while the scene comes up, else null.
  function update(dt, opening) {
    if (opening !== null) {
      shown = smoothstep(0, FADE, opening);
      // The camera pulls back as it does, unless the visitor has taken over.
      if (view.lastInput === -Infinity) {
        view.zoom = view.radius = distance * (DOLLY.from + (1 - DOLLY.from) * (1 - (1 - clamp(opening / DOLLY.seconds, 0, 1)) ** 3));
      }
    }
    placeCamera(dt);
    placeProbe(dt);
    stepEddies(dt);
    shared.uTime = sceneTime;
    pulsar.step(dt, shared, still);
  }

  function render() {
    shared.uTurn = discTurn;
    g.bind(hazeBuffer);
    if (disc.haze) disc.haze.draw(shared);
    else g.gl.clear(g.gl.COLOR_BUFFER_BIT);

    g.bind(lens.light);
    shared.uTurn = cameraTurn;
    for (const layer of sky.layers) layer.draw(shared);
    beams[1 - towardBeam].draw(shared);
    shared.uTurn = discTurn;
    for (const layer of disc.layers) layer.draw(shared);
    for (const layer of field) layer.draw(shared);
    beams[towardBeam].draw(shared);
    star.draw(shared);
    // The light is let in a little ahead of the picture, so the star is the
    // first thing out of the dark and the faintest gas the last.
    lens.develop(hazeBuffer, 0.3 + 0.7 * shown, shown);
  }

  new ResizeObserver(resize).observe(canvas);
  resize();

  if (still && !interactive) {
    update(0, null);
    render();
    return { gl: g.gl };
  }

  // --- Input -----------------------------------------------------------------

  const toNdc = (event) => {
    pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
    pointer.y = 1 - (event.clientY / window.innerHeight) * 2;
  };

  // Where on the disc a point of the screen is: [x, z, radius] in the disc's
  // frame, or null off the disc.
  function onDisc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const X = ((clientX - rect.left) / rect.width) * 2 - 1;
    const Y = 1 - ((clientY - rect.top) / rect.height) * 2;
    const [x, y, a, c] = shared.uRay;
    const d = apply3(discTurn, [(X + a) / x, (Y + c) / y, -1]);
    const o = shared.uCam;
    if (d[1] * o[1] >= 0) return null;
    const t = -o[1] / d[1];
    const px = o[0] + d[0] * t;
    const pz = o[2] + d[2] * t;
    const r = Math.hypot(px, pz);
    return r > 0.3 && r < DISC_OUTER * 0.85 ? [px, pz, r] : null;
  }

  // CSS pixels round the star that count as the star: more for a finger.
  const onStar = (x, y, touch = false) => Math.hypot(x - starPx[0], y - starPx[1]) < (touch ? 40 : 26);

  // What is under the pointer: 'star', 'disc' or null (sky, or the page's
  // text and controls). Shown by the cursor (src/styles.css).
  function hover(event) {
    let over = null;
    if (!event.target.closest?.(NO_ORBIT)) {
      if (onStar(event.clientX, event.clientY)) over = 'star';
      else if (onDisc(event.clientX, event.clientY)) over = 'disc';
    }
    if (over !== probe.over) {
      probe.over = over;
      html.classList.toggle('over-star', over === 'star');
      html.classList.toggle('over-disc', over === 'disc');
    }
  }

  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest?.(NO_ORBIT)) return;
    // A finger lights the field where it is down.
    probe.x = event.clientX;
    probe.y = event.clientY;
    probe.target = 1;
    const star_ = !still && onStar(event.clientX, event.clientY, event.pointerType !== 'mouse');
    const hit = still || star_ ? null : onDisc(event.clientX, event.clientY);
    view.dragging = hit ? 'stir' : 'orbit';
    view.onStar = star_;
    if (hit) live = claimEddy(hit);
    view.pointerId = event.pointerId;
    view.lastX = view.downX = event.clientX;
    view.lastY = view.downY = event.clientY;
    view.lastMove = view.downAt = performance.now();
    view.vYaw = 0;
    view.vPitch = 0;
    view.lastInput = clock;
    html.classList.add('is-orbiting');
  });

  window.addEventListener('pointermove', (event) => {
    toNdc(event);
    const mouse = event.pointerType === 'mouse';
    pointer.target = mouse ? 1 : 0;
    if (mouse || (view.dragging && event.pointerId === view.pointerId)) {
      probe.x = event.clientX;
      probe.y = event.clientY;
      probe.lastMove = clock;
      if (mouse) {
        probe.target = 1;
        hover(event);
      }
    }
    if (!view.dragging || event.pointerId !== view.pointerId) return;

    const now = performance.now();
    view.lastInput = clock;
    if (view.dragging === 'stir') {
      // The eddy follows the finger and winds up as it goes: with the
      // orbit when the drag runs with it, against it when it runs against.
      const hit = onDisc(event.clientX, event.clientY);
      if (!hit || !live) return;
      const mx = hit[0] - live.x;
      const mz = hit[1] - live.z;
      const along = live.x * mz - live.z * mx;
      const wind = (along >= 0 ? 1.4 : -1.4) * (Math.hypot(mx, mz) / live.reach);
      live.aim = clamp(live.aim + wind, -4, 4);
      live.x = hit[0];
      live.z = hit[1];
      live.reach += (0.3 + 0.16 * hit[2] - live.reach) * 0.2;
      view.lastMove = now;
      return;
    }

    const elapsed = Math.max((now - view.lastMove) / 1000, 1 / 240);
    const perPixel = 3.2 / Math.max(window.innerHeight, 400);
    const dYaw = -(event.clientX - view.lastX) * perPixel;
    const dPitch = (event.clientY - view.lastY) * perPixel;
    view.yaw += dYaw;
    view.pitch += dPitch;
    // Smoothed release velocity, so a flick keeps turning and then settles.
    view.vYaw = view.vYaw * 0.5 + (dYaw / elapsed) * 0.5;
    view.vPitch = view.vPitch * 0.5 + (dPitch / elapsed) * 0.5;
    view.lastX = event.clientX;
    view.lastY = event.clientY;
    view.lastMove = now;
  });

  const release = (event) => {
    if (event.pointerType !== 'mouse') probe.target = 0;
    if (!view.dragging || event.pointerId !== view.pointerId) return;
    const tap =
      event.type === 'pointerup' &&
      Math.hypot(event.clientX - view.downX, event.clientY - view.downY) < 8 &&
      performance.now() - view.downAt < 400;
    if (tap && view.onStar) {
      // The star glitches: it spins up, flares and lights its whole field.
      pulsar.glitch();
    }
    if (view.dragging === 'stir' && live) {
      // A tap lets a clump of gas go there: it falls in round the disc, onto
      // the star, and the star flares. The gas round it stirs a little.
      if (tap) {
        live.aim = clamp(live.aim + 0.8, -4, 4);
        ripple.set([live.x, live.z, 0, 0.5]);
        pulsar.drop(live.x, live.z);
      }
      live = null;
    } else if (performance.now() - view.lastMove > 90) {
      view.vYaw = 0;
      view.vPitch = 0;
    }
    view.dragging = null;
    view.lastInput = clock;
    html.classList.remove('is-orbiting');
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget) pointer.target = probe.target = 0;
  });
  window.addEventListener('blur', () => (pointer.target = probe.target = 0));

  // Scroll zooms, except over text or when the page itself needs to scroll.
  window.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey || event.target.closest?.(NO_ORBIT)) return;
      if (html.scrollHeight > window.innerHeight + 2) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      view.zoom = clamp(view.zoom * Math.exp(delta * 0.0012), ZOOM_MIN, ZOOM_MAX);
      view.lastInput = clock;
    },
    { passive: false },
  );

  html.classList.add('can-orbit');

  // --- Loop ------------------------------------------------------------------

  // Clamped steps, so returning to a background tab doesn't make anything jump.
  let last = performance.now();
  let opening = still ? null : 0;
  let slow = 0; // a running count of slow frames, for the quality drop

  // The lighter scene is drawn 30 times a second once it has come up and
  // nobody is touching it: the gas moves slowly, and it halves the work.
  const IDLE_FRAME = 1 / 30 - 0.004;
  const uncapped = params.get('fps') === 'max'; // for measuring
  const capped = () => settings.idleCap && !uncapped && (opening === null || opening > FADE) && !view.dragging && clock - view.lastInput > 2 && clock - probe.lastMove > 1 && shared.uFlare === 0 && shared.uReveal === 0;

  // Link every shader before the first frame, so the scene comes up from
  // black in one unbroken fade and not half-loaded.
  update(0, opening);
  g.compiled()
    .then(() => {
      render();
      last = performance.now();
      requestAnimationFrame(loop);
    })
    .catch((error) => {
      console.error(error);
      html.classList.add('no-sky');
    });

  function loop(now) {
    requestAnimationFrame(loop);
    const elapsed = (now - last) / 1000;
    const cap = capped();
    if (cap && elapsed < IDLE_FRAME) return;
    const dt = Math.min(elapsed, 0.1);
    last = now;
    clock += dt;
    if (!still) sceneTime += dt;
    if (opening !== null) {
      // Real time, so the fade takes as long on a slow machine as a fast one.
      opening += Math.min(elapsed, 0.25);
      if (opening > Math.max(FADE, DOLLY.seconds)) opening = null;
    }
    update(dt, opening);
    if (!still) shared.uFrame = (shared.uFrame + 1) % 64;

    // With motion reduced, only draw when the view actually changed.
    if (still) {
      const p = shared.cameraPosition;
      const signature = `${p[0].toFixed(4)},${p[1].toFixed(4)},${p[2].toFixed(4)},${pointer.presence.toFixed(3)},${pointer.x.toFixed(3)},${pointer.y.toFixed(3)},${probe.x},${probe.y},${probe.presence.toFixed(3)}`;
      if (signature === lastSignature) return;
      lastSignature = signature;
    }
    render();

    // Under 40 frames a second for a while (under 22 when held to 30): add
    // the haze up in fewer pixels, and once that has gone as far as it can,
    // draw everything less sharply.
    if (clock > 2 && (economy > 0.45 || sharpest > 0.75)) {
      // (Sharpness goes only under 28 frames a second: a screen that
      // refreshes 30 times a second is not a slow one.)
      const limit = cap ? 0.045 : economy > 0.45 ? 0.025 : 0.036;
      slow = elapsed > limit && elapsed < 0.25 ? slow + 1 : Math.max(slow - 0.5, 0);
      if (slow > (cap ? 20 : 40)) {
        slow = 0;
        if (economy > 0.45) {
          economy *= 0.78;
          sizeHaze();
        } else {
          sharpest = Math.max(sharpest - 0.25, 0.75);
          resize();
        }
      }
    }
  }

  return { gl: g.gl };
}
