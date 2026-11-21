export const DEMO_POSITIONS = [
  {
    ticker: "NVDA",
    shares: 75,
    costBasis: 92.4,
    notes: "Core AI infra winner; trim 20% if weight exceeds 18%",
  },
  {
    ticker: "AAPL",
    shares: 45,
    costBasis: 182.5,
    notes: "Long-term compounder, hold for services margin growth",
  },
  {
    ticker: "MSFT",
    shares: 28,
    costBasis: 342.0,
    notes: "Enterprise cloud anchor; monitor AI capex payoff",
  },
  {
    ticker: "GOOGL",
    shares: 55,
    costBasis: 144.2,
    notes: "Search + Cloud valuation discount; watch antitrust headlines",
  },
  {
    ticker: "AMZN",
    shares: 42,
    costBasis: 168.0,
    notes: "AWS re-acceleration and retail logistics margin expansion",
  },
  {
    ticker: "META",
    shares: 15,
    costBasis: 445.0,
    notes: "High ad ROI; keep an eye on capex guidance",
  },
  {
    ticker: "AVGO",
    shares: 30,
    costBasis: 174.5,
    notes: "Custom ASIC infrastructure leader; watch hyperscaler demand",
  },
  {
    ticker: "JPM",
    shares: 26,
    costBasis: 196.0,
    notes: "Quality financials ballast and dividend growth",
  },
  {
    ticker: "UNH",
    shares: 12,
    costBasis: 548.0,
    notes: "Defensive healthcare allocation; monitor medical cost ratio",
  },
  {
    ticker: "XOM",
    shares: 48,
    costBasis: 124.8,
    notes: "Energy inflation hedge and free cash flow yield",
  },
  {
    ticker: "VOO",
    shares: 25,
    costBasis: 468.0,
    notes: "Core S&P 500 index anchor, never sell",
  },
  {
    ticker: "SGOV",
    shares: 110,
    costBasis: 100.35,
    notes: "Short-term Treasury dry powder for pullbacks",
  },
];

// Realistic fallback prices shown before live Yahoo quotes refresh (or if offline)
export const DEMO_FALLBACK_QUOTES = {
  NVDA: { price: 146.2, dayChangePct: 2.34, name: "NVIDIA Corp." },
  AAPL: { price: 248.4, dayChangePct: 0.62, name: "Apple Inc." },
  MSFT: { price: 446.8, dayChangePct: 0.91, name: "Microsoft Corp." },
  GOOGL: { price: 191.5, dayChangePct: 1.45, name: "Alphabet Inc." },
  AMZN: { price: 218.9, dayChangePct: 1.18, name: "Amazon.com Inc." },
  META: { price: 608.3, dayChangePct: -0.74, name: "Meta Platforms Inc." },
  AVGO: { price: 194.2, dayChangePct: 1.88, name: "Broadcom Inc." },
  JPM: { price: 246.5, dayChangePct: 0.44, name: "JPMorgan Chase & Co." },
  UNH: { price: 509.1, dayChangePct: -1.32, name: "UnitedHealth Group" },
  XOM: { price: 116.4, dayChangePct: -1.65, name: "Exxon Mobil Corp." },
  VOO: { price: 556.2, dayChangePct: 0.58, name: "Vanguard S&P 500 ETF" },
  SGOV: { price: 100.48, dayChangePct: 0.02, name: "iShares 0-3 Month Treasury" },
};

export const SAMPLE_CSV_TEXT = [
  "ticker,shares,cost_basis,notes",
  'NVDA,75,92.40,"Core AI infra winner; trim 20% if weight exceeds 18%"',
  'AAPL,45,182.50,"Long-term compounder, hold for services margin growth"',
  'MSFT,28,342.00,"Enterprise cloud anchor; monitor AI capex payoff"',
  'GOOGL,55,144.20,"Search + Cloud valuation discount"',
  'AVGO,30,174.50,"Custom ASIC infrastructure leader; watch hyperscaler demand"',
  'UNH,12,548.00,"Defensive healthcare allocation; monitor medical cost ratio"',
  'XOM,48,124.80,"Energy inflation hedge and free cash flow yield"',
  'VOO,25,468.00,"Core S&P 500 index anchor"',
].join("\n");
