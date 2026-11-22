import { getGenerativeModel, InferenceMode, Schema } from "firebase/ai";
import { ai, getActiveConfig } from "../firebase.js";

export function getCloudModelName(cfg = getActiveConfig()) {
  return cfg.cloud_model_name || "gemini-3.8-flash";
}

/**
 * Strictly on-device model for private portfolio holdings & cost basis.
 * Fails closed (throws) if Gemini Nano is unavailable — never silently leaks to cloud.
 */
export function createPrivateOnDeviceModel() {
  return getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
  });
}

/**
 * Cloud-only model for Cloud chat & user-approved anonymized fallback.
 */
export function createCloudOnlyModel(cloudModel = getCloudModelName()) {
  return getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: cloudModel,
    },
  });
}

/**
 * Structured JSON schema for Cloud Deep Dive ticker research reports.
 */
const deepDiveReportSchema = Schema.object({
  properties: {
    ticker: Schema.string(),
    headline: Schema.string({ description: "1-sentence executive summary headline." }),
    thesis: Schema.string({ description: "Balanced 2-3 sentence investment thesis." }),
    bull: Schema.array({
      items: Schema.string(),
      description: "3 concise bull-case points grounded in provided facts.",
    }),
    bear: Schema.array({
      items: Schema.string(),
      description: "3 concise bear-case points grounded in provided facts.",
    }),
    risks: Schema.array({
      items: Schema.string(),
      description: "3 key macro, competitive, or execution risks.",
    }),
    catalysts: Schema.array({
      items: Schema.string(),
      description: "2-3 upcoming catalysts or metrics to watch.",
    }),
    sources: Schema.array({
      items: Schema.object({
        properties: {
          title: Schema.string(),
          url: Schema.string(),
        },
      }),
      description: "Relevant cited articles from the supplied Tavily results.",
    }),
  },
});

export function createDeepDiveModel(cloudModel = getCloudModelName()) {
  return getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: cloudModel,
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: deepDiveReportSchema,
      },
    },
  });
}
