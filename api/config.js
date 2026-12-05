/**
 * GET /api/config
 * Public runtime configuration for the browser: only browser-safe values.
 *
 * SUPABASE_PUBLISHABLE_KEY is public by design — Row Level Security (see
 * database/policies.sql) is what protects the data. SUPABASE_SECRET_KEY never
 * appears in any response from any endpoint.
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
      appEnv: process.env.APP_ENV || process.env.NODE_ENV || 'development',
    };

    if (status.configured) {
      const env = getEnv();
      publicValues = {
        supabaseUrl: env.supabaseUrl,
        supabasePublishableKey: env.supabasePublishableKey,
        appEnv: env.appEnv,
      };
    }

    sendOk(res, {
      ...publicValues,
      appVersion: '1.0.0',
      configured: status.configured,
      setupMissing: status.missing,
      setupInvalid: status.invalid,
      // Retired variable names that are still set: { from, to } pairs, names only.
      setupLegacy: status.legacy,
      // Missing names grouped by capability, so the setup screen can explain
      // which part of the deployment is incomplete (Supabase, security, Meta).
      setupGroups: status.groups,
      graphApiVersion: status.graphApiVersion,
      graphApiVersionLabel: status.graphApiVersionLabel,
      // The Graph API version is public information (it appears in request URLs).
      graphHost: 'graph.instagram.com',
    });
  },
});
