import { getActiveConfig } from "../firebase.js";
import { appendTelemetry } from "../data/idb.js";
import { anonymizePortfolioForCloud, scanCloudPayloadForLeaks } from "./anonymizer.js";
import {
  createCloudOnlyModel,
  createDeepDiveModel,
  createPrivateOnDeviceModel,
  getCloudModelName,
} from "./models.js";
import { initializeNano } from "./readiness.js";

let privateModel = null;
let cloudModel = null;
let deepDiveModel = null;
let cachedCloudModelName = null;
let deviceModelInitialized = false;

function ensureModels(cfg = getActiveConfig()) {
  const modelName = getCloudModelName(cfg);
  if (!privateModel) {
    privateModel = createPrivateOnDeviceModel();
  }
  if (!cloudModel || !deepDiveModel || cachedCloudModelName !== modelName) {
    cachedCloudModelName = modelName;
    cloudModel = createCloudOnlyModel(modelName);
    deepDiveModel = createDeepDiveModel(modelName);
  }
  return { privateModel, cloudModel, deepDiveModel, modelName };
}

export function getPrivateModelInstance() {
  if (!privateModel) {
    privateModel = createPrivateOnDeviceModel();
  }
  return privateModel;
}

export function isDeviceModelInitialized() {
  return deviceModelInitialized;
}

export async function activateDeviceModels(onProgress) {
  const { privateModel: pm } = ensureModels();
  await initializeNano(pm, onProgress);
  deviceModelInitialized = true;
}

async function runModelStream(model, prompt, onChunk) {
  const t0 = performance.now();
  const streamRes = await model.generateContentStream(prompt);
  let text = "";
  for await (const chunk of streamRes.stream) {
    const piece = chunk.text();
    text += piece;
    if (typeof onChunk === "function") onChunk(text);
  }
  const finalResp = await streamRes.response;
  const latencyMs = Math.round(performance.now() - t0);
  return {
    text,
    inferenceSource: finalResp.inferenceSource || "in_cloud",
    latencyMs,
  };
}

export async function routePrivateInference({
  uid,
  feature,
  privatePrompt,
  buildAnonymizedPrompt,
  metrics,
  positions,
  tickersFetchedByTools = [],
  strictMode = false,
  simulateNanoOffline = false,
  onChunk,
  onNeedConsent,
  cfg = getActiveConfig(),
}) {
  const { privateModel: pm, cloudModel: cm, modelName } = ensureModels(cfg);

  // Path 1: Attempt strictly ON-DEVICE (ONLY_ON_DEVICE)
  if (!simulateNanoOffline) {
    try {
      if (!deviceModelInitialized) {
        await initializeNano(pm);
        deviceModelInitialized = true;
      }
      const res = await runModelStream(pm, privatePrompt, onChunk);
      const receipt = {
        sensitivity: "private",
        source: res.inferenceSource,
        model: "Gemini Nano (on-device)",
        latencyMs: res.latencyMs,
        promptVersion: cfg.prompt_template_version,
        cloudPayloadBytes: 0,
        cloudPayloadPreview: "Nothing left this device.",
        toolTickersSent: tickersFetchedByTools,
      };
      await appendTelemetry(uid, {
        feature,
        modeRequested: "ONLY_ON_DEVICE",
        source: "on_device",
        model: "Gemini Nano",
        latencyMs: res.latencyMs,
        charsSentCloud: 0,
      });
      return { text: res.text, receipt };
    } catch (nanoErr) {
      console.info("On-device Nano unavailable for private request:", nanoErr?.message || nanoErr);
    }
  }

  // Path 2: Nano unavailable -> Strict Mode fails closed loudly!
  if (strictMode) {
    const receipt = {
      sensitivity: "private",
      source: "blocked",
      model: "Blocked by Strict Privacy Guard",
      latencyMs: 0,
      promptVersion: cfg.prompt_template_version,
      cloudPayloadBytes: 0,
      cloudPayloadPreview: "Blocked — Strict On-Device Mode prevented any cloud fallback.",
      toolTickersSent: tickersFetchedByTools,
    };
    await appendTelemetry(uid, {
      feature,
      modeRequested: "ONLY_ON_DEVICE",
      source: "blocked",
      model: "Strict Guard",
      latencyMs: 0,
      charsSentCloud: 0,
    });
    return {
      text:
        "Blocked by Strict On-Device Privacy Mode: Gemini Nano is currently unavailable on this device (or simulated offline). Plutus refused to send your private holdings and cost basis to the cloud. Turn off Strict Mode to review and approve an anonymized cloud fallback, or enable Gemini Nano in Chrome.",
      receipt,
    };
  }

  // Path 3: Consent-gated Anonymized Cloud Fallback
  const anon = anonymizePortfolioForCloud(metrics, cfg.max_portfolio_context_rows);
  const anonPrompt = buildAnonymizedPrompt(anon.formatted);

  const leakCheck = scanCloudPayloadForLeaks(anonPrompt, positions);
  if (!leakCheck.safe) {
    throw new Error(`Privacy Firewall halted cloud send: ${leakCheck.findings.join("; ")}`);
  }

  const approved =
    typeof onNeedConsent === "function"
      ? await onNeedConsent({
          cloudModel: modelName,
          anonymizedPrompt: anonPrompt,
          strippedSummary: anon.strippedSummary,
        })
      : false;

  if (!approved) {
    const receipt = {
      sensitivity: "private",
      source: "cancelled",
      model: "Cancelled by user at Privacy Gate",
      latencyMs: 0,
      promptVersion: cfg.prompt_template_version,
      cloudPayloadBytes: 0,
      cloudPayloadPreview: "User declined cloud fallback. Nothing sent.",
      toolTickersSent: tickersFetchedByTools,
    };
    await appendTelemetry(uid, {
      feature,
      modeRequested: "ONLY_ON_DEVICE",
      source: "blocked",
      model: "Privacy Gate Cancelled",
      latencyMs: 0,
      charsSentCloud: 0,
    });
    return {
      text: "Cancelled at Privacy Gate — nothing was sent to the cloud.",
      receipt,
    };
  }

  const cloudRes = await runModelStream(cm, anonPrompt, onChunk);
  const receipt = {
    sensitivity: "anonymized-cloud",
    source: cloudRes.inferenceSource,
    model: `${modelName} (anonymized fallback)`,
    latencyMs: cloudRes.latencyMs,
    promptVersion: cfg.prompt_template_version,
    cloudPayloadBytes: new TextEncoder().encode(anonPrompt).length,
    cloudPayloadPreview: anonPrompt,
    strippedSummary: anon.strippedSummary,
    toolTickersSent: tickersFetchedByTools,
  };
  await appendTelemetry(uid, {
    feature,
    modeRequested: "ONLY_IN_CLOUD (anonymized consent)",
    source: "in_cloud",
    model: modelName,
    latencyMs: cloudRes.latencyMs,
    charsSentCloud: anonPrompt.length,
  });
  return { text: cloudRes.text, receipt };
}

/**
 * Public-only cloud prompt (ONLY_IN_CLOUD · gemini-3.8-flash, zero personal holdings attached).
 */
export async function routeCloudChatInference({
  uid,
  feature,
  prompt,
  onChunk,
  cfg = getActiveConfig(),
}) {
  const { cloudModel: cm, modelName } = ensureModels(cfg);
  const res = await runModelStream(cm, prompt, onChunk);
  const receipt = {
    sensitivity: "public",
    source: "in_cloud",
    model: modelName,
    latencyMs: res.latencyMs,
    promptVersion: cfg.prompt_template_version,
    cloudPayloadBytes: new TextEncoder().encode(prompt).length,
    cloudPayloadPreview: prompt,
    toolTickersSent: [],
  };

  await appendTelemetry(uid, {
    feature,
    modeRequested: "ONLY_IN_CLOUD",
    source: "in_cloud",
    model: modelName,
    latencyMs: res.latencyMs,
    charsSentCloud: prompt.length,
  });

  return { text: res.text, receipt };
}

/**
 * Cloud-only structured JSON Deep Dive research (ONLY_IN_CLOUD · gemini-3.8-flash).
 */
export async function routeDeepDiveResearch({
  uid,
  ticker,
  prompt,
  cfg = getActiveConfig(),
}) {
  const { deepDiveModel: dm, modelName } = ensureModels(cfg);
  const t0 = performance.now();
  const result = await dm.generateContent(prompt);
  const latencyMs = Math.round(performance.now() - t0);
  const resp = result.response;
  const parsed = JSON.parse(resp.text());

  const receipt = {
    sensitivity: "public-cloud-research",
    source: resp.inferenceSource || "in_cloud",
    model: modelName,
    latencyMs,
    promptVersion: cfg.prompt_template_version,
    cloudPayloadBytes: new TextEncoder().encode(prompt).length,
    cloudPayloadPreview: prompt,
    toolTickersSent: [ticker],
  };

  await appendTelemetry(uid, {
    feature: `Deep Dive (${ticker})`,
    modeRequested: "ONLY_IN_CLOUD",
    source: "in_cloud",
    model: modelName,
    latencyMs,
    charsSentCloud: prompt.length,
  });

  return { report: { ...parsed, ticker, model: modelName }, receipt };
}


export async function routeDeepDivePositionOverlay({
  uid,
  ticker,
  prompt,
  simulateNanoOffline = false,
  onChunk,
  cfg = getActiveConfig(),
}) {
  const { privateModel: pm } = ensureModels(cfg);

  if (simulateNanoOffline) {
    return {
      status: "simulated-offline",
      text: "",
      receipt: {
        sensitivity: "private-overlay",
        source: "blocked",
        model: "Simulated Nano Offline (0 B sent)",
        latencyMs: 0,
        promptVersion: cfg.prompt_template_version,
        cloudPayloadBytes: 0,
        cloudPayloadPreview:
          "Simulated Nano offline — overlay paused locally. Zero bytes sent to cloud or Firestore.",
        toolTickersSent: [],
      },
    };
  }

  try {
    if (!deviceModelInitialized) {
      await initializeNano(pm);
      deviceModelInitialized = true;
    }

    const res = await runModelStream(pm, prompt, onChunk);
    const receipt = {
      sensitivity: "private-overlay",
      source: res.inferenceSource || "on_device",
      model: "Gemini Nano (on-device)",
      latencyMs: res.latencyMs,
      promptVersion: cfg.prompt_template_version,
      cloudPayloadBytes: 0,
      cloudPayloadPreview:
        "Nothing left this device. Synthesized locally from the public cloud Deep Dive + your IndexedDB position & cost basis. Ephemeral in browser only — never saved to Firestore.",
      toolTickersSent: [],
    };

    await appendTelemetry(uid, {
      feature: `Position Overlay (${ticker})`,
      modeRequested: "ONLY_ON_DEVICE",
      source: "on_device",
      model: "Gemini Nano",
      latencyMs: res.latencyMs,
      charsSentCloud: 0,
    });

    return { status: "ready", text: res.text, receipt };
  } catch (err) {
    console.info("On-device Deep Dive position overlay unavailable:", err?.message || err);
    return {
      status: "unavailable",
      text: "",
      receipt: null,
    };
  }
}