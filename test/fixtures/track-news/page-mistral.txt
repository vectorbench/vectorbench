# Workflows SDK v4

Source: /resources/release-notes/2026-12-03-workflows-sdk-v4

> 2026-12-03 · What's new · Studio

## What’s new

Workflows SDK v4 makes the Python Workflows SDK simpler, safer and faster to run.

SDK v3 moves to maintenance: fixes and migration help continue, with public support ending May 2027.

## Key capabilities

- Configure your workers in code, instead of via environment variables, with settings now read at worker start
- Explicit execution identity for clients and connectors
- Workers register with a deployment name to execute or schedule workflows against
- Choose the event categories a worker emits, to tradeoff verbosity of events and worker performance
- Studio owns display names, descriptions, and schedules so code and UI stop getting out of sync

Get started: [install mistralai-workflows==4.0.0 with the matching Mistral AI plugin major version](/studio/workflows/building-workflows/installation), and read the [migration guide for upgrading from v3 to v4](/studio/workflows/migrate-v3-to-v4).
