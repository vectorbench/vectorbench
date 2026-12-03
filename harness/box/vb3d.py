"""vb3d: draw 3D models as SVG.

Build the parts of a solid subject as meshes (trimesh for primitives and
extrusions, manifold3d for booleans, smoothing and signed-distance shapes),
set a camera and lights, and render. You get SVG markup in which each part's
visible surface is shaded from the lights in smooth bands, hidden surfaces
are removed, parts cast shadows on each other, and every outline is exact.
Drop the markup into your drawing as it is, or use the pieces (outlines,
crease lines, projected points) to draw over it in your own style.

    import numpy as np, trimesh, vb3d
    body = trimesh.creation.capsule(height=60, radius=20)
    cap = trimesh.creation.cylinder(radius=9, height=6).apply_translation((0, 0, 22))
    scene = vb3d.Scene(frame=(0, 0, 1024, 1024))   # where the picture goes, in your SVG's units
    scene.camera(eye=(80, -160, 140), target=(0, 0, 0))   # orthographic; fov=35 for perspective
    scene.light(direction=(-0.4, -0.5, 1), strength=0.95)   # points from the surface towards the light
    scene.light(direction=(0.8, 0.3, 0.2), color='#cfe0ff', strength=0.25, shadows=False)
    scene.ambient(0.22)
    scene.add('body', body, color='#ece9e2', gloss=0.35)
    scene.add('cap', cap, color='#55595c', gloss=0.1)
    markup = scene.render()          # '<g>...</g>' to put inside your <svg>
    scene.preview('quick.png')       # the shaded picture as a PNG, to `view` quickly
    d = scene.outline('cap')         # path data of the cap's visible area
    e = scene.edges('body', angle=30)  # path data of the visible sharp edges
    pts = scene.project([(0, 0, 25)])  # 3D points to 2D, in the frame's units

Units: any. +z is up unless you pass `up`. The camera fits the whole scene
into the frame unless you give `scale` (frame units per world unit).
Everything is computed on a raster (`detail`, default 2 pixels per frame
unit) and traced back into vector paths, so a render takes seconds, and
the markup is usually 10-60 KB; fewer `levels` or a larger `tolerance`
makes it smaller.
"""

import numpy as np

__all__ = ["Scene"]


def _rgb(color):
    """'#rrggbb', '#rgb' or (r, g, b) in 0..1 -> linear-light RGB array."""
    if isinstance(color, str):
        c = color.lstrip("#")
        if len(c) == 3:
            c = "".join(ch * 2 for ch in c)
        srgb = np.array([int(c[i:i + 2], 16) for i in (0, 2, 4)], float) / 255
    else:
        srgb = np.clip(np.asarray(color, float)[:3], 0, 1)
    return np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)


def _hex(linear):
    linear = np.clip(linear, 0, 1)
    srgb = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)
    return "#%02x%02x%02x" % tuple(int(round(v * 255)) for v in np.clip(srgb, 0, 1))


def _unit(v):
    v = np.asarray(v, float)
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.where(n == 0, 1, n)


def _corner_normals(mesh, crease):
    """Per-corner normals, smooth across edges flatter than `crease` degrees and sharp across steeper ones."""
    fn = np.asarray(mesh.face_normals)
    faces = np.asarray(mesh.faces)
    area = np.asarray(mesh.area_faces)
    if crease is None or crease <= 0:
        return np.repeat(fn[:, None, :], 3, axis=1)
    vf = np.asarray(mesh.vertex_faces)  # vertices x max valence, -1 padded
    cos = np.cos(np.radians(crease))
    out = np.empty((len(faces), 3, 3))
    for corner in range(3):
        for start in range(0, len(faces), 4096):
            idx = slice(start, start + 4096)
            near = vf[faces[idx, corner]]  # chunk x K
            valid = near >= 0
            nb = fn[np.where(valid, near, 0)]  # chunk x K x 3
            agree = (np.einsum("ckj,cj->ck", nb, fn[idx]) >= cos) & valid
            w = np.where(agree, area[np.where(valid, near, 0)], 0)[..., None]
            out[idx, corner] = _unit((nb * w).sum(1) + fn[idx] * 1e-9)
    return out


def _contours(mask, pad=1):
    from skimage.measure import find_contours

    m = np.pad(mask.astype(np.float32), pad)
    return [c - pad for c in find_contours(m, 0.5)]


class Scene:
    def __init__(self, frame=(0, 0, 1024, 1024), detail=2.0, background=None):
        """`frame` is (x, y, width, height) in your SVG's units: where the picture is placed.
        `detail` is raster pixels per frame unit (2 is plenty; 3 for very fine parts)."""
        self.frame = tuple(float(v) for v in frame)
        self.detail = float(detail)
        self.parts = []
        self.lights = []
        self.ambient_color = _rgb("#ffffff")
        self.ambient_strength = 0.25
        self.view = dict(eye=(0, -1, 1), target=(0, 0, 0), up=(0, 0, 1), fov=None, scale=None, fit=0.9, center=None, fit_to=None)
        self._raster = None
        self._fitted = None

    # ---- set-up -----------------------------------------------------------------
    def camera(self, eye, target=(0, 0, 0), up=(0, 0, 1), fov=None, scale=None, fit=0.9, center=None, fit_to=None):
        """Where the camera is and what it looks at. `fov` (degrees) makes it a perspective
        camera; without it the view is orthographic. The scene is fitted into `fit` of the
        frame unless `scale` (frame units per world unit) is given; `center` is then the frame
        point the target lands on (default: the frame's middle). `fit_to` names the parts to fit
        (say, everything but a floor that runs out of the frame)."""
        self.view = dict(eye=eye, target=target, up=up, fov=fov, scale=scale, fit=fit, center=center, fit_to=fit_to)
        self._raster = None
        self._fitted = None

    def light(self, direction, color="#ffffff", strength=1.0, shadows=True, softness=1.0):
        """A distant light. `direction` points from the surface towards the light."""
        self.lights.append(dict(direction=_unit(direction), color=_rgb(color), strength=float(strength), shadows=bool(shadows), softness=float(softness)))
        self._raster = None

    def ambient(self, strength=0.25, color="#ffffff"):
        """Light from everywhere, so nothing is pure black. Accepts (strength) or (color, strength)."""
        if isinstance(strength, str):
            strength, color = (color if not isinstance(color, str) else 0.25), strength
        self.ambient_strength = float(strength)
        self.ambient_color = _rgb(color)
        self._raster = None

    def add(self, name, mesh, color="#cccccc", gloss=0.3, shininess=40, crease=35, rim=0.0, opacity=1.0):
        """A part. `mesh` is a trimesh.Trimesh (or anything with .vertices and .faces, such as a
        manifold3d Manifold). `gloss` is how strong its highlights are (0 matte to 1 polished),
        `shininess` how tight they are (8 broad to 200 pinpoint). Edges sharper than `crease`
        degrees shade as edges; flatter ones blend smoothly. `rim` adds a light edge glow."""
        import trimesh

        if not isinstance(mesh, trimesh.Trimesh):
            if hasattr(mesh, "to_mesh"):  # manifold3d
                m = mesh.to_mesh()
                mesh = trimesh.Trimesh(np.asarray(m.vert_properties)[:, :3], np.asarray(m.tri_verts), process=True)
            else:
                mesh = trimesh.Trimesh(np.asarray(mesh.vertices), np.asarray(mesh.faces), process=True)
        if any(p["name"] == name for p in self.parts):
            raise ValueError(f"There is already a part called {name!r}.")
        self._fitted = None
        self.parts.append(dict(name=name, mesh=mesh, color=_rgb(color), gloss=float(gloss), shininess=float(shininess), crease=crease, rim=float(rim), opacity=float(opacity)))
        self._raster = None

    # ---- geometry ---------------------------------------------------------------
    def _basis(self):
        v = self.view
        eye, target = np.asarray(v["eye"], float), np.asarray(v["target"], float)
        f = _unit(target - eye)
        r = _unit(np.cross(f, np.asarray(v["up"], float)))
        if not np.any(r):
            r = _unit(np.cross(f, (0, 1, 0) if abs(f[1]) < 0.9 else (1, 0, 0)))
        u = np.cross(r, f)
        return eye, target, r, u, f

    def _camera_space(self, points):
        eye, _, r, u, f = self._basis()
        p = np.asarray(points, float) - eye
        return np.stack([p @ r, p @ u, p @ f], axis=-1)

    def _screen(self, cam):
        """Camera space -> unscaled screen (x right, y down)."""
        if self.view["fov"]:
            z = np.maximum(cam[..., 2], 1e-6)
            return np.stack([cam[..., 0] / z, -cam[..., 1] / z], axis=-1)
        return np.stack([cam[..., 0], -cam[..., 1]], axis=-1)

    def _fit(self):
        if getattr(self, "_fitted", None) is not None:
            return self._fitted
        if not self.parts:
            raise ValueError("Add a part before rendering.")
        x0, y0, w, h = self.frame
        v = self.view
        chosen = [p for p in self.parts if not v["fit_to"] or p["name"] in v["fit_to"]] or self.parts
        allv = np.concatenate([p["mesh"].vertices for p in chosen])
        scr = self._screen(self._camera_space(allv))
        if v["scale"]:
            s = float(v["scale"])
            if v["fov"]:
                # world units at the target's distance
                _, target, *_ = self._basis()
                s *= float(self._camera_space([target])[0, 2])
            tgt = self._screen(self._camera_space([v["target"]]))[0]
            cx, cy = v["center"] or (x0 + w / 2, y0 + h / 2)
            off = np.array([cx, cy]) - tgt * s
        else:
            lo, hi = scr.min(0), scr.max(0)
            span = np.maximum(hi - lo, 1e-9)
            s = v["fit"] * min(w / span[0], h / span[1])
            off = np.array([x0 + w / 2, y0 + h / 2]) - (lo + hi) / 2 * s
        self._fitted = (s, off)
        return self._fitted

    def project(self, points):
        """3D points -> 2D points in the frame's units (an N x 2 array)."""
        s, off = self._fit()
        return self._screen(self._camera_space(np.atleast_2d(points))) * s + off

    # ---- rasterising ------------------------------------------------------------
    @staticmethod
    def _rasterise(xy, depth, tris, shape, persp, zbuf=None, ids=None, bary=None, tag=0):
        """Depth-tested triangle fill. xy: V x 2 raster coords, depth: V camera depth."""
        H, W = shape
        if zbuf is None:
            zbuf = np.full(shape, np.inf, np.float32)
        for t, (a, b, c) in enumerate(tris):
            xa, ya = xy[a]; xb, yb = xy[b]; xc, yc = xy[c]
            area = (xb - xa) * (yc - ya) - (yb - ya) * (xc - xa)
            if abs(area) < 1e-12:
                continue
            ix0 = max(int(np.floor(min(xa, xb, xc))), 0); ix1 = min(int(np.ceil(max(xa, xb, xc))), W - 1)
            iy0 = max(int(np.floor(min(ya, yb, yc))), 0); iy1 = min(int(np.ceil(max(ya, yb, yc))), H - 1)
            if ix0 > ix1 or iy0 > iy1:
                continue
            px = np.arange(ix0, ix1 + 1) + 0.5
            py = (np.arange(iy0, iy1 + 1) + 0.5)[:, None]
            w0 = ((xb - px) * (yc - py) - (yb - py) * (xc - px)) / area
            w1 = ((xc - px) * (ya - py) - (yc - py) * (xa - px)) / area
            w2 = 1 - w0 - w1
            inside = (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6)
            if not inside.any():
                continue
            da, db, dc = depth[a], depth[b], depth[c]
            if persp:
                iz = w0 / da + w1 / db + w2 / dc
                z = 1 / np.where(iz == 0, 1e-9, iz)
            else:
                z = w0 * da + w1 * db + w2 * dc
            region = zbuf[iy0:iy1 + 1, ix0:ix1 + 1]
            win = inside & (z < region)
            if not win.any():
                continue
            region[win] = z[win]
            if ids is not None:
                ids[0][iy0:iy1 + 1, ix0:ix1 + 1][win] = tag
                ids[1][iy0:iy1 + 1, ix0:ix1 + 1][win] = t
                if persp:
                    b0 = w0 / da * z; b1 = w1 / db * z
                else:
                    b0, b1 = w0, w1
                bary[0][iy0:iy1 + 1, ix0:ix1 + 1][win] = b0[win]
                bary[1][iy0:iy1 + 1, ix0:ix1 + 1][win] = b1[win]
        return zbuf

    def _shadow_map(self, light):
        """Depth from the light's side, for all parts, as (lookup function)."""
        L = light["direction"]
        f = -L
        r = _unit(np.cross(f, (0, 0, 1) if abs(f[2]) < 0.95 else (0, 1, 0)))
        u = np.cross(r, f)
        allv = np.concatenate([p["mesh"].vertices for p in self.parts])
        lx, ly = allv @ r, allv @ u
        size = int(min(4096, max(1024, 1.5 * self.detail * max(self.frame[2], self.frame[3]))))
        lo = np.array([lx.min(), ly.min()]); span = max(lx.max() - lx.min(), ly.max() - ly.min(), 1e-9) * 1.04
        lo -= span * 0.02
        k = size / span
        zbuf = np.full((size, size), np.inf, np.float32)
        for p in self.parts:
            v = np.asarray(p["mesh"].vertices)
            xy = np.stack([(v @ r - lo[0]) * k, (v @ u - lo[1]) * k], -1)
            self._rasterise(xy, v @ f, np.asarray(p["mesh"].faces), zbuf.shape, False, zbuf)
        texel = 1 / k

        def lit(points):
            px = (points @ r - lo[0]) * k - 0.5; py = (points @ u - lo[1]) * k - 0.5
            d = points @ f
            bias = 2.5 * texel
            total = np.zeros(len(points))
            spread = light["softness"]
            offsets = [(i, j) for i in (-1, 0, 1) for j in (-1, 0, 1)]
            for i, j in offsets:
                xi = np.clip(np.round(px + i * spread).astype(int), 0, size - 1)
                yi = np.clip(np.round(py + j * spread).astype(int), 0, size - 1)
                total += d <= zbuf[yi, xi] + bias
            return total / len(offsets)

        return lit

    def _render_raster(self):
        if self._raster is not None:
            return self._raster
        self._fitted = None
        s, off = self._fit()
        x0, y0, w, h = self.frame
        H, W = int(round(h * self.detail)), int(round(w * self.detail))
        persp = bool(self.view["fov"])
        zbuf = np.full((H, W), np.inf, np.float32)
        pid = np.full((H, W), -1, np.int16)
        fid = np.full((H, W), -1, np.int32)
        b0 = np.zeros((H, W), np.float32); b1 = np.zeros((H, W), np.float32)
        for k, p in enumerate(self.parts):
            v = np.asarray(p["mesh"].vertices)
            cam = self._camera_space(v)
            xy = (self._screen(cam) * s + off - (x0, y0)) * self.detail
            self._rasterise(xy, cam[:, 2], np.asarray(p["mesh"].faces), (H, W), persp, zbuf, (pid, fid), (b0, b1), tag=k)
        # shading
        eye, _, r, u, f = self._basis()
        colour = np.zeros((H, W, 3)); diffuse_l = np.zeros((H, W)); spec = np.zeros((H, W)); spec_col = np.zeros(3)
        world = np.zeros((H, W, 3))
        normals = np.zeros((H, W, 3))
        for k, p in enumerate(self.parts):
            sel = pid == k
            if not sel.any():
                continue
            mesh = p["mesh"]
            faces = np.asarray(mesh.faces)[fid[sel]]
            wa, wb = b0[sel][:, None], b1[sel][:, None]
            wc = 1 - wa - wb
            V = np.asarray(mesh.vertices)
            P = V[faces[:, 0]] * wa + V[faces[:, 1]] * wb + V[faces[:, 2]] * wc
            cn = _corner_normals(mesh, p["crease"])[fid[sel]]
            N = _unit(cn[:, 0] * wa + cn[:, 1] * wb + cn[:, 2] * wc)
            view_dir = _unit(eye - P) if persp else np.broadcast_to(-f, P.shape)
            flip = (N * view_dir).sum(1) < 0
            N[flip] *= -1
            world[sel] = P; normals[sel] = N
        self._raster = dict(pid=pid, fid=fid, zbuf=zbuf, world=world, normals=normals, shape=(H, W), persp=persp)
        lookups = [self._shadow_map(L) if L["shadows"] else None for L in self.lights]
        for k, p in enumerate(self.parts):
            sel = pid == k
            if not sel.any():
                continue
            P, N = world[sel], normals[sel]
            view_dir = _unit(eye - P) if persp else np.broadcast_to(-f, P.shape)
            light_sum = np.tile(self.ambient_color * self.ambient_strength, (len(P), 1))
            sp = np.zeros(len(P)); spc = np.zeros(3)
            for L, lookup in zip(self.lights, lookups):
                ndl = np.clip(N @ L["direction"], 0, None)
                vis = lookup(P + N * 1e-6) if lookup is not None else 1.0
                light_sum += (ndl * vis)[:, None] * L["color"] * L["strength"]
                hv = _unit(view_dir + L["direction"])
                term = np.clip((N * hv).sum(1), 0, None) ** p["shininess"] * (ndl > 0) * vis * L["strength"] * p["gloss"]
                sp += term; spc += L["color"] * L["strength"]
            if p["rim"]:
                ndv = np.clip((N * view_dir).sum(1), 0, 1)
                light_sum += (p["rim"] * (1 - ndv) ** 3)[:, None] * self.ambient_color
            base = p["color"] * light_sum
            colour[sel] = base
            diffuse_l[sel] = base @ np.array([0.2126, 0.7152, 0.0722])
            spec[sel] = sp
            spec_col = spc
        self._raster.update(colour=colour, lum=diffuse_l, spec=spec, spec_col=spec_col / spec_col.max() if spec_col.any() else np.ones(3))
        return self._raster

    # ---- outputs ----------------------------------------------------------------
    @staticmethod
    def _fmt(pts, decimals):
        """Closed polygon as compact path data: an absolute start, then relative steps."""
        q = np.round(np.asarray(pts, float), decimals)
        steps = np.round(np.diff(q, axis=0), decimals)
        num = (lambda v: f"{v:.{decimals}f}".rstrip("0").rstrip(".") if decimals else str(int(v)))
        clean = lambda v: num(v).replace("-0.", "-.").lstrip("0") if abs(v) < 1 and v != 0 else (num(v) if v != 0 else "0")
        body = " ".join(f"{clean(a)} {clean(b)}" for a, b in steps if a or b)
        return (f"M{clean(q[0][0])} {clean(q[0][1])}l" + body + "z").replace(" -", "-")

    def _path(self, mask, tolerance, decimals=1):
        from skimage.measure import approximate_polygon

        x0, y0, *_ = self.frame
        d = []
        k = 1 / self.detail
        rows, cols = np.any(mask, 1), np.any(mask, 0)
        if not rows.any():
            return ""
        r0, r1 = np.argmax(rows), len(rows) - np.argmax(rows[::-1])
        c0, c1 = np.argmax(cols), len(cols) - np.argmax(cols[::-1])
        for c in _contours(mask[r0:r1, c0:c1]):
            c = c + (r0, c0)
            if len(c) < 4:
                continue
            c = approximate_polygon(c, tolerance * self.detail)
            if len(c) < 4:
                continue
            area = 0.5 * abs(np.dot(c[:, 0], np.roll(c[:, 1], 1)) - np.dot(c[:, 1], np.roll(c[:, 0], 1)))
            if area < (0.8 * self.detail) ** 2:
                continue
            xs = (c[:, 1] + 0.5) * k + x0
            ys = (c[:, 0] + 0.5) * k + y0
            d.append(self._fmt(np.stack([xs, ys], 1)[:-1], decimals))
        return "".join(d)

    def outline(self, name, tolerance=0.3):
        """Path data (fill-rule evenodd) of the part's visible area."""
        R = self._render_raster()
        return self._path(R["pid"] == self._index(name), tolerance)

    def _index(self, name):
        for k, p in enumerate(self.parts):
            if p["name"] == name:
                return k
        raise KeyError(f"There is no part called {name!r}; the parts are {[p['name'] for p in self.parts]}.")

    def edges(self, name, angle=30, tolerance=0.3, boundary=True):
        """Path data (lines, to stroke) of the part's visible edges sharper than `angle` degrees,
        and its open borders if `boundary`."""
        R = self._render_raster()
        k_part = self._index(name)
        mesh = self.parts[k_part]["mesh"]
        pairs = []
        sharp = np.asarray(mesh.face_adjacency_angles) > np.radians(angle)
        if sharp.any():
            pairs.append(np.asarray(mesh.face_adjacency_edges)[sharp])
        if boundary:
            from trimesh.grouping import group_rows

            e = np.sort(np.asarray(mesh.edges), axis=1)
            single = group_rows(e, require_count=1)
            if len(single):
                pairs.append(e[single])
        if not pairs:
            return ""
        pairs = np.concatenate(pairs)
        V = np.asarray(mesh.vertices)
        s, off = self._fit()
        x0, y0, *_ = self.frame
        H, W = R["shape"]
        zspan = np.ptp(R["zbuf"][np.isfinite(R["zbuf"])]) if np.isfinite(R["zbuf"]).any() else 1
        tol = 0.004 * zspan + 1e-6
        out = []
        for a, b in pairs:
            A, B = V[a], V[b]
            pa, pb = self.project([A, B])
            n = int(max(2, np.hypot(*(pb - pa)) * self.detail))
            t = np.linspace(0, 1, n)[:, None]
            P3 = A + (B - A) * t
            cam = self._camera_space(P3)
            xy = (self._screen(cam) * s + off - (x0, y0)) * self.detail
            xi = np.clip(xy[:, 0].astype(int), 0, W - 1); yi = np.clip(xy[:, 1].astype(int), 0, H - 1)
            # visible if nothing nearer covers the point (look at the pixel and its neighbours)
            best = R["zbuf"][yi, xi]
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                best = np.maximum(best, R["zbuf"][np.clip(yi + dy, 0, H - 1), np.clip(xi + dx, 0, W - 1)])
            vis = cam[:, 2] <= best + tol
            pts = self.project(P3)
            run = []
            for ok, pt in zip(vis, pts):
                if ok:
                    run.append(pt)
                elif len(run) > 1:
                    out.append(run); run = []
                else:
                    run = []
            if len(run) > 1:
                out.append(run)
        d = []
        for run in out:
            run = np.round(np.asarray(run), 1)
            ax, ay = run[-1] - run[0]
            keep = [run[0]] + [q for q in run[1:-1] if abs(ax * (q[1] - run[0][1]) - ay * (q[0] - run[0][0])) > tolerance * np.hypot(ax, ay)] + [run[-1]]
            d.append("M" + " ".join(f"{x:g} {y:g}" for x, y in keep))
        return "".join(d)

    def render(self, levels=16, soften=3.0, tolerance=0.3, highlights=True, parts=None, prefix="v3d"):
        """SVG markup ('<g>...</g>', with its own <defs>) of the shaded parts in the frame.
        `levels` is the most tone steps a part is traced in (a part with little variation in
        its shading gets fewer; more is smoother and larger);
        `soften` blurs the steps together (in frame units) inside each part's crisp outline;
        `tolerance` is how far outlines may stray from the raster (frame units); the softened
        tone steps inside them are traced more coarsely, since the blur hides it."""
        from scipy import ndimage

        R = self._render_raster()
        pid, lum, colour, spec = R["pid"], R["lum"], R["colour"], R["spec"]
        names = parts or [p["name"] for p in self.parts]
        grow = max(2, int(np.ceil((soften * 2 + 1) * self.detail)))
        coarse = max(tolerance, 0.5 * soften) if soften > 0 else tolerance
        inner = 0 if soften >= 0.8 else 1  # decimals for the softened steps
        defs = [f'<filter id="{prefix}-soft" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="{soften:g}"/></filter>'] if soften > 0 else []
        groups = []
        for name in names:
            k = self._index(name)
            p = self.parts[k]
            full = pid == k
            if not full.any():
                continue
            rr, cc = np.nonzero(full)
            H, W = full.shape
            r0, r1 = max(rr.min() - grow - 2, 0), min(rr.max() + grow + 3, H)
            c0, c1 = max(cc.min() - grow - 2, 0), min(cc.max() + grow + 3, W)
            box = (slice(r0, r1), slice(c0, c1))
            mask = full[box]
            lum_b, colour_b, spec_b = lum[box], colour[box], spec[box]
            outline = self._path(full, tolerance * 0.7)
            if not outline:
                continue
            # extend the tone field a little past the outline, so softened steps don't fade at the edge
            dist, (iy, ix) = ndimage.distance_transform_edt(~mask, return_indices=True)
            near = dist <= grow
            L = np.where(mask, lum_b, lum_b[iy, ix])
            Lstar = np.where(L > 0.008856, 116 * np.cbrt(L) - 16, 903.3 * L)
            inside = Lstar[mask]
            lo, hi = np.percentile(inside, 0.5), np.percentile(inside, 99.5)
            # about one step per 2.5 units of lightness (L*), up to `levels`
            count = int(np.clip(np.ceil((hi - lo) / 2.5), 2, max(2, levels)))
            steps = np.linspace(lo, hi, count + 1)
            bins = np.clip(np.digitize(inside, steps[1:-1]), 0, len(steps) - 2)
            cols = colour_b[mask]
            tone = []
            for b in range(len(steps) - 1):
                chosen = bins == b
                tone.append(cols[chosen].mean(0) if chosen.any() else None)
            known = [i for i, t in enumerate(tone) if t is not None]
            for i in range(len(tone)):
                if tone[i] is None:
                    j = min(known, key=lambda q: abs(q - i)); tone[i] = tone[j]
            cid = f"{prefix}-{k}-clip"
            defs.append(f'<clipPath id="{cid}"><path fill-rule="evenodd" d="{outline}"/></clipPath>')
            fx, fy, fw, fh = self.frame
            # the darkest tone fills the whole part, unblurred, so the softened steps above it never show a gap
            base = f'<path fill="{_hex(tone[0])}" d="M{fx - 4:g} {fy - 4:g}h{fw + 8:g}v{fh + 8:g}h-{fw + 8:g}z"/>'
            layers = []
            for b in range(1, len(steps) - 1):
                region = np.zeros_like(full)
                region[box] = near & (Lstar >= steps[b])
                d = self._path(region, coarse, inner)
                if d:
                    layers.append(f'<path fill="{_hex(tone[b])}" fill-rule="evenodd" d="{d}"/>')
            if highlights and p["gloss"] > 0:
                S = np.where(mask, spec_b, spec_b[iy, ix]) * near
                top = float(np.percentile(spec_b[mask], 99.8)) if mask.any() else 0
                if top > 0.03:
                    n = 6
                    cover = min(0.92, top)
                    alpha = 1 - (1 - cover) ** (1 / n)
                    for lev in np.linspace(0.04, top, n + 1)[1:]:
                        region = np.zeros_like(full)
                        region[box] = S >= lev * 0.999
                        d = self._path(region, coarse, inner)
                        if d:
                            layers.append(f'<path fill="{_hex(R["spec_col"])}" fill-opacity="{alpha:.3f}" fill-rule="evenodd" d="{d}"/>')
            soft = f' filter="url(#{prefix}-soft)"' if soften > 0 else ""
            op = f' opacity="{p["opacity"]:g}"' if p["opacity"] < 1 else ""
            groups.append(f'<g id="{prefix}-{name}"{op}><g clip-path="url(#{cid})">{base}<g{soft}>{"".join(layers)}</g></g></g>')
        return f'<g><defs>{"".join(defs)}</defs>{"".join(groups)}</g>'

    def preview(self, png, scale=1.0):
        """Saves the shaded raster as a PNG (white where nothing is), to check a set-up quickly."""
        from PIL import Image

        R = self._render_raster()
        c = R["colour"].copy()
        spec = R["spec"][..., None] * R["spec_col"]
        c = np.clip(c + spec, 0, 1)
        srgb = np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)
        img = np.where((R["pid"] >= 0)[..., None], srgb, 1.0)
        im = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8))
        if scale != 1:
            im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))))
        im.save(png)
        return png
