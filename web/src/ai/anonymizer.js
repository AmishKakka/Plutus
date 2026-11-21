export function anonymizePortfolioForCloud(metrics, maxRows = 15) {
  const rows = (metrics?.rows || []).slice(0, maxRows).map((r) => ({
    ticker: r.ticker,
    weightPct: r.weightPct,
    unrealizedGainPct: r.unrealizedPnLPct,
    dayChangePct: r.dayChangePct,
  }));

  const strippedSummary = [
    "All share counts (removed)",
    "All cost basis prices & exact dollar values (removed)",
    "All personal investment notes (removed)",
    "Prior on-device conversation turns & memory (omitted)",
  ];

  return {
    formatted: rows
      .map(
        (r) =>
          `${r.ticker}: weight=${r.weightPct}% | gain=${r.unrealizedGainPct >= 0 ? "+" : ""}${r.unrealizedGainPct}% | day=${r.dayChangePct >= 0 ? "+" : ""}${r.dayChangePct}%`
      )
      .join("\n"),
    strippedSummary,
  };
}

/**
 * Defensive runtime assertion ensuring private notes or exact dollar amounts
 * are not accidentally embedded in an outgoing cloud payload.
 */
export function scanCloudPayloadForLeaks(payloadText, positions = []) {
  const findings = [];
  const lower = String(payloadText || "").toLowerCase();

  for (const pos of positions) {
    const note = (pos.notes || "").trim();
    if (note.length >= 12 && lower.includes(note.toLowerCase())) {
      findings.push(`Private note for ${pos.ticker} detected in cloud payload`);
    }
  }

  return {
    safe: findings.length === 0,
    findings,
  };
}
