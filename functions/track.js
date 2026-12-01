"use strict";
// trackOptimizationEvent request handler; db/FieldValue injected for testing.
const { MAX_EVENTS_PER_USER_PER_DAY, bodyTooLarge, validateEvent, buildCounters } = require("./validate");

class HttpError extends Error {
  constructor(status, body) { super(body.error || "http"); this.status = status; this.body = body; }
}

function createTrackHandler({ db, FieldValue }) {
  return async (req, res) => {
    try {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      if (bodyTooLarge(req)) return res.status(413).json({ error: "Payload too large" });

      const v = validateEvent(req.body);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const e = v.event;

      const eventRef = db.collection("optimizationEvents").doc(e.eventId);
      const userRef = db.collection("users").doc(e.userId);
      const dailyRef = db.collection("dailyUserStats").doc(`${e.userId}_${e.date}`);
      const monthlyRef = db.collection("monthlyUserStats").doc(`${e.userId}_${e.month}`);
      const inc = (n) => FieldValue.increment(n);

      const result = await db.runTransaction(async (tx) => {
        // All reads first (Firestore requirement).
        const [eventSnap, userSnap, dailySnap] = await Promise.all([
          tx.get(eventRef), tx.get(userRef), tx.get(dailyRef)
        ]);
        if (eventSnap.exists) return { duplicate: true };

        const daily = dailySnap.exists ? dailySnap.data() : {};
        const used = Math.max(daily.eventCount ?? 0, daily.promptsOptimized ?? 0);
        if (used >= MAX_EVENTS_PER_USER_PER_DAY) throw new HttpError(429, { error: "Daily event limit reached" });

        tx.create(eventRef, { ...e, receivedAt: FieldValue.serverTimestamp() });

        const user = {
          userId: e.userId,
          lastActiveAt: FieldValue.serverTimestamp()
        };
        if (e.extensionVersion) user.extensionVersion = e.extensionVersion;
        if (e.appVersion) user.appVersion = e.appVersion;
        if (!userSnap.exists) user.createdAt = FieldValue.serverTimestamp();
        tx.set(userRef, user, { merge: true });

        const counters = buildCounters(e, inc);
        const totals = (periodKey, periodVal) => ({
          userId: e.userId,
          [periodKey]: periodVal,
          eventCount: inc(1),
          promptsOptimized: inc(e.action === "optimize" ? 1 : 0),
          originalTokens: inc(e.originalTokens),
          optimizedTokens: inc(e.optimizedTokens),
          tokensSaved: inc(e.tokensSaved),
          lastEventAt: e.timestamp,
          ...counters
        });
        tx.set(dailyRef, totals("date", e.date), { merge: true });
        tx.set(monthlyRef, totals("month", e.month), { merge: true });
        return { duplicate: false };
      });

      return res.status(200).json(result.duplicate ? { success: true, duplicate: true } : { success: true });
    } catch (error) {
      if (error instanceof HttpError) return res.status(error.status).json(error.body);
      console.error("trackOptimizationEvent failed:", error && error.code, error && error.message);
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}

module.exports = { createTrackHandler };
