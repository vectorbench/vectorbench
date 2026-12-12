# Models

Meta ships seven model lines. [Muse Wonder](https://dev.meta.ai/docs/models#muse-wonder), [Muse Spark](https://dev.meta.ai/docs/models#muse-spark), [Muse Ember](https://dev.meta.ai/docs/models#muse-ember), [Muse Image](https://dev.meta.ai/docs/models#muse-image), [Muse Voice Transcribe](https://dev.meta.ai/docs/models#muse-voice-transcribe), and [Segment Anything Model (SAM)](https://dev.meta.ai/docs/models#sam-3) are hosted on Meta Model API; [Muse Glimmer](https://dev.meta.ai/docs/models#muse-glimmer) is open-weight and runs on your own hardware. Muse Spark also has an open-weight release, [Muse Spark Open](https://dev.meta.ai/docs/models#muse-spark-open). Pick one by what you're building, then read its section to learn more. To decide between Muse Wonder, Muse Spark, and Muse Ember, see [Choose a model](https://dev.meta.ai/docs/choose-a-model).

## Models at a glance

| Use case                                                              | Model                                                                                                                                                                          | Input                              | Output               | API endpoints                                                                                                                                                                               |
| :-------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------- | :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Agentic work, coding, and reasoning                                   | [Muse Wonder](https://dev.meta.ai/docs/models#muse-wonder), [Muse Spark](https://dev.meta.ai/docs/models#muse-spark), [Muse Ember](https://dev.meta.ai/docs/models#muse-ember) | Text, image, video, audio, and PDF | Text                 | [Responses](https://dev.meta.ai/docs/protocols/responses), [Chat Completions](https://dev.meta.ai/docs/protocols/chat-completions), [Messages](https://dev.meta.ai/docs/protocols/messages) |
| Image generation and editing                                          | [Muse Image](https://dev.meta.ai/docs/models#muse-image)                                                                                                                       | Text and image                     | Image                | [Responses](https://dev.meta.ai/docs/protocols/responses), [Image generation](https://dev.meta.ai/docs/image-generation)                                                                    |
| Speech to text                                                        | [Muse Voice Transcribe](https://dev.meta.ai/docs/models#muse-voice-transcribe)                                                                                                 | Audio                              | Text (transcription) | [Transcribe](https://dev.meta.ai/docs/speech-to-text)                                                                                                                                       |
| Image and video segmentation                                          | [Segment Anything Model](https://dev.meta.ai/docs/models#sam-3)                                                                                                                | Text prompt, image, and video      | Text (geometry)      | [Responses](https://dev.meta.ai/docs/protocols/responses), [Segmentation](https://dev.meta.ai/docs/sam/overview)                                                                            |
| Self-hosted or provider-hosted agentic and coding work; post-training | [Muse Spark Open](https://dev.meta.ai/docs/models#muse-spark-open)                                                                                                             | Text, image, video, and audio      | Text                 | None ([self-host](https://dev.meta.ai/docs/muse-spark-open/deploy) or a [hosted provider](https://dev.meta.ai/docs/muse-spark-open/deploy#hosted-providers))                                |
| Self-hosted inference; supervised fine-tuning                         | [Muse Glimmer](https://dev.meta.ai/docs/models#muse-glimmer)                                                                                                                   | Text and image                     | Text                 | None ([self-host](https://dev.meta.ai/docs/muse-glimmer/deploy))                                                                                                                            |

> **NOTE: Availability by country**
>
> Model availability can vary by country. See the [Geographic Use Policy](https://dev.meta.ai/legal/geographic-use-policy) for country-specific restrictions.

## Muse Wonder

Muse Wonder is Meta's most capable model, built for complex software engineering and long-horizon agentic work. It makes and verifies changes across many files in real repositories, and it plans, delegates to sub-agents, calls tools in parallel, and recovers from errors across many steps. Muse Wonder is in preview.

| Model ID          | Input                          | Output | Context window   |
| :---------------- | :----------------------------- | :----- | :--------------- |
| `muse-wonder-1.0` | Text, image, video, audio, PDF | Text   | 1,048,576 tokens |

Muse Wonder comes in two variants: Muse Wonder on Model API and in [Muse Code](https://dev.meta.ai/docs/muse-code), and the higher-capability Muse Wonder Full in Muse Code only. See the [Muse Wonder](https://dev.meta.ai/docs/muse-wonder) page for specs, recommended settings, and availability.

## Muse Spark

Muse Spark is Meta's model for agentic and coding work at scale, such as multi-step tool loops, software engineering assistants, and long-context reasoning. It comes in three versions, and Muse Spark 1.3 is recommended for new work.

| Model ID                                             | Input                          | Output | Context window   |
| :--------------------------------------------------- | :----------------------------- | :----- | :--------------- |
| `muse-spark-1.3`, `muse-spark-1.2`, `muse-spark-1.1` | Text, image, video, audio, PDF | Text   | 1,048,576 tokens |

On Model API, Muse Spark also offers discounted Contributor-mode variants. See the [Muse Spark](https://dev.meta.ai/docs/muse-spark) page for every version, recommended settings, and availability.

## Muse Ember

Muse Ember is the efficient execution model in the Muse family, built for high-volume, repeated work: sub-agent tasks, tool calls, routing, and processing large collections of images, files, and records. It takes the same requests as Muse Spark at a lower price per token. Pair it with Muse Spark or Muse Wonder: the larger model plans, and Muse Ember handles the volume. It comes in two versions, and Muse Ember 1.1 is recommended for new work.

| Model ID                           | Input                          | Output |
| :--------------------------------- | :----------------------------- | :----- |
| `muse-ember-1.1`, `muse-ember-1.0` | Text, image, video, audio, PDF | Text   |

On Model API, Muse Ember runs in Standard mode only. See the [Muse Ember](https://dev.meta.ai/docs/muse-ember) page for every version, specs, recommended uses, and availability.

## Muse Image

Muse Image is Meta's image generation model line. Send a text prompt (and optional reference images) and get an image back, or send an image with an instruction to edit it. One model handles both generation and editing. It's agentic, so it can search the web for visual references and current facts and run code to build layouts before it renders.

| Model ID         | Input       | Output |
| :--------------- | :---------- | :----- |
| `muse-image-1.0` | Text, image | Image  |

Reach Muse Image two ways: the [Responses API](https://dev.meta.ai/docs/protocols/responses) for conversational, multi-turn editing, or the single-shot [`/v1/images/generations`](https://dev.meta.ai/docs/api-reference/images/create-image) and [`/v1/images/edits`](https://dev.meta.ai/docs/api-reference/images/edit-image) endpoints for one-off calls. See the [Image generation](https://dev.meta.ai/docs/image-generation) guide to get started.

## Muse Voice Transcribe

Muse Voice Transcribe is Meta's speech-to-text model on Meta Model API. Use it to transcribe live audio streams or supported audio files.

| Model ID                    | Input | Output          |
| :-------------------------- | :---- | :-------------- |
| `muse-voice-transcribe-1.0` | Audio | Text transcript |

Muse Voice Transcribe is built for real-time speech products: voice agents, meeting and call intelligence, live transcription, dictation, captioning, and high-volume transcription. It supports streaming speaker diarization, native endpointing and voice activity detection, contextual and keyword biasing, 25 evaluated languages with code-switching, and turn-level timestamps.

It returns transcript text. It does not synthesize speech or provide a speech-to-speech conversation API. It does not provide word-level timestamps, sound event detection, or emotion detection.
