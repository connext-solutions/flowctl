# Checks reference

Every check flowctl can run, with its id, what it looks at and what makes it fail. Only these checks decide a
verdict; a model never does (ADR 0004).

## Assertions in a flow

An assertion is one entry under `assertions:` in a flow. All of them must hold for the run to pass. Each one
waits up to `assertTimeout` (default 10 s) for the page to reach the expected state before it fails.

| Kind | Looks at | Passes when | Example |
|---|---|---|---|
| `network` | `fetch` and `xhr` calls the page made (not documents, images or scripts) | A call matches `method` and `url`, and its `status` and `requestBody` match when given. With `absent: true`, no call matches | `{ network: { method: POST, url: /api/requests, status: 201 } }` |
| `text` | The text of the page | The text is on the page (case-sensitive). With `within: <locator>`, it is inside that one element | `{ text: "Request sent", within: { role: status } }` |
| `url` | The page URL | The URL matches the pattern. `*` matches anything, a leading `/` matches any origin of the run, and a query string or `#anchor` may follow. A hash route (`#/admin`) must be written in the pattern | `{ url: "/requests?saved=1" }` |
| `value` | The value of one form field | The field named by `locator` equals `equals` | `{ value: { locator: { role: textbox, name: "Reason" }, equals: "" } }` |
| `noConsoleErrors` | The browser console | No console error was recorded during the run (checked once, at the end) | `{ noConsoleErrors: true }` |

Notes:

- `requestBody` is a subset match: the sent JSON must contain every key you list, and may contain more.
- A `network` assertion with the wrong body fails with the body that was actually sent, so the report shows
  the difference (see the screenshot in the README).
- Any assertion in a flow marked `derived: true` may carry a `sourceRef` that points at the spec text or the
  observation it came from (ADR 0020).

## Free checks (`flowctl observe`)

`flowctl observe` crawls the app without clicking or typing, then runs these checks on the map it built. They
need no flow and no model. Findings are written to `checks.json` beside `appmap.json`.

| Id | Fails when |
|---|---|
| `no-console-error` | A visited page logged a console error |
| `no-4xx` | A visited document answered 4xx. A 4xx `fetch`/`xhr` call is not judged, because apps probe with expected 401, 404 or 422 answers |
| `no-5xx` | A visited document, or a `fetch`/`xhr` call, answered 5xx |
| `no-broken-link` | A link points at a page that answered 4xx, 5xx or nothing |
| `no-unreachable-page` | A page gave no answer although the guards did not refuse its navigation |

Exit codes: `0` every check passed, `1` a check failed, `2` the crawl hit an error. A pass on a truncated map
covers only the pages the map holds (ADR 0033).

## What is not a check

A model's "done" is a stop signal. It is never a verdict, and a run whose assertions fail is `failed` even
when the model says the goal was reached (ADR 0004). `flowctl reconcile` classifies a failure (product bug,
spec drift, stale test, environment) but does not change the verdict.
