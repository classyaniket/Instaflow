/**
 * GET /api/config
 * Public runtime configuration for the browser: only browser-safe values.
 * Every secret stays server-side; the anon key is protected by RLS.
 */

import { createHandler, sendOk } from './_lib/http.js';
import { getConfigStatus, getEnv } from './_lib/env.js';

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const status = getConfigStatus();
    let publicValues = {
      supabaseUrl: null,
      supabaseAnonKey: null,
      appEnv: process.env.APP_ENV || process.env.NODE_ENV || 'development',
    };

    if (status.configured) {
      const env = getEnv();
      publicValues = {
        supabaseUrl: env.supabaseUrl,
        supabaseAnonKey: env.supabaseAnonKey,
        appEnv: env.appEnv,
      };
    }

    sendOk(res, {
      ...publicValues,
      appVersion: '1.0.0',
      configured: status.configured,
      setupMissing: status.missing,
      graphApiVersion: status.graphApiVersion,
      graphApiVersionLabel: status.graphApiVersionLabel,
      // The Graph API version is public information (it appears in request URLs).
      graphHost: 'graph.instagram.com',
    });
  },
});
