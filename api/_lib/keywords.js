/**
 * Comment keyword matching — the core business rule of InstaFlow.
 *
 * Rules:
 *   exact            comment must equal one keyword (case-sensitive)
 *   case_insensitive comment must equal one keyword (case-insensitive)
 *   any              comment contains at least one keyword (case-insensitive)
 *   all              comment contains every keyword (case-insensitive)
 *
 * Matching is performed on trimmed, whitespace-collapsed comment text. Unicode
 * is normalized so visually identical text matches reliably.
 */

export function normalizeCommentText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKeyword(keyword, caseSensitive) {
  const value = normalizeCommentText(keyword);
  return caseSensitive ? value : value.toLowerCase();
}

/**
 * @returns {{matched: boolean, matchedKeywords: string[], rule: string}}
 */
export function matchComment(commentText, keywords, matchingRule = 'any') {
  const rule = String(matchingRule || 'any');
  const list = Array.isArray(keywords)
    ? keywords.map((k) => String(k ?? '')).filter((k) => normalizeCommentText(k).length > 0)
    : [];

  const text = normalizeCommentText(commentText);
  if (!text || !list.length) return { matched: false, matchedKeywords: [], rule };

  if (rule === 'exact' || rule === 'case_insensitive') {
    const caseSensitive = rule === 'exact';
    const haystack = caseSensitive ? text : text.toLowerCase();
    const matchedKeywords = list.filter((keyword) => normalizeKeyword(keyword, caseSensitive) === haystack);
    return { matched: matchedKeywords.length > 0, matchedKeywords, rule };
  }

  if (rule === 'all') {
    const lowerText = text.toLowerCase();
    const matchedKeywords = list.filter((keyword) => lowerText.includes(normalizeKeyword(keyword, false)));
    return { matched: matchedKeywords.length === list.length, matchedKeywords, rule };
  }

  // 'any' (default)
  const lowerText = text.toLowerCase();
  const matchedKeywords = list.filter((keyword) => lowerText.includes(normalizeKeyword(keyword, false)));
  return { matched: matchedKeywords.length > 0, matchedKeywords, rule };
}

/** Picks the first active automation (newest wins) that matches this comment. */
export function selectMatchingAutomation(commentText, automations) {
  const candidates = (Array.isArray(automations) ? automations : []).filter(
    (automation) => automation && automation.is_active !== false
  );
  for (const automation of candidates) {
    const result = matchComment(commentText, automation.keywords, automation.matching_rule);
    if (result.matched) return { automation, ...result };
  }
  return null;
}
