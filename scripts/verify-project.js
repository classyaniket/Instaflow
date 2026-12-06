#!/usr/bin/env node
/**
 * Static verification for InstaFlow.
 *
 * Checks required files, JavaScript syntax, relative ESM imports, HTML asset
 * references, environment-variable hygiene and secret-looking values.
 *
 * Run:  npm run check
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditFunctions, routeMatches } from './lib/vercel-functions.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const notes = [];

function fail(message) {
  problems.push(message);
}

function walk(dir, filter = () => true) {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir)) {
    if (['node_modules', '.git', 'dist', '.vercel'].includes(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...walk(full, filter));
    else if (filter(full)) files.push(full);
  }
  return files;
}

/* ----------------------------- 1. Required files ------------------------- */

const ROOT_FILES = [
  'index.html',
  'login.html',
  'signup.html',
  'reset-password.html',
  'privacy.html',
  'terms.html',
  'manifest.json',
  'service-worker.js',
  'vercel.json',
  'package.json',
  '.gitignore',
  '.env.example',
  'README.md',
];

const CSS_FILES = [
  'reset', 'variables', 'typography', 'layout', 'components', 'sidebar', 'dashboard', 'reels',
  'automation', 'inbox', 'analytics', 'profile', 'settings', 'auth', 'responsive', 'themes',
].map((name) => `css/${name}.css`);

const JS_FILES = [
  'js/app.js', 'js/config.js', 'js/router.js', 'js/state.js', 'js/auth.js', 'js/supabase.js',
  'js/api-client.js', 'js/instagram.js', 'js/notifications.js', 'js/theme.js', 'js/utilities.js',
  'js/components/sidebar.js', 'js/components/navbar.js', 'js/components/modal.js',
  'js/components/toast.js', 'js/components/dropdown.js', 'js/components/loading.js',
  'js/components/empty-state.js',
  'js/pages/home.js', 'js/pages/reels.js', 'js/pages/automations.js',
  'js/pages/automation-editor.js', 'js/pages/inbox.js', 'js/pages/analytics.js',
  'js/pages/profile.js', 'js/pages/notifications.js', 'js/pages/search.js', 'js/pages/settings.js',
];

const API_FILES = [
  // Deployed Serverless Functions (one each).
  'api/config.js',
  'api/auth/[action].js',
  'api/automations/[action].js',
  'api/instagram/[action].js',
  'api/analytics/overview.js',
  'api/webhooks/instagram.js',
  // Shared server modules (not deployed as functions).
  'api/_lib/router.js',
  'api/_lib/handlers/auth/instagram-connect.js',
  'api/_lib/handlers/auth/instagram-callback.js',
  'api/_lib/handlers/auth/disconnect.js',
  'api/_lib/handlers/instagram/get-account.js',
  'api/_lib/handlers/instagram/get-media.js',
  'api/_lib/handlers/instagram/get-comments.js',
  'api/_lib/handlers/instagram/create-private-reply.js',
  'api/_lib/handlers/instagram/send-message.js',
  'api/_lib/handlers/instagram/subscribe-webhooks.js',
  'api/_lib/handlers/automations/create.js',
  'api/_lib/handlers/automations/update.js',
  'api/_lib/handlers/automations/delete.js',
  'api/_lib/handlers/automations/toggle.js',
  'api/_lib/handlers/automations/list.js',
];

const SQL_FILES = ['database/schema.sql', 'database/policies.sql', 'database/indexes.sql', 'database/seed.sql'];

const DOC_FILES = [
  'docs/installation.md',
  'docs/environment-variables.md',
  'docs/instagram-setup.md',
  'docs/supabase-setup.md',
  'docs/deployment.md',
  'docs/troubleshooting.md',
];

const REQUIRED = [...ROOT_FILES, ...CSS_FILES, ...JS_FILES, ...API_FILES, ...SQL_FILES, ...DOC_FILES];

let missingCount = 0;
for (const file of REQUIRED) {
  if (!existsSync(join(ROOT, file))) {
    fail(`Missing required file: ${file}`);
    missingCount += 1;
  }
}

/* --------------------------- 2. JavaScript syntax ------------------------ */

const jsFiles = walk(ROOT, (file) => extname(file) === '.js');
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`Syntax error in ${relative(ROOT, file)}: ${String(error.stderr || error.message).split('\n').slice(0, 3).join(' ')}`);
  }
}

/* --------------------- 3. Relative ESM imports resolve ------------------- */

for (const file of jsFiles) {
  const source = readFileSync(file, 'utf8');
  const specifiers = [...source.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const specifier of specifiers) {
    if (!specifier.startsWith('.')) {
      if (!specifier.startsWith('node:') && !specifier.startsWith('http')) {
        fail(`Bare import "${specifier}" in ${relative(ROOT, file)} — the project is dependency-free by design.`);
      }
      continue;
    }
    const target = resolve(dirname(file), specifier);
    if (!existsSync(target)) fail(`Broken import "${specifier}" in ${relative(ROOT, file)}`);
  }
}

/* ------------------------- 4. HTML asset references --------------------- */

for (const file of walk(ROOT, (candidate) => extname(candidate) === '.html')) {
  const source = readFileSync(file, 'utf8');
  const refs = [
    ...source.matchAll(/<link[^>]+href="([^"]+)"/g),
    ...source.matchAll(/<script[^>]+src="([^"]+)"/g),
    ...source.matchAll(/<img[^>]+src="([^"]+)"/g),
    ...source.matchAll(/href="(\/[^"]*\.html)"/g),
  ].map((match) => match[1]);

  for (const ref of refs) {
    if (!ref.startsWith('/')) continue;
    const clean = ref.split('?')[0].split('#')[0];
    if (clean === '/' || clean === '') continue;
    if (!existsSync(join(ROOT, clean))) fail(`HTML reference ${ref} in ${relative(ROOT, file)} does not exist`);
  }
}

/* ------------------------- 5. Environment hygiene ----------------------- */

/**
 * Supabase renamed these variables. InstaFlow reads only the new names, so a
 * leftover reference anywhere in the repo is a configuration bug.
 * `api/_lib/env.js` is exempt: it names the old variables on purpose, to tell an
 * operator which variable to rename.
 */
const RETIRED_VARIABLES = [
  { from: 'SUPABASE_ANON_KEY', to: 'SUPABASE_PUBLISHABLE_KEY' },
  { from: 'SUPABASE_SERVICE_ROLE_KEY', to: 'SUPABASE_SECRET_KEY' },
];
const RETIRED_SCAN_SKIP = ['api/_lib/env.js', 'scripts/verify-project.js'];
const RETIRED_SCAN_EXTENSIONS = ['.js', '.md', '.json', '.html', '.sql', '.example'];
for (const file of walk(ROOT)) {
  const relativePath = relative(ROOT, file);
  // Code and docs only: tests intentionally reference the retired names to prove
  // they are no longer read.
  if (relativePath.startsWith('tests/')) continue;
  if (!RETIRED_SCAN_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;
  if (RETIRED_SCAN_SKIP.includes(relativePath)) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  for (const { from, to } of RETIRED_VARIABLES) {
    for (const line of lines) {
      // A rename hint ("SUPABASE_ANON_KEY → SUPABASE_PUBLISHABLE_KEY") is the one
      // acceptable mention: the line must also carry the current name.
      if (line.includes(from) && !line.includes(to)) {
        fail(`${relativePath} references retired variable ${from}; use ${to}`);
        break;
      }
    }
  }
}

const envExamplePath = join(ROOT, '.env.example');
if (existsSync(envExamplePath)) {
  const lines = readFileSync(envExamplePath, 'utf8').split('\n');
  const assignments = lines.filter((line) => /^[A-Z0-9_]+\s*=/.test(line.trim()));
  const names = assignments.map((line) => line.split('=')[0].trim());
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
  if (duplicates.length) fail(`Duplicate variables in .env.example: ${[...new Set(duplicates)].join(', ')}`);
  for (const line of assignments) {
    const [name, ...rest] = line.split('=');
    const value = rest.join('=').trim();
    if (!['RATE_LIMIT_MAX_REQUESTS', 'RATE_LIMIT_WINDOW_SECONDS', 'META_GRAPH_API_VERSION', 'APP_BASE_URL', 'APP_ENV'].includes(name.trim()) && value !== '') {
      fail(`.env.example must not contain a value for ${name.trim()}`);
    }
  }
  const requiredNames = [
    'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'META_APP_ID', 'META_APP_SECRET',
    'META_GRAPH_API_VERSION', 'META_REDIRECT_URI', 'META_WEBHOOK_VERIFY_TOKEN', 'APP_BASE_URL', 'APP_ENV',
    'ENCRYPTION_KEY', 'RATE_LIMIT_MAX_REQUESTS', 'RATE_LIMIT_WINDOW_SECONDS',
  ];
  for (const name of requiredNames) {
    if (!names.includes(name)) fail(`.env.example is missing ${name}`);
  }
  // One spelling for the Supabase keys, everywhere.
  for (const retired of RETIRED_VARIABLES) {
    if (names.includes(retired.from)) {
      fail(`.env.example still declares ${retired.from}; use ${retired.to} instead`);
    }
  }
  const graphValue = readFileSync(envExamplePath, 'utf8').match(/^META_GRAPH_API_VERSION=(.*)$/m);
  if (!graphValue || !/^\d{1,2}\.\d$/.test(graphValue[1].trim())) {
    fail('META_GRAPH_API_VERSION in .env.example must use the MAJOR.MINOR format, e.g. 27.0');
  }
} else {
  fail('.env.example is missing');
}

if (existsSync(join(ROOT, '.env'))) {
  notes.push('.env exists locally (expected for development) — confirm it is not committed.');
  try {
    const tracked = execFileSync('git', ['ls-files', '--error-unmatch', '.env'], { cwd: ROOT, stdio: 'pipe' });
    if (tracked) fail('.env is tracked by git — remove it from the index immediately.');
  } catch {
    /* not tracked: good */
  }
}

const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
for (const pattern of ['.env', '.env.*', 'node_modules']) {
  if (!gitignore.includes(pattern)) fail(`.gitignore should ignore ${pattern}`);
}
if (!gitignore.includes('!.env.example')) fail('.gitignore must re-include .env.example');

/* --------------------------- 6. Secret scanning ------------------------- */

const suspicious = [
  { regex: /IGAA[A-Za-z0-9_-]{20,}/g, label: 'looks like a real Instagram access token' },
  { regex: /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}/g, label: 'looks like a real JWT' },
  { regex: /sb_secret_[A-Za-z0-9]{10,}/g, label: 'looks like a Supabase secret key' },
  { regex: /(ENCRYPTION_KEY\s*=\s*[A-Za-z0-9+/]{40,})/g, label: 'real-looking ENCRYPTION_KEY value' },
];

for (const file of walk(ROOT)) {
  if (!['.js', '.json', '.md', '.sql', '.html', '.example', ''].includes(extname(file)) && !file.endsWith('.env.example')) continue;
  if (file.includes(`${normalize('/node_modules/')}`) || file.endsWith('package-lock.json')) continue;
  const source = readFileSync(file, 'utf8');
  for (const { regex, label } of suspicious) {
    if (regex.test(source)) fail(`${relative(ROOT, file)} ${label}`);
  }
}

/* ---------------------- 7. Service worker safety ------------------------ */

const swPath = join(ROOT, 'service-worker.js');
if (existsSync(swPath)) {
  const sw = readFileSync(swPath, 'utf8');
  if (!/startsWith\('\/api\/'\)/.test(sw)) fail('service-worker.js must skip /api/ requests');
  if (!/offline\.html/.test(sw)) fail('service-worker.js should reference the offline fallback');
}

/* ---------------------- 8. Vercel route rewrites ------------------------ */

const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
for (const path of ['/home', '/reels', '/automations', '/inbox', '/analytics', '/profile', '/notifications', '/search', '/settings']) {
  if (!(vercel.rewrites || []).some((rewrite) => rewrite.source === path)) {
    fail(`vercel.json is missing a rewrite for ${path}`);
  }
}

// With cleanUrls the build output has no `.html` files, so a rewrite whose
// destination keeps the extension finds nothing and falls through to Vercel's
// 404 page. Vercel's docs: "do not include the file extension in the source or
// destination path" when cleanUrls is true. This is what made /settings (the
// page the OAuth callback redirects to), /home and /privacy-policy return
// Vercel's NOT_FOUND in production.
if (vercel.cleanUrls) {
  for (const rewrite of vercel.rewrites || []) {
    const destination = rewrite.destination || '';
    if (/\.html$/i.test(destination)) {
      fail(`vercel.json rewrite ${rewrite.source} -> ${destination} keeps the .html extension while cleanUrls is true; it will 404 in production`);
    }
    // /index and /index.html are redirected to / before the filesystem is
    // consulted, so the app shell must be requested as /.
    if (/^\/index(\.html)?\/?$/.test(destination)) {
      fail(`vercel.json rewrite ${rewrite.source} -> ${destination} targets /index, which cleanUrls redirects to /; use / as the destination`);
    }
  }
}

// The OAuth callback redirects to /settings after every outcome, so that path
// must serve the app shell.
const settingsRewrite = (vercel.rewrites || []).find((rewrite) => rewrite.source === '/settings');
if (!settingsRewrite || settingsRewrite.destination !== '/') {
  fail('vercel.json must rewrite /settings to / so the OAuth callback redirect lands on the app shell');
}

/* ------------------- 8b. Vercel Hobby function budget ------------------- */

const audit = auditFunctions(ROOT);

// The registered Meta redirect URI must be served by exactly one function.
const CALLBACK_ROUTE = '/api/auth/instagram-callback';
const callbackServers = audit.functions.filter((fn) => routeMatches(fn.route, CALLBACK_ROUTE));
if (callbackServers.length !== 1) {
  fail(`expected exactly one function to serve ${CALLBACK_ROUTE}, found ${callbackServers.length}`);
}
if (!audit.withinLimit) {
  fail(`${audit.count} Serverless Functions in api/ exceeds the Vercel Hobby limit of ${audit.limit}`);
}
for (const conflict of audit.conflicts) fail(`Vercel route conflict: ${conflict}`);
for (const file of audit.uncovered) fail(`${file} is not matched by any vercel.json "functions" pattern`);
for (const path of audit.unroutable) fail(`The browser calls ${path}, which no deployed function serves`);
if (audit.other.length) {
  for (const file of audit.other) fail(`Unexpected non-function file in api/: ${file}`);
}

/* ---------------------- 9. Graph API version pinning -------------------- */

const envSource = readFileSync(join(ROOT, 'api/_lib/env.js'), 'utf8');
if (!/META_GRAPH_API_VERSION/.test(envSource)) fail('api/_lib/env.js must read META_GRAPH_API_VERSION');
const metaSource = readFileSync(join(ROOT, 'api/_lib/meta.js'), 'utf8');
if (/graph\.facebook\.com/.test(metaSource)) notes.push('meta.js references graph.facebook.com — verify this is intentional.');
if (!/graphVersionLabel/.test(metaSource)) fail('meta.js must build request URLs from the configured Graph API version');

/* ---------------------- 10. Docs mention key variables ------------------ */

const envDocs = join(ROOT, 'docs/environment-variables.md');
if (existsSync(envDocs)) {
  const docs = readFileSync(envDocs, 'utf8');
  for (const name of ['META_GRAPH_API_VERSION', 'ENCRYPTION_KEY', 'META_WEBHOOK_VERIFY_TOKEN', 'SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY']) {
    if (!docs.includes(name)) fail(`docs/environment-variables.md must document ${name}`);
  }
  if (!/Vercel/.test(docs)) fail('docs/environment-variables.md must explain where variables go in Vercel');
} else {
  fail('docs/environment-variables.md is missing');
}

/* ------------------------------- Report --------------------------------- */

const totalRequired = REQUIRED.length;
const found = totalRequired - missingCount;

console.log('InstaFlow project verification\n');
console.log(`Required files present : ${found}/${totalRequired}`);
console.log(`JavaScript files parsed: ${jsFiles.length}`);
console.log(`Required files missing : ${missingCount}`);
console.log(`Vercel functions       : ${audit.count}/${audit.limit} (Hobby plan limit)`);

if (notes.length) {
  console.log('\nNotes:');
  for (const note of notes) console.log(`  - ${note}`);
}

if (problems.length) {
  console.log(`\nProblems (${problems.length}):`);
  for (const problem of problems) console.log(`  ✗ ${problem}`);
  process.exitCode = 1;
} else {
  console.log('\nAll checks passed.');
}
