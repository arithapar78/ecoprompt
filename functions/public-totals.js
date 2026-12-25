"use strict";
// getPublicTotals request handler; db injected for testing.
// Public, so it returns combined numbers only: no user IDs or labels, no user count.
// A day, month, app or action is listed only when at least MIN_PEOPLE random IDs saved
// tokens in it, so no bar shows one person. learntav.com's EcoPrompt privacy page
// promises this: change both together.
const { splitByPlatform, splitByAction, sliceForPlatform, savingsEstimate } = require("./stats");

const CACHE_MS = 60 * 60 * 1000;
const MIN_PEOPLE = 3;
const DAYS = 31;
const MONTHS = 12;

function createGroups() {
  const groups = new Map(); // name -> { people: Set, prompts, tokensSaved }
  return {
    add(name, userId, slice) {
      if (!name || !userId || !(slice.tokensSaved > 0)) return;
      if (!groups.has(name)) groups.set(name, { people: new Set(), prompts: 0, tokensSaved: 0 });
      const g = groups.get(name);
      g.people.add(userId);
      g.prompts += slice.events;
      g.tokensSaved += slice.tokensSaved;
    },
    // Sorted by name, which is also by date.
    list: () => [...groups]
      .filter(([, g]) => g.people.size >= MIN_PEOPLE)
      .map(([name, g]) => ({ name, prompts: g.prompts, tokensSaved: g.tokensSaved }))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
  };
}

async function readTotals(db, now) {
  // Dates come from the apps, so ignore any that are out of range.
  const today = new Date(now).toISOString().slice(0, 10);
  const firstDay = new Date(now - (DAYS - 1) * 864e5).toISOString().slice(0, 10);
  const [monthly, daily] = await Promise.all([
    db.collection("monthlyUserStats").get(),
    db.collection("dailyUserStats").where("date", ">=", firstDay).where("date", "<=", today).get()
  ]);

  const t = { prompts: 0, originalTokens: 0, tokensSaved: 0 };
  const months = createGroups(), days = createGroups(), platforms = createGroups(), actions = createGroups();
  for (const snap of monthly.docs) {
    const d = snap.data();
    const s = sliceForPlatform(d, null);
    t.prompts += s.events; // Optimize and Insert, the same events tokensSaved adds up
    t.originalTokens += s.originalTokens;
    t.tokensSaved += s.tokensSaved;
    if (d.month <= today.slice(0, 7)) months.add(d.month, d.userId, s);
    for (const [name, slice] of Object.entries(splitByPlatform(d))) platforms.add(name, d.userId, slice);
    for (const [name, slice] of Object.entries(splitByAction(d))) actions.add(name, d.userId, slice);
  }
  for (const snap of daily.docs) {
    const d = snap.data();
    days.add(d.date, d.userId, sliceForPlatform(d, null));
  }
  return {
    ...t,
    ...savingsEstimate(t.tokensSaved),
    minPeople: MIN_PEOPLE,
    days: days.list(),
    months: months.list().slice(-MONTHS),
    platforms: platforms.list(),
    actions: actions.list()
  };
}

function createPublicTotalsHandler({ db, now = Date.now }) {
  // One database read an hour per instance, however many people open the page.
  let cached = null; // { at, totals: Promise }
  return async (req, res) => {
    if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
    if (!cached || now() - cached.at >= CACHE_MS) cached = { at: now(), totals: readTotals(db, now()) };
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

module.exports = { createPublicTotalsHandler, CACHE_MS, MIN_PEOPLE };
