// lib/token-counter.js
// Simple token estimation: 1 token = 4 characters, Math.ceil(chars / 4), 0 for empty text.
// This is the ONLY token counter in the extension (popup, analytics events). The desktop
// app vendors this file unchanged. It is an estimate, not a real tokenizer.
// COUNTER_VERSION is sent with analytics events: 1 = old estimate (max of chars/4 and
// words*1.3), 2 = this formula.

const CHARS_PER_TOKEN = 4;
const COUNTER_VERSION = 2;

/**
 * Count tokens for a string.
 * @param {string} text
 * @returns {number} token count (always >= 0)
 */
function countTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Return token stats for an original and optimized prompt pair.
 * @param {string} original
 * @param {string} optimized
 * @returns {{ original: number, optimized: number, saved: number }}
 */
function getTokenStats(original, optimized) {
  const originalTokens = countTokens(original);
  const optimizedTokens = countTokens(optimized);
  return {
    original: originalTokens,
    optimized: optimizedTokens,
    saved: Math.max(0, originalTokens - optimizedTokens),
  };
}
