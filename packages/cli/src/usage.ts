/** The CLI usage text, printed by `--help` and after a usage error. */
export const USAGE = `Usage:
  flowctl init [--base-url <url>] [--dir <path>]
                                         scaffold flowctl.config.yaml, an example flow in .flows/ and the
                                         .gitignore lines in the current (or --dir) project; never overwrites,
                                         needs no trust store
  flowctl replay [name...] [--tag <tag>] [--env <env>] [--repeat <n>] [--heal [--accept-heals]] [--json] [--headed] [--trace safe|full] [--video]
                  [--report sarif|junit --report-file <path>] [--config <path>]
  flowctl login <profile> [--env <env>] [--config <path>]
  flowctl cleanup <run id> [--json] [--config <path>]
                                         remove the records a replay on a shared env created and left (from its
                                         ledger in the trust store); exits 2 while records are left; re-runnable
  flowctl observe [--env <env>] [--profile <profile>] [--start <path>] [--json] [--out <file.json>] [--require-complete] [--config <path>]
                                         crawl the app read-only and write its map (appmap.json) into the run
                                         directory, and to --out inside the flows directory (early);
                                         --require-complete exits 2 when the map is truncated
  flowctl reconcile <run id> [--code <dir>] [--appmap <file>] [--spec <dir>] [--json] [--config <path>]
                                         class a failed run (product bug, spec drift, stale test, environment or
                                         unknown) with its evidence; writes classification.json into the run
                                         directory; advice, exits 0 whatever the class
  flowctl reconcile --gaps [--code <dir>] [--appmap <file>] [--spec <dir>] [--out <dir>] [--json] [--config <path>]
                                         write the coverage gaps between code, the latest crawl (or --appmap) and
                                         the spec as gaps.json and gaps.md (default <flows>/gaps)
  flowctl mobile upload [--env <env>] [--label <text>] [--status Backlog|"In Progress"|Done|Rejected] [--timeout <seconds>] [--config <path>]
                                         upload tapflow.build to the Tapflow relay the owner granted for the env and
                                         print "build: <id>"; the token is read from the granted variable (early)
  flowctl mobile run [--env <env>] (--build <id> | --upload [--label <text>] [--status <status>]) [--timeout <seconds>] [--artifacts] [--no-record] [--config <path>]
                                         run the tapflow.flows on the granted relay and device; the verdict is
                                         Tapflow's exit code and JUnit report; exits 0 passed, 1 failed, 2 error or
                                         cancelled; --timeout is per phase (with --upload the upload and the run
                                         each get it: defaults 600 and 1800 s, worst case both) (early)
  flowctl trust init [--anchor-dir <abs dir>] [--config <path>]
                                         create this machine's trust store and owner key (interactive); the
                                         store head is also kept in the keychain, or in --anchor-dir without one
  flowctl trust init --replace [--anchor-dir <abs dir>] [--config <path>]
                                         replace this machine's store and owner key with new ones; nothing is
                                         carried over and the old store is kept as <store>.replaced-<date>.<n>
  flowctl trust hook <name...> [--hook-env NAME] [--pin NAME=VALUE] [--config <path>]
                                         review and consent to the flows' setup/teardown hooks (interactive)
  flowctl trust add env <env> [--config <path>]
                                         classify an env added to the config after init (interactive)
  flowctl trust add profile <profile> <NAME> <secret|username> [--config <path>]
                                         allow a flow env input for a profile (interactive)
  flowctl trust add default-env <env> [--config <path>]
  flowctl trust add language <code> [--config <path>]
  flowctl trust add locale <locale> [--config <path>]
                                         change this project's default env, language or locale (interactive)
  flowctl trust add production-origin <origin> [--config <path>]
                                         mark an origin as production (interactive)
  flowctl trust add origin <env> <visit|call> <origin> [--config <path>]
                                         let runs on an env open (visit) or send requests to (call) another
                                         origin, e.g. its API or SSO (interactive)
  flowctl trust add system1 <host:port> <KEY_ENV> <env...> [--config <path>]
                                         allow a System 1 endpoint, its key variable and the envs it may run in
                                         (interactive)
  flowctl trust add tapflow <env> <relay> <TOKEN_ENV> [--config <path>]
                                         allow a Tapflow relay, its token variable and an env it may run in
                                         (interactive)
  flowctl trust revoke tapflow <env> <relay> [--config <path>]
                                         remove the Tapflow grants of an env at a relay (interactive)
  flowctl trust add project [<name>] [--config <path>]
                                         register this checkout (or record its identity) in the trust store (interactive)
  flowctl trust add destructive <flow> --env <env> --from-run <run id> [--days <n>] [--config <path>]
                                         confirm the writes a flow may send on a shared env, derived from a
                                         passing run of it on a local env; you attest what no recording shows
                                         (interactive)
  flowctl trust add destructive --renew <id>... [--days <n>] [--config <path>]
  flowctl trust add destructive --renew-env <env> [--days <n>] [--config <path>]
                                         give unchanged flows' confirmations a new expiry (and the env's new
                                         origin) (interactive)
  flowctl trust revoke destructive <id> [--config <path>]
                                         remove a stored destructive confirmation and the mutate entries that
                                         depend on it (interactive)
  flowctl trust key rotate-owner [--config <path>]
                                         replace the owner key and re-sign every entry; a rerun finishes or rolls
                                         back a rotation that was interrupted (interactive)
  flowctl trust key new --person <name> --scope flows|spec --expires <days> [--out <file>] [--config <path>]
                                         generate a reviewer key (passphrase typed twice), write it with its .pub
                                         outside any repository (default ~/.config/flowctl-reviewer-keys/<key id>.key)
                                         and register it; --expires is 1 to 365 days, no default (interactive)
  flowctl trust key add <public key file> --person <name> --scope flows|spec --expires <days> --custody hardware|file [--config <path>]
                                         register a public key (PEM or ssh-ed25519 line); --custody is your
                                         declaration of where the private half lives, recorded as declared by
                                         owner, not verified (interactive)
  flowctl trust key revoke <key id> [--reason <text>] [--config <path>]
                                         revoke a reviewer key; the entry is kept and its approvals fail from the
                                         next store read (interactive)
  flowctl trust export --for-ci <dir> --layout signed --runner-root <source project root>=<runner path>... [--expires <days>] [--config <path>]
                                         write a signed bundle of this store for a CI runner (interactive: you
                                         type a phrase, a nonce and your passphrase); --expires is 1 to 90 days,
                                         default 30; only the signed layout exists so far
  flowctl trust verify-bundle <dir> --owner-fingerprint <hex> --expect-layout signed [--min-seq <n>] [--install]
                                         check a bundle against the owner fingerprint you pin; --install copies
                                         it into this machine's trust store directory, which must not exist
                                         (no terminal needed, no config read)
  Every guarded command takes --ci-pin <fingerprint>:signed; a store installed from a bundle needs it on every run.

Every command except --help, init, trust init and trust verify-bundle needs a trust store: run flowctl trust init once per machine.`;
