/**
 * Browser authentication orchestration.
 *
 * Supabase Auth handles credentials; InstaFlow never sees or stores passwords.
 * The session is kept in localStorage so a reload does not sign the user out.
 */

import {
  initSession,
  getSession,
  signIn as supabaseSignIn,
  signUp as supabaseSignUp,
  signOut as supabaseSignOut,
  requestPasswordReset,
  updatePassword,
  updateUser,
  fetchUser,
  onAuthStateChange,
  db,
} from './supabase.js';

let profile = null;
let loadingProfile = null;

export function currentSession() {
  return getSession();
}

export function currentUser() {
  return getSession()?.user || null;
}

export async function bootstrapAuth() {
  const session = await initSession();
  if (!session) return null;
  try {
    await fetchUser();
  } catch {
    return null;
  }
  await loadProfile();
  return getSession();
}

export async function loadProfile(force = false) {
  const user = currentUser();
  if (!user) return null;
  if (profile && !force) return profile;
  if (loadingProfile) return loadingProfile;

  loadingProfile = db
    .selectOne('profiles', { id: `eq.${user.id}`, select: '*' })
    .then((row) => {
      profile = row || {
        id: user.id,
        email: user.email,
        full_name: user.user_metadata?.full_name || '',
        theme: 'system',
        notification_prefs: {},
        automation_prefs: {},
      };
      return profile;
    })
    .catch(() => {
      profile = {
        id: user.id,
        email: user.email,
        full_name: user.user_metadata?.full_name || '',
        theme: 'system',
        notification_prefs: {},
        automation_prefs: {},
      };
      return profile;
    })
    .finally(() => {
      loadingProfile = null;
    });

  return loadingProfile;
}

export function getProfile() {
  return profile;
}

export async function updateProfile(patch) {
  const user = currentUser();
  if (!user) throw new Error('You must be signed in.');
  const rows = await db.update('profiles', { id: `eq.${user.id}` }, patch);
  profile = Array.isArray(rows) && rows.length ? rows[0] : { ...profile, ...patch };
  return profile;
}

export async function login(email, password) {
  const session = await supabaseSignIn(email, password);
  await loadProfile(true);
  return session;
}

export async function register(email, password, fullName) {
  return supabaseSignUp(email, password, {
    fullName,
    redirectTo: `${window.location.origin}/login.html?confirmed=1`,
  });
}

export async function sendPasswordReset(email) {
  return requestPasswordReset(email, `${window.location.origin}/reset-password.html`);
}

export async function changePassword(newPassword) {
  return updatePassword(newPassword);
}

/**
 * Requests an email change through Supabase Auth. Depending on the project's
 * settings Supabase emails a confirmation link; the address only changes after
 * that link is used.
 */
export async function changeEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized)) {
    throw new Error('Enter a valid email address.');
  }
  if (normalized === (currentUser()?.email || '').toLowerCase()) {
    throw new Error('That is already your email address.');
  }
  await updateUser({ email: normalized });
  return {
    message: 'Confirmation sent. Your email changes after you open the link Supabase emails you.',
  };
}

export async function logout() {
  await supabaseSignOut();
  profile = null;
  // Clear any cached view data so a second user cannot see the previous session.
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
}

export function onAuthChange(callback) {
  return onAuthStateChange(callback);
}

/** Redirects to login when there is no session. Returns true when allowed. */
export function requireAuth() {
  if (currentSession()) return true;
  const next = `${window.location.pathname}${window.location.search}`;
  window.location.replace(`/login.html?next=${encodeURIComponent(next)}`);
  return false;
}

/** Only allow same-origin, path-like redirect targets after login. */
export function safeNextPath(value, fallback = '/home') {
  if (typeof value !== 'string') return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  return value;
}
