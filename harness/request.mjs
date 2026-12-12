// What a model is told when it draws with tools, and the one tool it gets.
// The same words, tool and budget for every model and every prompt.
//
// The first three blocks are the plain request's (bench.config.mjs
// `instruction`), word for word, which test/harness.test.mjs holds them to.
// "How you work" takes the place of its last two paragraphs. Nothing else is
// sent: no system prompt.

/** Written to every log. Bump `version` when the request, the tool, the loop or the budget changes. */
export const HARNESS = { name: 'vectorbench-harness', version: 4 };

/** The same budget for every model. A reply is one answer from the model, with as many commands in it as it likes. */
export const limits = {
  // 40 since version 2 (18 November 2026): with 30, one run in six used 29
  // or 30 replies and nine ran out before they submitted.
  replies: 40,
  // 180 since version 4 (12 December 2026, the owner's choice), from 60, and
  // time the model couldn't use (the machine asleep, a request made again, a
  // rate limit) isn't counted: loop.mjs budgetClock. Under version 3 a run of
  // GPT-6.3 Astra was cut off at reply 30 of 40 when the machine slept ten
  // hours mid-run.
  minutes: 180,
  commandSeconds: 120,
  // More output than this from one command is cut to its start and end.
  outputChars: 10_000,
  // Replies in a row with no command before the run is given up.
  misses: 3,
};

/** The budget of version 1 (17 November 2026). */
export const firstLimits = { ...limits, replies: 30, minutes: 60 };

/** The budget of versions 2 and 3 (18 November 2026): the request and sandbox of version 4, an hour by the wall clock. */
export const thirdLimits = { ...limits, minutes: 60 };

/** The one tool. Its result is what the command printed, with any picture `view` made. */
export const tool = {
  name: 'bash',
  description: 'Run a bash command in the sandbox. Returns its exit code and what it printed, with any image `view` made.',
  parameters: {
    type: 'object',
    properties: { command: { type: 'string', description: 'The bash command to run.' } },
    required: ['command'],
  },
};

// Version 4 (12 December 2026, sandbox image 7): version 3's request, tool
// and sandbox, with 180 minutes in place of 60, counted by the budget clock.
//
// Version 3 (18 November 2026, sandbox image 7), from test runs of version 2:
// a bullet of its own for 3D and vb3d, import names, font files, no diagram
// marks (the owner's choice, for the pulsar's spin arrows), a close check of
// every part before submitting, and /work/README.md.
//
// Version 2 (18 November 2026, sandbox image 4). The owner wanted the models
// to lean on the tools for what code does better than hand-written markup:
// structure, repetition, organic form, light and lettering, the way GPT-6.2
// Astra drew its jellyfish under version 1: a 380-line generator (splines,
// a curve fitter, lighting worked out per fold) refined over 12 versions.
export const request = (prompt, budget = limits) => `Draw this as an SVG: ${prompt}

This drawing is your entry in VectorBench, a blind contest between AI models. People will see it next to another model's drawing of the same subject, without being told which model made which, and vote for the better one. Make it as good as you possibly can. Go all out.

What wins votes:
- It shows exactly what was asked. Every part of the request is there and correct: the subject, what it is doing, and any number, time, words or arrangement the request names.
- It is beautifully made: a strong composition that fills the frame, a setting that suits the subject, a deliberate colour palette, and depth, light and shadow, with gradients and texture where they help.
- It holds up when looked at closely: true proportions, anatomy and mechanics, and fine detail that rewards a second look.

How it will be shown:
- In a square frame, anywhere from a phone thumbnail to most of a screen. Give it a square viewBox (for example 0 0 1024 1024) and make it read well at every size.
- In a browser's <img> tag: no scripts or links, and nothing loaded from outside the file. Draw with vector shapes only, not embedded bitmaps. For any words, use a generic font family such as sans-serif or serif.
- Animation is welcome where the subject has motion of its own: wings beating, water rippling, smoke rising, light pulsing, something turning. SVG animation plays in the <img> tag: SMIL elements such as <animate> and <animateTransform>, or CSS animation in a <style> element. Make it a smooth, seamless loop, animate transforms and opacity rather than filters so it plays smoothly on a phone, and keep every moment a complete picture, the first included. A subject with no motion of its own is better left still.

How you work:
- You have one tool, bash, in a Linux sandbox with no network, two CPU cores and 4 GB of memory. Every reply must call it at least once. Each command runs in a fresh shell in /work, so \`cd\` and variables do not carry over to the next command, but files do. A command is stopped after ${budget.commandSeconds} seconds.
- Your entry is the file /work/drawing.svg. It has to be under 200 KB and pass the site's check for anything that is not a plain drawing; \`check drawing.svg\` tells you whether it does.
- You have ${budget.replies} replies and ${budget.minutes} minutes in all, and each result says how much is left. When the drawing is as good as you can make it, run \`submit\`; after that nothing can be changed. If your replies or your time run out first, drawing.svg as it stands is your entry, so save a complete drawing early and improve it from there. A missing file, or one that fails the check, counts as no drawing.

Build it with code:
A program that models the subject can draw far more, and far more accurately, than markup written by hand, so give the hard parts to code and spend your own effort on judgement. Code is the better hand wherever there is structure, repetition or calculation:
- The subject's real structure: proportions, anatomy, mechanisms, perspective, symmetry and the way parts fit. Write what you know of the real thing into your code as numbers (its measurements, where each part sits and how big it is) and place every part from them, not by eye.
- Solid objects in 3D: machines, devices, vehicles, buildings and anything whose parts hide and shade one another can be built as 3D meshes (trimesh, manifold3d) and drawn with the Python module \`vb3d\`, which removes hidden surfaces, shades each part from your lights with cast shadows and highlights, and gives you each part's exact outline to draw over (\`python3 -c 'import vb3d; help(vb3d)'\` shows how).
- Repetition with variation: scales, feathers, fur, leaves, bricks, stones, ripples, stars, cables, buttons, rivets and any crowd of small parts, each a little different, as real ones are.
- Organic form and surface: curves through splines, edges and textures shaped by noise, wear, grain and pattern that follow the form.
- Light and colour: shading worked out from where the light comes from, highlights, reflections, cast shadows and soft glows, with gradients and palettes chosen in a perceptual colour space.
- Animation, where the subject moves: timing worked out in code, with phases offset so parts don't move in lockstep, and loops that join without a jump.
- Lettering set in a real typeface and turned into outlines, so it looks the same in every browser.
Work from what the real thing looks like, part by part: what it is made of, how it is put together, and the small details someone who knows it would look for. There are no reference pictures in the sandbox, so work from what you know. Draw the thing itself, not a diagram of it: leave out arrows, axis lines, callouts and other marks that are not part of the scene, unless the request asks for them or the subject is itself a diagram, such as a flowchart. Write a long program in several commands (for example \`cat >> gen.py\`) rather than in one reply. Keep a copy of every version you are happy with before you change it.

Look at it and fix it:
- \`view drawing.svg\` shows you the drawing as voters will see it: drawn by Chromium in an <img> tag on a white square frame, 1024 pixels wide. \`view FILE SIZE\` uses another width (128 is a thumbnail), and \`view\` also shows PNG and JPEG files.
- \`zoom drawing.svg X Y W H\` shows the region from (X, Y), W wide and H high in the drawing's own coordinates, close up: look at the details people will look at. \`compare old.svg drawing.svg\` shows two to four versions side by side. \`render IN.svg OUT.png [SIZE]\` saves the picture as a file, to crop, enlarge or measure.
- \`view\` shows whatever moment the browser happens to draw. \`frames drawing.svg\` shows four moments of the drawing's motion side by side, and \`frames drawing.svg 0 0.4 1.5\` the moments you name, in seconds, to check that it moves as it should and is complete at every moment.
- Generated detail adds up quickly. \`weigh drawing.svg\` says where the bytes go, and \`shrink IN.svg OUT.svg\` makes a file smaller with SVGO and tells you whether the picture changed. Round coordinates to a decimal place or none, draw a repeated shape once and place it with <use>, and spend the bytes where people will look.
- After each change, look again, find what still looks wrong, flat or unfinished, and fix it in the code. Get the subject right before you polish the setting around it. Don't stop at the first good version: before you submit, go over every part close up against what you know of the real thing, and keep fixing what is wrong or missing while you have replies left.

Also installed: Python 3 with numpy, scipy, sympy, Pillow, lxml, shapely, skia-pathops (\`import pathops\`; boolean operations on curved paths), opensimplex (noise), coloraide (perceptual colour), trimesh and manifold3d (3D meshes and solids) and vb3d (drawing them), networkx, fontTools, matplotlib, scikit-image, OpenCV (\`import cv2\`), cairosvg, vtracer and potrace (tracing a raster you have computed into paths), svgpathtools, svgwrite and svgelements; Node.js; Inkscape (\`inkscape --export-text-to-path\` outlines lettering); Graphviz; SVGO; ImageMagick; rsvg-convert; xmllint; and open-licence typefaces, which \`fc-list : family file\` lists with their files. /work/README.md is a short guide to all of it.`;

// What version 2 (18 November 2026, sandbox image 6) sent, word for word, for
// the method page and the record: Claude Haiku 5.5's and GPT-6.1 Terra's first
// drawings were made with it.
export const secondRequest = (prompt, budget = thirdLimits) => `Draw this as an SVG: ${prompt}

This drawing is your entry in VectorBench, a blind contest between AI models. People will see it next to another model's drawing of the same subject, without being told which model made which, and vote for the better one. Make it as good as you possibly can. Go all out.

What wins votes:
- It shows exactly what was asked. Every part of the request is there and correct: the subject, what it is doing, and any number, time, words or arrangement the request names.
- It is beautifully made: a strong composition that fills the frame, a setting that suits the subject, a deliberate colour palette, and depth, light and shadow, with gradients and texture where they help.
- It holds up when looked at closely: true proportions, anatomy and mechanics, and fine detail that rewards a second look.

How it will be shown:
- In a square frame, anywhere from a phone thumbnail to most of a screen. Give it a square viewBox (for example 0 0 1024 1024) and make it read well at every size.
- In a browser's <img> tag: no scripts or links, and nothing loaded from outside the file. Draw with vector shapes only, not embedded bitmaps. For any words, use a generic font family such as sans-serif or serif.
- Animation is welcome where the subject has motion of its own: wings beating, water rippling, smoke rising, light pulsing, something turning. SVG animation plays in the <img> tag: SMIL elements such as <animate> and <animateTransform>, or CSS animation in a <style> element. Make it a smooth, seamless loop, animate transforms and opacity rather than filters so it plays smoothly on a phone, and keep every moment a complete picture, the first included. A subject with no motion of its own is better left still.

How you work:
- You have one tool, bash, in a Linux sandbox with no network, two CPU cores and 4 GB of memory. Every reply must call it at least once. Each command runs in a fresh shell in /work, so \`cd\` and variables do not carry over to the next command, but files do. A command is stopped after ${budget.commandSeconds} seconds.
- Your entry is the file /work/drawing.svg. It has to be under 200 KB and pass the site's check for anything that is not a plain drawing; \`check drawing.svg\` tells you whether it does.
- You have ${budget.replies} replies and ${budget.minutes} minutes in all, and each result says how much is left. When the drawing is as good as you can make it, run \`submit\`; after that nothing can be changed. If your replies or your time run out first, drawing.svg as it stands is your entry, so save a complete drawing early and improve it from there. A missing file, or one that fails the check, counts as no drawing.

Build it with code:
A program that models the subject can draw far more, and far more accurately, than markup written by hand, so give the hard parts to code and spend your own effort on judgement. Code is the better hand wherever there is structure, repetition or calculation:
- The subject's real structure: proportions, anatomy, mechanisms, perspective, symmetry and the way parts fit. Write what you know of the real thing into your code as numbers (its measurements, where each part sits and how big it is) and place every part from them, not by eye. Model a solid object in 3D and project it if that is easier.
- Repetition with variation: scales, feathers, fur, leaves, bricks, stones, ripples, stars, cables, buttons, rivets and any crowd of small parts, each a little different, as real ones are.
- Organic form and surface: curves through splines, edges and textures shaped by noise, wear, grain and pattern that follow the form.
- Light and colour: shading worked out from where the light comes from, highlights, reflections, cast shadows and soft glows, with gradients and palettes chosen in a perceptual colour space.
- Animation, where the subject moves: timing worked out in code, with phases offset so parts don't move in lockstep, and loops that join without a jump.
- Lettering set in a real typeface and turned into outlines, so it looks the same in every browser.
Work from what the real thing looks like, part by part: what it is made of, how it is put together, and the small details someone who knows it would look for. There are no reference pictures in the sandbox, so work from what you know. Write a long program in several commands (for example \`cat >> gen.py\`) rather than in one reply. Keep a copy of every version you are happy with before you change it.

Look at it and fix it:
- \`view drawing.svg\` shows you the drawing as voters will see it: drawn by Chromium in an <img> tag on a white square frame, 1024 pixels wide. \`view FILE SIZE\` uses another width (128 is a thumbnail), and \`view\` also shows PNG and JPEG files.
- \`zoom drawing.svg X Y W H\` shows the region from (X, Y), W wide and H high in the drawing's own coordinates, close up: look at the details people will look at. \`compare old.svg drawing.svg\` shows two to four versions side by side. \`render IN.svg OUT.png [SIZE]\` saves the picture as a file, to crop, enlarge or measure.
- \`view\` shows whatever moment the browser happens to draw. \`frames drawing.svg\` shows four moments of the drawing's motion side by side, and \`frames drawing.svg 0 0.4 1.5\` the moments you name, in seconds, to check that it moves as it should and is complete at every moment.
- Generated detail adds up quickly. \`weigh drawing.svg\` says where the bytes go, and \`shrink IN.svg OUT.svg\` makes a file smaller with SVGO and tells you whether the picture changed. Round coordinates to a decimal place or none, draw a repeated shape once and place it with <use>, and spend the bytes where people will look.
- After each change, look again, find what still looks wrong, flat or unfinished, and fix it in the code. Get the subject right before you polish the setting around it.

Also installed: Python 3 with numpy, scipy, sympy, Pillow, lxml, shapely, skia-pathops (boolean operations on curved paths), opensimplex (noise), coloraide (perceptual colour), trimesh and manifold3d (3D meshes and solids), networkx, fontTools, matplotlib, scikit-image, cairosvg, vtracer and potrace (tracing a raster you have computed into paths), svgpathtools, svgwrite and svgelements; Node.js; Inkscape (\`inkscape --export-text-to-path\` outlines lettering); Graphviz; SVGO; ImageMagick; rsvg-convert; xmllint; and open-licence typefaces, which \`fc-list : family\` lists.`;

// What version 1 (17 November 2026, sandbox image 3) sent, word for word, for
// the method page and the record. Each drawing's log keeps its own request.
export const firstRequest = (prompt, budget = firstLimits) => `Draw this as an SVG: ${prompt}

This drawing is your entry in VectorBench, a blind contest between AI models. People will see it next to another model's drawing of the same subject, without being told which model made which, and vote for the better one. Make it as good as you possibly can. Go all out.

What wins votes:
- It shows exactly what was asked. Every part of the request is there and correct: the subject, what it is doing, and any number, time, words or arrangement the request names.
- It is beautifully made: a strong composition that fills the frame, a setting that suits the subject, a deliberate colour palette, and depth, light and shadow, with gradients and texture where they help.
- It holds up when looked at closely: true proportions, anatomy and mechanics, and fine detail that rewards a second look.

How it will be shown:
- In a square frame, anywhere from a phone thumbnail to most of a screen. Give it a square viewBox (for example 0 0 1024 1024) and make it read well at every size.
- As a still image in a browser's <img> tag: no scripts, animation or links, and nothing loaded from outside the file. Draw with vector shapes only, not embedded bitmaps. For any words, use a generic font family such as sans-serif or serif.

How you work:
- You have one tool, bash, in a Linux sandbox with no network. Every reply must call it at least once. Each command runs in a fresh shell in /work, so \`cd\` and variables do not carry over to the next command, and a command is stopped after ${budget.commandSeconds} seconds.
- \`view drawing.svg\` shows you the drawing as voters will see it: drawn by Chromium in an <img> tag on a white square frame, 1024 pixels wide. \`view FILE SIZE\` uses another width (128 is a thumbnail), and \`view\` also shows PNG and JPEG files. \`render IN.svg OUT.png [SIZE]\` saves the same picture as a file, to crop, enlarge or measure.
- Also installed: Python 3 with numpy, scipy, Pillow, lxml, shapely, fontTools, matplotlib, scikit-image, cairosvg, svgpathtools, svgwrite and svgelements; Node.js; Inkscape; ImageMagick; rsvg-convert; potrace; xmllint. Use any of them, or none.
- Your entry is the file /work/drawing.svg. Write it by hand, generate it with code, or both. It has to be under 200 KB and pass the site's check for anything that is not a plain drawing; \`check drawing.svg\` tells you whether it does.
- You have ${budget.replies} replies and ${budget.minutes} minutes in all, and each result says how much is left. When the drawing is as good as you can make it, run \`submit\`; after that nothing can be changed. If your replies or your time run out first, drawing.svg as it stands is your entry, so save a complete drawing early and improve it from there. A missing file, or one that fails the check, counts as no drawing.`;

/** Said when a reply calls no command. */
export const noCommand = 'That reply ran no command. Every reply has to call the bash tool at least once. When the drawing is finished, run `submit`.';

/** Said when a reply hit its output limit before it called the tool. */
export const cutOff = 'That reply reached your output limit before it ran a command, so it was cut off and nothing was done. Call the bash tool in every reply, and write a long file in several commands if you need to.';
