/**
 * Local-first IndexedDB storage scoped per Firebase UID (`plutus-${uid}`).
 * Sensitive portfolio positions, cost basis, private notes, chat history,
 * conversation memory, and telemetry NEVER leave this browser.
 */

const DB_VERSION = 1;

function dbName(uid) {
  return `plutus-${uid || "guest"}`;
}

function openUserDb(uid) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(uid), DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("positions")) {
        db.createObjectStore("positions", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("chat")) {
        const chatStore = db.createObjectStore("chat", { keyPath: "id" });
        chatStore.createIndex("timestamp", "timestamp");
      }
      if (!db.objectStoreNames.contains("memo")) {
        db.createObjectStore("memo", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("telemetry")) {
        const telStore = db.createObjectStore("telemetry", { keyPath: "id" });
        telStore.createIndex("timestamp", "timestamp");
      }
      if (!db.objectStoreNames.contains("marketCache")) {
        db.createObjectStore("marketCache", { keyPath: "ticker" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(uid, storeName, mode, fn) {
  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = fn(store);
    } catch (err) {
      db.close();
      reject(err);
      return;
    }
    tx.oncomplete = () => {
      db.close();
      resolve(result && typeof result === "object" && "result" in result ? result.result : result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

function newId(prefix = "id") {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function roundShares(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function cleanTicker(t) {
  return String(t || "").trim().toUpperCase();
}

function mergeNotes(existingNote, incomingNote) {
  const parts = [];
  for (const raw of [existingNote, incomingNote]) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    for (const seg of trimmed.split(" · ")) {
      const s = seg.trim();
      if (s && !parts.includes(s)) parts.push(s);
    }
  }
  return parts.join(" · ");
}

function mergeHoldingsList(records) {
  const byTicker = new Map();
  for (const raw of records || []) {
    const ticker = cleanTicker(raw.ticker);
    const shares = Number(raw.shares);
    const costBasis = Number(raw.costBasis);
    if (!ticker || !Number.isFinite(shares) || shares <= 0 || !Number.isFinite(costBasis) || costBasis < 0) {
      continue;
    }
    const prev = byTicker.get(ticker);
    if (!prev) {
      byTicker.set(ticker, {
        ticker,
        rawShares: shares,
        rawCostTotal: shares * costBasis,
        notes: String(raw.notes || "").trim(),
        updatedAt: Number(raw.updatedAt) || Date.now(),
      });
    } else {
      prev.rawShares += shares;
      prev.rawCostTotal += shares * costBasis;
      prev.notes = mergeNotes(prev.notes, raw.notes);
      prev.updatedAt = Math.max(prev.updatedAt, Number(raw.updatedAt) || Date.now());
    }
  }

  return Array.from(byTicker.values())
    .map((agg) => ({
      id: agg.ticker,
      ticker: agg.ticker,
      shares: roundShares(agg.rawShares),
      costBasis: agg.rawShares > 0 ? round2(agg.rawCostTotal / agg.rawShares) : 0,
      notes: agg.notes,
      updatedAt: agg.updatedAt,
    }))
    .sort((a, b) => a.ticker.localeCompare(b.ticker));
}

// --- Positions (canonical 1 record per ticker, id = ticker) ---
export async function listPositions(uid) {
  const all = (await withStore(uid, "positions", "readonly", (s) => s.getAll())) || [];
  const seen = new Set();
  let needsMigration = false;
  for (const rec of all) {
    const ticker = cleanTicker(rec.ticker);
    if (!ticker || rec.id !== ticker || seen.has(ticker) || "purchaseDate" in rec) {
      needsMigration = true;
      break;
    }
    seen.add(ticker);
  }

  if (!needsMigration) {
    return all.sort((a, b) => a.ticker.localeCompare(b.ticker));
  }

  // Automatically merge legacy multi-lot / pos_* records into single holdings per ticker
  const merged = mergeHoldingsList(all);
  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction("positions", "readwrite");
    const store = tx.objectStore("positions");
    store.clear();
    for (const item of merged) {
      store.put(item);
    }
    tx.oncomplete = () => {
      db.close();
      resolve(merged);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Exact overwrite (used for Set Exact typo correction or direct replacement).
 */
export async function savePosition(uid, pos) {
  const ticker = cleanTicker(pos.ticker);
  const clean = {
    id: ticker,
    ticker,
    shares: roundShares(Number(pos.shares)),
    costBasis: round2(Number(pos.costBasis)),
    notes: String(pos.notes || "").trim(),
    updatedAt: Date.now(),
  };
  await withStore(uid, "positions", "readwrite", (s) => s.put(clean));
  return clean;
}

/**
 * Buy shares of a ticker: if the ticker already exists in IndexedDB, merges using
 * weighted-average cost basis: (oldShares*oldCost + addShares*addCost) / (oldShares + addShares).
 */
export async function buyPosition(uid, { ticker, shares, costBasis, notes, replaceNotes = false }) {
  const sym = cleanTicker(ticker);
  const addShares = Number(shares);
  const addCost = Number(costBasis);
  if (!sym || !Number.isFinite(addShares) || addShares <= 0 || !Number.isFinite(addCost) || addCost <= 0) {
    throw new Error("Ticker, shares (> 0), and price (> 0) are required.");
  }

  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction("positions", "readwrite");
    const store = tx.objectStore("positions");
    const getReq = store.get(sym);
    let outcome = null;

    getReq.onsuccess = () => {
      const existing = getReq.result || null;
      let clean;
      if (existing) {
        const totalShares = existing.shares + addShares;
        const avgCost = (existing.shares * existing.costBasis + addShares * addCost) / totalShares;
        clean = {
          id: sym,
          ticker: sym,
          shares: roundShares(totalShares),
          costBasis: round2(avgCost),
          notes: replaceNotes ? String(notes ?? existing.notes ?? "").trim() : mergeNotes(existing.notes, notes),
          updatedAt: Date.now(),
        };
      } else {
        clean = {
          id: sym,
          ticker: sym,
          shares: roundShares(addShares),
          costBasis: round2(addCost),
          notes: String(notes || "").trim(),
          updatedAt: Date.now(),
        };
      }
      store.put(clean);
      outcome = { position: clean, merged: Boolean(existing) };
    };

    tx.oncomplete = () => {
      db.close();
      resolve(outcome);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Sell shares of an existing holding: subtracts shares while keeping average cost basis unchanged.
 * If remaining shares drop to 0, removes the holding from IndexedDB.
 */
export async function sellPosition(uid, { ticker, shares, notes, replaceNotes = false }) {
  const sym = cleanTicker(ticker);
  const sellShares = Number(shares);
  if (!sym || !Number.isFinite(sellShares) || sellShares <= 0) {
    throw new Error("Shares to sell must be greater than 0.");
  }

  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction("positions", "readwrite");
    const store = tx.objectStore("positions");
    const getReq = store.get(sym);
    let outcome = null;
    let validationErr = null;

    getReq.onsuccess = () => {
      const existing = getReq.result || null;
      if (!existing) {
        validationErr = new Error(`No holding found for ${sym}.`);
        tx.abort();
        return;
      }
      if (sellShares > existing.shares + 1e-6) {
        validationErr = new Error(
          `Cannot sell ${sellShares} shares of ${sym} — you currently hold ${existing.shares}.`
        );
        tx.abort();
        return;
      }

      const remaining = roundShares(existing.shares - sellShares);
      if (remaining <= 1e-6) {
        store.delete(sym);
        outcome = { position: null, removed: true, previous: existing };
      } else {
        const clean = {
          id: sym,
          ticker: sym,
          shares: remaining,
          costBasis: round2(existing.costBasis),
          notes: replaceNotes ? String(notes ?? existing.notes ?? "").trim() : existing.notes || "",
          updatedAt: Date.now(),
        };
        store.put(clean);
        outcome = { position: clean, removed: false, previous: existing };
      }
    };

    tx.oncomplete = () => {
      db.close();
      resolve(outcome);
    };
    tx.onabort = () => {
      db.close();
      reject(validationErr || tx.error || new Error("Sell transaction aborted."));
    };
    tx.onerror = () => {
      db.close();
      reject(validationErr || tx.error);
    };
  });
}

export async function bulkSavePositions(uid, positions, replaceAll = false) {
  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction("positions", "readwrite");
    const store = tx.objectStore("positions");
    let saved = [];

    const writeMerged = (existing) => {
      const combined = replaceAll ? positions : [...existing, ...positions];
      saved = mergeHoldingsList(combined);
      store.clear();
      for (const item of saved) {
        store.put(item);
      }
    };

    if (replaceAll) {
      writeMerged([]);
    } else {
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => writeMerged(getAllReq.result || []);
    }

    tx.oncomplete = () => {
      db.close();
      resolve(saved);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function deletePosition(uid, id) {
  const key = cleanTicker(id);
  await withStore(uid, "positions", "readwrite", (s) => {
    s.delete(key);
    if (key !== id) s.delete(id);
  });
}

// --- Chat & Rolling Memory ---
export async function listChatMessages(uid) {
  const all = await withStore(uid, "chat", "readonly", (s) => s.getAll());
  return (all || []).sort((a, b) => a.timestamp - b.timestamp);
}

export async function appendChatMessage(uid, msg) {
  const record = {
    id: msg.id || newId("msg"),
    role: msg.role,
    text: msg.text,
    meta: msg.meta || null,
    timestamp: msg.timestamp || Date.now(),
  };
  await withStore(uid, "chat", "readwrite", (s) => s.put(record));
  return record;
}

export async function clearChatThread(uid) {
  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["chat", "memo"], "readwrite");
    tx.objectStore("chat").clear();
    tx.objectStore("memo").clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getChatMemo(uid) {
  const rec = await withStore(uid, "memo", "readonly", (s) => s.get("summary"));
  return rec || { key: "summary", text: "", summarizedCount: 0, updatedAt: 0 };
}

export async function saveChatMemo(uid, text, summarizedCount) {
  const rec = {
    key: "summary",
    text: String(text || "").trim(),
    summarizedCount: Number(summarizedCount || 0),
    updatedAt: Date.now(),
  };
  await withStore(uid, "memo", "readwrite", (s) => s.put(rec));
  return rec;
}

// --- Hybrid Telemetry ---
export async function listTelemetry(uid) {
  const all = await withStore(uid, "telemetry", "readonly", (s) => s.getAll());
  return (all || []).sort((a, b) => b.timestamp - a.timestamp);
}

export async function appendTelemetry(uid, entry) {
  const record = {
    id: newId("tel"),
    timestamp: Date.now(),
    ...entry,
  };
  await withStore(uid, "telemetry", "readwrite", (s) => s.put(record));
  return record;
}

export async function clearTelemetry(uid) {
  await withStore(uid, "telemetry", "readwrite", (s) => s.clear());
}

// --- Local Market Cache ---
export async function getLocalMarketMap(uid) {
  const all = await withStore(uid, "marketCache", "readonly", (s) => s.getAll());
  const map = {};
  for (const item of all || []) {
    map[item.ticker] = item;
  }
  return map;
}

export async function saveLocalMarketMap(uid, resultsMap) {
  const db = await openUserDb(uid);
  return new Promise((resolve, reject) => {
    const tx = db.transaction("marketCache", "readwrite");
    const store = tx.objectStore("marketCache");
    for (const [ticker, val] of Object.entries(resultsMap || {})) {
      store.put({ ticker, ...val });
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

// --- Full Local Wipe on Sign-out ---
export function wipeLocalUserData(uid) {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(dbName(uid));
    req.onsuccess = () => resolve(true);
    req.onerror = () => resolve(false);
    req.onblocked = () => resolve(false);
  });
}
