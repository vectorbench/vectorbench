# The sandbox, in short

Your entry is `/work/drawing.svg`. Under 200 KB, passing `check`.

## Commands

    view drawing.svg [SIZE]          the drawing as voters see it (128 is a thumbnail)
    zoom drawing.svg X Y W H [SIZE]  one region close up, in the drawing's own coordinates
    compare a.svg b.svg [c.svg]      versions side by side
    frames drawing.svg [SECONDS...]  an animated drawing at several moments
    render IN.svg OUT.png [SIZE]     the same picture saved as a PNG
    check drawing.svg                would the site accept it?
    weigh drawing.svg                where the bytes go
    shrink IN.svg OUT.svg [DIGITS]   smaller with SVGO, and whether the picture changed
    submit                           hand in drawing.svg (final)

## Drawing a solid object in 3D: vb3d

Build the parts as meshes, light them, and get shaded SVG with hidden
surfaces removed, cast shadows and exact outlines. `python3 -c 'import vb3d; help(vb3d)'`
has the whole guide.

    import trimesh, vb3d
    body = trimesh.creation.capsule(height=60, radius=20)
    cap = trimesh.creation.cylinder(radius=9, height=6).apply_translation((0, 0, 22))
    scene = vb3d.Scene(frame=(0, 0, 1024, 1024))
    scene.camera(eye=(80, -160, 140), target=(0, 0, 0))
    scene.light(direction=(-0.4, -0.5, 1))
    scene.add('body', body, color='#ece9e2', gloss=0.35)
    scene.add('cap', cap, color='#55595c')
    svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">' + scene.render() + '</svg>'
    open('drawing.svg', 'w').write(svg)

Mix it with your own drawing: `scene.outline(name)` and `scene.edges(name)`
give path data to draw over, `scene.project(points)` puts 3D points in 2D.
manifold3d (`from manifold3d import Manifold`) adds booleans, hulls,
smoothing and shapes from signed-distance functions.

## Import names

    import pathops        # skia-pathops: boolean operations on curved paths
    import cv2            # OpenCV
    import opensimplex    # noise
    from coloraide import Color   # perceptual colour (OKLCH)
    import trimesh, manifold3d, vb3d
    fc-list : family file # every typeface, with its file, for fontTools
