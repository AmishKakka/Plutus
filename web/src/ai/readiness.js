export async function checkNanoAvailability() {
  if (typeof self === "undefined" || !("LanguageModel" in self)) {
    return {
      status: "unavailable",
      detail:
        "Chrome Prompt API (self.LanguageModel) not detected. Requires Chrome Desktop 139+ with Gemini Nano flags enabled.",
    };
  }

  try {
    const raw = await self.LanguageModel.availability();
    // Normalize legacy ("readily"/"after-download"/"no") and current ("available"/"downloadable"/"downloading"/"unavailable") values
    const map = {
      available: "available",
      readily: "available",
      downloadable: "downloadable",
      "after-download": "downloadable",
      downloading: "downloading",
      unavailable: "unavailable",
      no: "unavailable",
    };
    const status = map[raw] || String(raw);

    const detailMap = {
      available: "Gemini Nano is downloaded and ready for private on-device inference.",
      downloadable: "Gemini Nano is supported on this device and ready to download.",
      downloading: "Gemini Nano is currently downloading in Chrome.",
      unavailable: "Prompt API exists, but Gemini Nano is unavailable on this hardware/profile.",
    };

    return {
      status,
      detail: detailMap[status] || `Status: ${raw}`,
    };
  } catch (err) {
    return {
      status: "unavailable",
      detail: err?.message || String(err),
    };
  }
}

/**
 * Triggers Firebase AI Logic on-device model initialization/download.
 * Must be invoked directly from a user gesture (e.g., button click).
 */
export async function initializeNano(model, onProgress) {
  await model.initializeDeviceModel((progressValue) => {
    if (typeof onProgress === "function") {
      onProgress(progressValue);
    }
  });
}
