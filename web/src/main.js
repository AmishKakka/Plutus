import {
  appCheckInfo,
  authApi,
  firestoreApi,
  getActiveConfig,
  marketFunctions,
  refreshRemoteConfig,
  verifyAppCheckToken,
} from "./firebase.js";
import {
  appendChatMessage,
  bulkSavePositions,
  buyPosition,
  clearChatThread,
  clearTelemetry,
  deletePosition,
  getLocalMarketMap,
  listChatMessages,
  listPositions,
  listTelemetry,
  saveLocalMarketMap,
  savePosition,
  sellPosition,
  wipeLocalUserData,
} from "./data/idb.js";
import { DEMO_POSITIONS, SAMPLE_CSV_TEXT } from "./data/demo-portfolio.js";
import { MAX_CSV_FILE_BYTES, parsePortfolioCsv } from "./data/csv.js";
import {
  computePortfolioMetrics,
  fmtPct,
  fmtUsd,
  formatNewsForPrompt,
  formatPortfolioForNano,
} from "./data/portfolio-math.js";
import { checkNanoAvailability } from "./ai/readiness.js";
import { getCloudModelName } from "./ai/models.js";
import {
  buildAnonymizedCloudChatPrompt,
  buildCloudChatPrompt,
  buildDeepDivePositionPrompt,
  buildDeepDivePrompt,
  buildPrivateChatPrompt,
} from "./ai/prompts.js";
import { loadConversationContext, maybeCompressMemoryOnDevice } from "./ai/memory.js";
import {
  activateDeviceModels,
  getPrivateModelInstance,
  isDeviceModelInitialized,
  routeCloudChatInference,
  routeDeepDivePositionOverlay,
  routeDeepDiveResearch,
  routePrivateInference,
} from "./ai/router.js";
import {
  renderPriceHistoryChart,
  renderTelemetryChart,
} from "./ui/charts.js";
import {
  exportPositionsCsv,
  renderPositionsGrid,
  setPositionsQuickFilter,
} from "./ui/grid.js";
import { escapeHtml, renderSafeMarkdown } from "./ui/markdown.js";

const $ = (id) => document.getElementById(id);

// ==================== SINGLE-PAGE ROUTE MAP ====================
const ROUTE_TO_TAB = {
  "/": "home",
  "/deep-dive": "deepdive",
  "/privacy": "telemetry",
};

const TAB_TO_ROUTE = {
  home: "/",
  deepdive: "/deep-dive",
  telemetry: "/privacy",
};

function normalizePath(pathname) {
  if (!pathname || pathname === "/") return "/";
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
}

function getTabFromPathname(pathname) {
  return ROUTE_TO_TAB[normalizePath(pathname)] || "home";
}

const state = {
  user: null,
  activeTab: null,
  positions: [],
  marketMap: {},
  metrics: { rows: [], totals: {} },
  posModal: { editingTicker: null, mode: "buy" },
  strictMode: false,
  simulateNanoOffline: false,
  nanoInfo: null,
  appCheckVerified: null,
  lastDeepDive: null,
  lastDeepDiveContext: null,
  savedResearch: [],
  savedResearchLoaded: false,
};

// ==================== UTILITIES ====================
let toastTimer = null;
function showToast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3400);
}

function sourceBadgeHtml(receipt) {
  if (!receipt) return "";
  if (receipt.source === "on_device") {
    return `<span class="pill green">On-device · ${receipt.latencyMs}ms</span>`;
  }
  if (receipt.source === "in_cloud") {
    return `<span class="pill brass">Cloud (${escapeHtml(receipt.model || getCloudModelName())}) · ${receipt.latencyMs}ms</span>`;
  }
  if (receipt.source === "blocked" || receipt.source === "cancelled") {
    return `<span class="pill red">${escapeHtml(receipt.model || "Blocked")}</span>`;
  }
  return `<span class="pill">${escapeHtml(receipt.source)}</span>`;
}

function formatReceiptText(receipt) {
  if (!receipt) return "";
  const lines = [
    `Sensitivity: ${receipt.sensitivity}`,
    `Actual inferenceSource: ${receipt.source}`,
    `Model: ${receipt.model}`,
    `Latency: ${receipt.latencyMs} ms`,
    `Prompt Template Version: ${receipt.promptVersion || "v1.0"}`,
    `Public Tool Tickers Fetched: ${receipt.toolTickersSent?.length ? receipt.toolTickersSent.join(", ") : "none"}`,
    `Bytes Sent to Cloud LLM: ${receipt.cloudPayloadBytes ?? 0} bytes`,
  ];
  if (receipt.strippedSummary?.length) {
    lines.push(`Stripped Locally: ${receipt.strippedSummary.join(" | ")}`);
  }
  lines.push("--- Outgoing Cloud Payload ---");
  lines.push(receipt.cloudPayloadPreview || "Nothing left this device.");
  return lines.join("\n");
}

// ==================== PRIVACY GATE MODAL ====================
function requestPrivacyConsent({ cloudModel, anonymizedPrompt, strippedSummary }) {
  return new Promise((resolve) => {
    $("consent-model-name").textContent = cloudModel;
    $("consent-payload-pre").textContent = anonymizedPrompt;
    $("consent-stripped-list").innerHTML = strippedSummary
      .map((s) => `<li>${escapeHtml(s)}</li>`)
      .join("");
    $("modal-consent").classList.remove("hidden");

    const cleanup = (answer) => {
      $("modal-consent").classList.add("hidden");
      $("btn-consent-approve").onclick = null;
      $("btn-consent-cancel").onclick = null;
      resolve(answer);
    };

    $("btn-consent-approve").onclick = () => cleanup(true);
    $("btn-consent-cancel").onclick = () => cleanup(false);
  });
}

// ==================== READINESS MODAL & SIDEBAR STATUS ====================
async function refreshNanoStatus(openModalIfFirstVisit = false) {
  const info = await checkNanoAvailability();
  state.nanoInfo = info;

  const navBtn = $("btn-nav-nano");
  const navDot = $("nano-status-dot");
  const modalPill = $("modal-nano-pill");
  const modalDetail = $("modal-nano-detail");
  const activateBtn = $("btn-modal-activate-nano");

  let navLabel = "Nano Status";
  let dotTone = "brass";

  if (state.simulateNanoOffline) {
    navLabel = "Nano Simulated Offline";
    dotTone = "amber";
  } else if (info.status === "available" && isDeviceModelInitialized()) {
    navLabel = "Nano Ready (On-Device)";
    dotTone = "green";
  } else if (info.status === "available") {
    navLabel = "Nano Available";
    dotTone = "green";
  } else if (info.status === "downloadable" || info.status === "downloading") {
    navLabel = "Nano Downloadable";
    dotTone = "amber";
  } else {
    navLabel = "Cloud + Privacy Guard";
    dotTone = "brass";
  }

  if (navBtn) {
    navBtn.dataset.label = navLabel;
    navBtn.setAttribute("aria-label", navLabel);
  }
  if (navDot) {
    navDot.className = `nav-dot ${dotTone}`;
  }

  if (modalDetail) modalDetail.textContent = info.detail;
  if (modalPill && activateBtn) {
    if (info.status === "available") {
      modalPill.className = "pill green";
      modalPill.textContent = isDeviceModelInitialized() ? "Active" : "Available";
      activateBtn.textContent = isDeviceModelInitialized()
        ? "Re-verify Nano Session"
        : "Activate Gemini Nano Session";
    } else if (info.status === "downloadable" || info.status === "downloading") {
      modalPill.className = "pill amber";
      modalPill.textContent = info.status;
      activateBtn.textContent = "Download & Activate Gemini Nano";
    } else {
      modalPill.className = "pill brass";
      modalPill.textContent = "Unavailable";
      activateBtn.textContent = "Try Initializing Nano Anyway";
    }
    activateBtn.disabled = false;
  }

  const seenKey = `plutus_readiness_seen_${state.user?.uid || "guest"}`;
  if (openModalIfFirstVisit && !localStorage.getItem(seenKey)) {
    $("modal-readiness")?.classList.remove("hidden");
    localStorage.setItem(seenKey, "1");
  }
}

$("btn-nav-nano")?.addEventListener("click", async () => {
  closeOptionsPopover();
  await refreshNanoStatus(false);
  $("modal-readiness").classList.remove("hidden");
});

$("btn-modal-continue")?.addEventListener("click", () => {
  $("modal-readiness").classList.add("hidden");
});

$("modal-readiness")?.addEventListener("click", (e) => {
  if (e.target === $("modal-readiness")) $("modal-readiness").classList.add("hidden");
});

$("btn-modal-activate-nano")?.addEventListener("click", async () => {
  const btn = $("btn-modal-activate-nano");
  const wrap = $("modal-nano-progress-wrap");
  const fill = $("modal-nano-progress-fill");
  const text = $("modal-nano-progress-text");

  btn.disabled = true;
  wrap.classList.remove("hidden");
  fill.style.width = "10%";
  text.textContent = "Initializing Gemini Nano via Firebase AI Logic…";

  try {
    await activateDeviceModels((val) => {
      const pct = Math.max(10, Math.min(100, Math.round(val * 10000) / 100));
      fill.style.width = `${pct}%`;
      text.textContent = `Downloading Gemini Nano: ${pct}%`;
    });
    fill.style.width = "100%";
    text.textContent = "Gemini Nano activated on-device!";
    await refreshNanoStatus(false);
    showToast("Gemini Nano is active for private on-device inference.");
    setTimeout(() => $("modal-readiness").classList.add("hidden"), 600);
    if (state.lastDeepDive && !state.simulateNanoOffline) {
      runDeepDivePositionOverlay(state.lastDeepDive, state.lastDeepDiveContext);
    }
  } catch (err) {
    text.textContent = `Could not activate Nano: ${err?.message || err}. Plutus will use Privacy Gate + Cloud fallback.`;
    showToast("Nano unavailable on this browser — Cloud + Privacy Guard ready.");
  } finally {
    btn.disabled = false;
  }
});

// ==================== AUTH FLOW ====================
function showAuthError(msg) {
  const el = $("auth-error");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

$("btn-demo-login")?.addEventListener("click", async () => {
  showAuthError("");
  const btn = $("btn-demo-login");
  btn.disabled = true;
  try {
    await authApi.signInDemo();
  } catch (err) {
    showAuthError(err?.message || "Demo sign-in failed.");
  } finally {
    btn.disabled = false;
  }
});

$("btn-google-login")?.addEventListener("click", async () => {
  showAuthError("");
  const btn = $("btn-google-login");
  btn.disabled = true;
  try {
    await authApi.signInGoogle();
  } catch (err) {
    showAuthError(err?.message || "Google sign-in failed.");
  } finally {
    btn.disabled = false;
  }
});

$("email-auth-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthError("");
  const email = $("auth-email").value.trim();
  const pw = $("auth-password").value;
  try {
    await authApi.signInEmail(email, pw);
  } catch (err) {
    showAuthError(err?.message || "Email sign-in failed.");
  }
});

$("btn-email-signup")?.addEventListener("click", async () => {
  showAuthError("");
  const email = $("auth-email").value.trim();
  const pw = $("auth-password").value;
  if (!email || pw.length < 6) {
    showAuthError("Enter a valid email and a password of at least 6 characters.");
    return;
  }
  try {
    await authApi.signUpEmail(email, pw);
  } catch (err) {
    showAuthError(err?.message || "Account creation failed.");
  }
});

// Sign-out modal with optional local wipe
$("btn-open-signout")?.addEventListener("click", () => {
  closeOptionsPopover();
  $("chk-wipe-local").checked = false;
  $("modal-signout").classList.remove("hidden");
});
$("btn-signout-cancel")?.addEventListener("click", () => {
  $("modal-signout").classList.add("hidden");
});
$("modal-signout")?.addEventListener("click", (e) => {
  if (e.target === $("modal-signout")) $("modal-signout").classList.add("hidden");
});
$("btn-signout-confirm")?.addEventListener("click", async () => {
  const wipe = $("chk-wipe-local").checked;
  const uid = state.user?.uid;
  $("modal-signout").classList.add("hidden");
  if (wipe && uid) {
    await wipeLocalUserData(uid);
    localStorage.removeItem(`plutus_readiness_seen_${uid}`);
    showToast("Local IndexedDB vault wiped from this device.");
  }
  await authApi.signOut();
});

// ==================== OPTIONS POPOVER (MUTUALLY EXCLUSIVE) ====================
function syncOptionsUi() {
  const popover = $("options-popover");
  const optBtn = $("btn-nav-options");
  const strictRow = $("opt-strict-row");
  const simRow = $("opt-sim-row");
  const chkStrict = $("chk-strict-mode");
  const chkSim = $("chk-sim-offline");

  if (chkStrict) chkStrict.checked = state.strictMode;
  if (chkSim) chkSim.checked = state.simulateNanoOffline;
  strictRow?.classList.toggle("active-strict", state.strictMode);
  simRow?.classList.toggle("active-sim", state.simulateNanoOffline);

  const isOpen = popover ? !popover.classList.contains("hidden") : false;
  if (optBtn) {
    optBtn.setAttribute("aria-expanded", String(isOpen));
    optBtn.classList.toggle("active", isOpen || state.strictMode || state.simulateNanoOffline);
  }
}

function closeOptionsPopover() {
  const popover = $("options-popover");
  if (!popover || popover.classList.contains("hidden")) return;
  popover.classList.add("hidden");
  syncOptionsUi();
}

$("btn-nav-options")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const popover = $("options-popover");
  const btn = $("btn-nav-options");
  if (!popover || !btn) return;
  const willOpen = popover.classList.contains("hidden");
  if (willOpen) {
    const rect = btn.getBoundingClientRect();
    popover.style.top = `${Math.max(16, Math.round(rect.top - 8))}px`;
  }
  popover.classList.toggle("hidden");
  syncOptionsUi();
});

document.addEventListener("click", (e) => {
  const popover = $("options-popover");
  const optBtn = $("btn-nav-options");
  if (!popover || popover.classList.contains("hidden")) return;
  if (!popover.contains(e.target) && !optBtn?.contains(e.target)) {
    closeOptionsPopover();
  }
});

$("chk-strict-mode")?.addEventListener("change", async (e) => {
  const checked = e.target.checked;
  const wasSim = state.simulateNanoOffline;
  state.strictMode = checked;
  if (checked) {
    state.simulateNanoOffline = false;
  }
  syncOptionsUi();

  if (state.user) {
    firestoreApi.saveUserSettings(state.user.uid, { strictMode: state.strictMode });
  }
  if (wasSim) {
    await refreshNanoStatus(false);
  }
  showToast(
    state.strictMode
      ? "Strict On-Device ON: private queries fail closed if Nano is unavailable."
      : "Strict On-Device OFF: default hybrid routing active."
  );
});

$("chk-sim-offline")?.addEventListener("change", async (e) => {
  const checked = e.target.checked;
  const wasStrict = state.strictMode;
  state.simulateNanoOffline = checked;
  if (checked) {
    state.strictMode = false;
  }
  syncOptionsUi();

  if (wasStrict && state.user) {
    firestoreApi.saveUserSettings(state.user.uid, { strictMode: false });
  }
  await refreshNanoStatus(false);
  showToast(
    state.simulateNanoOffline
      ? "Simulating Nano Offline — Privacy Gate fallback active."
      : "Live Nano detection restored."
  );
});

// ==================== SIDEBAR NAVIGATION & SINGLE-PAGE ROUTING ====================
document.querySelectorAll(".nav-icon-btn[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

function switchTab(tabName, { pushHistory = true } = {}) {
  const validTab = TAB_TO_ROUTE[tabName] ? tabName : "home";
  state.activeTab = validTab;

  closeOptionsPopover();

  document.querySelectorAll(".nav-icon-btn[data-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === validTab);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `tab-${validTab}`);
  });

  if (pushHistory) {
    const targetRoute = TAB_TO_ROUTE[validTab];
    if (normalizePath(window.location.pathname) !== targetRoute) {
      window.history.pushState({ tab: validTab }, "", targetRoute);
    }
  }

  if (validTab === "telemetry") renderTelemetryView();
  if (validTab === "deepdive") renderSavedResearchList();
}

window.addEventListener("popstate", () => {
  const nextTab = getTabFromPathname(window.location.pathname);
  switchTab(nextTab, { pushHistory: false });
});

// Global Escape handler for popover & modals
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  closeOptionsPopover();
  if (!$("modal-add-position")?.classList.contains("hidden")) {
    closeAddPositionModal();
  }
  if (!$("modal-readiness")?.classList.contains("hidden")) {
    $("modal-readiness").classList.add("hidden");
  }
  if (!$("modal-signout")?.classList.contains("hidden")) {
    $("modal-signout").classList.add("hidden");
  }
});

// ==================== PORTFOLIO RENDERING ====================
async function reloadPortfolioState(preloadedPositions = null) {
  if (!state.user) return;
  const uid = state.user.uid;
  const [positions, marketMap] = await Promise.all([
    preloadedPositions ? Promise.resolve(preloadedPositions) : listPositions(uid),
    getLocalMarketMap(uid),
  ]);
  state.positions = positions;
  state.marketMap = marketMap;
  state.metrics = computePortfolioMetrics(state.positions, state.marketMap);

  renderPortfolioKpisAndTable();
  renderHoldingSelectors();
}

// ==================== ADD / UPDATE POSITION MODAL ====================
function switchInputSubtab(name) {
  document.querySelectorAll("#modal-add-position .subtab").forEach((b) => {
    b.classList.toggle("active", b.dataset.inputTab === name);
  });
  document.querySelectorAll("#modal-add-position .input-pane").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `input-${name}`);
  });
}

document.querySelectorAll("#modal-add-position .subtab").forEach((b) => {
  b.addEventListener("click", () => switchInputSubtab(b.dataset.inputTab));
});

function getExistingHolding(ticker) {
  const sym = String(ticker || "").trim().toUpperCase();
  if (!sym) return null;
  return state.positions.find((p) => p.ticker === sym) || null;
}

function updatePositionPreview() {
  const preview = $("man-preview");
  const saveBtn = $("btn-man-save");
  if (!preview || !saveBtn) return;

  const ticker = $("man-ticker")?.value.trim().toUpperCase() || "";
  const existing = getExistingHolding(ticker);
  const mode = existing ? state.posModal.mode : "buy";
  const shares = Number($("man-shares")?.value);
  const cost = Number($("man-cost")?.value);

  saveBtn.disabled = false;

  if (!existing) {
    preview.classList.add("hidden");
    return;
  }

  if (mode === "buy") {
    if (Number.isFinite(shares) && shares > 0 && Number.isFinite(cost) && cost > 0) {
      const nextShares = Math.round((existing.shares + shares) * 1_000_000) / 1_000_000;
      const nextAvg =
        Math.round(((existing.shares * existing.costBasis + shares * cost) / nextShares) * 100) / 100;
      preview.className = "banner green";
      preview.innerHTML = `<strong>Merged Result:</strong> ${nextShares} ${escapeHtml(ticker)} @ <strong>${fmtUsd(nextAvg)}</strong> avg cost`;
      preview.classList.remove("hidden");
    } else {
      preview.classList.add("hidden");
    }
    return;
  }

  if (mode === "sell") {
    if (!Number.isFinite(shares) || shares <= 0) {
      saveBtn.textContent = "Sell Shares";
      preview.classList.add("hidden");
      return;
    }
    if (shares > existing.shares + 1e-6) {
      preview.className = "banner red";
      preview.textContent = `Cannot sell ${shares} shares — you currently hold ${existing.shares} ${ticker}.`;
      preview.classList.remove("hidden");
      saveBtn.disabled = true;
      saveBtn.textContent = "Sell Shares";
      return;
    }
    const remaining = Math.round((existing.shares - shares) * 1_000_000) / 1_000_000;
    if (remaining <= 1e-6) {
      preview.className = "banner amber";
      preview.innerHTML = `<strong>Full Exit:</strong> Selling all ${existing.shares} shares will remove <strong>${escapeHtml(ticker)}</strong> from your local vault.`;
      preview.classList.remove("hidden");
      saveBtn.textContent = "Sell All & Remove";
    } else {
      preview.className = "banner green";
      preview.innerHTML = `<strong>Remaining:</strong> ${remaining} ${escapeHtml(ticker)} @ <strong>${fmtUsd(existing.costBasis)}</strong> avg cost (unchanged)`;
      preview.classList.remove("hidden");
      saveBtn.textContent = "Sell Shares";
    }
    return;
  }

  // Exact overwrite mode
  if (Number.isFinite(shares) && shares > 0 && Number.isFinite(cost) && cost > 0) {
    preview.className = "banner amber";
    preview.innerHTML = `<strong>Exact Overwrite:</strong> Sets ${escapeHtml(ticker)} to ${shares} sh @ <strong>${fmtUsd(cost)}</strong> avg cost.`;
    preview.classList.remove("hidden");
  } else {
    preview.classList.add("hidden");
  }
}

function syncPositionModalUi({ populateExact = false } = {}) {
  const ticker = $("man-ticker")?.value.trim().toUpperCase() || "";
  const existing = getExistingHolding(ticker);

  const summaryEl = $("man-current-summary");
  const modeBar = $("man-mode-bar");
  const formGrid = $("man-form-grid");
  const sharesLabel = $("man-shares-label");
  const sellAllBtn = $("btn-man-sell-all");
  const costField = $("man-cost-field");
  const costLabel = $("man-cost-label");
  const costInput = $("man-cost");
  const sharesInput = $("man-shares");
  const saveBtn = $("btn-man-save");
  const delBtn = $("btn-man-delete");

  if (!existing) {
    state.posModal.mode = "buy";
    summaryEl?.classList.add("hidden");
    modeBar?.classList.add("hidden");
    delBtn?.classList.add("hidden");
    sellAllBtn?.classList.add("hidden");
    costField?.classList.remove("hidden");
    if (costInput) costInput.required = true;
    formGrid?.classList.remove("form-grid-2");
    if (sharesLabel) sharesLabel.textContent = "Shares";
    if (sharesInput) sharesInput.placeholder = "25";
    if (costLabel) costLabel.textContent = "Cost Basis ($/sh)";
    if (costInput) costInput.placeholder = "182.50";
    if (saveBtn) {
      saveBtn.textContent = "Save Position";
      saveBtn.className = "";
    }
    updatePositionPreview();
    return;
  }

  const mode = state.posModal.mode;
  if (summaryEl) {
    summaryEl.innerHTML = `Currently holding <strong>${existing.shares} sh</strong> of <strong>${escapeHtml(existing.ticker)}</strong> @ <strong>${fmtUsd(existing.costBasis)}</strong> avg cost`;
    summaryEl.classList.remove("hidden");
  }
  modeBar?.classList.remove("hidden");
  delBtn?.classList.remove("hidden");

  document.querySelectorAll("#man-mode-bar .pos-mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.posMode === mode);
  });

  if (mode === "buy") {
    if (sharesLabel) sharesLabel.textContent = "Shares to Buy";
    if (sharesInput) sharesInput.placeholder = "10";
    sellAllBtn?.classList.add("hidden");
    costField?.classList.remove("hidden");
    if (costLabel) costLabel.textContent = "Buy Price ($/sh)";
    if (costInput) {
      costInput.required = true;
      costInput.placeholder = String(existing.costBasis);
    }
    formGrid?.classList.remove("form-grid-2");
    if (saveBtn) {
      saveBtn.textContent = "Buy & Merge";
      saveBtn.className = "";
    }
  } else if (mode === "sell") {
    if (sharesLabel) sharesLabel.textContent = "Shares to Sell";
    if (sharesInput) sharesInput.placeholder = `Max ${existing.shares}`;
    sellAllBtn?.classList.remove("hidden");
    costField?.classList.add("hidden");
    if (costInput) costInput.required = false;
    formGrid?.classList.add("form-grid-2");
    if (saveBtn) {
      saveBtn.textContent = "Sell Shares";
      saveBtn.className = "danger";
    }
  } else {
    if (sharesLabel) sharesLabel.textContent = "Total Shares";
    if (sharesInput) sharesInput.placeholder = String(existing.shares);
    sellAllBtn?.classList.add("hidden");
    costField?.classList.remove("hidden");
    if (costLabel) costLabel.textContent = "Avg Cost ($/sh)";
    if (costInput) {
      costInput.required = true;
      costInput.placeholder = String(existing.costBasis);
    }
    formGrid?.classList.remove("form-grid-2");
    if (populateExact) {
      if (sharesInput) sharesInput.value = existing.shares;
      if (costInput) costInput.value = existing.costBasis;
    }
    if (saveBtn) {
      saveBtn.textContent = "Save Exact Values";
      saveBtn.className = "";
    }
  }

  updatePositionPreview();
}

function openAddPositionModal({ editTicker = null } = {}) {
  closeOptionsPopover();
  switchInputSubtab("manual");

  const titleEl = $("add-modal-title");
  const subtabsEl = $("add-modal-subtabs");
  const tickerInput = $("man-ticker");
  const resetBtn = $("btn-man-reset");

  $("input-manual").reset();

  if (editTicker) {
    const existing = getExistingHolding(editTicker);
    if (!existing) return;
    state.posModal = { editingTicker: existing.ticker, mode: "buy" };
    if (titleEl) titleEl.textContent = `Update ${existing.ticker}`;
    subtabsEl?.classList.add("hidden");
    resetBtn?.classList.add("hidden");
    if (tickerInput) {
      tickerInput.value = existing.ticker;
      tickerInput.readOnly = true;
    }
    syncPositionModalUi();
    $("modal-add-position").classList.remove("hidden");
    $("man-shares")?.focus();
  } else {
    state.posModal = { editingTicker: null, mode: "buy" };
    if (titleEl) titleEl.textContent = "Add Position";
    subtabsEl?.classList.remove("hidden");
    resetBtn?.classList.remove("hidden");
    if (tickerInput) {
      tickerInput.value = "";
      tickerInput.readOnly = false;
    }
    syncPositionModalUi();
    $("modal-add-position").classList.remove("hidden");
    tickerInput?.focus();
  }
}

function closeAddPositionModal() {
  $("modal-add-position")?.classList.add("hidden");
  state.posModal = { editingTicker: null, mode: "buy" };
  if ($("man-ticker")) $("man-ticker").readOnly = false;
  $("btn-man-delete")?.classList.add("hidden");
}

document.querySelectorAll("#man-mode-bar .pos-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextMode = btn.dataset.posMode;
    if (!nextMode || state.posModal.mode === nextMode) return;
    const prevMode = state.posModal.mode;
    state.posModal.mode = nextMode;
    if (nextMode === "exact") {
      syncPositionModalUi({ populateExact: true });
    } else {
      if (prevMode === "exact") {
        $("man-shares").value = "";
        $("man-cost").value = "";
      }
      syncPositionModalUi();
    }
    $("man-shares")?.focus();
  });
});

$("btn-man-sell-all")?.addEventListener("click", () => {
  const existing = getExistingHolding($("man-ticker")?.value);
  if (!existing) return;
  $("man-shares").value = existing.shares;
  updatePositionPreview();
});

$("man-ticker")?.addEventListener("input", () => {
  if (state.posModal.editingTicker) return;
  syncPositionModalUi();
});

$("man-shares")?.addEventListener("input", updatePositionPreview);
$("man-cost")?.addEventListener("input", updatePositionPreview);

$("btn-man-delete")?.addEventListener("click", async () => {
  if (!state.user) return;
  const ticker = ($("man-ticker")?.value || state.posModal.editingTicker || "").trim().toUpperCase();
  if (!ticker) return;
  await deletePosition(state.user.uid, ticker);
  closeAddPositionModal();
  await reloadPortfolioState();
  showToast(`Removed ${ticker} from local IndexedDB.`);
});

$("btn-open-add-modal")?.addEventListener("click", () => {
  openAddPositionModal();
});

$("btn-add-modal-close")?.addEventListener("click", closeAddPositionModal);

$("modal-add-position")?.addEventListener("click", (e) => {
  if (e.target === $("modal-add-position")) closeAddPositionModal();
});

// ==================== HOME KPIs & AG GRID ====================
const gridHandlers = {
  onDeepDive: (ticker) => {
    const ddSel = $("dd-holding-select");
    if (ddSel) ddSel.value = ticker;
    switchTab("deepdive");
    runDeepDive(ticker);
  },
  onEdit: (ticker) => openAddPositionModal({ editTicker: ticker }),
};

function renderPortfolioKpisAndTable() {
  const { rows, totals } = state.metrics;

  $("kpi-total-val").textContent = fmtUsd(totals.totalValue || 0);
  const holdingsCount = totals.positionCount || 0;
  $("kpi-pos-count").textContent = `${holdingsCount} holdings · local vault`;

  const dayPnL = totals.totalDayPnL || 0;
  const dayEl = $("kpi-day-move");
  dayEl.textContent = `${dayPnL >= 0 ? "+" : ""}${fmtUsd(dayPnL)}`;
  dayEl.className = `kpi-val-day ${dayPnL >= 0 ? "pos" : "neg"}`;

  const dayPctEl = $("kpi-day-pct");
  dayPctEl.textContent = fmtPct(totals.totalDayPnLPct || 0);
  dayPctEl.className = `pill ${dayPnL >= 0 ? "green" : "red"}`;

  const best = rows.length
    ? rows.reduce((top, r) => (r.unrealizedPnL > top.unrealizedPnL ? r : top), rows[0])
    : null;
  const bestTickerEl = $("kpi-best-ticker");
  const bestPctEl = $("kpi-best-pct");
  const bestSubEl = $("kpi-best-sub");
  if (best) {
    bestTickerEl.textContent = best.ticker;
    bestPctEl.textContent = fmtPct(best.unrealizedPnLPct || 0);
    bestPctEl.className = `pill ${best.unrealizedPnL >= 0 ? "green" : "red"}`;
    bestSubEl.textContent = `${best.unrealizedPnL >= 0 ? "+" : "-"}${fmtUsd(
      Math.abs(best.unrealizedPnL)
    )} unrealized`;
  } else {
    bestTickerEl.textContent = "—";
    bestPctEl.textContent = "—";
    bestPctEl.className = "pill";
    bestSubEl.textContent = "No holdings yet";
  }

  renderPositionsGrid($("positions-grid"), rows, gridHandlers);
}

$("grid-quick-filter")?.addEventListener("input", (e) => {
  setPositionsQuickFilter(e.target.value);
});

$("btn-export-csv")?.addEventListener("click", () => {
  if (!state.positions.length) {
    showToast("No positions to export.");
    return;
  }
  exportPositionsCsv(state.positions);
  showToast(`Exported ${state.positions.length} holding(s) locally as CSV.`);
});

function renderHoldingSelectors() {
  const rows = state.metrics.rows || [];
  const ddSel = $("dd-holding-select");
  if (!ddSel) return;
  const prev = ddSel.value;
  if (!rows.length) {
    ddSel.innerHTML = `<option value="">No holdings yet</option>`;
    ddSel.disabled = true;
    return;
  }
  ddSel.disabled = false;
  ddSel.innerHTML = rows
    .map((r) => `<option value="${escapeHtml(r.ticker)}">${escapeHtml(r.ticker)}</option>`)
    .join("");
  ddSel.value = rows.some((r) => r.ticker === prev) ? prev : rows[0].ticker;
}

// ==================== LIVE MARKET DATA CALLABLE ====================
async function refreshLiveMarketData() {
  if (!state.user || !state.positions.length) {
    showToast("Add positions first to fetch live market data.");
    return;
  }

  const tickers = Array.from(new Set(state.positions.map((p) => p.ticker)));
  const btn = $("btn-refresh-market");
  const banner = $("market-status-banner");
  btn.disabled = true;
  btn.textContent = "Refreshing…";
  banner.className = "banner brass";
  banner.classList.remove("hidden");
  banner.textContent = `Fetching live quotes & headlines for ${tickers.length} public tickers (${tickers.join(", ")})…`;

  try {
    const data = await marketFunctions.getMarketContext(tickers);
    await saveLocalMarketMap(state.user.uid, data.results || {});
    await reloadPortfolioState();
    const liveCount = Object.values(data.results || {}).filter((r) => r.quote?.price).length;
    const newsCount = Object.values(data.results || {}).reduce((s, r) => s + (r.news?.length || 0), 0);
    banner.className = "banner green";
    banner.textContent = `Updated ${liveCount}/${tickers.length} live quotes & ${newsCount} headlines. ${data.privacyNote || ""}`;
    showToast(`Updated ${liveCount} live quotes & ${newsCount} headlines.`);
  } catch (err) {
    console.error("Market refresh failed:", err);
    banner.className = "banner amber";
    banner.textContent = `Live refresh fallback: ${err?.message || err}. Using local cached/demo prices.`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Refresh";
  }
}

$("btn-refresh-market")?.addEventListener("click", refreshLiveMarketData);

$("btn-load-demo")?.addEventListener("click", async () => {
  if (!state.user) return;
  await bulkSavePositions(state.user.uid, DEMO_POSITIONS, true);
  await reloadPortfolioState();
  showToast("Loaded 12-position synthetic demo portfolio into IndexedDB.");
});

// ==================== CSV IMPORT & MANUAL ENTRY ====================
$("btn-download-sample-csv")?.addEventListener("click", () => {
  const blob = new Blob([SAMPLE_CSV_TEXT], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "plutus-sample-portfolio.csv";
  a.click();
  URL.revokeObjectURL(url);
});

$("csv-file-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const area = $("csv-preview-area");
  area.classList.remove("hidden");

  if (file.size > MAX_CSV_FILE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(2);
    area.innerHTML = `<div class="banner red"><strong>File too large (${mb} MB):</strong> Client-side CSV import is capped at 5 MB (max 1,000 rows).</div>`;
    return;
  }

  const text = await file.text();
  const { validRows, errors } = parsePortfolioCsv(text);

  const errHtml = errors.length
    ? `<div class="banner red"><strong>Validation issues (${errors.length}):</strong><br/>${errors.slice(0, 6).map(escapeHtml).join("<br/>")}</div>`
    : "";

  const previewHtml = validRows.length
    ? `
      <div class="banner green">
        <div class="row" style="justify-content:space-between">
          <span><strong>${validRows.length} valid row(s)</strong> parsed locally.</span>
          <button type="button" id="btn-import-csv-confirm" class="sm">Import ${validRows.length} Row(s)</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Ticker</th><th>Shares</th><th>Cost Basis</th></tr></thead>
          <tbody>
            ${validRows
              .slice(0, 8)
              .map(
                (r) =>
                  `<tr><td><strong>${escapeHtml(r.ticker)}</strong></td><td>${r.shares}</td><td>${fmtUsd(r.costBasis)}</td></tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `
    : `<div class="banner amber">No valid rows found in CSV.</div>`;

  area.innerHTML = errHtml + previewHtml;

  const confirmBtn = $("btn-import-csv-confirm");
  if (confirmBtn) {
    confirmBtn.addEventListener("click", async () => {
      const replace = $("chk-csv-replace").checked;
      const saved = await bulkSavePositions(state.user.uid, validRows, replace);
      area.classList.add("hidden");
      area.innerHTML = "";
      $("csv-file-input").value = "";
      closeAddPositionModal();
      await reloadPortfolioState();
      showToast(`Saved ${saved.length} merged holding(s) into local IndexedDB.`);
    });
  }
});

// Manual Form (Add / Buy More / Sell / Set Exact)
$("btn-man-reset")?.addEventListener("click", () => {
  $("input-manual").reset();
  state.posModal = { editingTicker: null, mode: "buy" };
  if ($("man-ticker")) $("man-ticker").readOnly = false;
  syncPositionModalUi();
  $("man-ticker")?.focus();
});

$("input-manual")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.user) return;

  const ticker = $("man-ticker").value.trim().toUpperCase();
  const shares = Number($("man-shares").value);
  const costBasis = Number($("man-cost").value);
  const existing = getExistingHolding(ticker);
  const mode = existing ? state.posModal.mode : "buy";

  try {
    if (mode === "sell") {
      const res = await sellPosition(state.user.uid, { ticker, shares });
      closeAddPositionModal();
      await reloadPortfolioState();
      if (res.removed) {
        showToast(`Sold all ${res.previous.shares} ${ticker} — position removed from vault.`);
      } else {
        showToast(
          `Sold ${shares} ${ticker} → ${res.position.shares} sh remaining @ ${fmtUsd(res.position.costBasis)} avg.`
        );
      }
      return;
    }

    if (mode === "exact") {
      const saved = await savePosition(state.user.uid, { ticker, shares, costBasis });
      closeAddPositionModal();
      await reloadPortfolioState();
      showToast(`Updated ${saved.ticker} to ${saved.shares} sh @ ${fmtUsd(saved.costBasis)} avg.`);
      return;
    }

    const res = await buyPosition(state.user.uid, { ticker, shares, costBasis });
    closeAddPositionModal();
    await reloadPortfolioState();
    if (res.merged) {
      showToast(
        `Bought ${shares} ${ticker} @ ${fmtUsd(costBasis)} → now ${res.position.shares} sh @ ${fmtUsd(res.position.costBasis)} avg.`
      );
    } else {
      showToast(`Saved ${res.position.shares} ${ticker} @ ${fmtUsd(res.position.costBasis)} in IndexedDB.`);
    }
  } catch (err) {
    showToast(err?.message || "Could not save position.");
  }
});

// ==================== HYBRID PRIVATE ADVISOR CHAT ====================
async function renderChatFeed(preloadedMessages = null) {
  if (!state.user) return [];
  const messages = preloadedMessages ?? (await listChatMessages(state.user.uid));
  const feed = $("chat-feed");
  if (!feed) return messages;

  if (!messages.length) {
    feed.innerHTML = `
      <p class="muted" style="margin: 0">
        Ask about your holdings, performance, or market concepts. Private prompts stay on-device.
      </p>
    `;
    return messages;
  }

  feed.innerHTML = messages
    .map((m) => {
      if (m.role === "user") {
        const isCloud = m.meta?.mode === "cloud" || m.meta?.mode === "public-hybrid";
        return `<div class="msg user"><div class="msg-head"><strong>You</strong><span>${isCloud ? "Cloud" : "On-device"}</span></div><div class="msg-body">${renderSafeMarkdown(m.text)}</div></div>`;
      }
      const receiptHtml = m.meta?.receipt
        ? `<details class="receipt-box"><summary>Privacy Receipt (${m.meta.receipt.cloudPayloadBytes || 0} B cloud)</summary><pre class="receipt-pre">${escapeHtml(formatReceiptText(m.meta.receipt))}</pre></details>`
        : "";
      return `
        <div class="msg assistant">
          <div class="msg-head">
            <strong>Plutus</strong>
            ${sourceBadgeHtml(m.meta?.receipt)}
          </div>
          <div class="msg-body">${renderSafeMarkdown(m.text)}</div>
          ${receiptHtml}
        </div>
      `;
    })
    .join("");

  feed.scrollTop = feed.scrollHeight;
  return messages;
}

async function sendChatQuestion(question) {
  const trimmed = question.trim();
  if (!state.user || !trimmed) return;
  const uid = state.user.uid;
  const mode = $("chat-mode-select").value;
  const isCloudMode = mode === "cloud";
  const cfg = getActiveConfig();
  const wasNanoReady = isDeviceModelInitialized();

  const sendBtn = $("btn-chat-send");
  sendBtn.disabled = true;

  await appendChatMessage(uid, { role: "user", text: trimmed, meta: { mode } });

  let ctx = null;
  let messages;
  if (isCloudMode) {
    messages = await renderChatFeed();
  } else {
    ctx = await loadConversationContext(uid);
    messages = ctx.messages;
    await renderChatFeed(messages);
  }

  const feed = $("chat-feed");
  const liveBubble = document.createElement("div");
  liveBubble.className = "msg assistant";
  liveBubble.innerHTML = `
    <div class="msg-head">
      <strong>Plutus</strong>
      <span class="pill amber" id="live-chat-badge">Routing…</span>
    </div>
    <div class="msg-body" id="live-chat-body"><span class="muted">Thinking…</span></div>
  `;
  feed.appendChild(liveBubble);
  feed.scrollTop = feed.scrollHeight;

  const liveBody = liveBubble.querySelector("#live-chat-body");
  const liveBadge = liveBubble.querySelector("#live-chat-badge");

  try {
    let result;
    if (isCloudMode) {
      const marketNewsText = /news|moving|market/i.test(trimmed)
        ? formatNewsForPrompt(
            state.marketMap,
            state.metrics.rows.map((r) => r.ticker),
            8
          )
        : "";
      const publicPrompt = buildCloudChatPrompt({
        question: trimmed,
        marketNewsText,
      });
      result = await routeCloudChatInference({
        uid,
        feature: "Cloud Chat",
        prompt: publicPrompt,
        onChunk: (partial) => {
          liveBody.innerHTML = renderSafeMarkdown(partial);
          feed.scrollTop = feed.scrollHeight;
        },
        cfg,
      });
    } else {
      const tickers = state.metrics.rows.map((r) => r.ticker);
      const newsText = formatNewsForPrompt(state.marketMap, tickers, 8);
      const loadedTickers = tickers.filter((t) => state.marketMap[t]?.quote);
      const portfolioText = formatPortfolioForNano(state.metrics, cfg.max_portfolio_context_rows);
      const privatePrompt = buildPrivateChatPrompt({
        portfolioText,
        marketNewsText: newsText,
        memo: ctx.memo,
        recentTurns: ctx.recentTurns.slice(0, -1),
        question: trimmed,
        cfg,
      });

      result = await routePrivateInference({
        uid,
        feature: "Private Portfolio Chat",
        privatePrompt,
        buildAnonymizedPrompt: (anonymizedText) =>
          buildAnonymizedCloudChatPrompt({
            anonymizedText,
            marketNewsText: newsText,
            question: trimmed,
          }),
        metrics: state.metrics,
        positions: state.positions,
        tickersFetchedByTools: loadedTickers,
        strictMode: state.strictMode,
        simulateNanoOffline: state.simulateNanoOffline,
        onChunk: (partial) => {
          liveBody.innerHTML = renderSafeMarkdown(partial);
          feed.scrollTop = feed.scrollHeight;
        },
        onNeedConsent: requestPrivacyConsent,
        cfg,
      });
    }

    const assistantMsg = await appendChatMessage(uid, {
      role: "assistant",
      text: result.text,
      meta: { receipt: result.receipt },
    });

    const updatedMessages = [...messages, assistantMsg];
    await renderChatFeed(updatedMessages);
    if (wasNanoReady !== isDeviceModelInitialized()) {
      await refreshNanoStatus(false);
    }

    // Opportunistic on-device rolling memory compression (quietly in background)
    const canUseNano = !state.simulateNanoOffline && state.nanoInfo?.status === "available";
    maybeCompressMemoryOnDevice({
      uid,
      privateModel: getPrivateModelInstance(),
      canUseNano,
      messages: updatedMessages,
      memo: ctx?.memoRec ?? null,
    }).catch(() => {});
  } catch (err) {
    liveBadge.className = "pill red";
    liveBadge.textContent = "Error";
    liveBody.textContent = `Error: ${err?.message || err}`;
  } finally {
    sendBtn.disabled = false;
  }
}

$("chat-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("chat-input").value.trim();
  if (!q) return;
  $("chat-input").value = "";
  await sendChatQuestion(q);
});

$("chat-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("chat-form").requestSubmit();
  }
});

$("btn-new-thread")?.addEventListener("click", async () => {
  if (!state.user) return;
  await clearChatThread(state.user.uid);
  await renderChatFeed([]);
  showToast("Started a fresh local chat thread.");
});

// ==================== DEEP DIVE RESEARCH (CLOUD ONLY) ====================
async function runDeepDive(tickerInput) {
  const ticker = String(tickerInput || $("dd-holding-select")?.value || "")
    .trim()
    .toUpperCase();
  if (!ticker || !state.user) {
    if (!ticker) showToast("Add a position to your portfolio first.");
    return;
  }

  const ddSel = $("dd-holding-select");
  if (ddSel && ddSel.value !== ticker) {
    ddSel.value = ticker;
  }

  const btn = $("btn-run-deepdive");
  const status = $("dd-status");
  btn.disabled = true;
  btn.textContent = "Fetching…";
  status?.classList.add("hidden");

  try {
    const researchContext = await marketFunctions.getTickerResearch(ticker);
    btn.textContent = "Synthesizing…";

    const cfg = getActiveConfig();
    const prompt = buildDeepDivePrompt(researchContext, cfg);
    const { report, receipt } = await routeDeepDiveResearch({
      uid: state.user.uid,
      ticker,
      prompt,
      cfg,
    });

    const series = researchContext.series || [];
    state.lastDeepDive = report;
    state.lastDeepDiveContext = researchContext;

    renderDeepDiveReport(report, series, receipt, researchContext);
    status?.classList.add("hidden");
  } catch (err) {
    console.error("Deep Dive error:", err);
    if (status) {
      status.className = "banner red dd-status-inline";
      status.textContent = `Deep Dive failed: ${err?.message || err}`;
      status.classList.remove("hidden");
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Cloud Deep Dive";
  }
}

let ddOverlaySeq = 0;

async function runDeepDivePositionOverlay(report, researchContext = null) {
  const callout = $("dd-position-callout");
  if (!callout || !state.user || !report?.ticker) {
    callout?.classList.add("hidden");
    return;
  }

  const seq = ++ddOverlaySeq;
  const ticker = String(report.ticker).trim().toUpperCase();
  const positionRow = (state.metrics?.rows || []).find((r) => r.ticker === ticker) || null;
  const totals = state.metrics?.totals || {};

  const titleEl = $("dd-position-title");
  const badgeEl = $("dd-position-badge");
  const metricsEl = $("dd-position-metrics");
  const bodyEl = $("dd-position-body");
  const receiptWrap = $("dd-position-receipt-wrap");
  const receiptPre = $("dd-position-receipt-pre");
  const refreshBtn = $("btn-dd-position-refresh");

  callout.classList.remove("hidden");
  receiptWrap?.classList.add("hidden");
  if (receiptPre) receiptPre.textContent = "";

  if (titleEl) {
    titleEl.textContent = positionRow
      ? `What This Means for Your ${ticker} Position`
      : `What This Means for Your Portfolio (${ticker} Not Held)`;
  }

  // Render instant JS-verified local vault snapshot (zero latency, 100% on-device)
  if (metricsEl) {
    if (positionRow) {
      const pnlClass = positionRow.unrealizedPnL >= 0 ? "pos" : "neg";
      const weightClass = positionRow.weightPct >= 15 ? "warn" : "";
      metricsEl.innerHTML = `
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Local Holding</span>
          <span class="dd-pos-stat-val">${positionRow.shares} sh · ${fmtUsd(positionRow.marketValue)}</span>
        </div>
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Avg Cost Basis</span>
          <span class="dd-pos-stat-val">${fmtUsd(positionRow.costBasis)}</span>
        </div>
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Portfolio Weight</span>
          <span class="dd-pos-stat-val ${weightClass}">${positionRow.weightPct.toFixed(1)}%${positionRow.weightPct >= 15 ? " · High" : ""}</span>
        </div>
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Unrealized P&amp;L</span>
          <span class="dd-pos-stat-val ${pnlClass}">${fmtUsd(positionRow.unrealizedPnL)} (${fmtPct(positionRow.unrealizedPnLPct)})</span>
        </div>
      `;
      metricsEl.classList.remove("hidden");
    } else if (totals.positionCount > 0) {
      metricsEl.innerHTML = `
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Local Holding</span>
          <span class="dd-pos-stat-val">0 shares</span>
        </div>
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Vault Total</span>
          <span class="dd-pos-stat-val">${fmtUsd(totals.totalValue || 0)}</span>
        </div>
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Active Positions</span>
          <span class="dd-pos-stat-val">${totals.positionCount}</span>
        </div>
        <div class="dd-pos-stat">
          <span class="dd-pos-stat-label">Cloud Sync</span>
          <span class="dd-pos-stat-val pos">0 B (Local Only)</span>
        </div>
      `;
      metricsEl.classList.remove("hidden");
    } else {
      metricsEl.classList.add("hidden");
      metricsEl.innerHTML = "";
    }
  }

  if (!totals.positionCount) {
    if (badgeEl) {
      badgeEl.className = "pill";
      badgeEl.textContent = "Local Vault Empty";
    }
    if (bodyEl) {
      bodyEl.innerHTML = `<p class="muted" style="margin:0">Add holdings or load the Demo portfolio in your local vault to collide this public cloud report with your holdings and cost basis on-device.</p>`;
    }
    return;
  }

  const wasNanoReady = isDeviceModelInitialized();
  if (refreshBtn) refreshBtn.disabled = true;
  if (badgeEl) {
    badgeEl.className = "pill brass";
    badgeEl.textContent = "Synthesizing on-device…";
  }
  if (bodyEl) {
    bodyEl.innerHTML = `
      <div class="dd-position-loading">
        <span class="dd-position-dot" aria-hidden="true"></span>
        <span>Gemini Nano is privately colliding this cloud report with your local ${escapeHtml(ticker)} context…</span>
      </div>
    `;
  }

  const cfg = getActiveConfig();
  const prompt = buildDeepDivePositionPrompt({
    report,
    positionRow,
    portfolioMetrics: state.metrics,
    researchContext,
  });

  const res = await routeDeepDivePositionOverlay({
    uid: state.user.uid,
    ticker,
    prompt,
    simulateNanoOffline: state.simulateNanoOffline,
    onChunk: (partial) => {
      if (seq !== ddOverlaySeq) return;
      if (bodyEl) bodyEl.innerHTML = renderSafeMarkdown(partial);
    },
    cfg,
  });

  if (seq !== ddOverlaySeq) return;
  if (refreshBtn) refreshBtn.disabled = false;

  if (res.status === "ready") {
    if (badgeEl) {
      badgeEl.className = "pill green";
      badgeEl.textContent = `On-device · Gemini Nano · ${res.receipt.latencyMs}ms · 0 B cloud`;
    }
    if (bodyEl) {
      bodyEl.innerHTML = renderSafeMarkdown(res.text);
    }
    if (receiptPre && receiptWrap) {
      receiptPre.textContent = formatReceiptText(res.receipt);
      receiptWrap.classList.remove("hidden");
    }
    if (wasNanoReady !== isDeviceModelInitialized()) {
      await refreshNanoStatus(false);
    }
    return;
  }

  if (res.status === "simulated-offline") {
    if (badgeEl) {
      badgeEl.className = "pill brass";
      badgeEl.textContent = "Paused (Simulated Offline) · 0 B cloud";
    }
    if (bodyEl) {
      bodyEl.innerHTML = `
        <div class="dd-position-cta">
          <span><strong>Simulated Nano Offline is active.</strong> Plutus paused the private takeaway rather than sending your holdings or cost basis to the cloud.</span>
          <button type="button" id="btn-dd-restore-nano" class="secondary sm">Restore Live Nano</button>
        </div>
      `;
      bodyEl.querySelector("#btn-dd-restore-nano")?.addEventListener("click", async () => {
        state.simulateNanoOffline = false;
        syncOptionsUi();
        await refreshNanoStatus(false);
        runDeepDivePositionOverlay(state.lastDeepDive, state.lastDeepDiveContext);
      });
    }
    if (receiptPre && receiptWrap && res.receipt) {
      receiptPre.textContent = formatReceiptText(res.receipt);
      receiptWrap.classList.remove("hidden");
    }
    return;
  }

  // Gemini Nano unavailable or needs user-gesture activation
  if (badgeEl) {
    badgeEl.className = "pill brass";
    badgeEl.textContent = "On-device Nano required · 0 B cloud";
  }
  if (bodyEl) {
    bodyEl.innerHTML = `
      <div class="dd-position-cta">
        <span>Activate <strong>Gemini Nano</strong> on-device to synthesize a private takeaway combining this cloud report with your local holdings and cost basis — zero bytes are ever sent to the cloud or Firestore.</span>
        <button type="button" id="btn-dd-activate-nano" class="sm">Activate Gemini Nano</button>
      </div>
    `;
    bodyEl.querySelector("#btn-dd-activate-nano")?.addEventListener("click", async () => {
      await refreshNanoStatus(false);
      $("modal-readiness")?.classList.remove("hidden");
    });
  }
}

function renderDeepDiveFundamentals(ctx) {
  const el = $("dd-fundamentals-strip");
  if (!el) return;
  if (!ctx || (!ctx.outlook && !ctx.financialStatements)) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }

  const out = ctx.outlook || {};
  const stmts = ctx.financialStatements || {};
  const pt = out.priceTargets || {};
  const rec = out.recommendationsSummary || {};
  const revPts = stmts.incomeStatement?.TotalRevenue || [];
  const latestRev = revPts[revPts.length - 1];
  const fcfPts = stmts.cashFlow?.FreeCashFlow || [];
  const latestFcf = fcfPts[fcfPts.length - 1];
  const nextEarn = stmts.earningsDates?.[0] || "—";

  const cards = [
    {
      label: "Sector / Industry",
      val: out.sector || "—",
      sub: out.industry || "Yahoo assetProfile",
    },
    {
      label: "Analyst Target (Mean)",
      val: pt.targetMean != null ? fmtUsd(pt.targetMean) : "—",
      sub:
        pt.targetLow != null && pt.targetHigh != null
          ? `Range ${fmtUsd(pt.targetLow)} – ${fmtUsd(pt.targetHigh)} (${pt.analystCount || "?"} analysts)`
          : "Yahoo Outlook",
    },
    {
      label: "Consensus Rating",
      val: rec.recommendationKey ? rec.recommendationKey.toUpperCase() : "—",
      sub:
        rec.buy != null
          ? `SB ${rec.strongBuy || 0} · B ${rec.buy || 0} · H ${rec.hold || 0} · S ${(rec.sell || 0) + (rec.strongSell || 0)}`
          : "Yahoo Recommendations",
    },
    {
      label: "Annual Revenue / FCF",
      val: latestRev ? `${latestRev.formatted}` : "—",
      sub: `${latestFcf ? `FCF ${latestFcf.formatted}` : "FCF —"} · Earnings: ${nextEarn}`,
    },
  ];

  el.innerHTML = cards
    .map(
      (c) => `
      <div class="dd-fund-item">
        <div class="dd-fund-label">${escapeHtml(c.label)}</div>
        <div class="dd-fund-val">${escapeHtml(c.val)}</div>
        <div class="dd-fund-sub">${escapeHtml(c.sub)}</div>
      </div>`
    )
    .join("");
  el.classList.remove("hidden");
}

function renderDeepDiveReport(report, series, receipt, researchContext = null) {
  $("dd-result-area").classList.remove("hidden");
  $("dd-report-headline").textContent = report.headline || `${report.ticker} — Public Deep Dive`;
  $("dd-source-badge").className = "pill brass";
  $("dd-source-badge").textContent = `Cloud (${report.model || getCloudModelName()})${receipt ? ` · ${receipt.latencyMs}ms` : ""}`;
  $("dd-thesis-box").innerHTML = `<strong>Investment Thesis:</strong> ${escapeHtml(report.thesis || "")}`;
  renderDeepDiveFundamentals(researchContext);

  const renderList = (id, items) => {
    $(id).innerHTML = (items || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("") || "<li>—</li>";
  };
  renderList("dd-bull", report.bull);
  renderList("dd-bear", report.bear);
  renderList("dd-risks", report.risks);
  renderList("dd-catalysts", report.catalysts);

  $("dd-sources").innerHTML =
    (report.sources || [])
      .map((s) => {
        const safeUrl = /^https?:\/\//i.test(String(s.url || "").trim()) ? String(s.url).trim() : "";
        return safeUrl
          ? `<li><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title || safeUrl)}</a></li>`
          : `<li>${escapeHtml(s.title || "Public market source")}</li>`;
      })
      .join("") || "<li>Public market snapshot</li>";

  $("dd-receipt-pre").textContent = receipt
    ? formatReceiptText(receipt)
    : "Loaded from saved public Firestore research.";

  renderPriceHistoryChart($("chart-dd-price"), report.ticker, series);

  // Immediately collide the public cloud report with the user's private local vault on-device
  runDeepDivePositionOverlay(report, researchContext);
}

$("btn-run-deepdive")?.addEventListener("click", () => runDeepDive());

$("btn-dd-position-refresh")?.addEventListener("click", () => {
  if (!state.lastDeepDive) return;
  runDeepDivePositionOverlay(state.lastDeepDive, state.lastDeepDiveContext);
});

$("btn-save-deepdive")?.addEventListener("click", async () => {
  if (!state.user || !state.lastDeepDive) return;
  try {
    await firestoreApi.savePublicResearch(state.user.uid, state.lastDeepDive);
    showToast(
      `Saved public ${state.lastDeepDive.ticker} Deep Dive to Firestore (private on-device takeaway not uploaded).`
    );
    await renderSavedResearchList(true);
  } catch (err) {
    showToast(`Could not save to Firestore: ${err?.message || err}`);
  }
});

async function renderSavedResearchList(force = false) {
  if (!state.user) return;
  const listEl = $("saved-research-list");
  if (!listEl) return;
  if (state.savedResearchLoaded && !force) return;

  state.savedResearch = await firestoreApi.listPublicResearch(state.user.uid);
  state.savedResearchLoaded = true;

  if (!state.savedResearch.length) {
    listEl.innerHTML = `<span class="muted">No saved public reports yet.</span>`;
    return;
  }

  listEl.innerHTML = state.savedResearch
    .map(
      (r) => `
      <div class="row" style="justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)">
        <div>
          <strong>${escapeHtml(r.ticker)}</strong>
          <span class="pill brass" style="margin-left:6px">${escapeHtml(r.model || "gemini-3.8-flash")}</span>
          <div class="muted" style="font-size:0.8rem;margin-top:3px">${escapeHtml((r.thesis || "").slice(0, 140))}…</div>
        </div>
        <div class="row">
          <button type="button" class="secondary sm btn-open-saved" data-id="${escapeHtml(r.id)}">Open</button>
          <button type="button" class="ghost sm btn-del-saved" data-id="${escapeHtml(r.id)}" style="color:var(--red)">Delete</button>
        </div>
      </div>
    `
    )
    .join("");

  listEl.querySelectorAll(".btn-open-saved").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = state.savedResearch.find((x) => x.id === btn.dataset.id);
      if (!found) return;
      state.lastDeepDive = found;
      state.lastDeepDiveContext = null;
      renderDeepDiveReport(found, state.marketMap[found.ticker]?.series || [], null);
      $("dd-result-area").scrollIntoView({ behavior: "smooth" });
    });
  });

  listEl.querySelectorAll(".btn-del-saved").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await firestoreApi.deletePublicResearch(state.user.uid, btn.dataset.id);
      await renderSavedResearchList(true);
      showToast("Deleted saved public report from Firestore.");
    });
  });
}

$("btn-reload-saved")?.addEventListener("click", () => renderSavedResearchList(true));

// ==================== PRIVACY & TELEMETRY ====================
async function renderTelemetryView() {
  if (!state.user) return;
  const telemetry = await listTelemetry(state.user.uid);
  renderTelemetryChart($("chart-telemetry"), telemetry);

  const cfg = getActiveConfig();
  $("rc-info-box").innerHTML = `
    <div class="service-info-label">Remote Config · ${escapeHtml(cfg.source)}</div>
    <div>
      <code>cloud_model_name</code> = <strong>${escapeHtml(cfg.cloud_model_name)}</strong> ·
      <code>prompt_template_version</code> = <strong>${escapeHtml(cfg.prompt_template_version)}</strong> ·
      <code>max_portfolio_context_rows</code> = <strong>${cfg.max_portfolio_context_rows}</strong>
    </div>
  `;

  const appCheckBox = $("appcheck-info-box");
  if (appCheckBox) {
    const statusTag = state.appCheckVerified === true ? "Verified" : appCheckInfo.mode;
    const statusTone = state.appCheckVerified === false ? "warn" : "ok";
    appCheckBox.innerHTML = `
      <div class="service-info-label">App Check · <span class="service-info-status ${statusTone}">${escapeHtml(statusTag)}</span></div>
      <div>${escapeHtml(appCheckInfo.note)}</div>
    `;
  }

  const quotaBox = $("storage-quota-box");
  if (quotaBox && navigator.storage?.estimate) {
    navigator.storage
      .estimate()
      .then(({ usage = 0, quota = 0 }) => {
        const usedKb = (usage / 1024).toFixed(1);
        const quotaGb = (quota / (1024 * 1024 * 1024)).toFixed(1);
        quotaBox.innerHTML = `
          <div class="service-info-label">IndexedDB Storage</div>
          <div>Using <strong>${usedKb} KB</strong> of ~<strong>${quotaGb} GB</strong></div>
        `;
      })
      .catch(() => {
        quotaBox.innerHTML = `
          <div class="service-info-label">IndexedDB Storage</div>
          <div>Local IndexedDB active (storage estimate unavailable).</div>
        `;
      });
  }

  const tbody = $("telemetry-tbody");
  if (!telemetry.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center;padding:18px">No AI inference events recorded yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = telemetry
    .slice(0, 40)
    .map((t) => {
      const time = new Date(t.timestamp).toLocaleTimeString();
      const srcPill =
        t.source === "on_device"
          ? `<span class="pill green">on_device</span>`
          : t.source === "in_cloud"
          ? `<span class="pill brass">in_cloud</span>`
          : `<span class="pill red">blocked</span>`;
      const payloadCell = t.charsSentCloud
        ? `${t.charsSentCloud} chars sent`
        : `<span class="pos">0 bytes (local)</span>`;
      return `
        <tr>
          <td>${escapeHtml(time)}</td>
          <td>${escapeHtml(t.feature)}</td>
          <td><code>${escapeHtml(t.modeRequested)}</code></td>
          <td>${srcPill}</td>
          <td>${escapeHtml(t.model)}</td>
          <td>${t.latencyMs ? `${t.latencyMs} ms` : "—"}</td>
          <td>${payloadCell}</td>
        </tr>
      `;
    })
    .join("");
}

$("btn-clear-telemetry")?.addEventListener("click", async () => {
  if (!state.user) return;
  await clearTelemetry(state.user.uid);
  await renderTelemetryView();
  showToast("Local telemetry log cleared.");
});

$("btn-refresh-rc")?.addEventListener("click", async () => {
  await refreshRemoteConfig();
  await renderTelemetryView();
  showToast("Remote Config refreshed.");
});

// ==================== BOOTSTRAP ON AUTH STATE ====================
authApi.onAuthStateChanged(async (user) => {
  state.user = user;
  state.activeTab = null;
  state.savedResearchLoaded = false;
  state.savedResearch = [];
  state.lastDeepDive = null;
  state.lastDeepDiveContext = null;
  ddOverlaySeq += 1;
  $("dd-result-area")?.classList.add("hidden");
  $("dd-position-callout")?.classList.add("hidden");

  if (!user) {
    closeOptionsPopover();
    $("app-shell").classList.add("hidden");
    $("auth-screen").classList.remove("hidden");
    return;
  }

  const initialTab = getTabFromPathname(window.location.pathname);

  $("auth-screen").classList.add("hidden");
  $("app-shell").classList.remove("hidden");
  const userLabel = $("user-label");
  if (userLabel) {
    userLabel.textContent = user.isAnonymous
      ? "Demo Guest"
      : user.displayName || user.email || "Signed In";
  }

  // Refresh Remote Config & App Check quietly
  refreshRemoteConfig().catch(() => {});
  verifyAppCheckToken()
    .then((res) => {
      state.appCheckVerified = Boolean(res?.ok);
      if (state.activeTab === "telemetry") renderTelemetryView();
    })
    .catch(() => {
      state.appCheckVerified = false;
    });

  // Sync non-sensitive settings from Firestore (mutually exclusive with sim offline)
  const profile = await firestoreApi.ensureUserProfile(user);
  state.strictMode = Boolean(profile?.settings?.strictMode);
  if (state.strictMode) {
    state.simulateNanoOffline = false;
  }
  syncOptionsUi();

  // Auto-seed demo portfolio for fresh Demo Guest accounts
  let preloadedPositions = null;
  if (user.isAnonymous) {
    const existing = await listPositions(user.uid);
    preloadedPositions =
      existing.length === 0 ? await bulkSavePositions(user.uid, DEMO_POSITIONS, false) : existing;
  }

  await reloadPortfolioState(preloadedPositions);
  await renderChatFeed();
  await refreshNanoStatus(true);

  // Activate the in-page view matching the current URL pathname
  switchTab(initialTab, { pushHistory: false });
});
