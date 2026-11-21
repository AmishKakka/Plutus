import Papa from "papaparse";

const TICKER_RE = /^[A-Z0-9.-]{1,10}$/;

export const MAX_CSV_FILE_BYTES = 5 * 1024 * 1024; // 5 MB client-side safety guard
const MAX_CSV_ROWS = 1000; // Keeps IndexedDB & UI fast and responsive

/**
 * Parses a portfolio CSV completely client-side (zero cloud upload).
 * Expected headers: ticker, shares, cost_basis, notes (optional)
 * Any duplicate tickers are automatically merged by weighted-average cost on import.
 */
export function parsePortfolioCsv(csvText) {
  const parsed = Papa.parse(csvText, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim().toLowerCase().replace(/\s+/g, "_"),
  });

  const validRows = [];
  const errors = [];

  if (parsed.errors?.length) {
    for (const e of parsed.errors.slice(0, 5)) {
      errors.push(`Row ${(e.row ?? 0) + 2}: ${e.message}`);
    }
  }

  const allRows = parsed.data || [];
  const truncatedCount = Math.max(0, allRows.length - MAX_CSV_ROWS);
  const rows = allRows.slice(0, MAX_CSV_ROWS);

  if (truncatedCount > 0) {
    errors.push(
      `CSV contains ${allRows.length} rows; only the first ${MAX_CSV_ROWS} rows will be imported to keep local browser performance snappy.`
    );
  }

  rows.forEach((row, idx) => {
    const lineNum = idx + 2;
    const ticker = String(row.ticker || row.symbol || "").trim().toUpperCase();
    const shares = Number(String(row.shares ?? row.quantity ?? "").replace(/[$,]/g, ""));
    const costBasis = Number(
      String(row.cost_basis ?? row.costbasis ?? row.avg_cost ?? row.price ?? "").replace(/[$,]/g, "")
    );
    const notes = String(row.notes ?? row.note ?? "").trim();

    const rowErrors = [];
    if (!TICKER_RE.test(ticker)) {
      rowErrors.push(`invalid ticker "${ticker || "(empty)"}"`);
    }
    if (!Number.isFinite(shares) || shares <= 0) {
      rowErrors.push(`shares must be > 0`);
    }
    if (!Number.isFinite(costBasis) || costBasis <= 0) {
      rowErrors.push(`cost_basis must be > 0`);
    }

    if (rowErrors.length) {
      errors.push(`Row ${lineNum}: ${rowErrors.join("; ")}`);
    } else {
      validRows.push({
        ticker,
        shares,
        costBasis,
        notes,
      });
    }
  });

  return { validRows, errors };
}
