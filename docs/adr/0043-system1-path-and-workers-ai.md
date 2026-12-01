---
type: ADR
id: "0043"
title: "System 1 has a configurable request path and reads a Cloudflare API envelope, so Clef on Workers AI works as a Jev backend"
status: accepted
date: 2026-12-01
---

## Context

`JevDriver` always posted to `{baseUrl}/v1/systemone` (ADR 0003, ADR 0022). Cloudflare now serves Clef and
Clef-flash, open-weight decision models that follow the same System One API as Jev: the same request (`model`,
`state`, typed `questions`) and the same answer (`answers` with `choice`, `probabilities` and `confidence`, plus
`model` and `usage`). Cloudflare documents switching a Jev integration to Clef by changing the endpoint and the
model name.

Two things did not fit:

1. On Workers AI the endpoint is `https://api.cloudflare.com/client/v4/accounts/<account id>/ai/run/@cf/cloudflare/clef`,
   not `/v1/systemone`.
2. The Cloudflare REST API may wrap the answer as `{ "success": true, "result": { ... }, "errors": [], "messages": [] }`.

## Decision

- `system1.path` (default `/v1/systemone`) is the request path appended to `system1.baseUrl`. It starts with `/`,
  holds only letters, digits and `@ . _ ~ / -`, has no `.` or `..` segment, and the resulting URL must keep the
  origin of `baseUrl`. The trust store keeps allowing System 1 by host (ADR 0024 section 1, ADR 0025 section 2),
  so a path change needs no new trust entry; a host change still does.
- The driver reads the System One answer from a Cloudflare envelope when the body has no `answers` and has
  `success: true` and a `result`. Any other body goes to the parser unchanged, which refuses a failed envelope as
  `system1_unreachable`.
- Nothing else changes: the same request builder, prompts, parser, confidence threshold, transport rules
  (ADR 0022 contract 7, ADR 0024 section 6) and `allowedEnvs`.

Config for Clef on Workers AI:

```yaml
system1:
  baseUrl: https://api.cloudflare.com/client/v4/accounts/<account id>/ai/run
  path: /@cf/cloudflare/clef        # or /@cf/cloudflare/clef-flash
  model: clef                       # or clef-flash
  apiKeyEnv: CLOUDFLARE_API_TOKEN   # a token with Workers AI access
  allowedEnvs: [local, staging]
```

and once per machine: `flowctl trust add system1 api.cloudflare.com:443 CLOUDFLARE_API_TOKEN local staging`.

## Options considered

- **A Clef driver of its own.** Rejected: the protocol is the same, and a second copy of the request builder and
  parser would drift. ADR 0022 keeps a new adapter for a different protocol (a generic LLM).
- **A small proxy Worker that exposes `/v1/systemone`.** Rejected as the default: one more thing to deploy and to
  trust, for a difference of one path and one envelope.
- **A full `system1.endpoint` URL instead of `baseUrl` plus `path`.** Rejected: it would change the key every
  existing config and the trust checks read.

## Consequences

- Easier: running exploration and heal on an open-weight model, hosted by Cloudflare or self-hosted from the
  Hugging Face weights behind any server that speaks the System One API.
- Harder: prompts were tuned against Jev (`prompts.ts`); Clef may rank operations differently. The contract tier
  and the accuracy suite have to be run against Clef before it is recommended.
- Revisit when: Workers AI exposes `/v1/systemone` directly, or the System One API grows a field Clef and Jev answer
  differently.
