import {
  NewsItem,
  PricePoint,
  StatementMetricPoint,
  TickerFinancialStatements,
  TickerOutlook,
  TickerQuote,
} from "./cache";

const USER_AGENT = "Mozilla/5.0 (compatible; PlutusResearch/1.0)";

interface YahooSession {
  cookie: string;
  crumb: string;
  fetchedAt: number;
}

let cachedYahooSession: YahooSession | null = null;
let sessionInFlight: Promise<YahooSession> | null = null;
const YAHOO_SESSION_TTL_MS = 20 * 60 * 1000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function finiteOrNull(val: unknown): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return val;
}

function pctOrNull(raw: unknown): number | null {
  const n = finiteOrNull(raw);
  return n === null ? null : round2(n * 100);
}

function rawNum(obj: unknown): number | null {
  if (!obj || typeof obj !== "object") return null;
  return finiteOrNull((obj as { raw?: unknown }).raw);
}

function fmtStr(obj: unknown): string | null {
  if (!obj || typeof obj !== "object") return null;
  const f = (obj as { fmt?: unknown }).fmt;
  return typeof f === "string" && f.length > 0 ? f : null;
}

function trimSnippet(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

async function fetchYahooSession(): Promise<YahooSession> {
  const r1 = await fetch("https://fc.yahoo.com", {
    headers: { "User-Agent": USER_AGENT },
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  const setCookies =
    typeof r1.headers.getSetCookie === "function"
      ? r1.headers.getSetCookie()
      : [r1.headers.get("set-cookie")].filter((v): v is string => Boolean(v));
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");

  const r2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
    headers: {
      "User-Agent": USER_AGENT,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!r2.ok) {
    throw new Error(`Yahoo crumb HTTP ${r2.status}`);
  }
  const crumb = (await r2.text()).trim();
  if (!crumb || crumb.length > 64) {
    throw new Error("Invalid Yahoo crumb response");
  }

  cachedYahooSession = { cookie, crumb, fetchedAt: Date.now() };
  return cachedYahooSession;
}

async function getYahooSession(forceRefresh = false): Promise<YahooSession> {
  if (
    !forceRefresh &&
    cachedYahooSession &&
    Date.now() - cachedYahooSession.fetchedAt < YAHOO_SESSION_TTL_MS
  ) {
    return cachedYahooSession;
  }

  if (sessionInFlight) {
    return sessionInFlight;
  }

  sessionInFlight = fetchYahooSession().finally(() => {
    sessionInFlight = null;
  });
  return sessionInFlight;
}

export async function fetchYahooChart(
  ticker: string,
  range: "1mo" | "6mo"
): Promise<{ quote: TickerQuote; series: PricePoint[] }> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?range=${range}&interval=1d`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    throw new Error(`Yahoo chart HTTP ${res.status} for ${ticker}`);
  }

  const json = (await res.json()) as {
    chart?: {
      result?: Array<{
        meta?: Record<string, unknown>;
        timestamp?: number[];
        indicators?: { quote?: Array<{ close?: Array<number | null> }> };
      }>;
      error?: { description?: string };
    };
  };

  const entry = json?.chart?.result?.[0];
  if (!entry?.meta) {
    throw new Error(json?.chart?.error?.description || `No Yahoo chart result for ${ticker}`);
  }

  const meta = entry.meta;
  const price = Number(meta.regularMarketPrice ?? 0);
  const prevClose = Number(meta.chartPreviousClose ?? meta.previousClose ?? price);
  const dayChangePct =
    meta.regularMarketChangePercent !== undefined
      ? round2(Number(meta.regularMarketChangePercent))
      : prevClose > 0
      ? round2(((price - prevClose) / prevClose) * 100)
      : 0;

  const timestamps = entry.timestamp || [];
  const closes = entry.indicators?.quote?.[0]?.close || [];
  const series: PricePoint[] = [];

  for (let i = 0; i < timestamps.length; i++) {
    const c = closes[i];
    if (typeof c === "number" && Number.isFinite(c)) {
      const d = new Date(timestamps[i] * 1000);
      series.push({
        date: d.toISOString().slice(0, 10),
        close: round2(c),
      });
    }
  }

  const quote: TickerQuote = {
    ticker,
    name: String(meta.shortName || meta.longName || ticker),
    price: round2(price),
    dayChangePct,
    fiftyTwoWeekHigh:
      typeof meta.fiftyTwoWeekHigh === "number" && Number.isFinite(meta.fiftyTwoWeekHigh)
        ? round2(meta.fiftyTwoWeekHigh)
        : null,
    fiftyTwoWeekLow:
      typeof meta.fiftyTwoWeekLow === "number" && Number.isFinite(meta.fiftyTwoWeekLow)
        ? round2(meta.fiftyTwoWeekLow)
        : null,
  };

  return { quote, series };
}

/**
 * Fetches annual Income Statement, Balance Sheet, and Cash Flow series from Yahoo Finance.
 */
export async function fetchYahooFinancialStatements(
  ticker: string
): Promise<Omit<TickerFinancialStatements, "earningsDates">> {
  const incomeKeys = [
    "annualTotalRevenue",
    "annualGrossProfit",
    "annualOperatingIncome",
    "annualNetIncome",
    "annualEBITDA",
  ];
  const balanceKeys = [
    "annualTotalAssets",
    "annualTotalLiabilitiesNetMinorityInterest",
    "annualStockholdersEquity",
    "annualCashAndCashEquivalents",
    "annualTotalDebt",
  ];
  const cashFlowKeys = ["annualOperatingCashFlow", "annualFreeCashFlow"];

  const allKeys = [...incomeKeys, ...balanceKeys, ...cashFlowKeys];
  const period2 = Math.floor(Date.now() / 1000);
  const period1 = period2 - 3 * 365 * 86400;

  const url = `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
    ticker
  )}?type=${encodeURIComponent(allKeys.join(","))}&period1=${period1}&period2=${period2}`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    throw new Error(`Yahoo fundamentals-timeseries HTTP ${res.status} for ${ticker}`);
  }

  const json = (await res.json()) as {
    timeseries?: {
      result?: Array<Record<string, unknown>>;
    };
  };

  const incomeStatement: Record<string, StatementMetricPoint[]> = {};
  const balanceSheet: Record<string, StatementMetricPoint[]> = {};
  const cashFlow: Record<string, StatementMetricPoint[]> = {};

  for (const row of json?.timeseries?.result || []) {
    const meta = row.meta as { type?: string[] } | undefined;
    const typeKey = meta?.type?.[0];
    if (!typeKey || !Array.isArray(row[typeKey])) continue;

    const points = (row[typeKey] as Array<Record<string, unknown>>)
      .map((p) => {
        const rv = p.reportedValue as { raw?: unknown; fmt?: unknown } | undefined;
        const val = finiteOrNull(rv?.raw);
        if (val === null) return null;
        return {
          asOfDate: String(p.asOfDate || ""),
          formatted: typeof rv?.fmt === "string" ? rv.fmt : String(round2(val)),
        };
      })
      .filter((p): p is StatementMetricPoint => Boolean(p))
      .slice(-2); // Keep latest 2 fiscal years for concise LLM grounding

    if (!points.length) continue;
    const cleanName = typeKey.replace(/^annual/, "");

    if (incomeKeys.includes(typeKey)) {
      incomeStatement[cleanName] = points;
    } else if (balanceKeys.includes(typeKey)) {
      balanceSheet[cleanName] = points;
    } else if (cashFlowKeys.includes(typeKey)) {
      cashFlow[cleanName] = points;
    }
  }

  return { incomeStatement, balanceSheet, cashFlow };
}

/**
 * Fetches recommendations summary, analyst price targets, revenue estimates,
 * growth estimates, earnings dates, and sector/industry metadata.
 */
export async function fetchYahooOutlook(
  ticker: string
): Promise<{ outlook: TickerOutlook; earningsDates: string[] }> {
  const modules =
    "assetProfile,financialData,defaultKeyStatistics,calendarEvents,recommendationTrend,earningsTrend";

  const fetchOnce = async (forceRefresh: boolean) => {
    const session = await getYahooSession(forceRefresh);
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      ticker
    )}?modules=${modules}&crumb=${encodeURIComponent(session.crumb)}`;
    return fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
        ...(session.cookie ? { Cookie: session.cookie } : {}),
      },
      signal: AbortSignal.timeout(10000),
    });
  };

  let res = await fetchOnce(false);
  if (res.status === 401 || res.status === 403) {
    res = await fetchOnce(true);
  }

  if (!res.ok) {
    throw new Error(`Yahoo quoteSummary HTTP ${res.status} for ${ticker}`);
  }

  const json = (await res.json()) as {
    quoteSummary?: {
      result?: Array<Record<string, unknown>>;
    };
  };

  const entry = json?.quoteSummary?.result?.[0];
  if (!entry) {
    throw new Error(`No Yahoo quoteSummary result for ${ticker}`);
  }

  const assetProfile = (entry.assetProfile || {}) as Record<string, unknown>;
  const fin = (entry.financialData || {}) as Record<string, unknown>;
  const stats = (entry.defaultKeyStatistics || {}) as Record<string, unknown>;
  const cal = (entry.calendarEvents || {}) as {
    earnings?: { earningsDate?: Array<{ fmt?: string }> };
  };
  const recTrend = (entry.recommendationTrend || {}) as {
    trend?: Array<Record<string, unknown>>;
  };
  const earnTrend = (entry.earningsTrend || {}) as {
    trend?: Array<Record<string, unknown>>;
  };

  const latestRec = recTrend.trend?.[0];
  const recommendationsSummary =
    latestRec || fin.recommendationKey
      ? {
          recommendationKey:
            typeof fin.recommendationKey === "string" ? fin.recommendationKey : null,
          strongBuy: finiteOrNull(latestRec?.strongBuy) ?? 0,
          buy: finiteOrNull(latestRec?.buy) ?? 0,
          hold: finiteOrNull(latestRec?.hold) ?? 0,
          sell: finiteOrNull(latestRec?.sell) ?? 0,
          strongSell: finiteOrNull(latestRec?.strongSell) ?? 0,
        }
      : null;

  const targetMean = rawNum(fin.targetMeanPrice);
  const targetMedian = rawNum(fin.targetMedianPrice);
  const targetHigh = rawNum(fin.targetHighPrice);
  const targetLow = rawNum(fin.targetLowPrice);
  const priceTargets =
    targetMean !== null || targetHigh !== null
      ? {
          targetMean: targetMean !== null ? round2(targetMean) : null,
          targetMedian: targetMedian !== null ? round2(targetMedian) : null,
          targetHigh: targetHigh !== null ? round2(targetHigh) : null,
          targetLow: targetLow !== null ? round2(targetLow) : null,
          analystCount: rawNum(fin.numberOfAnalystOpinions),
        }
      : null;

  const validPeriods = new Set(["0q", "+1q", "0y", "+1y"]);
  const revenueEstimates: TickerOutlook["revenueEstimates"] = [];
  const periodGrowth: Array<{ period: string; epsGrowth: string | null }> = [];
  for (const t of earnTrend.trend || []) {
    const period = String(t.period || "");
    if (!validPeriods.has(period)) continue;
    const rev = (t.revenueEstimate || {}) as Record<string, unknown>;
    revenueEstimates.push({
      period,
      avg: fmtStr(rev.avg),
      growth: fmtStr(rev.growth),
    });
    periodGrowth.push({
      period,
      epsGrowth: fmtStr(t.growth),
    });
  }

  const forwardPE = rawNum(stats.forwardPE);
  const pegRatio = rawNum(stats.pegRatio);
  const growthEstimates = {
    revenueGrowthPct: pctOrNull(rawNum(fin.revenueGrowth)),
    earningsGrowthPct: pctOrNull(rawNum(fin.earningsGrowth)),
    operatingMarginPct: pctOrNull(rawNum(fin.operatingMargins)),
    profitMarginPct: pctOrNull(rawNum(fin.profitMargins)),
    returnOnEquityPct: pctOrNull(rawNum(fin.returnOnEquity)),
    forwardPE: forwardPE !== null ? round2(forwardPE) : null,
    pegRatio: pegRatio !== null ? round2(pegRatio) : null,
    periodGrowth,
  };

  const earningsDates = (cal.earnings?.earningsDate || [])
    .map((d) => d.fmt)
    .filter((s): s is string => typeof s === "string" && s.length > 0);

  return {
    outlook: {
      sector: typeof assetProfile.sector === "string" ? assetProfile.sector : null,
      industry: typeof assetProfile.industry === "string" ? assetProfile.industry : null,
      recommendationsSummary,
      priceTargets,
      revenueEstimates,
      growthEstimates,
    },
    earningsDates,
  };
}

interface TavilySearchOptions {
  query?: string;
  maxResults: number;
  snippetChars: number;
}

/**
 * Fetches recent news via Tavily using topic="news", search_depth="fast",
 * time_range="month", include_answer=false, preserving relevance score + published_date.
 */
export async function fetchTavilyNews(
  ticker: string,
  apiKey: string,
  options: TavilySearchOptions
): Promise<NewsItem[]> {
  if (!apiKey) return [];
  const { maxResults, snippetChars } = options;
  const query = options.query || `${ticker} stock latest news earnings catalyst`;

  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      topic: "news",
      search_depth: "fast",
      max_results: maxResults,
      time_range: "month",
      include_answer: false,
      include_raw_content: false,
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`Tavily HTTP ${res.status} for ${ticker}`);
  }

  const data = (await res.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      content?: string;
      score?: number;
      published_date?: string;
    }>;
  };

  return (data.results || [])
    .slice(0, maxResults)
    .map((r) => ({
      title: trimSnippet(r.title || "Untitled", 140),
      url: r.url || "",
      snippet: trimSnippet(r.content || "", snippetChars),
      publishedDate: r.published_date || "",
      source: hostnameOf(r.url || ""),
      score: typeof r.score === "number" && Number.isFinite(r.score) ? round2(r.score) : null,
    }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}

/**
 * Fetches recent sector/industry outlook and competitive landscape news via Tavily.
 */
export async function fetchTavilySectorNews(
  sector: string | null,
  industry: string | null,
  ticker: string,
  apiKey: string
): Promise<NewsItem[]> {
  const focus = [industry, sector].filter(Boolean).join(" ").trim();
  const query = focus
    ? `${focus} industry sector outlook trends competitive landscape`
    : `${ticker} industry sector outlook competitive landscape`;

  return fetchTavilyNews(ticker, apiKey, {
    query,
    maxResults: 5,
    snippetChars: 300,
  });
}
