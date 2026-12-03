# The sandbox every model draws in when it is given tools: one container per
# drawing, no network, the same image for every model. Whatever is installed
# here is the whole toolset, so the list below is part of the method.
#
#   docker build --network host --build-context site=worker -t vectorbench-sandbox:7 harness/
#
# Bump the tag when anything here changes; the tag is written to each log.
#
# 4 (18 November 2026): more to draw with and more to look with. Libraries
# for path booleans, noise, perceptual colour, 3D meshes, graph layout and
# raster-to-vector tracing; Graphviz; SVGO; a shelf of open-licence fonts to
# outline lettering in; and the `zoom`, `compare`, `weigh` and `shrink`
# commands (box/tools.py). Most entries were pressed against the 200 KB
# limit (120 of the 287 drawn with image 3 were over 180 KB), which `weigh`
# and `shrink` are for.
#
# 5 (18 November 2026): `frames`, which shows an animated drawing at several
# moments, now that the request welcomes motion where the subject has it.
#
# 6 (18 November 2026), from an A/B run of GPT-6.2 Astra on image 3: below
# about 150 pixels headless Chromium drew a blank white square, so the
# thumbnail check the request suggests (`view FILE 128`) showed nothing;
# four renders started at once timed out and left 56 browser processes
# running for the rest of the run; and `python` was not a command. Now every
# picture is laid out at its exact size in a larger window and cut out, one
# browser runs at a time and is killed with its children when it overruns,
# leftovers are cleared after each command, and `python` is python3.
#
# 7 (18 November 2026), from the first harness 2 runs (Haiku 5.5, GPT-6.1
# Terra, GPT-6.2 Astra): `vb3d`, a module that renders trimesh meshes as
# shaded SVG (hidden surfaces removed, cast shadows, exact outlines and
# crease lines), since no run modelled its subject in 3D although the request
# suggests it; OpenCV, which two runs reached for; and `submit drawing.svg`
# now works (it was refused for its argument, once at reply 37 of 40); and
# /work/README.md, a one-page guide to the commands, import names and vb3d,
# since every model starts with `ls /work` and none found vb3d from the
# request alone.

# SVGO, the standard SVG minifier, is plain JavaScript: install it with npm
# here and copy it in, so the sandbox doesn't need npm itself.
FROM node:22-bookworm-slim AS svgo
RUN npm install --prefix /opt/svgo --omit=dev --no-audit --no-fund svgo@4.0.0

FROM debian:trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      # The renderer: the same engine most voters' browsers use.
      chromium \
      # Languages.
      python3 python3-pip python-is-python3 nodejs \
      # Python libraries for geometry, colour, paths and XML.
      python3-numpy python3-scipy python3-pil python3-lxml python3-shapely \
      python3-fonttools python3-matplotlib python3-skimage python3-cairosvg \
      # Exact maths, and graphs with their layouts.
      python3-sympy python3-networkx \
      # Vector and raster tools. Graphviz lays out diagrams (dot -Tsvg).
      inkscape imagemagick librsvg2-bin potrace libxml2-utils graphviz scour \
      # Fonts behind the generic families (sans-serif, serif, monospace).
      fonts-dejavu-core fonts-liberation2 fonts-noto-core fonts-noto-color-emoji \
      # Open-licence typefaces to turn lettering into outlines with
      # (inkscape --export-text-to-path, or fontTools); fc-list lists them.
      fonts-dejavu-extra fonts-ebgaramond fonts-lato fonts-open-sans fonts-roboto-unhinted \
      fonts-cantarell fonts-urw-base35 fonts-texgyre fonts-firacode fonts-inter \
      fonts-comic-neue fonts-lobster fonts-crosextra-carlito fonts-crosextra-caladea \
      fonts-league-spartan fonts-montserrat fonts-bebas-neue fontconfig \
      # Everyday shell tools.
      bc jq less file ca-certificates \
    && pip install --no-cache-dir --break-system-packages \
      svgpathtools svgwrite svgelements \
      # Boolean operations on curved paths (union, difference, intersection).
      skia-pathops \
      # Smooth noise for organic shapes and texture.
      opensimplex \
      # Perceptual colour: OKLCH mixing, gradients, contrast.
      coloraide \
      # 3D meshes and solids to model a subject in, then project to 2D.
      trimesh manifold3d mapbox-earcut \
      # Colour raster-to-vector tracing (potrace does one colour).
      vtracer \
      # Image processing that models reach for by name (cv2).
      opencv-python-headless \
    && rm -rf /var/lib/apt/lists/*

COPY --from=svgo /opt/svgo /opt/svgo
RUN ln -s /opt/svgo/node_modules/.bin/svgo /usr/local/bin/svgo

# The sandbox's own commands, and the site's acceptance check they run
# (worker/svg.js, brought in by the build command above).
COPY box/tools.py box/check.mjs /opt/vb/
# vb3d: 3D meshes drawn as shaded SVG, importable from anywhere.
COPY box/vb3d.py /opt/vb/lib/
RUN echo /opt/vb/lib > "$(python3 -c 'import site; print(site.getsitepackages()[0])')/vectorbench.pth"
COPY --from=site svg.js /opt/vb/svg.js
RUN chmod 755 /opt/vb/tools.py \
    && for name in view zoom compare frames render check weigh shrink submit; do ln -s /opt/vb/tools.py /usr/local/bin/$name; done \
    && echo '{"type":"module"}' > /opt/vb/package.json \
    && useradd --create-home --shell /bin/bash artist \
    && mkdir /work && chown artist:artist /work
# A short guide where every model looks first (`ls /work`).
COPY --chown=artist:artist box/README.md /work/README.md

USER artist
ENV HOME=/home/artist PYTHONDONTWRITEBYTECODE=1
WORKDIR /work
