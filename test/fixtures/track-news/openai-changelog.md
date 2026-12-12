# Changelog

> For the complete documentation index, see [llms.txt](/llms.txt). Markdown versions of documentation pages are available by appending `.md` to the page URL.

> The latest features and updates to the OpenAI API.

Upcoming deprecations are listed on the [deprecations page](/api/docs/deprecations).

## December, 2026

### Dec 6

Update

Released [OpenAI Java SDK 5.0](https://github.com/openai/openai-java/releases/tag/v5.0.0) with improved extensibility, updated runtime dependencies, a standalone Responses API package, and removal of retired APIs.

### Dec 4

Feature · API: v1/organization · API: v1/organization/service_tier_settings · API: v1/organization/api_key_settings

Use an Admin API key to read and update your organization’s profile and settings. Set its display name and description, choose which optional service tiers projects can use, and control creation of user-owned project API keys and service account API keys.

Manage these settings through the [Admin API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/), the [OpenAI CLI](https://github.com/openai/openai-cli), supported [OpenAI SDKs](https://developers.openai.com/api/docs/guides/admin-apis#use-an-admin-api-key-with-the-sdk), or the [OpenAI Terraform provider](https://github.com/openai/terraform-provider-openai).

### Dec 3

Feature

Released [Health alerts](https://developers.openai.com/api/docs/guides/health-alerts) which allows platform users to get notified when certain metrics violate thresholds or when certain events are triggered, through the configured notification mechanisms.

### Dec 2

Update

Released [OpenAI Go SDK 4.0](https://github.com/openai/openai-go/releases/tag/v4.0.0) with support for base64-encoded embeddings, improved request serialization, stronger authentication and webhook verification, and removal of retired APIs.

## November, 2026

### Nov 24

Update · Model: chat-latest

Updated the **chat-latest** snapshot, which points to the latest model available in ChatGPT for Plus, Pro, Business and Enterprise users. We recommend leveraging the [GPT-6.2 model family](https://developers.openai.com/api/docs/guides/latest-model) for production API usage, but feel free to use this model to test the latest improvements for chat use cases. The underlying model snapshot will be regularly updated. Read more [here](https://developers.openai.com/api/docs/models/chat-latest).

### Nov 24

Feature · Model: gpt-6.2-astra-healthcare · Model: gpt-6.2-sol-healthcare · Model: gpt-6-astra-healthcare · Model: gpt-6.1-sol-healthcare · API: v1/responses

Released [Healthcare model configurations](https://developers.openai.com/api/docs/pricing#healthcare-model-configurations) for the Responses API, pairing select OpenAI models with a harness tailored to clinical questions. When the model uses [web search](https://developers.openai.com/api/docs/guides/tools-web-search), it searches a dedicated index of medical sources.

### Nov 21

Update

Released [OpenAI Ruby SDK 1.0](https://github.com/openai/openai-ruby/releases/tag/v1.0.0) with stronger compatibility guarantees, improved Responses API types, support for named graders, and removal of retired APIs.

### Nov 19

Feature · Model: gpt-live-1.1 · API: v1/live/sessions

[GPT-Live-1.1](https://developers.openai.com/api/docs/models/gpt-live-1.1) improves pronunciation, accent consistency, and transcription in multilingual voice conversations. Use `gpt-live-1.1` in an existing Live session configuration and [describe in plain language when to delegate](https://developers.openai.com/api/docs/guides/live-prompting#recommended-prompt-structure) to your backend.

[Configure standby](https://developers.openai.com/api/docs/guides/live-conversations#configure-standby) for GPT-Live-1 and GPT-Live-1.1 WebRTC sessions to pause inference during inactivity and resume when someone speaks.

