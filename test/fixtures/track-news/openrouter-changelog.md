> ## Documentation Index
> Fetch the complete documentation index at: https://openrouter.ai/docs/llms.txt
> Use this file to discover all available pages before exploring further.

# API Changelog

> Changes to the OpenRouter API, generated from the OpenAPI specification on every release.

Entries on this page are generated automatically from [OpenAPI specification](https://openrouter.ai/docs/api_reference/overview.md) diffs when releases ship. Breaking changes are reviewed by a human before publication. See [API Versioning](https://openrouter.ai/docs/api_reference/versioning.md) for what counts as a breaking change and how deprecations are announced. Endpoint paths are shown relative to the API base URL (`https://openrouter.ai/api/v1`).

**December 3, 2026**

## New endpoints

* [`GET /guardrails/policies/assignments/scim-groups`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/list-scim-group-policy-assignments): List SCIM group policy assignments
* [`GET /guardrails/policies/assignments/scim-groups/{mapping_id}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/get-a-scim-group-policy-assignment): Get a SCIM group policy assignment
* [`PATCH /guardrails/policies/assignments/scim-groups/{mapping_id}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/update-a-scim-group-policy-assignment): Update a SCIM group policy assignment
* [`GET /guardrails/policies/assignments/scim-groups/{mapping_id}/opt-outs`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/list-opt-outs-from-a-scim-group-policy-assignment): List opt-outs from a SCIM group policy assignment
* [`DELETE /guardrails/policies/assignments/scim-groups/{mapping_id}/opt-outs`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/restore-a-member-to-a-scim-group-policy): Restore a member to a SCIM group policy
* [`GET /guardrails/policies/capacity`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/list-capacity-policies): List capacity policies
* [`POST /guardrails/policies/capacity`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/create-a-capacity-policy): Create a capacity policy
* [`GET /guardrails/policies/capacity/{id}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/get-a-capacity-policy): Get a capacity policy
* [`PUT /guardrails/policies/capacity/{id}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/update-a-capacity-policy): Update a capacity policy
* [`DELETE /guardrails/policies/capacity/{id}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/delete-a-capacity-policy): Delete a capacity policy

## Modified endpoints

* [`GET /guardrails/policies/assignments/api-keys/{hash}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/get-an-api-key-policy-assignment): description updated
* [`GET /guardrails/policies/assignments/members/{member_id}`](https://openrouter.ai/docs/api/api-reference/guardrail-policies/get-a-member-policy-assignment): description updated
* [`POST /private-endpoints`](https://openrouter.ai/docs/api/api-reference/private-endpoints/create-a-private-endpoint): description updated

**December 2, 2026**

## New endpoints

* [`POST /batches/{id}/cancel`](https://openrouter.ai/docs/api/api-reference/batch/cancel-a-batch): Cancel a batch

## Modified endpoints

* [`GET /byok`](https://openrouter.ai/docs/api/api-reference/byok/list-byok-provider-credentials): parameter `provider` updated
* [`POST /videos`](https://openrouter.ai/docs/api/api-reference/video-generation/submit-a-video-generation-request): response schema updated
* [`GET /videos/{jobId}`](https://openrouter.ai/docs/api/api-reference/video-generation/poll-video-generation-status): response schema updated
* [`GET /models`](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties): description updated
* [`POST /batches/{id}/cancel`](https://openrouter.ai/docs/api/api-reference/batch/cancel-a-batch): description updated
* [`GET /organization/members`](https://openrouter.ai/docs/api/api-reference/organization/list-organization-members): response schema updated; description updated

## New response codes

* [`DELETE /guardrails/{id}`](https://openrouter.ai/docs/api/api-reference/guardrails/delete-a-guardrail): now returns `400`
* [`GET /guardrails/{id}`](https://openrouter.ai/docs/api/api-reference/guardrails/get-a-guardrail): now returns `400`

## Modified schemas

* `KeyBudget`: description updated
  * Used by [`GET /key`](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)
* `BYOKProviderSlug`: enum property\_added

  **4 endpoints using this schema**

  * [`GET /byok`](https://openrouter.ai/docs/api/api-reference/byok/list-byok-provider-credentials)
  * [`GET /byok/{id}`](https://openrouter.ai/docs/api/api-reference/byok/get-a-byok-provider-credential)
  * [`PATCH /byok/{id}`](https://openrouter.ai/docs/api/api-reference/byok/update-a-byok-provider-credential)
  * [`POST /byok`](https://openrouter.ai/docs/api/api-reference/byok/create-a-byok-provider-credential)
* `MessagesStartEvent`: property `provider` updated
  * Used by [`POST /messages`](https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-a-message)
* `ProviderName`: enum property\_added

  **18 endpoints using this schema**

  * [`GET /endpoints/zdr`](https://openrouter.ai/docs/api/api-reference/endpoints/preview-the-impact-of-zdr-on-the-available-endpoints)
  * [`GET /models/{author}/{slug}/endpoints`](https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model)

**December 1, 2026**

## New endpoints

* [`GET /audio/transcriptions/models`](https://openrouter.ai/docs/api/api-reference/stt/list-speech-to-text-models): List speech-to-text models
* [`GET /audio/transcriptions/models/{author}/{slug}`](https://openrouter.ai/docs/api/api-reference/stt/get-a-speech-to-text-model): Get a speech-to-text model
* [`GET /rerank/models`](https://openrouter.ai/docs/api/api-reference/rerank/list-all-rerank-models): List all rerank models
* [`GET /scim/organization-role-mappings`](https://openrouter.ai/docs/api/api-reference/scim/list-scim-organization-role-mappings): List SCIM organization role mappings
* [`POST /scim/organization-role-mappings`](https://openrouter.ai/docs/api/api-reference/scim/create-a-scim-organization-role-mapping): Create a SCIM organization role mapping
* [`DELETE /scim/organization-role-mappings/{id}`](https://openrouter.ai/docs/api/api-reference/scim/delete-a-scim-organization-role-mapping): Delete a SCIM organization role mapping

## Modified endpoints

* [`POST /credits/purchases`](https://openrouter.ai/docs/api/api-reference/credits/buy-credits-with-a-machine-payment): extension `x-payment-info` modified; description updated
* [`GET /images/models`](https://openrouter.ai/docs/api/api-reference/images/list-image-generation-models): response schema updated
* [`GET /images/models/{author}/{slug}/endpoints`](https://openrouter.ai/docs/api/api-reference/images/list-endpoints-for-an-image-model): response schema updated
* [`GET /organization/members`](https://openrouter.ai/docs/api/api-reference/organization/list-organization-members): response schema updated; response now always includes `external_id`
* [`GET /videos/models`](https://openrouter.ai/docs/api/api-reference/video-generation/list-all-video-generation-models): response schema updated
* [`GET /embeddings/models`](https://openrouter.ai/docs/api/api-reference/embeddings/list-all-embeddings-models): response schema updated
* [`POST /scim/group-mappings`](https://openrouter.ai/docs/api/api-reference/scim/create-a-scim-group-mapping): description updated
* [`DELETE /scim/group-mappings/{id}`](https://openrouter.ai/docs/api/api-reference/scim/delete-a-scim-group-mapping): description updated
* [`PATCH /scim/group-mappings/{id}`](https://openrouter.ai/docs/api/api-reference/scim/update-a-scim-group-mapping): description updated

## New schemas

* `ModelInputModalityV2`

**November 30, 2026**

## Modified endpoints

* [`GET /activity`](https://openrouter.ai/docs/api/api-reference/analytics/get-user-activity-grouped-by-endpoint): description updated
* [`POST /analytics/query`](https://openrouter.ai/docs/api/api-reference/analytics/query-analytics-data): description updated
* [`GET /keys`](https://openrouter.ai/docs/api/api-reference/api-keys/list-api-keys): description updated
* [`POST /keys`](https://openrouter.ai/docs/api/api-reference/api-keys/create-a-new-api-key): description updated
* [`GET /keys/{hash}`](https://openrouter.ai/docs/api/api-reference/api-keys/get-a-single-api-key): description updated
* [`PATCH /keys/{hash}`](https://openrouter.ai/docs/api/api-reference/api-keys/update-an-api-key): description updated; response schema updated
* [`POST /private-endpoints`](https://openrouter.ai/docs/api/api-reference/private-endpoints/create-a-private-endpoint): description updated
* [`POST /batches`](https://openrouter.ai/docs/api/api-reference/batch/create-a-batch): description updated

## New schemas

* `BatchImageGenerationImage`
  * Used by [`GET /batches/{id}`](https://openrouter.ai/docs/api/api-reference/batch/get-a-batch), [`GET /batches/{id}/results`](https://openrouter.ai/docs/api/api-reference/batch/get-batch-results), [`POST /batches`](https://openrouter.ai/docs/api/api-reference/batch/create-a-batch)
* `BatchImageGenerationResponse`
  * Used by [`GET /batches/{id}`](https://openrouter.ai/docs/api/api-reference/batch/get-a-batch), [`GET /batches/{id}/results`](https://openrouter.ai/docs/api/api-reference/batch/get-batch-results), [`POST /batches`](https://openrouter.ai/docs/api/api-reference/batch/create-a-batch)

## Modified schemas

* `SpeechOutputModality`: new property `languages`
  * Used by [`GET /audio/speech/models`](https://openrouter.ai/docs/api/api-reference/tts/list-text-to-speech-models), [`GET /audio/speech/models/{author}/{slug}`](https://openrouter.ai/docs/api/api-reference/tts/get-a-text-to-speech-model)
* `BatchResult`: new union variant added
  * Used by [`GET /batches/{id}`](https://openrouter.ai/docs/api/api-reference/batch/get-a-batch), [`GET /batches/{id}/results`](https://openrouter.ai/docs/api/api-reference/batch/get-batch-results), [`POST /batches`](https://openrouter.ai/docs/api/api-reference/batch/create-a-batch)
* `BatchSubmitBody`: enum property\_added
  * Used by [`POST /batches`](https://openrouter.ai/docs/api/api-reference/batch/create-a-batch)

