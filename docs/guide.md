# flowctl guide

The details behind the [README](../README.md): installing from source, configuration, the trust store, how flowctl
keeps runs safe, the flow format, `observe`, and what a run leaves behind. Design decisions are in
[adr/](adr/README.md); the vocabulary is in [CONTEXT.md](../CONTEXT.md).

## Install from source

Requires Node 22.12+ and [Bun](https://bun.sh) as the package manager.

Requires [Bun](https://bun.sh) as the package manager as well.

```bash
git clone https://github.com/connext-solutions/flowctl.git && cd flowctl
bun install
bunx playwright install chromium
bun run build
cd packages/cli && bun link    # puts `flowctl` on your PATH
```

**Apple Silicon with an x86_64 Bun (Rosetta).** If Bun prints `CPU lacks AVX support`, or `bun run lint`
fails with `Cannot find module '@oxlint/binding-darwin-arm64'`, install the native arm64 Bun, delete
`node_modules` and run `bun install --frozen-lockfile`; or keep your Bun and run
`bun install --frozen-lockfile --cpu=arm64 --os=darwin` with an arm64 Node 22 first on `PATH`.

`packages/fixture-app` is a small two-role app with seeded bugs; the test suite uses it as ground truth.
`bun run verify` builds everything and runs the unit, browser and accuracy tiers against it (about 10 minutes).
Sample flows live in `packages/fixture-app/flows/`.

## Configuration

`npx flowctl init [--base-url <url>] [--dir <path>]` writes a starting config, an example flow in `.flows/` and the
`.gitignore` lines for `.flows/.runs/` and `.flows/.auth/` (ADR 0046). It needs no trust store, makes no network call,
and refuses with exit 2 when `flowctl.config.yaml` or `.flows/example.yaml` exists. The scaffold has one env
(`local`) and one profile (`user`); run `flowctl trust init` next.

A full `flowctl.config.yaml`:

```yaml
flowsDir: .flows            # may point into another repo, e.g. ../qa-tests/flows
defaultEnv: local
envs:
  local:   { baseUrl: http://localhost:4200, loginUrl: /login }
  staging: { baseUrl: https://staging.example.com, loginUrl: /login }
profiles:
  employee: { locale: en-US }
  manager:  { locale: en-US }
system1:
  baseUrl: https://api.typesafe.ai
  allowedEnvs: [local, staging]   # System 1 only runs here; never list a production env
target:                     # optional; every key can only narrow what the trust store allows
  scope:
    allow: [/app/**]        # paths on the env's own origin
    deny:  [/admin/**]      # added to the built-in deny list
```

### System 1 on Cloudflare Clef (experimental)

Cloudflare's [Clef](https://developers.cloudflare.com/ai/models/@cf/cloudflare/clef/) and Clef-flash are open-weight decision models that speak the same System One API as Jev. To explore with Clef on Workers AI, point `system1` at it and allow the host once (ADR 0043):

```yaml
system1:
  baseUrl: https://api.cloudflare.com/client/v4/accounts/<account id>/ai/run
  path: /@cf/cloudflare/clef        # or /@cf/cloudflare/clef-flash
  model: clef                       # or clef-flash
  apiKeyEnv: CLOUDFLARE_API_TOKEN   # a token with Workers AI access
  allowedEnvs: [local, staging]
```

```bash
npx flowctl trust add system1 api.cloudflare.com:443 CLOUDFLARE_API_TOKEN local staging
```

flowctl's prompts were tuned on Jev, so Clef has not been measured yet; replay never uses either.

Every run also has a wall-clock budget, `target.budgets.wallClockMs` (10 minutes, the default and the maximum): when it runs out the run is stopped mid-step and ends `error: budget_exceeded`.

### Tapflow mobile target (experimental)

An optional `tapflow` block configures a [Tapflow](https://www.tapflow.dev) relay for mobile flows (ADR 0051). `flowctl mobile upload` and `flowctl mobile run` use it (see "Running mobile flows" below). The owner allows a grant once on this machine: one env, one relay and one token variable together. The repo can only choose among the grants:

```yaml
tapflow:
  relayUrl: ws://192.168.1.20:4000   # scheme, host and optional port only
  tokenEnv: TAPFLOW_TOKEN            # the variable's NAME (upper case), never the token
  device: iPhone 15
  build: { path: build/App.app.zip, platform: ios }  # .app.zip, .tar.gz, .tgz or .apk, inside this folder
  flows: [mobile/*.yaml]                             # relative globs
  allowedEnvs: [local, staging]
```

```bash
npx flowctl trust add tapflow local http://192.168.1.20:4000 TAPFLOW_TOKEN
npx flowctl trust add tapflow staging http://192.168.1.20:4000 TAPFLOW_TOKEN
```

Without the second grant, `staging` is dropped from `allowedEnvs` with a warning.

Plain `http` and `ws` work only for `localhost` and IPv4 literals on a private network (`mac.local` is not one; use `https` or `wss`). The variable must not be one System 1 or a profile uses. A variable may be granted to several relays; the repo picks one. `flows` entries (at most 3 `*` per name) end in `.yaml` or `.yml`; `*` and a whole-segment `**` (`flows/**/*.yaml`) work, and no part may start with a dot except a first part of exactly `.tapflow` or `.maestro`. The token variable must start with `TAPFLOW_` (for example `TAPFLOW_TOKEN`); any other name, such as `GITHUB_TOKEN`, is refused. A revoked grant stays in a CI bundle exported earlier until that bundle expires. A glob that matches no file is an error, `?` is not supported, a block without `flows` makes the CLI report "no flows configured", and a name that starts with `-` is skipped. The relay may not share an origin with an env even through an alias (`localhost`, `*.localhost`, `127.0.0.1` and `[::1]` count as one host; a DNS name that merely resolves to loopback is not recognised). An env needs class `local` or `shared` before it can be granted (`trust add tapflow staging ...` fails for another class), the relay may not share an origin with any env, and IPv6 ULA (`fc00::/7`) LAN addresses are not supported; use an IPv4 address or `https`. The verdict is Tapflow's exit code and JUnit file, never a model. `tapflow flow run` is experimental upstream.

#### Running mobile flows

You need a Tapflow relay and a macOS agent of your own; flowctl does not install or start them, and it needs the `tapflow` command on your `PATH` for `mobile run`. This feature is new in v1.0. It has passed one real run (December 2026): Tapflow 0.37.0, a relay and agent on one Mac, an iOS simulator, and one flow with a single `launchApp` step. Android, a remote relay, a failing flow through flowctl, longer flows and `--parallel` are not verified. No mobile demo video has been recorded.

```bash
export TAPFLOW_TOKEN=...                       # the variable your grant names; the config never holds the token
flowctl mobile upload --env local              # prints: build: 4711
flowctl mobile run --env local --build 4711    # or: flowctl mobile run --upload
```

- `mobile upload [--env] [--label <text>] [--status Backlog|"In Progress"|Done|Rejected] [--timeout <seconds>]` uploads `tapflow.build` and prints one line, `build: <id>`, on stdout.
- `mobile run [--env] (--build <id> | --upload) [--timeout <seconds>] [--artifacts] [--no-record]` runs every file that `tapflow.flows` matches. Give exactly one of `--build` and `--upload`. The id must be the whole number the relay assigned, because `tapflow flow run --build` takes only that. `--timeout` is whole seconds from 1 to 86400 and applies to each phase: with `--upload` the upload and the run each get it (defaults 600 for the upload and 1800 for the run, so the worst case is both added). `--label` and `--status` (as for `mobile upload`) apply only with `--upload`; with `--build` they are a usage error.
- The relay, the device and the name of the token variable come only from the trust-narrowed config; no flag can change them, and no environment variable can change the relay, the device or the name of the token variable. The variables `PATH`, `TMPDIR` and `HOME` still matter: `PATH` decides which `tapflow` runs, `TMPDIR` where the report directory is made. The env must be classed `local` or `shared` and granted. The token is read only from the variable the grant names and is never printed, put in argv, or written to a file; Tapflow gets it as `TAPFLOW_TOKEN`, with a short allowlist of other variables (`PATH`, `HOME`, `LANG`, ...).
- The verdict is Tapflow's exit code plus its JUnit report. It passes only when Tapflow exits 0, the report is readable, and every flow file has its own passed testcase; a missing or empty report, a skipped-only report or a flow that never ran is an `error`, never a pass.
- Exit codes: `0` passed, `1` failed, `2` error (config, trust refusal of the env, missing or unusable token, Tapflow not found, timeout, unreadable report) or cancelled. A trust-store refusal before the command starts is `3`, as for every guarded command.
- Ctrl-C (SIGINT), SIGTERM, SIGHUP, SIGQUIT, SIGUSR2 or one of the timer signals SIGALRM, SIGVTALRM and SIGPROF stops the upload or Tapflow, waits for Tapflow (up to 7 seconds), removes the report directory, prints the `cancelled` summary and exits `2`. Further signals during that time are ignored on purpose. flowctl kills the process group of Tapflow after a 7-second grace; a grandchild that calls `setsid`, or a child stuck in uninterruptible I/O, can survive. A cleanup that hangs can only be ended with SIGKILL of flowctl, and that leaves Tapflow and the report directory behind. Any other signal that ends a process by default (SIGABRT, SIGSYS, SIGTRAP, the fault signals such as SIGSEGV, and SIGKILL, which cannot be caught) ends flowctl at once and leaves tapflow running until its own timeout. A signal that arrives after the run ended but before cleanup ends with exit `2` and the line `result overridden: stop signal received; exit 2`; a signal during the upload prints `upload was cancelled; a build may exist on the relay`, because no build id is known yet. Messages to a closed terminal are best-effort and never skip the cleanup.
- If the build was uploaded and the run then fails to finish, flowctl prints `build <id> was uploaded; rerun with: flowctl mobile run --build <id>`.
- `tapflow` is looked up only on the absolute entries of `PATH` (an empty, `.` or relative entry never counts), and an executable whose path or real path is inside your repository is refused, because the run starts there and would hand your token to a committed program. Install Tapflow outside the repository. The child gets a `PATH` without relative entries or entries inside the repository.
- A mobile-only option on another command (`--build`, `--upload`, `--artifacts`, `--no-record`, `--timeout`, `--label`, `--status`), or a run-only one on `mobile upload`, is a usage error (exit `2`).
- Each run gets a fresh private (mode 0700) directory under the system temp directory. It holds the JUnit report and Tapflow's failure screenshots (`artifacts/`), and is removed when the run ends. With `--artifacts` the directory is kept (it is not removed, now or later), and its path is printed as `artifacts: <path>`: the raw `junit.xml` and the screenshots in it may show anything on the device screen, so treat the directory as sensitive and delete it yourself. Nothing is written into your repository. `--no-record` tells Tapflow not to record video.
- Everything printed from the report or Tapflow's output has the Tapflow token masked and control characters escaped; the last 30 lines of Tapflow's stdout and stderr appear only when the run did not pass. Only the Tapflow token is masked: any other secret Tapflow prints (a test account password a flow types, a URL with credentials) reaches your CI log, so keep secrets out of flows and test data, or run in a CI that masks them. Upper-case echoes of the token are not masked either.
- The verdict depends on Tapflow reporting each testcase's `classname` as exactly the flow path flowctl passed. A report in which any testcase has no `classname` is an `error` on every run, with the hint `the report does not name every flow by its path (a testcase has no classname)`. A `classname` that differs from the path is an `error` too, with the hint `these flows have no passed testcase in the report: <paths>`. In the one real run so far (Tapflow 0.37.0, iOS simulator), Tapflow wrote the `classname` as exactly the flow path flowctl passed, and the run passed. A different Tapflow version or setup may differ, so on your first run use `--artifacts` and compare the `classname` values in the kept `junit.xml` with the flow paths before you rely on it.
- A flow file name that holds an invisible, zero-width, tab or no-break-space character makes Tapflow's whole JUnit report unreadable for flowctl (the run shows no results and is an `error`); name flows plainly.
- Use narrow globs in `tapflow.flows`, such as `.tapflow/flows/*.yaml`. A broad one such as `**/*.yaml` also matches `flowctl.config.yaml` and every other YAML file, and each match is run as a flow.
- Option values: only the mobile commands and argument parse errors print fixed text. The validators of other commands (`init --base-url` and `--dir`, `trust key --scope`, `--custody` and `--expires`, `--env`, a login profile name, path options) still echo the escaped value you typed in their error text, so do not pass secrets as option values.
- Limits: Tapflow's flow YAML is Tapflow's own format and flowctl never reads it. `tapflow flow run` is experimental upstream, so its flags and report shape can change. Windows is not supported.

## The trust store

`flowctl trust init` (once per machine, interactive) records what this machine allows. You type each env's class (`production`, `shared` or `local`), the production origins, the default env, the language and the locale, then a passphrase for your owner key. The new passphrase is shown as you type or paste it, so you can check it; the prompts that later ask for it stay hidden. The folder that holds `flowctl.config.yaml` must be a git repository with at least one commit.

Every command except `--help` and `trust init` refuses with exit code 3 (`trust_missing`) until this is done. The store intersects every run with what you recorded: an env runs only on its recorded origin, System 1 stays off envs not classed `local` or `shared`, and limits cannot be loosened past the built-in ceilings. `flowctl trust --help` lists the other commands (another project, env, origin, secret input names, key rotation, hook consent).

## Safety rules

Every request, page and frame a run opens is checked against the scope; one outside it is stopped before it leaves the browser and the run ends `error: scope_violation`. A run never saves a download: the browser cancels it, `network.json` notes it as `DOWNLOAD <url>`, and only a download from outside the scope fails the run. WebRTC and WebTransport are disabled in run pages (best effort: a worker keeps WebTransport), so no verdict rests on them. If your app calls an API or SSO on another origin, allow it once per machine: `flowctl trust add origin <env> call https://api.example.com`.

On an env classed `shared`, System 1 never clicks a control named like delete, approve, reject or pay, and the
run blocks any request that looks destructive (any `DELETE`, or a path such as `/items/12/delete`) unless the
agent started it with `allowDestructive: true`. On `production`, and on any origin the trust store does not
list, nobody may. A **replay** on such an env is stricter: every `GET` whose path looks destructive is refused,
and so is every other request, except on a `shared` env a `fetch` or `xhr` write that a **stored confirmation**
authorises. The owner writes one in a terminal with `flowctl trust add destructive <flow> --env <env> --from-run
<run id>`, from a passing replay of the flow on a `local` env: it binds the flow, the files it uses and its vars,
so any edit needs a new confirmation. Then a create must carry a `QA-` name holding the run's `{{uid}}`, a change
or delete may touch only ids that run created, each id goes to a ledger in the trust store before the page sees it,
and the run deletes them at the end (`cleanup` in the result; `flowctl cleanup <run id>` after a crash). Without a
confirmation the run ends `error: destructive_blocked`; that includes the confirming replay of `flow_save`. On
`local` replay is unchanged. A write sent over a WebSocket is not guarded in a replay; review flows that use one.

## Flow format

Steps: `click | check | hover | fill | select | press | goto | reload | wait | scroll | upload | drag`, and
`as: <profile>` to switch role. A locator must match exactly one visible element. An `upload` file lives under
`<flowsDir>/fixtures/` (at most 10 MiB). Templates: `{{uid}}`, `{{today}}`, `{{today+1:DD/MM/YYYY}}` and
`{{env.NAME}}` from the env's `vars`; write `{{lbrace}}` for a literal `{{`.

Assertions: `network` (fetch/xhr only; `status`, `requestBody` subset, `absent`), `text` (case-sensitive;
`within: <locator>` holds it to one element), `url`, `value`, `noConsoleErrors`. Assertions wait up to
`assertTimeout` (10 s). Secret inputs (`{ env: NAME }`, allowed per profile with
`flowctl trust add profile <profile> <NAME> secret`) show as `***` everywhere.

`setup` and `teardown` hooks are shell commands; they run only after you consent on this machine with
`flowctl trust hook <name>`, and only while their text and the files they call are unchanged (ADR 0021).

A full example: [`packages/fixture-app/flows/leave-approve.yaml`](../packages/fixture-app/flows/leave-approve.yaml).

## Observe (early)

`flowctl observe` maps an app without a model: it opens the env's start page (or `--start <path>`) with a saved
profile (`--profile`, the first one by default), then visits the same-origin links breadth-first, in sorted order.
It never clicks, types or submits, and only reads leave the browser, on every env class: any other method, and any
`GET` whose path looks destructive (`/items/purge`), is aborted, and every WebSocket is closed. A `GET` that
changes data without a destructive word in its path, or with the action in its query (a GraphQL mutation in a `GET`),
is not caught: add the app's words to `target.destructiveWords` or deny those paths. It does not follow links out of the `visit` scope,
links that open a new window or a download, the login page, or links whose label or path looks destructive
(ADR 0033). It never runs on an env the trust store classes `production`.

```bash
flowctl observe --start /home --env staging [--json] [--out .flows/maps/app.json]
```

The map (`appmap.json` in the run directory, and a copy at `--out`, which must be inside the flows directory) lists,
per page: path, document status, title, the controls of the page snapshot, forms with their fields (label, type,
required, submit), links, fetch/xhr calls (method, path, status) and console errors, with credential-looking text as
`***`, the requests refused while the page was open, and whether its own navigation was refused. A call to another origin keeps its origin. It stops at
`target.budgets.pages` (at most 50) or the run's wall-clock budget, then says `truncated`. A request the guards only
detect after it was sent, an expired session (including a page that routes itself to the login page) and a refused
start page end the crawl with an error.

Then the free checks run on the map and are written to `checks.json` beside it: `no-console-error`, `no-4xx`
(document statuses; a 4xx fetch/xhr call is not judged, since apps probe with expected 401, 404 or 422 answers),
`no-5xx` (document and fetch/xhr call statuses), `no-broken-link` (a link to a page that answered 4xx, 5xx or nothing)
and `no-unreachable-page` (a page that gave no answer although the guards did not refuse its navigation; a redirect
the scope refused is not one). Each finding names the page and what was seen there, and points at the `appmap.json` entry it stands on. The
command prints the verdict and up to 20 findings (`--json`: `checks` with the status, failed ids, count and file).
Exit `0` when the crawl finished and every check passed, `1` when a check failed, `2` on an error (no checks are run
then). A pass on a truncated map covers only the pages it holds (ADR 0033, amendment); with `--require-complete` it
exits `2` instead, while a failed check on a truncated map still exits `1` (ADR 0050).

![Terminal output of flowctl observe --start /map on the fixture app with a page that answers 500: five pages listed, then the failed checks no-console-error, no-5xx and no-broken-link with the page each was found on](media/observe-checks.png)

## Results and evidence

Exit codes: `0` all passed · `1` failed or flaky · `2` error (setup, session, config, hooks without consent,
a guard that stopped the run, the wall-clock budget) · `3` a trust refusal. Every `error` has a `kind` and a `hint`
that says what to do; the kinds are listed in [CONTEXT.md](CONTEXT.md#error-kinds).

flowctl has no `incomplete` status (ADR 0050). A run that cannot give a trustworthy verdict ends in one of these:

| Situation | Reported as | Exit |
|---|---|---|
| System 1 says done but a check is false | rejected; after 3 rejections the exploration escalates (`done_rejected`) | none until it ends |
| Step budget used up, loop, `BLOCKED`, low confidence | the exploration escalates with the reason | none until it ends |
| An escalation nobody answers for 10 minutes | the MCP server ends the run and checks the assertions once | `0`, `1` or `2` |
| Wall-clock budget, a guard that stopped the run | `error` with its kind | `2` |
| `--repeat` runs that disagree | `flaky` in the summary | `1` |
| A crawl cut by a budget | `truncated: true`; checks keep their result | `0`, or `2` with `--require-complete` |
| Teardown failed | `teardownFailed: true`, verdict unchanged | the verdict's |
| Records a shared-env run could not delete | `cleanup.leftover` | `2` |

Evidence per run is in `<flowsDir>/.runs/<runId>/`: `trace-<profile>.zip` (open with
`npx playwright show-trace <file>`), `final.png`, `network.json`, `console.json`, `run.json` (described in [run-result.md](reference/run-result.md)), and for runs that
ask System 1, `decisions.jsonl`. By default the trace records actions, timings, URLs and console output but no
DOM, headers, cookies or bodies, and secret values show as `***` (ADR 0030). `flowctl replay --trace full` adds
DOM snapshots for debugging; never share that trace.

**CI reports.** `flowctl replay --report sarif|junit --report-file <path>` also writes a SARIF 2.1.0 or JUnit XML
file from the run results (ADR 0047): a failed assertion or step is a result or `failure` with the flow, the
assertion and what was found, an `error` run carries its kind and hint, and a passed run is a JUnit `testcase`.
The path must be inside the current or flows directory and end in `.sarif`, `.sarif.json` or `.xml`. The verdict and
exit code do not change.

**Demo videos.** `flowctl replay <flow> --video` records `video-<profile>.webm` per profile, with a box that shows
each step before it runs, a cursor on its target, and the result at the end (ADR 0032). The box is invisible to
assertions and locators. Steps are slowed down so they can be read, and a flow with a secret input is refused:
a video cannot hide what is typed. Review a video before you share it.

## Status in detail

Release: [v1.0.0](https://github.com/connext-solutions/flowctl/releases/tag/v1.0.0).

| Area | State |
|---|---|
| Model-free replay, CLI, evidence safe to share (ADR 0030) | done |
| Exploration with System 1, escalations, save after a confirming replay, opt-in heal | done |
| MCP server for coding agents and its playbook (ADR 0027) | done |
| Trust store, hook consent, scope guard, production hosts unreachable (ADR 0021, 0024, 0025) | done |
| Destructive-action guard for exploration: labels and the request layer | done |
| Wall-clock budget per run (`budget_exceeded`) | done |
| Demo videos of a replay with a step overlay (ADR 0032) | done |
| Destructive-action guard for replay: every write refused on shared and unlisted envs | done |
| Stored destructive confirmations and the run ledger (CRUD flows on shared envs, `flowctl cleanup`) | done, first version |
| Read-only replay on production, computed System 1 cost | open |
| Observe: read-only crawler, `AppMap` and free checks (`flowctl observe`, ADR 0033) | early |
| Derive: spec-to-map matcher, conflicts file, case drafter, contract readers, invariant library and review gate (ADR 0034, 0038, 0040, 0041, 0042); inside core, not exported yet | early |
| Provenance: `sourceRef` per expected item, provenance label on every replay, reviewer keys (`flowctl trust key`) (ADR 0020, 0039) | early |
| Redaction suite: a known secret is checked for in every run output, in many encodings | done; two known gaps listed in ADR 0030 |
| Reconcile: classifying a failed run and coverage gaps from a code index, a crawl and the spec (`flowctl reconcile`, ADR 0035, 0036, 0037) | early |
| Derive: assertion builder, `flowctl derive` and `flowctl review` commands | planned |

Bugs and proposals: [issues](https://github.com/connext-solutions/flowctl/issues).
