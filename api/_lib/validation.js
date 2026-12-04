/**
 * Shared input validation. Every value that reaches the database or the
 * Instagram API passes through one of these functions.
 */

export const LIMITS = Object.freeze({
  name: 80,
  keyword: 60,
  keywords: 12,
  replyText: 900, // Meta private-reply text limit is 1000 characters
  messageText: 900,
  resourceUrl: 500,
  mediaId: 64,
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export class ValidationError extends Error {
  constructor(message, fields = {}) {
    super(message);
    this.name = 'ValidationError';
    this.code = 'VALIDATION_ERROR';
    this.fields = fields;
  }
}

export function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Trims, normalizes newlines and strips control characters (not HTML escaping; UI uses textContent). */
export function cleanText(value, { max = 500, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (allowEmpty) return '';
    throw new ValidationError('A required text field is missing.');
  }
  const text = String(value).replace(CONTROL_CHARS, '').replace(/\r\n/g, '\n').trim();
  if (!text && !allowEmpty) throw new ValidationError('A required text field is empty.');
  if (text.length > max) throw new ValidationError(`Text must be ${max} characters or fewer.`);
  return text;
}

export function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

/** Only absolute HTTPS URLs are accepted (blocks javascript:, data:, file:, etc.). */
export function isSafeResourceUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return true; // optional field
  if (value.length > LIMITS.resourceUrl) return false;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:') return false;
    if (!url.hostname.includes('.')) return false;
    return true;
  } catch {
    return false;
  }
}

export function normalizeKeywords(input) {
  if (!Array.isArray(input)) throw new ValidationError('Keywords must be a list.');
  const seen = new Set();
  const keywords = [];
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const keyword = raw.replace(CONTROL_CHARS, '').trim().replace(/\s+/g, ' ');
    if (!keyword) continue;
    if (keyword.length > LIMITS.keyword) {
      throw new ValidationError(`Each keyword must be ${LIMITS.keyword} characters or fewer.`);
    }
    const key = keyword.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    keywords.push(keyword);
  }
  if (!keywords.length) throw new ValidationError('Add at least one comment keyword.');
  if (keywords.length > LIMITS.keywords) {
    throw new ValidationError(`Use at most ${LIMITS.keywords} keywords.`);
  }
  return keywords;
}

export const MATCHING_RULES = Object.freeze(['exact', 'case_insensitive', 'any', 'all']);

export function normalizeMatchingRule(rule) {
  const value = String(rule || '').trim();
  if (!MATCHING_RULES.includes(value)) {
    throw new ValidationError('Choose a valid matching rule.');
  }
  return value;
}

/**
 * Validates an automation create/update payload.
 * `partial` allows updating only the supplied fields.
 */
export function validateAutomationInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object') throw new ValidationError('Invalid automation payload.');
  const output = {};
  const fields = {};

  const has = (key) => Object.prototype.hasOwnProperty.call(input, key);

  if (!partial || has('name')) {
    try {
      output.name = cleanText(input.name, { max: LIMITS.name });
    } catch (error) {
      fields.name = error.message;
    }
  }

  if (!partial || has('media_id')) {
    try {
      output.media_id = cleanText(input.media_id, { max: LIMITS.mediaId });
      if (!/^[0-9]{5,32}$/.test(output.media_id)) {
        throw new ValidationError('Choose a valid Instagram media item.');
      }
    } catch (error) {
      fields.media_id = error.message === 'A required text field is empty.' ? 'Choose an Instagram media item.' : error.message;
    }
  }

  if (!partial || has('keywords')) {
    try {
      output.keywords = normalizeKeywords(input.keywords);
    } catch (error) {
      fields.keywords = error.message;
    }
  }

  if (!partial || has('matching_rule')) {
    try {
      output.matching_rule = normalizeMatchingRule(input.matching_rule);
    } catch (error) {
      fields.matching_rule = error.message;
    }
  }

  if (!partial || has('reply_text')) {
    try {
      output.reply_text = cleanText(input.reply_text, { max: LIMITS.replyText });
    } catch (error) {
      fields.reply_text = error.message;
    }
  }

  if (has('resource_url')) {
    const raw = input.resource_url === null ? '' : String(input.resource_url).trim();
    if (raw && !isSafeResourceUrl(raw)) {
      fields.resource_url = 'Resource link must be a full https:// URL.';
    } else {
      output.resource_url = raw || null;
    }
  } else if (!partial) {
    output.resource_url = null;
  }

  if (has('is_active')) {
    output.is_active = Boolean(input.is_active);
  } else if (!partial) {
    output.is_active = false;
  }

  if (Object.keys(fields).length) {
    throw new ValidationError('Please fix the highlighted fields.', fields);
  }
  return output;
}

/** Rejects automation activation when required content is missing. */
export function assertActivatable(automation) {
  const problems = [];
  if (!automation.name) problems.push('name');
  if (!automation.media_id) problems.push('media_id');
  if (!Array.isArray(automation.keywords) || automation.keywords.length === 0) problems.push('keywords');
  if (!automation.reply_text) problems.push('reply_text');
  if (problems.length) {
    throw new ValidationError('This automation is missing required fields and cannot be activated.', {
      fields: Object.fromEntries(problems.map((field) => [field, 'Required before activation.'])),
    });
  }
  return true;
}
