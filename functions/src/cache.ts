import { getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

if (!getApps().length) {
  initializeApp();
}

const db = getFirestore("deepdives");

export interface PricePoint {
  date: string;
  close: number;
}

export interface NewsItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate: string;
  source: string;
  score?: number | null;
}

export interface TickerQuote {
  ticker: string;
  name: string;
  price: number;
  dayChangePct: number;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
}

export interface StatementMetricPoint {
  asOfDate: string;
  formatted: string;
}

export interface TickerFinancialStatements {
  incomeStatement: Record<string, StatementMetricPoint[]>;
  balanceSheet: Record<string, StatementMetricPoint[]>;
  cashFlow: Record<string, StatementMetricPoint[]>;
  earningsDates: string[];
}

export interface TickerOutlook {
  sector: string | null;
  industry: string | null;
  recommendationsSummary: {
    recommendationKey?: string | null;
    strongBuy?: number;
    buy?: number;
    hold?: number;
    sell?: number;
    strongSell?: number;
  } | null;
  priceTargets: {
    targetMean?: number | null;
    targetMedian?: number | null;
    targetHigh?: number | null;
    targetLow?: number | null;
    analystCount?: number | null;
  } | null;
  revenueEstimates: Array<{
    period: string;
    avg: string | null;
    growth: string | null;
  }>;
  growthEstimates: {
    revenueGrowthPct: number | null;
    earningsGrowthPct: number | null;
    operatingMarginPct: number | null;
    profitMarginPct: number | null;
    returnOnEquityPct: number | null;
    forwardPE: number | null;
    pegRatio: number | null;
    periodGrowth: Array<{ period: string; epsGrowth: string | null }>;
  } | null;
}

export interface TickerMarketContext {
  ticker: string;
  quote: TickerQuote | null;
  series: PricePoint[];
  news: NewsItem[];
  fetchedAt: number;
}

export interface TickerResearchContext {
  ticker: string;
  quote: TickerQuote | null;
  series: PricePoint[];
  articles: NewsItem[];
  sectorArticles: NewsItem[];
  financialStatements: TickerFinancialStatements | null;
  outlook: TickerOutlook | null;
  fundamentals: { sixMonthReturnPct?: number };
  fetchedAt: number;
}

export const MARKET_TTL_MS = 15 * 60 * 1000;
export const RESEARCH_TTL_MS = 30 * 60 * 1000;

export async function readMarketCacheBatch(
  tickers: string[]
): Promise<Map<string, TickerMarketContext>> {
  const result = new Map<string, TickerMarketContext>();
  if (tickers.length === 0) return result;
  try {
    const refs = tickers.map((ticker) => db.collection("tickerCache").doc(ticker));
    const snaps = await db.getAll(...refs);
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const data = snap.data();
      if (data?.market) {
        result.set(snap.id, data.market as TickerMarketContext);
      }
    }
  } catch {
    // Cache read failure should not break the user request
  }
  return result;
}

export async function writeMarketCacheBatch(
  entries: Array<{ ticker: string; market: TickerMarketContext }>
): Promise<void> {
  if (entries.length === 0) return;
  try {
    const batch = db.batch();
    const updatedAt = FieldValue.serverTimestamp();
    for (const { ticker, market } of entries) {
      const ref = db.collection("tickerCache").doc(ticker);
      batch.set(ref, { ticker, market, updatedAt }, { merge: true });
    }
    await batch.commit();
  } catch {
    // Cache write failure should not break the user request
  }
}

export async function readResearchCache(ticker: string): Promise<TickerResearchContext | null> {
  try {
    const snap = await db.collection("tickerCache").doc(ticker).get();
    if (!snap.exists) return null;
    const data = snap.data();
    if (!data?.research) return null;
    return data.research as TickerResearchContext;
  } catch {
    return null;
  }
}

export async function writeResearchCache(
  ticker: string,
  research: TickerResearchContext
): Promise<void> {
  try {
    await db
      .collection("tickerCache")
      .doc(ticker)
      .set(
        {
          ticker,
          research,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch {
    // Cache write failure should not break the user request
  }
}
