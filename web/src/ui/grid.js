import {
  AllCommunityModule,
  ModuleRegistry,
  createGrid,
  themeQuartz,
} from "ag-grid-community";
import { fmtPct, fmtUsd } from "../data/portfolio-math.js";
import { escapeHtml } from "./markdown.js";

ModuleRegistry.registerModules([AllCommunityModule]);

const UI_FONT_FAMILY = "'Plus Jakarta Sans', sans-serif";
const MONO_FONT_FAMILY = "'JetBrains Mono', monospace";

const NUMERIC_CELL_STYLE = {
  fontFamily: MONO_FONT_FAMILY,
  fontVariantNumeric: "tabular-nums",
  textAlign: "right",
};

const plutusTheme = themeQuartz.withParams({
  backgroundColor: "#fffefb",
  foregroundColor: "#161513",
  headerBackgroundColor: "#f8f6f1",
  headerTextColor: "#857f74",
  borderColor: "#e3ddd1",
  rowHoverColor: "#f1ede4",
  oddRowBackgroundColor: "#fcf9f3",
  selectedRowBackgroundColor: "#f1ede4",
  chromeBackgroundColor: "#f8f6f1",
  accentColor: "#14532d",
  rangeSelectionBorderColor: "#14532d",
  focusShadow: "0 0 0 2px rgba(20, 83, 45, 0.15)",
  fontFamily: UI_FONT_FAMILY,
  fontSize: 13,
  headerFontSize: 11,
  headerFontWeight: 600,
  rowHeight: 46,
  headerHeight: 38,
  cellHorizontalPaddingScale: 0.85,
  wrapperBorderRadius: 4,
});

let gridApi = null;
let currentHandlers = {
  onDeepDive: null,
  onEdit: null,
};

function createTickerCell(params) {
  const r = params.data;
  if (!r) return "";
  const wrap = document.createElement("div");
  wrap.className = "ag-ticker-cell";
  const warnTag =
    r.weightPct >= 15
      ? ` <span class="pill amber ag-mini-pill" title="Concentration >= 15%">!</span>`
      : "";
  wrap.innerHTML = `
    <div class="ag-ticker-top"><strong>${escapeHtml(r.ticker)}</strong>${warnTag}</div>
    <div class="ag-ticker-sub">${escapeHtml(r.name || "")}</div>
  `;
  return wrap;
}

function createPriceCell(params) {
  const r = params.data;
  if (!r) return "";
  const span = document.createElement("span");
  if (r.priceSource === "live") {
    span.title = "Live Yahoo quote";
    span.textContent = fmtUsd(r.price);
  } else {
    span.innerHTML = `${fmtUsd(r.price)} <span class="muted" style="font-size:0.7rem" title="Demo / cost estimate">est</span>`;
  }
  return span;
}

function createPnLCell(params) {
  const r = params.data;
  if (!r) return "";
  const span = document.createElement("span");
  span.className = r.unrealizedPnL >= 0 ? "pos" : "neg";
  span.textContent = `${r.unrealizedPnL >= 0 ? "+" : ""}${fmtUsd(r.unrealizedPnL)} (${fmtPct(
    r.unrealizedPnLPct
  )})`;
  return span;
}

function createActionsCell(params) {
  const r = params.data;
  if (!r) return "";
  const wrap = document.createElement("div");
  wrap.className = "row";
  wrap.style.gap = "4px";
  wrap.style.flexWrap = "nowrap";
  wrap.style.height = "100%";

  const ddBtn = document.createElement("button");
  ddBtn.className = "secondary sm";
  ddBtn.style.padding = "4px 9px";
  ddBtn.textContent = "Deep Dive";
  ddBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    currentHandlers.onDeepDive?.(r.ticker);
  });

  const editBtn = document.createElement("button");
  editBtn.className = "ghost sm";
  editBtn.style.padding = "4px 8px";
  editBtn.textContent = "Edit";
  editBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    currentHandlers.onEdit?.(r.ticker);
  });

  wrap.append(ddBtn, editBtn);
  return wrap;
}

const columnDefs = [
  {
    headerName: "Ticker",
    field: "ticker",
    pinned: "left",
    width: 156,
    minWidth: 135,
    maxWidth: 190,
    filter: "agTextColumnFilter",
    cellRenderer: createTickerCell,
  },
  {
    headerName: "Weight",
    field: "weightPct",
    type: "rightAligned",
    width: 94,
    filter: "agNumberColumnFilter",
    valueFormatter: (p) => (p.value != null ? `${Number(p.value).toFixed(1)}%` : "—"),
    cellStyle: NUMERIC_CELL_STYLE,
  },
  {
    headerName: "Shares",
    field: "shares",
    type: "rightAligned",
    width: 88,
    filter: "agNumberColumnFilter",
    cellStyle: NUMERIC_CELL_STYLE,
  },
  {
    headerName: "Avg Cost",
    field: "costBasis",
    type: "rightAligned",
    width: 104,
    filter: "agNumberColumnFilter",
    valueFormatter: (p) => (p.value != null ? fmtUsd(p.value) : "—"),
    cellStyle: NUMERIC_CELL_STYLE,
  },
  {
    headerName: "Price",
    field: "price",
    type: "rightAligned",
    width: 108,
    filter: "agNumberColumnFilter",
    cellRenderer: createPriceCell,
    cellStyle: NUMERIC_CELL_STYLE,
  },
  {
    headerName: "Day %",
    field: "dayChangePct",
    type: "rightAligned",
    width: 92,
    filter: "agNumberColumnFilter",
    valueFormatter: (p) => (p.value != null ? fmtPct(p.value) : "—"),
    cellClass: (p) => (Number(p.value) >= 0 ? "pos" : "neg"),
    cellStyle: NUMERIC_CELL_STYLE,
  },
  {
    headerName: "Value",
    field: "marketValue",
    type: "rightAligned",
    width: 114,
    sort: "desc",
    filter: "agNumberColumnFilter",
    valueFormatter: (p) => (p.value != null ? fmtUsd(p.value) : "—"),
    cellStyle: { ...NUMERIC_CELL_STYLE, fontWeight: "700", color: "#161513" },
  },
  {
    headerName: "Unrealized P&L",
    field: "unrealizedPnL",
    type: "rightAligned",
    flex: 1,
    minWidth: 160,
    filter: "agNumberColumnFilter",
    cellRenderer: createPnLCell,
    cellStyle: NUMERIC_CELL_STYLE,
  },
  {
    headerName: "Actions",
    colId: "actions",
    pinned: "right",
    width: 162,
    sortable: false,
    filter: false,
    resizable: false,
    cellRenderer: createActionsCell,
  },
];

export function renderPositionsGrid(container, rows, handlers) {
  if (!container) return;
  currentHandlers = handlers || currentHandlers;

  if (!gridApi) {
    gridApi = createGrid(container, {
      theme: plutusTheme,
      columnDefs,
      rowData: rows || [],
      defaultColDef: {
        sortable: true,
        resizable: true,
        filter: false,
      },
      animateRows: true,
      pagination: true,
      paginationPageSize: 15,
      paginationPageSizeSelector: [10, 15, 30, 50, 100],
      enableBrowserTooltips: true,
      getRowId: (p) => p.data.ticker,
      overlayNoRowsTemplate:
        '<span style="color:#857f74;font-size:13px">No positions yet. Click <strong style="color:#161513">+ Add Position</strong> or <strong style="color:#161513">Demo</strong>.</span>',
    });
  } else {
    gridApi.setGridOption("rowData", rows || []);
  }
}

export function setPositionsQuickFilter(text) {
  if (gridApi) {
    gridApi.setGridOption("quickFilterText", text || "");
  }
}

export function exportPositionsCsv(rows) {
  // Export in Plutus's round-trip CSV schema (ticker,shares,cost_basis,notes)
  const header = "ticker,shares,cost_basis,notes";
  const lines = (rows || []).map((r) => {
    const safeNote = `"${String(r.notes || "").replace(/"/g, '""')}"`;
    return `${r.ticker},${r.shares},${r.costBasis},${safeNote}`;
  });
  const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `plutus-holdings-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
