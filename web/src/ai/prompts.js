import { getActiveConfig } from "../firebase.js";

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function formatStatementGroup(label, groupObj) {
  if (!groupObj || typeof groupObj !== "object") return "";
  const lines = Object.entries(groupObj)
    .map(([metric, pts]) => {
      if (!Array.isArray(pts) || !pts.length) return null;
      const vals = pts.map((p) => `${p.asOfDate}: ${p.formatted}`).join(" -> ");
      return `  - ${metric}: ${vals}`;
    })
    .filter(Boolean);
  return lines.length ? `${label}:\n${lines.join("\n")}` : "";
}

function formatFinancialStatementsForPrompt(stmts) {
  if (!stmts) return "Financial statements unavailable for this ticker.";
  const parts = [
    formatStatementGroup("Income Statement", stmts.incomeStatement),
    formatStatementGroup("Balance Sheet", stmts.balanceSheet),
    formatStatementGroup("Cash Flow Statement", stmts.cashFlow),
    stmts.earningsDates?.length
      ? `Earnings Dates: ${stmts.earningsDates.join(", ")}`
      : "",
  ].filter(Boolean);
  return parts.length ? parts.join("\n") : "Financial statements unavailable for this ticker.";
}

function formatOutlookForPrompt(outlook) {
  if (!outlook) return "Analyst outlook unavailable for this ticker.";
  const lines = [];
  if (outlook.sector || outlook.industry) {
    lines.push(`Sector / Industry: ${outlook.sector || "?"} / ${outlook.industry || "?"}`);
  }
  const rec = outlook.recommendationsSummary;
  if (rec) {
    lines.push(
      `Analyst Consensus (${rec.recommendationKey || "n/a"}): StrongBuy=${rec.strongBuy ?? 0}, Buy=${rec.buy ?? 0}, Hold=${rec.hold ?? 0}, Sell=${rec.sell ?? 0}, StrongSell=${rec.strongSell ?? 0}`
    );
  }
  const pt = outlook.priceTargets;
  if (pt) {
    lines.push(
      `Analyst Price Targets (${pt.analystCount ?? "?"} analysts): Mean=$${pt.targetMean ?? "?"}, Median=$${pt.targetMedian ?? "?"}, High=$${pt.targetHigh ?? "?"}, Low=$${pt.targetLow ?? "?"}`
    );
  }
  const g = outlook.growthEstimates;
  if (g) {
    const metrics = [
      g.revenueGrowthPct != null ? `RevGrowth=${g.revenueGrowthPct}%` : null,
      g.earningsGrowthPct != null ? `EarningsGrowth=${g.earningsGrowthPct}%` : null,
      g.operatingMarginPct != null ? `OpMargin=${g.operatingMarginPct}%` : null,
      g.profitMarginPct != null ? `ProfitMargin=${g.profitMarginPct}%` : null,
      g.returnOnEquityPct != null ? `ROE=${g.returnOnEquityPct}%` : null,
      g.forwardPE != null ? `FwdP/E=${g.forwardPE}` : null,
      g.pegRatio != null ? `PEG=${g.pegRatio}` : null,
    ].filter(Boolean);
    if (metrics.length) lines.push(`Margins & Valuation: ${metrics.join(" | ")}`);
    if (g.periodGrowth?.length) {
      lines.push(
        `EPS Growth Estimates: ${g.periodGrowth.map((p) => `${p.period}=${p.epsGrowth || "?"}`).join(", ")}`
      );
    }
  }
  if (outlook.revenueEstimates?.length) {
    lines.push(
      `Revenue Estimates: ${outlook.revenueEstimates
        .map((r) => `${r.period}: avg=${r.avg || "?"} (growth=${r.growth || "?"})`)
        .join(" | ")}`
    );
  }
  return lines.length ? lines.join("\n") : "Analyst outlook unavailable for this ticker.";
}

const MAX_NANO_PROMPT_CHARS = 6800;

export function buildPrivateChatPrompt({
  portfolioText,
  marketNewsText,
  memo,
  recentTurns,
  question,
  cfg = getActiveConfig(),
}) {
  const sys = cfg.private_chat_system_prompt;

  const recentBlock = (recentTurns || [])
    .slice(-4)
    .map((t) => `${t.role === "user" ? "User" : "Plutus"}: ${t.text.slice(0, 380)}`)
    .join("\n");

  let newsSection = marketNewsText ? `PUBLIC MARKET HEADLINES:\n${marketNewsText}` : "";
  let memoSection = memo ? `CONVERSATION MEMORY (older turns summary):\n${memo}` : "";

  const assemble = () =>
    [
      `SYSTEM (Today's Date: ${todayIso()}):\n${sys}`,
      `PRIVATE PORTFOLIO (stays 100% on-device):\n${portfolioText}`,
      newsSection,
      memoSection,
      recentBlock ? `RECENT TURNS:\n${recentBlock}` : "",
      `USER QUESTION:\n${question}`,
      `INSTRUCTIONS: Answer directly using ONLY the JS-verified numbers above. Do not recalculate or invent figures. If a note mentions a target threshold (e.g. ">18%"), distinguish it clearly from the actual weight=. If any headline or quote date appears stale relative to ${todayIso()}, note it briefly. Keep response crisp (max 5 bullets) + 1-line educational disclaimer.`,
    ]
      .filter(Boolean)
      .join("\n\n");

  // Trim news first, then memo if approaching Nano's context budget
  let prompt = assemble();
  if (prompt.length > MAX_NANO_PROMPT_CHARS && newsSection) {
    newsSection = `PUBLIC MARKET HEADLINES (trimmed):\n${marketNewsText.slice(0, 600)}`;
    prompt = assemble();
  }
  if (prompt.length > MAX_NANO_PROMPT_CHARS && memoSection) {
    memoSection = `CONVERSATION MEMORY:\n${memo.slice(0, 350)}`;
    prompt = assemble();
  }

  return prompt;
}

export function buildAnonymizedCloudChatPrompt({
  anonymizedText,
  marketNewsText,
  question,
}) {
  return [
    `SYSTEM (Today's Date: ${todayIso()}):\nYou are Plutus running in user-approved ANONYMIZED cloud fallback mode. The user's share counts, dollar amounts, cost basis, private notes, and prior local conversation turns were stripped locally before reaching you. Reason ONLY over the relative weights (%), percentage gains, and public headlines provided. Never ask for or invent dollar figures. Provide 3-5 clear bullet points and end with a 1-line educational disclaimer (not financial advice).`,
    `ANONYMIZED PORTFOLIO WEIGHTS (% ONLY, NO DOLLARS OR NOTES):\n${anonymizedText}`,
    marketNewsText ? `PUBLIC MARKET HEADLINES:\n${marketNewsText}` : "",
    `USER QUESTION:\n${question}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildCloudChatPrompt({ question, marketNewsText = "" }) {
  return [
    `SYSTEM (Today's Date: ${todayIso()}):\nYou are Plutus Educational Assistant answering a PUBLIC-ONLY question (no personal portfolio data attached). Use ONLY accurate financial principles and the public market context below. Be accurate, concise (3-4 bullets), and end with a 1-line educational disclaimer.`,
    marketNewsText ? `PUBLIC MARKET CONTEXT:\n${marketNewsText}` : "",
    `QUESTION:\n${question}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildDeepDivePrompt(researchContext, cfg = getActiveConfig()) {
  const quoteLine = researchContext.quote
    ? `${researchContext.quote.ticker} (${researchContext.quote.name}) | Price=$${researchContext.quote.price} | Day=${researchContext.quote.dayChangePct}% | 52W Range=$${researchContext.quote.fiftyTwoWeekLow ?? "?"}-$${researchContext.quote.fiftyTwoWeekHigh ?? "?"} | 6M Return=${researchContext.fundamentals?.sixMonthReturnPct ?? "?"}%`
    : `${researchContext.ticker} (quote unavailable)`;

  const formatArticles = (list) =>
    (list || [])
      .map(
        (a, i) =>
          `[${i + 1}] (score=${a.score ?? "n/a"}, published=${a.publishedDate || "recent"}) ${a.title} (${a.source || "web"})\nURL: ${a.url}\nSnippet: ${a.snippet}`
      )
      .join("\n\n");

  const companyNewsBlock = formatArticles(researchContext.articles);
  const sectorNewsBlock = formatArticles(researchContext.sectorArticles);

  return [
    `SYSTEM (Today's Date: ${todayIso()}):\n${cfg.deep_dive_system_prompt}\nDate-awareness rule: If any financial statement period, earnings date, or news article date appears behind ${todayIso()}, acknowledge that timeframe gracefully while still synthesizing the strongest factual insights from the evidence.`,
    `1. PUBLIC MARKET SNAPSHOT (Yahoo Finance):\n${quoteLine}`,
    `2. FINANCIAL STATEMENTS & EARNINGS CALENDAR (Yahoo Finance):\n${formatFinancialStatementsForPrompt(researchContext.financialStatements)}`,
    `3. ANALYST OUTLOOK, CONSENSUS & ESTIMATES (Yahoo Finance):\n${formatOutlookForPrompt(researchContext.outlook)}`,
    `4. RECENT COMPANY NEWS (Tavily NewsAgent · monthly, ranked by relevance score):\n${companyNewsBlock || "No recent company articles returned."}`,
    `5. SECTOR & INDUSTRY OUTLOOK NEWS (Tavily SectorAgent · monthly):\n${sectorNewsBlock || "No sector articles returned."}`,
    `TASK: Synthesize all 5 evidence pillars into a structured JSON Deep Dive report for ${researchContext.ticker} matching the required schema. Ground bull/bear/risk/catalyst points in concrete numbers (revenue, FCF, margins, price targets, consensus, news catalysts) from the evidence above.`,
  ].join("\n\n");
}

export function buildMemoCompressionPrompt({ previousMemo, turnsToCompress }) {
  const transcript = turnsToCompress
    .map((t) => `${t.role === "user" ? "User" : "Plutus"}: ${t.text.slice(0, 300)}`)
    .join("\n");

  return [
    "Compress the conversation below into a factual memory note of AT MOST 90 words. Keep only user goals, tickers discussed, constraints mentioned, and open follow-ups. No filler.",
    previousMemo ? `Existing memory:\n${previousMemo}` : "",
    `Turns to fold in:\n${transcript}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}