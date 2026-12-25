"use strict";
// getPublicTotals request handler; db injected for testing.
// Public, so it returns all-time combined totals and nothing else: no user IDs or
// labels, no user count, no dates, no platforms.
const { sliceForPlatform, savingsEstimate } = require("./stats");

const CACHE_MS = 60 * 60 * 1000;

async function readTotals(db) {
  const snap = await db.collection("monthlyUserStats").get();
  const t = { prompts: 0, originalTokens: 0, tokensSaved: 0 };
  for (const doc of snap.docs) {
    const s = sliceForPlatform(doc.data(), null);
    t.prompts += s.events; // Optimize and Insert, the same events tokensSaved adds up
    t.originalTokens += s.originalTokens;
    t.tokensSaved += s.tokensSaved;
  }
  return { ...t, ...savingsEstimate(t.tokensSaved) };
}

function createPublicTotalsHandler({ db, now = Date.now }) {
  // One database read an hour per instance, however many people open the page.
  let cached = null; // { at, totals: Promise }
  return async (req, res) => {
    if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
    if (!cached || now() - cached.at >= CACHE_MS) cached = { at: now(), totals: readTotals(db) };
    const mine = cached;
    try {
      const totals = await mine.totals;
      res.set("Cache-Control", "public, max-age=3600");
      return res.status(200).json(totals);
    } catch (error) {
      if (cached === mine) cached = null; // try again on the next visit
      console.error("getPublicTotals failed:", error && error.code, error && error.message);
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}

module.exports = { createPublicTotalsHandler, CACHE_MS };
