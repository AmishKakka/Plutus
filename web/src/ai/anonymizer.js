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
 * Defensive runtime assertion ensuring exact cost basis or share count strings
 * are not accidentally embedded in an outgoing anonymized cloud payload.
 */
export function scanCloudPayloadForLeaks(payloadText, positions = []) {
  const findings = [];
  const text = String(payloadText || "");

  for (const pos of positions) {
    if (pos.costBasis && text.includes(`avg_cost=$${pos.costBasis}`)) {
      findings.push(`Exact cost basis for ${pos.ticker} detected in cloud payload`);
    }
    if (pos.shares && text.includes(`shares=${pos.shares}`)) {
      findings.push(`Exact share count for ${pos.ticker} detected in cloud payload`);
    }
  }

  return {
    safe: findings.length === 0,
    findings,
  };
}
