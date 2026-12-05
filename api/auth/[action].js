/**
 * /api/auth/:action — ONE Serverless Function for the three auth endpoints.
 *
 *   POST /api/auth/instagram-connect   start Instagram OAuth
 *   GET  /api/auth/instagram-callback  Meta OAuth redirect (registered redirect URI)
 *   POST /api/auth/disconnect          remove the stored Instagram token
 *
 * The URL `/api/auth/instagram-callback` is the OAuth redirect URI registered
 * with Meta, so it must stay exactly as it is. The handlers themselves are
 * unchanged and live in api/_lib/handlers/auth/ (not deployed as functions).
 */

import { createActionRouter } from '../_lib/router.js';
import instagramConnect from '../_lib/handlers/auth/instagram-connect.js';
import instagramCallback from '../_lib/handlers/auth/instagram-callback.js';
import disconnect from '../_lib/handlers/auth/disconnect.js';

/** Public action names, exported for the routing tests. */
export const actions = Object.freeze(['instagram-connect', 'instagram-callback', 'disconnect']);

export default createActionRouter({
  group: 'auth',
  actions: {
    'instagram-connect': instagramConnect,
    'instagram-callback': instagramCallback,
    disconnect,
  },
});
