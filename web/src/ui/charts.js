import { AgCharts } from "ag-charts-community";

const activeCharts = new Map();

const FONT_UI = "'Plus Jakarta Sans', sans-serif";
const FONT_MONO = "'JetBrains Mono', monospace";

const COLORS = {
  positiveFill: "#166534",
  positiveStroke: "#14532d",
  positiveArea: "rgba(22, 101, 52, 0.14)",
  negativeStroke: "#7f1d1d",
  negativeArea: "rgba(153, 27, 27, 0.12)",
  cloudFill: "#9a6b1f",
  cloudStroke: "#7c5517",
  blockedFill: "#b45309",
  blockedStroke: "#92400e",
  textPrimary: "#161513",
  textSecondary: "#4d4942",
  textMuted: "#857f74",
  border: "#e3ddd1",
  surface: "#fffefb",
};

function mountChart(key, container, options) {
  if (!container) return;
  const prev = activeCharts.get(key);
  if (prev) {
    try {
      prev.destroy();
    } catch {
      // ignore
    }
    activeCharts.delete(key);
  }
  container.innerHTML = "";
  const chart = AgCharts.create({
    container,
    theme: {
      baseTheme: "ag-default",
      params: {
        accentColor: "#14532d",
        backgroundColor: COLORS.surface,
        foregroundColor: COLORS.textPrimary,
        textColor: COLORS.textSecondary,
        subtleTextColor: COLORS.textMuted,
        borderColor: COLORS.border,
        axisColor: COLORS.border,
        gridLineColor: "#ede7dc",
        chromeBackgroundColor: COLORS.surface,
        chromeTextColor: COLORS.textPrimary,
        chromeSubtleTextColor: COLORS.textMuted,
        fontFamily: FONT_UI,
        chromeFontFamily: FONT_UI,
        fontSize: 12,
      },
      overrides: {
        common: {
          background: { fill: "transparent" },
        },
      },
    },
    ...options,
  });
  activeCharts.set(key, chart);
}

export function renderPriceHistoryChart(container, ticker, series) {
  if (!series?.length) {
    container.innerHTML = `<div class="chart-empty">Click <strong>Refresh</strong> to load Yahoo Finance price history for ${ticker || "your holdings"}.</div>`;
    return;
  }
  const first = series[0].close;
  const last = series[series.length - 1].close;
  const up = last >= first;

  mountChart("ddPrice", container, {
    data: series,
    series: [
      {
        type: "area",
        xKey: "date",
        yKey: "close",
        yName: `${ticker} Close ($)`,
        stroke: up ? COLORS.positiveStroke : COLORS.negativeStroke,
        fill: up ? COLORS.positiveArea : COLORS.negativeArea,
        strokeWidth: 2,
        marker: { enabled: false },
        tooltip: {
          renderer: ({ datum }) => ({
            heading: `${ticker} · ${datum.date}`,
            data: [{ label: "Close", value: `$${Number(datum.close).toFixed(2)}` }],
          }),
        },
      },
    ],
    axes: [
      {
        type: "category",
        position: "bottom",
        label: { color: COLORS.textMuted, fontFamily: FONT_MONO, fontSize: 10, minSpacing: 36 },
      },
      {
        type: "number",
        position: "left",
        label: {
          color: COLORS.textMuted,
          fontFamily: FONT_MONO,
          fontSize: 11,
          formatter: ({ value }) => `$${value}`,
        },
      },
    ],
    legend: { enabled: false },
  });
}

export function renderTelemetryChart(container, logs) {
  if (!logs?.length) {
    container.innerHTML = `<div class="chart-empty">Run a Chat insight or Deep Dive to populate live hybrid inference telemetry.</div>`;
    return;
  }

  const counts = { on_device: 0, in_cloud: 0, blocked: 0 };
  const latSums = { on_device: 0, in_cloud: 0 };

  for (const log of logs) {
    if (log.source === "on_device") {
      counts.on_device++;
      latSums.on_device += log.latencyMs || 0;
    } else if (log.source === "in_cloud") {
      counts.in_cloud++;
      latSums.in_cloud += log.latencyMs || 0;
    } else {
      counts.blocked++;
    }
  }

  const data = [
    {
      path: "On-Device (Nano)",
      requests: counts.on_device,
      avgMs: counts.on_device ? Math.round(latSums.on_device / counts.on_device) : 0,
      color: COLORS.positiveFill,
      stroke: COLORS.positiveStroke,
    },
    {
      path: "Cloud (gemini-3.8-flash)",
      requests: counts.in_cloud,
      avgMs: counts.in_cloud ? Math.round(latSums.in_cloud / counts.in_cloud) : 0,
      color: COLORS.cloudFill,
      stroke: COLORS.cloudStroke,
    },
    {
      path: "Blocked / Privacy Gate",
      requests: counts.blocked,
      avgMs: 0,
      color: COLORS.blockedFill,
      stroke: COLORS.blockedStroke,
    },
  ];

  mountChart("telemetry", container, {
    data,
    series: [
      {
        type: "bar",
        xKey: "path",
        yKey: "requests",
        yName: "Requests",
        cornerRadius: 1,
        itemStyler: ({ datum }) => ({ fill: datum.color, stroke: datum.stroke }),
        tooltip: {
          renderer: ({ datum }) => ({
            heading: datum.path,
            data: [
              { label: "Requests", value: String(datum.requests) },
              ...(datum.avgMs ? [{ label: "Avg Latency", value: `${datum.avgMs} ms` }] : []),
            ],
          }),
        },
      },
    ],
    axes: [
      {
        type: "category",
        position: "bottom",
        label: { color: COLORS.textSecondary, fontFamily: FONT_UI, fontSize: 11 },
      },
      {
        type: "number",
        position: "left",
        label: { color: COLORS.textMuted, fontFamily: FONT_MONO, fontSize: 11 },
      },
    ],
    legend: { enabled: false },
  });
}
