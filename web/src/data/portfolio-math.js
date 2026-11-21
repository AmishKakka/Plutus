import { DEMO_FALLBACK_QUOTES } from "./demo-portfolio.js";

function round2(n) {
  return Math.round(n * 100) / 100;
}

function roundShares(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export function computePortfolioMetrics(positions, marketMap = {}) {
  const byTicker = new Map();
  for (const pos of positions || []) {
    const ticker = String(pos.ticker || "").trim().toUpperCase();
    const shares = Number(pos.shares) || 0;
    const costBasis = Number(pos.costBasis) || 0;
    if (!ticker || shares <= 0) continue;

    const existing = byTicker.get(ticker);
    if (!existing) {
      byTicker.set(ticker, {
        ticker,
        rawShares: shares,
        rawCostTotal: shares * costBasis,
        notes: String(pos.notes || "").trim(),
      });
    } else {
      existing.rawShares += shares;
      existing.rawCostTotal += shares * costBasis;
      const incoming = String(pos.notes || "").trim();
      if (incoming && !existing.notes.includes(incoming)) {
        existing.notes = existing.notes ? `${existing.notes} · ${incoming}` : incoming;
      }
    }
  }

  const preliminaryRows = [];
  for (const [ticker, agg] of byTicker.entries()) {
    const shares = roundShares(agg.rawShares);
    const costTotal = round2(agg.rawCostTotal);
    const weightedAvgCost = agg.rawShares > 0 ? round2(agg.rawCostTotal / agg.rawShares) : 0;

    const live = marketMap[ticker]?.quote;
    const fallback = DEMO_FALLBACK_QUOTES[ticker];
    const priceSource = live?.price ? "live" : fallback?.price ? "demo-est" : "cost-basis";
    const price = round2(live?.price ?? fallback?.price ?? weightedAvgCost);
    const dayChangePct = round2(live?.dayChangePct ?? fallback?.dayChangePct ?? 0);
    const name = live?.name || fallback?.name || ticker;

    const marketValue = round2(agg.rawShares * price);
    const unrealizedPnL = round2(marketValue - costTotal);
    const unrealizedPnLPct = costTotal > 0 ? round2((unrealizedPnL / costTotal) * 100) : 0;
    const prevValue = dayChangePct !== -100 ? marketValue / (1 + dayChangePct / 100) : marketValue;
    const dayPnL = round2(marketValue - prevValue);

    preliminaryRows.push({
      ticker,
      name,
      shares,
      costBasis: weightedAvgCost,
      notes: agg.notes,
      price,
      priceSource,
      dayChangePct,
      costTotal,
      marketValue,
      unrealizedPnL,
      unrealizedPnLPct,
      dayPnL,
      weightPct: 0,
    });
  }

  const totalValue = round2(preliminaryRows.reduce((s, p) => s + p.marketValue, 0));
  const totalCost = round2(preliminaryRows.reduce((s, p) => s + p.costTotal, 0));
  const totalPnL = round2(totalValue - totalCost);
  const totalPnLPct = totalCost > 0 ? round2((totalPnL / totalCost) * 100) : 0;
  const totalDayPnL = round2(preliminaryRows.reduce((s, p) => s + p.dayPnL, 0));
  const prevTotal = totalValue - totalDayPnL;
  const totalDayPnLPct = prevTotal > 0 ? round2((totalDayPnL / prevTotal) * 100) : 0;

  const rows = preliminaryRows
    .map((p) => ({
      ...p,
      weightPct: totalValue > 0 ? round2((p.marketValue / totalValue) * 100) : 0,
    }))
    .sort((a, b) => b.marketValue - a.marketValue);

  return {
    rows,
    totals: {
      positionCount: rows.length,
      totalValue,
      totalCost,
      totalPnL,
      totalPnLPct,
      totalDayPnL,
      totalDayPnLPct,
    },
  };
}

/**
 * Formats compact, explicitly labeled portfolio lines for on-device Nano prompts.
 */
export function formatPortfolioForNano(metrics, maxRows = 15) {
  const { rows, totals } = metrics;
  const header =
    `PORTFOLIO TOTALS (JS-verified): Total Value=$${totals.totalValue.toLocaleString()} | ` +
    `Cost=$${totals.totalCost.toLocaleString()} | ` +
    `Unrealized P&L=${totals.totalPnL >= 0 ? "+" : "-"}$${Math.abs(totals.totalPnL).toLocaleString()} (${totals.totalPnLPct >= 0 ? "+" : ""}${totals.totalPnLPct}%) | ` +
    `Today=${totals.totalDayPnL >= 0 ? "+" : "-"}$${Math.abs(totals.totalDayPnL).toLocaleString()} (${totals.totalDayPnLPct >= 0 ? "+" : ""}${totals.totalDayPnLPct}%) | ` +
    `Holdings=${totals.positionCount}`;

  const lines = rows.slice(0, maxRows).map((r) => {
    const pnlSign = r.unrealizedPnL >= 0 ? "+" : "-";
    const daySign = r.dayChangePct >= 0 ? "+" : "";
    const flags = [];
    if (r.weightPct >= 15) flags.push("CONCENTRATION>=15%");
    const notePart = r.notes ? ` | private_note="${r.notes.slice(0, 110)}"` : "";
    const flagPart = flags.length ? ` | flags=[${flags.join(",")}]` : "";
    return `${r.ticker}: weight=${r.weightPct}% | shares=${r.shares} | avg_cost=$${r.costBasis} | price=$${r.price} | val=$${r.marketValue} | pnl=${pnlSign}$${Math.abs(r.unrealizedPnL)} (${pnlSign}${Math.abs(r.unrealizedPnLPct)}%) | day=${daySign}${r.dayChangePct}%${flagPart}${notePart}`;
  });

  return `${header}\n${lines.join("\n")}`;
}

export function formatNewsForPrompt(marketMap, tickers, maxHeadlinesTotal = 8) {
  const items = [];
  for (const ticker of tickers) {
    const news = marketMap[ticker]?.news || [];
    for (const n of news.slice(0, 2)) {
      items.push(`${ticker}: ${n.title} — ${n.snippet.slice(0, 160)}`);
      if (items.length >= maxHeadlinesTotal) break;
    }
    if (items.length >= maxHeadlinesTotal) break;
  }
  return items.length ? items.join("\n") : "No fresh public headlines loaded yet (click Refresh Live Market Data).";
}

export function fmtUsd(n) {
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtPct(n) {
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}
