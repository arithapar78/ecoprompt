"use strict";
// Minimal in-memory Firestore double: transactions (get/create/set merge),
// FieldValue.increment / serverTimestamp, deep merge of nested maps. Behaves
// like Firestore for the operations track.js uses. Not a substitute for the
// emulator (see README).
const INC = Symbol("inc");
const TS = Symbol("ts");

const FieldValue = {
  increment: (n) => ({ [INC]: n }),
  serverTimestamp: () => ({ [TS]: true })
};

function apply(existing, patch) {
  const out = { ...(existing || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && v[INC] !== undefined) out[k] = (typeof out[k] === "number" ? out[k] : 0) + v[INC];
    else if (v && typeof v === "object" && v[TS]) out[k] = "SERVER_TS";
    else if (v && typeof v === "object" && !Array.isArray(v)) out[k] = apply(out[k], v);
    else out[k] = v;
  }
  return out;
}

function createDb() {
  const store = new Map(); // "col/id" -> data
  const ref = (col, id) => ({ path: `${col}/${id}` });
  const db = {
    store,
    collection: (col) => ({ doc: (id) => ref(col, id) }),
    async runTransaction(fn) {
      const staged = [];
      const tx = {
        async get(r) {
          const d = store.get(r.path);
          return { exists: d !== undefined, data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined) };
        },
        create(r, data) { staged.push(["create", r, data]); },
        set(r, data, opts) { staged.push(["set", r, data, opts]); }
      };
      const result = await fn(tx);
      for (const [op, r, data, opts] of staged) {
        if (op === "create") {
          if (store.has(r.path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
          store.set(r.path, apply({}, data));
        } else store.set(r.path, opts && opts.merge ? apply(store.get(r.path), data) : apply({}, data));
      }
      return result;
    }
  };
  return db;
}

function mockRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

module.exports = { createDb, FieldValue, mockRes };
