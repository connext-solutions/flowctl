#!/usr/bin/env node
import { main } from './index.js';
import { describeUnknown } from './report-error.js';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`flowctl: internal error: ${describeUnknown(e)}\n`);
    process.exitCode = 2;
  },
);
