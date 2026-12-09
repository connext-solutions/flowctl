# Running flowctl in CI

A CI runner has no owner key and no terminal, so it cannot make trust decisions. The owner decides on their own
machine and ships the result to the runner as a signed bundle (ADR 0025, ADR 0049). This page covers what is built:
the `signed` layout for hosted runners.

## What is built and what is not

Built: `flowctl trust export --for-ci`, `flowctl trust verify-bundle` with `--install`, and `--ci-pin` on guarded
commands. Not built yet: the `uid` layout (a root-owned store on a self-hosted runner), `flowctl trust ci`
(`--enforce-classification`, `--off`), and `--ci-pin` for the MCP server, which cannot use a CI store yet.
A source store that has destructive confirmations (`trust add destructive`) cannot be exported yet.

## What the signed layout protects

It protects delivery. A bundle that was altered, swapped, expired or signed by another key is refused, and every
entry in it is checked against your public key. A pull request that changes only repository files cannot add a
consent. It does not protect against code that runs as the job user (it can replace the whole store), a pull request
that edits the workflow, `sudo` on the runner, or a flowctl binary built from the checked-out tree. The export asks
you to type a phrase that says so.

## Recipe

1. On the owner machine, with the project registered in your trust store (`flowctl trust add project`), and every
   flow hook consented (`flowctl trust hook`), export a bundle. The runner path is where the job checks the project
   out; it must be absolute and exact, and a job in any other directory ends `project_not_trusted`.

   ```
   flowctl trust export --for-ci ./ci-bundle --layout signed \
     --runner-root "$(pwd)=/home/runner/work/app/app" --expires 30
   ```

   It shows what it copies, asks for the phrase, a nonce and your passphrase, and prints `bundleId`, `bundleSeq`,
   `ownerFingerprint` and the file hashes. The bundle holds no secret, but `trust.log` and the copied entries are
   readable by whoever gets it.

2. Store the bundle where the runner can fetch it (an artifact or a private repository), and store the fingerprint
   and layout in a variable a pull request cannot edit, for example `FLOWCTL_CI_PIN=<ownerFingerprint>:signed`.
   Raise a `--min-seq` variable at each export to refuse older bundles.

3. In the first step of the job, before any step that runs repository code, install the bundle:

   ```
   flowctl trust verify-bundle ./ci-bundle \
     --owner-fingerprint "$FINGERPRINT" --expect-layout signed --min-seq "$MIN_SEQ" --install
   ```

   It writes the store into the runner's default store directory (`~/.config/flowctl`) and refuses to overwrite one.
   Without `--install` it only checks.

4. Pass the pin on every guarded command:

   ```
   flowctl replay --ci-pin "$FLOWCTL_CI_PIN" --env staging
   ```

   Each run checks the bundle again. A missing pin ends `ci_pin_missing`; a pin that differs, or a pin with a store
   that has no `ci` section, ends `ci_pin_mismatch`. A bundle ends `bundle_expired` after `--expires` days: export a
   new one.

5. Run flowctl from a trusted ref in a separate earlier job, and run pull-request code (the app, its tests and
   installs) only in another job, so the job that uses the store runs none of it.

A CI store is read-only: `trust add`, `trust hook` and the other trust commands refuse on it. Hook consent in CI is
by the digests you consented to before exporting.

## A full GitHub Actions job

A starting point that has not been run end to end. The bundle step comes first, before any step that runs repository
code (step 5 above says to run pull-request code in a separate job).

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
      - name: Install the trust bundle
        run: npx flowctl trust verify-bundle ./ci-bundle --owner-fingerprint "$FINGERPRINT" --expect-layout signed --min-seq "$MIN_SEQ" --install
        env:
          FINGERPRINT: ${{ vars.FLOWCTL_OWNER_FINGERPRINT }}
          MIN_SEQ: ${{ vars.FLOWCTL_MIN_SEQ }}
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - name: Start the app
        run: npm run start:ci &
      - name: Wait for the app
        run: npx wait-on http://localhost:4200
      - name: Replay flows
        env:
          FLOWCTL_CI_PIN: ${{ vars.FLOWCTL_CI_PIN }}
        run: npx flowctl replay --ci-pin "$FLOWCTL_CI_PIN" --json > flowctl-result.json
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

Result fields: [run-result.md](reference/run-result.md).
## GitHub Action

The repository root holds a composite action, `action.yml`, that does steps 3 and 4 of the recipe: it installs a
pinned `@flowctl/cli`, installs the bundle with `trust verify-bundle --install`, installs Chromium, then runs
`flowctl replay --ci-pin`. It can also write a SARIF or JUnit report.

```yaml
- uses: connext-solutions/flowctl@<commit sha>
  with:
    bundle-path: ./ci-bundle
    owner-fingerprint: ${{ vars.FLOWCTL_OWNER_FINGERPRINT }}
    ci-pin: ${{ vars.FLOWCTL_CI_PIN }}
    min-seq: ${{ vars.FLOWCTL_MIN_SEQ }}
    env: staging
    report: sarif
    report-file: flowctl.sarif
```

Pin the action to a commit and the `version` input to a release. Inputs reach the shell only through `env:`
(`scripts/action.test.mjs` checks this). The action has not been run on a real GitHub runner yet, and it starts
the app for you in no way: start it in an earlier step.
