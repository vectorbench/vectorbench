> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md
> - Step-by-step agent setup instructions: https://aistudio.google.com/docs/agent-setup-prompt.md

# Release notes

This page documents updates to the Gemini API.

## December 8, 2026  {% id="12-08-2026" %}

*   **Managed Agents Dashboard in Google AI Studio**: Launched the
    [Managed Agents Dashboard](https://aistudio.google.com/agent-dashboard)
    (**Observe > Agents**) to observe, configure, trigger, and debug
    API-deployed Gemini Managed Agents per Google Cloud project. Inspect
    multi-turn **Interactions** (including tool calls and token usage), edit
    **Configuration** inline, manage Cron and Webhook **Triggers** (and run
    scheduled triggers on demand), browse `/workspace` files in **Files &
    environment**, and verify outbound allowlists and bound credentials in
    **Network & credentials**. See the
    [Agents in Google AI Studio guide](/docs/aistudio-agents#managed-agents-dashboard).

*   **Gemini Nano Banana 3 (`gemini-nano-banana-3`) generally available (GA)**:
    Released [Gemini Nano Banana 3](/docs/models/gemini-nano-banana-3)
    (`gemini-nano-banana-3`) on the [paid tier](/docs/billing) (no Free tier)
    for image generation and editing with the
    [Interactions API](/docs/interactions-overview) and `generateContent`. Key
    additions include:

    *   **[Native alpha transparency](/docs/image-generation#native-alpha-transparency)**:
        Generate and edit transparent RGBA PNGs.
    *   **[Layer decomposition](/docs/image-generation#layer-decomposition)**:
        Split an image into 3 to 6 full-canvas raster PNG layers in one call.
    *   **[Object segmentation](/docs/image-generation#object-segmentation)**:
        Extract single or multiple objects onto transparent PNGs, with optional
        visual markup.
    *   **[Promptable dense visual perception](/docs/image-generation#promptable-dense-visual-perception)**:
        Generate pixel-aligned maps for dense instance segmentation, metric
        depth, and 3D surface normals.
    *   **[Direct upsampling](/docs/image-generation#direct-upsampling)**:
        Upscale existing images to `2K`, `4K`, or `8K` while preserving
        composition.
    *   **[Layered SVG generation](/docs/image-generation#svg-layering)**:
        Generate self-contained, editable `image/svg+xml` files (with `<text>`
        and `<g>` groups) alongside a flattened PNG preview.
    *   **[Hard mask-based editing](/docs/image-generation#hard-mask-editing)**:
        Constrain edits to white regions of a binary PNG mask while keeping
        unmasked pixels unchanged.
    *   **Up to `8K` output and configurable thinking**: Generate `1K`
        (default), `2K`, `4K`, or `8K` images with Google Web and Image Search
        grounding and
        [thinking levels](/docs/thinking#understanding-thinking-levels)
        (`minimal`, default `medium`, and `high`).

    See the [Image generation guide](/docs/image-generation),
    [pricing](/docs/pricing#gemini-nano-banana-3), and
    [rate limits](/docs/rate-limits#gemini-nano-banana-3).
    [`gemini-nano-banana-2.1`](/docs/models/gemini-nano-banana-2.1) remains
    available with no announced shutdown date.

*   **Lyria RealTime deprecation**:
    [`lyria-realtime-exp`](/docs/models/lyria-realtime-exp) is
    [deprecated](/docs/deprecations#lyria-preview-models) and will shut down on
    December 15, 2026. Starting on that date, Lyria RealTime will no longer be
    available in the Gemini API or Google AI Studio. API requests won't
    automatically reroute. Live Music sessions will fail with WebSocket close
    errors, and REST calls to `lyria-realtime-exp` will return HTTP `4xx`
    errors.

    `lyria-realtime-exp` is the only model on the
    [Live Music API](/api-reference/live-music) (`BidiGenerateMusic` endpoint).
    Real-time streaming music generation and the Google GenAI SDK
    `live.music.connect` methods will retire on the same date. Remove or
    disable Live Music API and `live.music.connect` calls before December 15,
    2026.

    There is no drop-in real-time streaming replacement. For non-real-time music
    generation, use the [`lyria-3.5`](/docs/models/lyria-3.5) or
    [`lyria-3-clip-preview`](/docs/models/lyria-3-clip-preview) models. See
    [Generate music with Lyria 3.5](/docs/music-generation).


## December 4, 2026  {% id="12-04-2026" %}

*   **Durable implicit caching (SSD) for Gemini 4 models**: Gemini 4 models can
    now store evicted implicit cache prefixes in encrypted durable storage (SSD)
    for up to 12 hours to increase cache hit rates, at no extra storage fee.
    Projects with an approved zero data retention (ZDR) exception remain on
    in-memory caching. See [Implicit caching](/docs/caching#implicit-caching)
    and
    [Zero data retention](/docs/zdr#customer-data-retention-and-achieving-zero-data-retention)
    for details.

## December 3, 2026  {% id="12-03-2026" %}

*   **Mid-conversation system instructions (Public Preview)**: The Interactions
    API now supports `system_input` steps (`v1beta`). Send new system
    instructions or update function tools (`added_tools` and `removed_tools`)
    mid-conversation without invalidating the prompt cache.

    Mid-conversation system instructions work with Gemini 4 models
    (`gemini-4-carbon`, `gemini-4-neon`, and `gemini-4-hydrogen`) in the
    Interactions API. See the
    [Mid-conversation system instructions](/docs/mid-conversation-instructions)
    guide.


