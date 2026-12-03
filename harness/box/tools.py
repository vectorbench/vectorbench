#!/usr/bin/env python3
"""The sandbox's own commands, installed as `view`, `zoom`, `compare`,
`frames`, `render`, `check`, `weigh`, `shrink` and `submit` (one file, nine
names).

  view FILE [SIZE]              Show yourself an image. An SVG is drawn the way
                                voters will see it: put through the site's own
                                check, then drawn by Chromium in an <img> tag
                                on a white square frame SIZE pixels wide
                                (default 1024). PNG, JPEG, GIF and WebP files
                                are shown as they are.
  zoom FILE.svg X Y W H [SIZE]  Show yourself one region of the drawing, close
                                up: the part of its viewBox from (X, Y), W wide
                                and H high, drawn SIZE pixels wide (default
                                1024), the same way `view` draws it.
  compare FILE FILE... [SIZE]   Show up to four images side by side, each SIZE
                                pixels wide, to see two versions together.
  frames FILE.svg [SECONDS...]  Show an animated drawing at several moments side
                                by side: four across its longest loop, or up to
                                six moments named in seconds. Each is the
                                drawing's own clock (SMIL and CSS) stopped at
                                that time, drawn by Chromium.
  render IN.svg OUT.png [SIZE]  Draw an SVG the same way and save the PNG, to
                                crop, enlarge or measure with other tools.
  check FILE.svg                Say whether the site would accept the file, and
                                why not if it wouldn't.
  weigh FILE.svg                Say where the file's bytes go: by element, by
                                part, in path data and in repeated shapes.
  shrink IN.svg OUT.svg [DIGITS]
                                Make the file smaller with SVGO without
                                changing the picture: says how much smaller,
                                and how much the drawing changed, if at all.
  submit [drawing.svg]          Hand in /work/drawing.svg. Refused, with the
                                reason, if the site would not accept it.

`view`, `zoom`, `compare` and `frames` do not print the picture: they leave it in a
spool folder, and the harness attaches whatever is there to the command's
result as an image (`collect`, which the harness runs after every command,
empties the folder).
"""

import base64
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

STATE = Path.home() / ".vb"
SPOOL = STATE / "spool"
SUBMITTED = STATE / "submitted"
ENTRY = Path("/work/drawing.svg")
MAX_SIZE = 2048
MAX_BYTES = 1_500_000  # past this a PNG is sent as a JPEG instead
MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
SVG_NS = "{http://www.w3.org/2000/svg}"
LABEL_FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)


def size_from(argument, name="size"):
    try:
        size = int(argument)
    except ValueError:
        fail(f"The {name} has to be a whole number of pixels, not {argument!r}.")
    if not 16 <= size <= MAX_SIZE:
        fail(f"The {name} has to be between 16 and {MAX_SIZE} pixels.")
    return size


def number_from(argument, name):
    try:
        return float(argument)
    except ValueError:
        fail(f"{name} has to be a number, not {argument!r}.")


def existing(argument):
    path = Path(argument)
    if not path.is_file():
        fail(f"There is no file {path}.")
    return path


def checked(path, cleaned):
    """The site's verdict on a file: (accepted, sentence). The file as the
    site would store it is written to `cleaned` when it is accepted."""
    done = subprocess.run(["node", "/opt/vb/check.mjs", str(path), str(cleaned)], capture_output=True, text=True, timeout=60)
    try:
        verdict = json.loads(done.stdout)
    except json.JSONDecodeError:
        fail(f"The check itself failed on {path}:\n{done.stderr.strip()[-2000:]}")
    if not verdict["ok"]:
        return False, f"{path} would not be accepted: {verdict['message']}"
    # The site's check reads text, not XML: a file a browser can't parse draws nothing.
    from lxml import etree

    try:
        etree.parse(str(cleaned))
    except etree.XMLSyntaxError as error:
        return False, f"{path} would not be accepted: it is not well-formed XML, so a browser will not draw it ({error})."
    return True, f"{path} is accepted: {verdict['kb']} KB of the {verdict['limit']} KB allowed."


# Headless Chromium draws nothing in a window under about 150 pixels, so the
# page is always at least this big, the picture is laid out at its exact
# size in the top left corner, and the screenshot is cut down to it.
MIN_WINDOW = 512
BROWSER_SECONDS = 100
_browser = None


def _stop_browser(*_):
    """Kills the browser and everything it started (it runs in its own process group)."""
    # The whole group, even when its leader has already exited: its helpers may not have.
    if _browser:
        try:
            os.killpg(_browser.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


def _stopped(number, _frame):
    # The harness stops a command that runs too long; take the browser with it.
    _stop_browser()
    sys.exit(128 + number)


def screenshot(html, png, width, height, extra=()):
    """Draws a page whose picture fills the top left `width` x `height`
    pixels and saves just those pixels. One browser at a time: several at
    once on two cores only make each other time out."""
    global _browser
    import fcntl

    STATE.mkdir(parents=True, exist_ok=True)
    with open(STATE / "browser.lock", "w") as lock, tempfile.TemporaryDirectory() as scratch:
        fcntl.flock(lock, fcntl.LOCK_EX)
        page = Path(scratch, "frame.html")
        page.write_text(html)
        shot = Path(scratch, "shot.png")
        for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(number, _stopped)
        _browser = subprocess.Popen(
            [
                "chromium", "--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
                "--hide-scrollbars", "--force-device-scale-factor=1", f"--user-data-dir={scratch}/profile",
                *extra, f"--window-size={max(width, MIN_WINDOW)},{max(height, MIN_WINDOW)}",
                f"--screenshot={shot}", page.as_uri(),
            ],
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, start_new_session=True,
        )
        try:
            _, errors = _browser.communicate(timeout=BROWSER_SECONDS)
        except subprocess.TimeoutExpired:
            _stop_browser()
            fail(f"The browser took more than {BROWSER_SECONDS} seconds to draw this, and was stopped. Heavy filters (large blurs, turbulence, lighting) over big areas are the usual cause.")
        finally:
            _stop_browser()
        if _browser.returncode != 0 or not shot.exists():
            fail(f"The browser could not draw it:\n{(errors or '').strip()[-2000:]}")
        from PIL import Image

        Image.open(shot).crop((0, 0, width, height)).save(png)


def draw(svg, png, width, height=None):
    """The site's frame: a white box with the drawing fitted inside an <img>."""
    height = height or width
    screenshot(
        '<!doctype html><meta charset="utf-8">'
        "<style>html,body{margin:0;background:#fff}"
        f"img{{display:block;width:{width}px;height:{height}px;object-fit:contain}}</style>"
        f'<img src="{svg.resolve().as_uri()}">',
        png, width, height,
    )


def as_voters_get_it(source, cleaned):
    """Writes the file as the site would store it to `cleaned`. A file the site
    refuses is copied as written, if a browser can read it at all. Returns the
    verdict."""
    accepted, verdict = checked(source, cleaned)
    if not accepted:
        from lxml import etree

        try:
            etree.parse(str(source))
        except etree.XMLSyntaxError:
            fail(verdict)
        shutil.copy(source, cleaned)
        verdict += " It is drawn here as written."
    return verdict


def draw_as_voters_see(source, png, size):
    """Draws the file as the site would store it. Returns the verdict."""
    with tempfile.TemporaryDirectory() as scratch:
        cleaned = Path(scratch, "cleaned.svg")
        verdict = as_voters_get_it(source, cleaned)
        draw(cleaned, png, size)
    return verdict


def spool(image, note):
    """Leaves a picture for the harness to attach to this command's result."""
    data, suffix = image.read_bytes(), image.suffix.lower()
    if len(data) > MAX_BYTES:
        from PIL import Image

        with tempfile.TemporaryDirectory() as scratch:
            smaller = Path(scratch, "view.jpg")
            Image.open(image).convert("RGB").save(smaller, quality=92)
            data, suffix = smaller.read_bytes(), ".jpg"
    SPOOL.mkdir(parents=True, exist_ok=True)
    number = len(list(SPOOL.iterdir())) + 1
    (SPOOL / f"{number:03d}{suffix}").write_bytes(data)
    print(f"[image attached: {note}]")


def view(args):
    if len(args) not in (1, 2):
        fail("Usage: view FILE [SIZE]")
    source = existing(args[0])
    if source.suffix.lower() == ".svg":
        size = size_from(args[1]) if len(args) == 2 else 1024
        with tempfile.TemporaryDirectory() as scratch:
            png = Path(scratch, "view.png")
            verdict = draw_as_voters_see(source, png, size)
            spool(png, f"{source} at {size}x{size}, as a browser shows it in an <img> tag on a white frame")
        print(verdict)
    elif source.suffix.lower() in MIME:
        spool(source, str(source))
    else:
        fail(f"view shows .svg, .png, .jpg, .gif and .webp files; {source} is none of those.")


def view_box(root):
    """The drawing's own coordinates: (x, y, width, height), or None."""
    box = root.get("viewBox")
    if box:
        parts = re.split(r"[\s,]+", box.strip())
        try:
            values = [float(p) for p in parts]
        except ValueError:
            return None
        if len(values) == 4 and values[2] > 0 and values[3] > 0:
            return tuple(values)
    try:
        return (0.0, 0.0, float(root.get("width", "").rstrip("px")), float(root.get("height", "").rstrip("px")))
    except ValueError:
        return None


def zoom(args):
    if len(args) not in (5, 6):
        fail("Usage: zoom FILE.svg X Y W H [SIZE]   (X Y W H in the drawing's own viewBox coordinates)")
    source = existing(args[0])
    if source.suffix.lower() != ".svg":
        fail("zoom shows a region of an .svg file; for a PNG, crop it with ImageMagick or Pillow and `view` the result.")
    x, y, w, h = (number_from(a, n) for a, n in zip(args[1:5], "XYWH"))
    if w <= 0 or h <= 0:
        fail("W and H have to be more than 0.")
    width = size_from(args[5]) if len(args) == 6 else 1024
    height = round(width * h / w)
    if not 16 <= height <= MAX_SIZE:
        fail(f"At {width} pixels wide that region would be {height} high; keep it between 16 and {MAX_SIZE} (choose another SIZE or a less elongated region).")
    from lxml import etree

    with tempfile.TemporaryDirectory() as scratch:
        cleaned = Path(scratch, "cleaned.svg")
        verdict = as_voters_get_it(source, cleaned)
        tree = etree.parse(str(cleaned))
        root = tree.getroot()
        whole = view_box(root)
        root.set("viewBox", f"{x:g} {y:g} {w:g} {h:g}")
        root.set("preserveAspectRatio", "xMidYMid meet")
        for attribute in ("width", "height"):
            root.attrib.pop(attribute, None)
        region = Path(scratch, "region.svg")
        tree.write(str(region), xml_declaration=False, encoding="utf-8")
        png = Path(scratch, "zoom.png")
        draw(region, png, width, height)
        note = f"{source}, the region x {x:g}–{x + w:g}, y {y:g}–{y + h:g} at {width}x{height}"
        if whole:
            magnified = (width / w) / (1024 / max(whole[2], whole[3]))
            note += f", {magnified:.1f} times as large as in `view` at 1024"
        spool(png, note)
    print(verdict)


def compare(args):
    sizes = [a for a in args if re.fullmatch(r"\d+", a)]
    files = [a for a in args if not re.fullmatch(r"\d+", a)]
    if len(sizes) > 1 or not 2 <= len(files) <= 4:
        fail("Usage: compare FILE FILE [FILE [FILE]] [SIZE]   (two to four .svg or image files, each drawn SIZE pixels wide)")
    gap = 12
    size = size_from(sizes[0]) if sizes else min(1024, (2048 - gap * (len(files) - 1)) // len(files))
    from PIL import Image, ImageDraw, ImageFont

    try:
        font = ImageFont.truetype(LABEL_FONT, 18)
    except OSError:
        font = ImageFont.load_default()
    label = 30
    with tempfile.TemporaryDirectory() as scratch:
        tiles, verdicts = [], []
        for number, name in enumerate(files):
            source = existing(name)
            if source.suffix.lower() == ".svg":
                png = Path(scratch, f"{number}.png")
                verdicts.append(draw_as_voters_see(source, png, size))
                tile = Image.open(png).convert("RGB")
            elif source.suffix.lower() in MIME:
                tile = Image.open(source).convert("RGB")
                tile.thumbnail((size, size))
            else:
                fail(f"compare shows .svg, .png, .jpg, .gif and .webp files; {source} is none of those.")
            tiles.append((name, tile))
        height = max(tile.height for _, tile in tiles) + label
        sheet = Image.new("RGB", (sum(tile.width for _, tile in tiles) + gap * (len(tiles) - 1), height), "#7f7f7f")
        pen = ImageDraw.Draw(sheet)
        left = 0
        for name, tile in tiles:
            sheet.paste(tile, (left, label))
            pen.rectangle([left, 0, left + tile.width - 1, label - 1], fill="#202020")
            pen.text((left + 8, 5), name, fill="#ffffff", font=font)
            left += tile.width + gap
        out = Path(scratch, "compare.png")
        sheet.save(out)
        spool(out, f"{', '.join(files)} side by side, left to right, each {size} pixels wide")
    for verdict in verdicts:
        print(verdict)


CLOCK = re.compile(r"^\s*(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$|^\s*(\d*\.?\d+)\s*(h|min|s|ms)?\s*$")


def seconds(value):
    """An SVG clock value ("2s", "1.5", "500ms", "0:00:02") in seconds, or None."""
    found = CLOCK.match(value or "")
    if not found:
        return None
    hours, minutes, secs, number, unit = found.groups()
    if secs is not None:
        return int(hours or 0) * 3600 + int(minutes) * 60 + float(secs)
    return float(number) * {"h": 3600, "min": 60, "s": 1, "ms": 0.001, None: 1}[unit]


def loop_length(text):
    """The longest animation in a drawing, in seconds: SMIL dur and CSS animation durations. None if it has none."""
    found = [seconds(v) for v in re.findall(r"\bdur\s*=\s*[\"']([^\"']+)[\"']", text)]
    for declaration in re.findall(r"animation(?:-duration)?\s*:\s*([^;}\"']+)", text):
        # In the shorthand the first time is the duration (the second is a delay).
        for part in declaration.split(","):
            first = re.search(r"(\d*\.?\d+)(ms|s)\b", part)
            if first:
                found.append(float(first.group(1)) * (0.001 if first.group(2) == "ms" else 1))
    found = [f for f in found if f and f > 0]
    return max(found) if found else None


def draw_at(svg_text, png, size, moment):
    """Draws a drawing with its clocks stopped at `moment` seconds, inline in a page."""
    body = re.sub(r"^\s*<\?xml[^>]*\?>", "", svg_text)
    screenshot(
        '<!doctype html><meta charset="utf-8">'
        "<style>html,body{margin:0;background:#fff;overflow:hidden}"
        f"#f{{width:{size}px;height:{size}px}}#f>svg{{display:block;width:100%;height:100%}}</style>"
        f'<div id="f">{body}</div>'
        "<script>"
        f"const t={moment};"
        "function freeze(){const s=document.querySelector('#f>svg');"
        "if(s&&s.pauseAnimations){s.pauseAnimations();s.setCurrentTime(t);}"
        "for(const a of document.getAnimations()){a.pause();a.currentTime=t*1000;}}"
        "freeze();addEventListener('load',()=>{freeze();requestAnimationFrame(()=>{freeze();requestAnimationFrame(freeze);});});"
        "</script>",
        png, size, size, extra=("--virtual-time-budget=3000",),
    )


def frames(args):
    if not args:
        fail("Usage: frames FILE.svg [SECONDS...]   (no SECONDS: four moments across the drawing's longest loop)")
    source = existing(args[0])
    if source.suffix.lower() != ".svg":
        fail("frames shows an .svg file at several moments.")
    moments = []
    for value in args[1:]:
        moment = seconds(value)
        if moment is None or moment < 0:
            fail(f"{value!r} is not a time; give seconds, such as 0, 0.5 or 2.25.")
        moments.append(moment)
    if len(moments) > 6:
        fail("Name at most six moments.")
    from PIL import Image, ImageDraw, ImageFont

    with tempfile.TemporaryDirectory() as scratch:
        cleaned = Path(scratch, "cleaned.svg")
        verdict = as_voters_get_it(source, cleaned)
        text = cleaned.read_text(encoding="utf-8", errors="replace")
        loop = loop_length(text)
        if not moments:
            span = min(loop or 2.0, 20.0)
            moments = [round(span * i / 4, 3) for i in range(4)]
        gap, label = 12, 30
        size = min(1024, (2048 - gap * (len(moments) - 1)) // len(moments))
        try:
            font = ImageFont.truetype(LABEL_FONT, 18)
        except OSError:
            font = ImageFont.load_default()
        tiles = []
        for number, moment in enumerate(moments):
            png = Path(scratch, f"{number}.png")
            draw_at(text, png, size, moment)
            tiles.append((moment, Image.open(png).convert("RGB")))
        sheet = Image.new("RGB", (sum(t.width for _, t in tiles) + gap * (len(tiles) - 1), size + label), "#7f7f7f")
        pen = ImageDraw.Draw(sheet)
        left = 0
        for moment, tile in tiles:
            sheet.paste(tile, (left, label))
            pen.rectangle([left, 0, left + tile.width - 1, label - 1], fill="#202020")
            pen.text((left + 8, 5), f"{moment:g} s", fill="#ffffff", font=font)
            left += tile.width + gap
        out = Path(scratch, "frames.png")
        sheet.save(out)
        spool(out, f"{source} at {', '.join(f'{m:g} s' for m in moments)}, left to right, each {size} pixels wide")
    if loop is None:
        print(f"{source} has no SMIL or CSS animation, so every moment is the same picture.")
    else:
        print(f"The longest animation in {source} lasts {loop:g} s.")
    print(verdict)


def render(args):
    if len(args) not in (2, 3):
        fail("Usage: render IN.svg OUT.png [SIZE]")
    source, target = existing(args[0]), Path(args[1])
    size = size_from(args[2]) if len(args) == 3 else 1024
    verdict = draw_as_voters_see(source, target, size)
    print(f"Drew {source} at {size}x{size} into {target}.")
    print(verdict)


def check(args):
    if len(args) != 1:
        fail("Usage: check FILE.svg")
    source = existing(args[0])
    with tempfile.TemporaryDirectory() as scratch:
        accepted, verdict = checked(source, Path(scratch, "cleaned.svg"))
    print(verdict)
    sys.exit(0 if accepted else 1)


def kb(count):
    return f"{count / 1024:.1f} KB"


NUMBER = re.compile(r"-?(?:\d+\.\d+|\.\d+|\d+)(?:[eE][-+]?\d+)?")


def weigh(args):
    if len(args) != 1:
        fail("Usage: weigh FILE.svg")
    source = existing(args[0])
    from lxml import etree

    text = source.read_text(encoding="utf-8", errors="replace")
    try:
        root = etree.fromstring(text.encode("utf-8"))
    except etree.XMLSyntaxError as error:
        fail(f"{source} is not well-formed XML ({error}).")
    with tempfile.TemporaryDirectory() as scratch:
        _, verdict = checked(source, Path(scratch, "cleaned.svg"))
    total = len(text.encode("utf-8"))
    print(verdict)
    print(f"The file is {kb(total)} ({total} bytes).")

    def name(element):
        tag = element.tag.replace(SVG_NS, "") if isinstance(element.tag, str) else "comment"
        return tag

    def own(element):
        """The element's own markup, without its children."""
        if not isinstance(element.tag, str):
            return len(etree.tostring(element))
        return len(name(element)) + 3 + sum(len(k) + len(v) + 4 for k, v in element.attrib.items()) + len((element.text or "").strip())

    by_tag = defaultdict(lambda: [0, 0])
    for element in root.iter():
        entry = by_tag[name(element)]
        entry[0] += 1
        entry[1] += own(element)
    print("\nBy element (own markup, children not included):")
    for tag, (count, size) in sorted(by_tag.items(), key=lambda item: -item[1][1])[:12]:
        print(f"  {tag:<18} {count:>6} × {kb(size):>9}  {100 * size / total:5.1f}%")

    print("\nThe largest parts (an element with everything inside it):")
    parts = []
    for element in root:
        parts.append((element, 1))
        if name(element) in ("g", "defs") and len(element) > 1:
            parts.extend((child, 2) for child in element)
    for element, depth in sorted(parts, key=lambda part: -len(etree.tostring(part[0])))[:12]:
        size = len(etree.tostring(element))
        label = name(element)
        for attribute in ("id", "class", "transform", "fill", "filter", "clip-path"):
            if element.get(attribute):
                label += f' {attribute}="{element.get(attribute)[:40]}"'
                break
        inside = sum(1 for _ in element.iter()) - 1
        print(f"  {'  ' * (depth - 1)}{label[:70]:<70} {kb(size):>9}  {inside} inside")

    paths = [element.get("d") for element in root.iter(f"{SVG_NS}path") if element.get("d")]
    numbers = [n for d in paths for n in NUMBER.findall(d)]
    d_bytes = sum(len(d) for d in paths)
    print(f"\nPath data: {kb(d_bytes)} in {len(paths)} paths, {len(numbers)} numbers.")
    if numbers:
        long = [n for n in numbers if "." in n and len(n.split(".")[1].split("e")[0].split("E")[0]) >= 2]
        print(f"  {100 * len(long) / len(numbers):.0f}% of the numbers have two or more decimals.")

        def rounded(digits):
            def fix(match):
                value = round(float(match.group()), digits)
                out = f"{value:.{digits}f}".rstrip("0").rstrip(".") if digits else str(int(value))
                out = re.sub(r"^(-?)0\.", r"\1.", out)
                return "0" if out in ("-0", "", "-") else out

            return sum(len(NUMBER.sub(fix, d)) for d in paths)

        for digits in (1, 0):
            saved = d_bytes - rounded(digits)
            if saved > 1024:
                print(f"  Rounding every path coordinate to {digits} decimal{'s' if digits != 1 else ''} would save about {kb(saved)}.")

    shapes = Counter(d for d in paths if len(d) >= 80)
    repeated = [(d, n) for d, n in shapes.items() if n > 1]
    if repeated:
        waste = sum(len(d) * (n - 1) for d, n in repeated)
        print(f"  {len(repeated)} identical path shapes are written out more than once; drawing each once in <defs> and placing the copies with <use> would save about {kb(waste)}.")
    print("\n`shrink` tries SVGO's safe optimisations and tells you whether the picture changed.")


def difference(first, second):
    """How far apart two renders are: (mean change in 0–255, share of pixels visibly changed)."""
    import numpy as np
    from PIL import Image

    a = np.asarray(Image.open(first).convert("RGB"), dtype=np.int16)
    b = np.asarray(Image.open(second).convert("RGB"), dtype=np.int16)
    if a.shape != b.shape:
        return 255.0, 1.0
    change = np.abs(a - b).max(axis=2)
    return float(change.mean()), float((change > 12).mean())


def shrink(args):
    if len(args) not in (2, 3):
        fail("Usage: shrink IN.svg OUT.svg [DIGITS]   (DIGITS: decimals kept in numbers, default 2)")
    source, target = existing(args[0]), Path(args[1])
    digits = 2
    if len(args) == 3:
        if not re.fullmatch(r"[0-5]", args[2]):
            fail("DIGITS is how many decimals to keep in numbers, from 0 to 5.")
        digits = int(args[2])
    with tempfile.TemporaryDirectory() as scratch:
        out = Path(scratch, "shrunk.svg")
        done = subprocess.run(
            ["svgo", "--multipass", "--quiet", "-p", str(digits), "-i", str(source), "-o", str(out)],
            capture_output=True, text=True, timeout=100,
        )
        if done.returncode != 0 or not out.exists():
            fail(f"SVGO could not shrink {source}:\n{(done.stderr or done.stdout).strip()[-2000:]}")
        before, after = source.stat().st_size, out.stat().st_size
        old_png, new_png = Path(scratch, "before.png"), Path(scratch, "after.png")
        draw_as_voters_see(source, old_png, 1024)
        shutil.copy(out, target)
        verdict = draw_as_voters_see(target, new_png, 1024)
        mean, share = difference(old_png, new_png)
    print(f"Wrote {target}: {kb(after)}, down from {kb(before)} ({100 * (before - after) / before:.0f}% smaller), keeping {digits} decimal{'s' if digits != 1 else ''}.")
    if share < 0.0005 and mean < 0.2:
        print("Drawn at 1024, it looks the same as before.")
    else:
        print(f"Drawn at 1024 it is not quite the same: {100 * share:.2f}% of the pixels changed visibly (mean change {mean:.2f} of 255). `compare {source} {target}` and `zoom` show where.")
    print(verdict.replace(" It is drawn here as written.", ""))


def submit(args):
    if len(args) > 1:
        fail("Usage: submit   (it hands in /work/drawing.svg)")
    if args and Path(args[0]).resolve() != ENTRY:
        fail(f"submit hands in {ENTRY} and nothing else. To enter {args[0]}, copy it there first: cp {args[0]} {ENTRY} && submit")
    if not ENTRY.is_file():
        fail(f"Not submitted: there is no {ENTRY}.")
    with tempfile.TemporaryDirectory() as scratch:
        accepted, verdict = checked(ENTRY, Path(scratch, "cleaned.svg"))
    if not accepted:
        fail(f"Not submitted. {verdict}")
    STATE.mkdir(parents=True, exist_ok=True)
    SUBMITTED.write_text("1")
    print(f"Submitted. {verdict} Nothing can be changed now.")


def collect(_args):
    """For the harness: the pictures `view` left since the last command, and
    whether the drawing has been handed in. Also stops any browser a command
    left behind (one run in the background, say), so it can't slow the next."""
    subprocess.run(["pkill", "-KILL", "-x", "chromium"], capture_output=True)
    images = []
    if SPOOL.is_dir():
        for image in sorted(SPOOL.iterdir()):
            if image.suffix.lower() in MIME:
                images.append({"mime": MIME[image.suffix.lower()], "data": base64.b64encode(image.read_bytes()).decode()})
            image.unlink()
    json.dump({"images": images, "submitted": SUBMITTED.exists()}, sys.stdout)


if __name__ == "__main__":
    os.environ.setdefault("HOME", tempfile.gettempdir())
    commands = {
        "view": view, "zoom": zoom, "compare": compare, "frames": frames, "render": render, "check": check,
        "weigh": weigh, "shrink": shrink, "submit": submit, "collect": collect,
    }
    name, rest = Path(sys.argv[0]).name, sys.argv[1:]
    if name not in commands and rest:
        name, rest = rest[0], rest[1:]
    if name not in commands:
        fail("Usage: view | zoom | compare | frames | render | check | weigh | shrink | submit")
    commands[name](rest)
