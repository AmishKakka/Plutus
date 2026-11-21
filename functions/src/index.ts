import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import {
  MARKET_TTL_MS,
  RESEARCH_TTL_MS,
  TickerFinancialStatements,
  TickerMarketContext,
  TickerOutlook,
  TickerResearchContext,
  readMarketCacheBatch,
  readResearchCache,
  writeMarketCacheBatch,
  writeResearchCache,
} from "./cache";
import {
  fetchTavilyNews,
  fetchTavilySectorNews,
  fetchYahooChart,
  fetchYahooFinancialStatements,
  fetchYahooOutlook,
} from "./market";

const tavilyApiKey = defineSecret("TAVILY_API_KEY");
const TICKER_REGEX = /^[A-Z0-9.-]{1,10}$/;

function sanitizeTicker(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase();
  return TICKER_REGEX.test(cleaned) ? cleaned : null;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  async function worker(): Promise<void> {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Fetches public market quotes, 1-month daily price series, and top recent news
 * for a list of ticker symbols. Strictly public data: never receives shares, cost basis, or notes.
 */
export const getMarketContext = onCall(
  {
    region: "us-central1",
    enforceAppCheck: true,
    secrets: [tavilyApiKey],
    timeoutSeconds: 30,
    memory: "256MiB",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Sign in (or start Demo mode) to fetch market data.");
    }

    const { tickers: rawTickers } = (request.data ?? {}) as { tickers?: unknown };

    if (!Array.isArray(rawTickers) || rawTickers.length === 0) {
      throw new HttpsError("invalid-argument", "Provide a non-empty array of tickers.");
    }

    const uniqueTickers = Array.from(
      new Set(rawTickers.map(sanitizeTicker).filter((t): t is string => Boolean(t)))
    ).slice(0, 25);

    if (uniqueTickers.length === 0) {
      throw new HttpsError("invalid-argument", "No valid ticker symbols provided.");
    }

    const apiKey = tavilyApiKey.value();
    const now = Date.now();
    const cachedMap = await readMarketCacheBatch(uniqueTickers);
    const toCache: Array<{ ticker: string; market: TickerMarketContext }> = [];

    const fetched = await mapWithConcurrency(
      uniqueTickers,
      5,
      async (ticker): Promise<TickerMarketContext> => {
        const cached = cachedMap.get(ticker);
        if (cached && now - cached.fetchedAt < MARKET_TTL_MS) {
          return cached;
        }

        let quote = cached?.quote ?? null;
        let series = cached?.series ?? [];
        let news = cached?.news ?? [];

        const [chartRes, newsRes] = await Promise.allSettled([
          fetchYahooChart(ticker, "1mo"),
          fetchTavilyNews(ticker, apiKey, {
            maxResults: 3,
            snippetChars: 240,
          }),
        ]);

        if (chartRes.status === "fulfilled") {
          quote = chartRes.value.quote;
          series = chartRes.value.series;
        }

        if (newsRes.status === "fulfilled") {
          news = newsRes.value;
        }

        const result: TickerMarketContext = {
          ticker,
          quote,
          series,
          news,
          fetchedAt: now,
        };

        if (quote || news.length > 0) {
          toCache.push({ ticker, market: result });
        }

        return result;
      }
    );

    await writeMarketCacheBatch(toCache);

    const results: Record<string, TickerMarketContext> = {};
    for (const item of fetched) {
      results[item.ticker] = item;
    }

    return {
      results,
      privacyNote:
        "Only public ticker symbols were sent to Yahoo Finance and Tavily. Share counts, cost basis, and private notes stayed on your device.",
    };
  }
);

/**
 * Fetches comprehensive public research context for a single ticker following
 * the 4 specialized research pillars:
 *  1. Yahoo Chart (6M price series + quote)
 *  2. Financial Statements (Income Statement, Balance Sheet, Cash Flow, Earnings Dates)
 *  3. Analyst Outlook (Recommendations summary, Price Targets, Revenue & Growth Estimates)
 *  4. Tavily Company News + Sector/Industry News (topic="news", search_depth="fast", time_range="month")
 */
export const getTickerResearch = onCall(
  {
    region: "us-central1",
    enforceAppCheck: true,
    secrets: [tavilyApiKey],
    timeoutSeconds: 45,
    memory: "256MiB",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError(
        "unauthenticated",
        "Sign in (or start Demo mode) to run Deep Dive research."
      );
    }

    const ticker = sanitizeTicker((request.data as { ticker?: unknown })?.ticker);
    if (!ticker) {
      throw new HttpsError("invalid-argument", "Provide a valid ticker symbol.");
    }

    const now = Date.now();
    const cached = await readResearchCache(ticker);
    if (cached && now - cached.fetchedAt < RESEARCH_TTL_MS) {
      return cached;
    }

    const apiKey = tavilyApiKey.value();

    let quote = cached?.quote ?? null;
    let series = cached?.series ?? [];
    let articles = cached?.articles ?? [];
    let sectorArticles = cached?.sectorArticles ?? [];
    let financialStatements: TickerFinancialStatements | null = cached?.financialStatements ?? null;
    let outlook: TickerOutlook | null = cached?.outlook ?? null;
    let earningsDates: string[] = cached?.financialStatements?.earningsDates ?? [];

    // Phase 1: Parallel fetch of Chart, Financial Statements, Analyst Outlook, and Company News
    const [chartRes, stmtRes, outlookRes, newsRes] = await Promise.allSettled([
      fetchYahooChart(ticker, "6mo"),
      fetchYahooFinancialStatements(ticker),
      fetchYahooOutlook(ticker),
      fetchTavilyNews(ticker, apiKey, {
        query: `${ticker} stock earnings news catalysts risks analyst outlook`,
        maxResults: 6,
        snippetChars: 380,
      }),
    ]);

    if (chartRes.status === "fulfilled") {
      quote = chartRes.value.quote;
      series = chartRes.value.series;
    }

    if (outlookRes.status === "fulfilled") {
      outlook = outlookRes.value.outlook;
      earningsDates = outlookRes.value.earningsDates;
    }

    if (stmtRes.status === "fulfilled") {
      financialStatements = {
        ...stmtRes.value,
        earningsDates,
      };
    } else if (earningsDates.length > 0) {
      financialStatements = {
        incomeStatement: {},
        balanceSheet: {},
        cashFlow: {},
        earningsDates,
      };
    }

    if (newsRes.status === "fulfilled") {
      articles = newsRes.value;
    }

    // Phase 2: Sector / Industry News (uses sector/industry discovered from Yahoo assetProfile)
    try {
      sectorArticles = await fetchTavilySectorNews(
        outlook?.sector ?? null,
        outlook?.industry ?? null,
        ticker,
        apiKey
      );
    } catch {
      // Keep cached or empty sectorArticles on transient failure
    }

    const fundamentals: { sixMonthReturnPct?: number } = {};
    if (quote && series.length >= 2 && series[0].close > 0) {
      const first = series[0].close;
      const last = series[series.length - 1].close;
      fundamentals.sixMonthReturnPct = Math.round(((last - first) / first) * 10000) / 100;
    }

    const research: TickerResearchContext = {
      ticker,
      quote,
      series,
      articles,
      sectorArticles,
      financialStatements,
      outlook,
      fundamentals,
      fetchedAt: now,
    };

    if (quote || articles.length > 0 || financialStatements || outlook) {
      await writeResearchCache(ticker, research);
    }

    return research;
  }
);
