/** A deliberately tiny observable store: no framework, no memory churn. */

const initialState = {
  user: null,
  profile: null,
  account: null,
  accountConnection: null,
  accountChecked: false,
  unreadNotifications: 0,
  automationsSummary: { total: 0, active: 0 },
  theme: 'system',
};

let state = { ...initialState };
const listeners = new Set();

export function getState() {
  return state;
}

export function setState(patch) {
  const next = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...next };
  for (const listener of listeners) {
    try {
      listener(state);
    } catch (error) {
      console.error('[state] listener failed:', error);
    }
  }
  return state;
}

/** Raw `/api/instagram/get-account` payload (or null before it loads). */
export function getAccountConnection() {
  return state.accountConnection;
}

/** The connected Instagram account object, or null. */
export function getConnectedAccount() {
  return state.account;
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetState() {
  state = { ...initialState };
  for (const listener of listeners) listener(state);
}
