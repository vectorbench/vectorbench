> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md
> - Step-by-step agent setup instructions: https://aistudio.google.com/docs/agent-setup-prompt.md

# Models

Not sure where to start? Read [Choosing a model](/docs/choosing-a-model) to
compare reasoning depth, speed, and cost across Gemini models, or see
[Latest Gemini models](/docs/latest-model).

## Gemini 4  {% id="gemini-4" %}

{% card-grid columns="3" %}
  {% card description="Our strongest reasoning model, built for complex software engineering, multimodal knowledge work, scientific reasoning, and cybersecurity defense." title="Gemini 4 Carbon" variant="model-card" %}
  {% section class="model-specs" %}
  *   *Model code* **gemini-4-carbon**
  *   *Context* **1M tokens**
  *   *Max output* **64K / 1M tokens**
  *   *Modalities* **Text, Image, Audio, Video, Documents (PDF, Office, OpenDocument)**

  {% /section %}

  {% section class="card-actions" %}
  {% button href="https://aistudio.google.com/prompts/new_chat?model=gemini-4-carbon" variant="primary" %}Try in AI Studio{% /button %} {% button href="/docs/models/gemini-4-carbon" icon="arrow_forward" tooltip="View models" variant="icon-primary" /%}

  {% /section %}

  {% /card %}

  {% card description="Frontier-level intelligence with fast end-to-end task completion across complex software engineering, knowledge work, and science workflows." title="Gemini 4 Neon" variant="model-card" %}
  {% section class="model-specs" %}
  *   *Model code* **gemini-4-neon**
  *   *Context* **1M tokens**
  *   *Max output* **64K / 1M tokens**
  *   *Modalities* **Text, Image, Audio, Video, Documents (PDF, Office, OpenDocument)**

  {% /section %}

  {% section class="card-actions" %}
  {% button href="https://aistudio.google.com/prompts/new_chat?model=gemini-4-neon" variant="primary" %}Try in AI Studio{% /button %} {% button href="/docs/models/gemini-4-neon" icon="arrow_forward" tooltip="View models" variant="icon-primary" /%}

  {% /section %}

  {% /card %}

  {% card description="Brings cutting-edge intelligence to everyone, with speed and efficiency for everyday coding and agentic workflows." title="Gemini 4 Hydrogen" variant="model-card" %}
  {% section class="model-specs" %}
  *   *Model code* **gemini-4-hydrogen**
  *   *Context* **1M tokens**
  *   *Max output* **64K / 1M tokens**
  *   *Modalities* **Text, Image, Audio, Video, Documents (PDF, Office, OpenDocument)**

  {% /section %}

  {% section class="card-actions" %}
  {% button href="https://aistudio.google.com/prompts/new_chat?model=gemini-4-hydrogen" variant="primary" %}Try in AI Studio{% /button %} {% button href="/docs/models/gemini-4-hydrogen" icon="arrow_forward" tooltip="View models" variant="icon-primary" /%}

  {% /section %}

  {% /card %}

  {% card description="Real-time multimodal audio model with fast default responses, optional configurable thinking levels, over 2,000 expressive voices, and Proactive Video." title="Gemini 4 Live" variant="model-card" %}
  {% section class="model-specs" %}
  *   *Model code* **gemini-4-live**
  *   *Context* **128K tokens**
  *   *Max output* **64K tokens**
  *   *Modalities* **Audio, Video, Image, Text**

  {% /section %}

  {% section class="card-actions" %}
  {% button href="https://aistudio.google.com/live?model=gemini-4-live" variant="primary" %}Try in AI Studio{% /button %} {% button href="/docs/models/gemini-4-live" icon="arrow_forward" tooltip="View models" variant="icon-primary" /%}

  {% /section %}

  {% /card %}

  {% card description="Real-time speech-to-speech translation across 70+ languages, starting in under two seconds with instant voice replication or over 2,000 preset voices." title="Gemini 4 Live Translate" variant="model-card" %}
  {% section class="model-specs" %}
  *   *Model code* **gemini-4-live-translate**
  *   *Context* **16K tokens**
  *   *Max output* **32K tokens**
  *   *Modalities* **Audio (speech), Text (transcript)**

  {% /section %}

  {% section class="card-actions" %}
  {% button href="https://aistudio.google.com/live?model=gemini-4-live-translate" variant="primary" %}Try in AI Studio{% /button %} {% button href="/docs/models/gemini-4-live-translate" icon="arrow_forward" tooltip="View models" variant="icon-primary" /%}

  {% /section %}

  {% /card %}

{% /card-grid %}

## All Gemini 4 models  {% id="all-gemini-4-models" %}

{% callout type="caution" %}
  `gemini-4-argon` is [deprecated](/docs/deprecations#gemini-4-models). Effective
  December 15, 2026, it will no longer be available to select in Google AI
  Studio. API requests to `gemini-4-argon` will automatically route to
  [`gemini-4-carbon`](/docs/models/gemini-4-carbon) at
  [Gemini 4 Carbon rates](/docs/pricing#gemini-4-carbon). Update your model string
  to `gemini-4-carbon`, or use [`gemini-4-neon`](/docs/models/gemini-4-neon) for
  faster responses. Review the
  [Gemini 4 Carbon migration guide](/docs/whats-new-gemini-4-carbon#migrate-from-gemini-4-argon)
  or the
  [Gemini 4 Neon migration guide](/docs/whats-new-gemini-4-neon#migrate-from-gemini-4)
