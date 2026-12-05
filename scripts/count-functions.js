#!/usr/bin/env node
/**
 * Audits the Serverless Functions this project deploys to Vercel and fails when
 * the Hobby plan limit (12 functions per deployment) would be exceeded.
 *
 * Run:  npm run functions
 */

import { auditFunctions } from './lib/vercel-functions.js';

const audit = auditFunctions();

console.log('InstaFlow — Vercel Serverless Function audit\n');
console.log('Deployed functions (one per file in api/, minus _-prefixed paths):');
audit.functions.forEach((fn, index) => {
  console.log(`  ${String(index + 1).padStart(2)}. ${fn.route.padEnd(34)} ${fn.file}`);
});

console.log(`\nShared modules, not deployed as functions: ${audit.shared.length}`);
for (const file of audit.shared) console.log(`      ${file}`);

if (audit.other.length) {
  console.log(`\nOther files under api/ (not functions): ${audit.other.length}`);
  for (const file of audit.other) console.log(`      ${file}`);
}

console.log(`\nTotal: ${audit.count} / ${audit.limit} (Hobby plan limit)`);

const problems = [];
if (!audit.withinLimit) {
  problems.push(`${audit.count} functions exceeds the Hobby limit of ${audit.limit}.`);
}
for (const conflict of audit.conflicts) problems.push(`Route conflict: ${conflict}`);
for (const file of audit.uncovered) {
  problems.push(`${file} is not matched by any vercel.json "functions" pattern.`);
}
for (const path of audit.unroutable) {
  problems.push(`The browser calls ${path}, which no deployed function serves.`);
}

if (problems.length) {
  console.log(`\nProblems (${problems.length}):`);
  for (const problem of problems) console.log(`  ✗ ${problem}`);
  process.exitCode = 1;
} else {
  console.log('\nWithin the Hobby limit, no route conflicts, every browser path is served.');
}
