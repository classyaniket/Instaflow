/**
 * POST /api/automations/create
 * Creates an automation. Drafts may be incomplete (name + media only); an
 * active automation must have keywords, a matching rule and reply text.
 *
 * Dispatched by api/automations/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest, conflict } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { readJsonBody } from '../../http.js';
import {
  validateAutomationInput,
  assertActivatable,
  normalizeKeywords,
  normalizeMatchingRule,
  cleanText,
  LIMITS,
  ValidationError,
} from '../../validation.js';
import { graphGet } from '../../meta.js';
import { insert, count } from '../../supabase.js';

const MAX_AUTOMATIONS_PER_USER = 200;

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `automation-create:${user.id}`, max: 30, windowSeconds: 60 });

    const body = await readJsonBody(req);
    const wantsActive = body.is_active === true;

    let input;
    try {
      if (wantsActive) {
        input = validateAutomationInput(body, { partial: false });
      } else {
        // Draft: only name + media are mandatory.
        input = validateAutomationInput(body, { partial: true });
        input.name = cleanText(body.name, { max: LIMITS.name });
        input.media_id = String(body.media_id || '').trim();
        if (!/^[0-9]{5,32}$/.test(input.media_id)) {
          throw new ValidationError('Choose an Instagram media item.', { media_id: 'Required.' });
        }
        if (Array.isArray(body.keywords)) input.keywords = normalizeKeywords(body.keywords);
        if (body.matching_rule) input.matching_rule = normalizeMatchingRule(body.matching_rule);
        input.is_active = false;
      }
    } catch (error) {
      if (error instanceof ValidationError) throw badRequest(error.message, { fields: error.fields });
      throw error;
    }

    if (wantsActive) assertActivatable(input);

    const account = await requireInstagramAccount(user.id);

    const existing = await count('automations', { user_id: `eq.${user.id}` });
    if (existing >= MAX_AUTOMATIONS_PER_USER) {
      throw conflict(`You have reached the limit of ${MAX_AUTOMATIONS_PER_USER} automations.`, {
        limit: MAX_AUTOMATIONS_PER_USER,
      });
    }

    // Verify the media belongs to this connected account. Instagram's own
    // permissions decide this; we never trust a media id from the browser.
    let media;
    try {
      media = await graphGet(encodeURIComponent(input.media_id), {
        accessToken: account.accessToken,
        mode: account.api_mode,
        query: { fields: 'id,media_type,media_product_type,permalink,thumbnail_url,media_url' },
      });
    } catch (error) {
      throw badRequest(error.userMessage || 'That Instagram media could not be verified.', {
        fields: { media_id: 'Choose media from your connected account.' },
      });
    }
    if (String(media.id) !== String(input.media_id)) {
      throw badRequest('That Instagram media could not be verified.', {
        fields: { media_id: 'Choose media from your connected account.' },
      });
    }

    const row = {
      user_id: user.id,
      instagram_account_id: account.id,
      media_id: String(input.media_id),
      media_permalink: media.permalink || null,
      media_thumbnail_url: media.thumbnail_url || media.media_url || null,
      media_type: media.media_product_type || media.media_type || null,
      name: input.name,
      keywords: input.keywords || [],
      matching_rule: input.matching_rule || 'any',
      reply_text: input.reply_text || '',
      resource_url: input.resource_url ?? null,
      is_active: Boolean(input.is_active),
    };

    const [created] = await insert('automations', row);
    sendOk(res, { automation: created }, 201);
  },
});
