import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { loadConfig } from '../js/config.js';
import { initSession } from '../js/supabase.js';
import { register } from '../js/auth.js';

test('signup validates the trimmed email field and forwards it to Supabase', async () => {
  const html = await readFile(new URL('../signup.html', import.meta.url), 'utf8');
  assert.match(html, /<input\b[^>]*id="email"[^>]*type="email"[^>]*required/);
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*;\s*$/gm, '');

  let submitHandler;
  let expectedEmail;
  let emailIsValid;
  const emailInput = {
    value: '',
    get validity() {
      // The browser owns email syntax validation; verify it receives the trimmed value.
      assert.equal(this.value, expectedEmail);
      return { valid: emailIsValid };
    },
  };
  const password = { value: 'strong password', addEventListener() {} };
  const terms = { checked: true };
  const submit = { disabled: false, classList: { add() {}, remove() {} } };
  const meter = { querySelectorAll: () => [] };
  const alertBox = { hidden: true, className: '', textContent: '' };
  const form = {
    fullName: { value: '  Example User  ' },
    password,
    querySelector(selector) {
      return { '[data-submit]': submit, '#email': emailInput, '#accept-terms': terms }[selector];
    },
    querySelectorAll: () => [],
    addEventListener(type, handler) { if (type === 'submit') submitHandler = handler; },
    reset() {},
  };
  const document = {
    getElementById(id) {
      return { 'auth-alert': alertBox, 'signup-form': form, 'password-meter': meter }[id];
    },
  };
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const requests = [];
  globalThis.window = { location: { origin: 'https://instaflow.test' } };
  globalThis.fetch = async (url, options) => {
    if (url === '/api/config') {
      return new Response(JSON.stringify({ ok: true, data: {
        supabaseUrl: 'https://test-project.supabase.co', supabasePublishableKey: 'test-key',
      } }));
    }
    requests.push({ url, options });
    return new Response('{}');
  };

  try {
    const run = new Script(`(async (document, loadConfig, initSession, register, initTheme, location) => {${script}\n})`);
    await run.runInThisContext()(document, loadConfig, initSession, register, () => {}, { replace() {} });
    assert.equal(typeof submitHandler, 'function');

    for (const value of ['mrtau52@gmail.com', '  mrtau52@gmail.com  ', 'First.Last+tag@gmail.com']) {
      emailInput.value = value;
      expectedEmail = value.trim();
      emailIsValid = true;
      const before = requests.length;
      await submitHandler({ preventDefault() {} });
      assert.equal(requests.length, before + 1);
      const { url, options } = requests.at(-1);
      assert.match(url, /^https:\/\/test-project\.supabase\.co\/auth\/v1\/signup\?/);
      assert.deepEqual(JSON.parse(options.body), {
        email: expectedEmail, password: 'strong password', data: { full_name: 'Example User' },
      });
      assert.match(alertBox.textContent, /confirmation link/);
      assert.equal(submit.disabled, false);
    }

    for (const value of ['', '   ', 'not-an-email', '@gmail.com', 'user@', 'user@@gmail.com', 'user name@gmail.com']) {
      emailInput.value = value;
      expectedEmail = value.trim();
      emailIsValid = false;
      const before = requests.length;
      await submitHandler({ preventDefault() {} });
      assert.equal(requests.length, before);
      assert.equal(alertBox.textContent, 'Enter a valid email address.');
      assert.equal(alertBox.hidden, false);
    }

    emailInput.value = 'user@gmail.com';
    expectedEmail = emailInput.value;
    emailIsValid = true;
    password.value = 'short';
    await submitHandler({ preventDefault() {} });
    assert.equal(alertBox.textContent, 'Password must be at least 8 characters.');
    password.value = 'strong password';
    terms.checked = false;
    await submitHandler({ preventDefault() {} });
    assert.equal(alertBox.textContent, 'Please accept the terms to continue.');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});
