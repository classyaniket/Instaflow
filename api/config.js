/**
 * GET /api/config
 * Public runtime configuration for the browser: only browser-safe values.
 * Every secret stays server-side; the publishable key is protected by RLS.
 */

import { createHandler, sendOk } from './_lib/http.js';
import { getConfigStatus, getEnv } from './_lib/env.js';

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const status = getConfigStatus();
    let publicValues = {
      supabaseUrl: null,
      supabasePublishableKey: null,
      // Deprecated alias for browsers still running JavaScript cached by the
      // previous deployment (the service worker serves static JS cache-first).
      // Same public value as supabasePublishableKey; safe to drop once every
      // client has reloaded the current bundle.
      supabaseAnonKey: null,
      appEnv: process.env.APP_ENV || process.env.NODE_ENV || 'development',
    };

    // Only a fully valid configuration is published. A swapped key pair, for
    // example, is reported as invalid instead of leaking the secret key.
    if (status.configured) {
      const env = getEnv();
      publicValues = {
        supabaseUrl: env.supabaseUrl,
        supabasePublishableKey: env.supabasePublishableKey,
        supabaseAnonKey: env.supabasePublishableKey,
        appEnv: env.appEnv,
      };
    }

    sendOk(res, {
      ...publicValues,
      appVersion: '1.0.0',
      configured: status.configured,
      setupMissing: status.missing,
      setupInvalid: status.invalid,
      graphApiVersion: status.graphApiVersion,
      graphApiVersionLabel: status.graphApiVersionLabel,
      // The Graph API version is public information (it appears in request URLs).
      graphHost: 'graph.instagram.com',
    });
  },
});
