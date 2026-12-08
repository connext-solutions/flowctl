# Run flowctl in CI

Saved flows replay with no model, so CI needs no API key. This page shows a GitHub Actions job. Other CI
systems need the same four steps: install, install a browser, start the app, run `flowctl replay`.

## Before you start

- Commit the flows (`.flows/*.yaml`) and `flowctl.config.yaml`. Keep `.flows/.runs/` and `.flows/.auth/` in
  `.gitignore`.
- A flow that needs a logged-in user needs a saved session. Sessions are saved by a person with
  `flowctl login` and are not committed. For CI, point the flows at a test environment you may change and
  provide the session through your own secret handling, or use flows that do not need a login.
- flowctl refuses to run against an environment its trust store classes as `production`.
- The trust store on a CI runner is the hard part. ADR 0025 describes a CI layout (a store owned by another
  user than the job and not writable by it, otherwise the run ends with `store_writable_in_ci`). The commands
  that provision it (`flowctl trust ci`, `trust export --for-ci`) are specified there but are not in the CLI
  yet (`flowctl --help` lists what exists). Until then, running flowctl in CI needs a store you provision
  yourself, and this page cannot give you a tested recipe. The workflow below shows the rest of the job.

## GitHub Actions

This workflow is a starting point. It has not been run end to end by the flowctl project.

```yaml
name: flows
on: [pull_request]

jobs:
  replay:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - name: Start the app
        run: npm run start:ci &
      - name: Wait for the app
        run: npx wait-on http://localhost:4200
      - name: Replay flows
        run: npx flowctl replay --json > flowctl-result.json
      - name: Summarise
        if: always()
        run: |
          node -e '
            const r = JSON.parse(require("fs").readFileSync("flowctl-result.json", "utf8"));
            console.log(`passed ${r.passed}, failed ${r.failed}, flaky ${r.flaky}, errors ${r.errors}`);
          '
      - name: Upload evidence
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: flowctl-evidence
          path: .flows/.runs/
          retention-days: 7
```

Replace `npm run start:ci` and the `wait-on` URL with how your app starts. `fetch-depth: 0` is needed because
the trust store checks the project's git identity.

## What to expect

- Exit `0`: every flow passed. Exit `1`: a flow failed or was flaky. Exit `2`: an error, such as the app not
  running or an expired session; fix the setup, it is not a product bug. Exit `3`: a trust refusal.
- A replay without `--heal` calls no model. `system1` is absent from every result in `flowctl-result.json`.
- The uploaded `.runs/` folder holds a trace per failed run. Open it with `npx playwright show-trace`. The default
  trace has no DOM, headers, cookies or bodies, so it is safe to attach to a bug (ADR 0030).

Result fields are described in [run-result.md](reference/run-result.md).
