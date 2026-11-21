import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } from "firebase/app-check";
import { getAI, GoogleAIBackend } from "firebase/ai";
import {
  getAuth,
  browserLocalPersistence,
  setPersistence,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  addDoc,
  getDocs,
  deleteDoc,
  query,
  orderBy,
  limit,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { getRemoteConfig, fetchAndActivate, getString, getNumber } from "firebase/remote-config";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const firebaseApp = initializeApp(firebaseConfig);

// --- App Check ---
const recaptchaSiteKey = (import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY || "").trim();
const isDev = Boolean(import.meta.env.DEV);

let appCheck = null;
export const appCheckInfo = {
  enabled: false,
  mode: "unconfigured",
  note: "Set VITE_RECAPTCHA_ENTERPRISE_SITE_KEY in web/.env.local for hosted attestation.",
};

if (typeof self !== "undefined") {
  if (isDev) {
    const debugToken = (import.meta.env.VITE_APP_CHECK_DEBUG_TOKEN || "").trim();
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken || true;
    appCheck = initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey || "dev-debug-placeholder"),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckInfo.enabled = true;
    appCheckInfo.mode = debugToken ? "debug (.env.local)" : "debug (auto)";
    appCheckInfo.note = "Local dev App Check debug provider active.";
  } else if (recaptchaSiteKey) {
    appCheck = initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckInfo.enabled = true;
    appCheckInfo.mode = "recaptcha-enterprise";
    appCheckInfo.note = "Protected by reCAPTCHA Enterprise with limited-use AI Logic tokens.";
  }
}

export async function verifyAppCheckToken() {
  if (!appCheck) {
    return { ok: false };
  }
  try {
    const res = await getToken(appCheck, false);
    return { ok: Boolean(res?.token) };
  } catch {
    return { ok: false };
  }
}

// --- Firebase AI Logic ---
export const ai = getAI(firebaseApp, {
  backend: new GoogleAIBackend(),
  useLimitedUseAppCheckTokens: appCheckInfo.enabled,
});

// --- Firebase Auth ---
const auth = getAuth(firebaseApp);
setPersistence(auth, browserLocalPersistence).catch(() => {});

const googleProvider = new GoogleAuthProvider();

export const authApi = {
  onAuthStateChanged: (cb) => onAuthStateChanged(auth, cb),
  signInGoogle: () => signInWithPopup(auth, googleProvider),
  signInEmail: (email, password) => signInWithEmailAndPassword(auth, email, password),
  signUpEmail: (email, password) => createUserWithEmailAndPassword(auth, email, password),
  signInDemo: () => signInAnonymously(auth),
  signOut: () => signOut(auth),
};

// --- Firestore (Non-sensitive settings & saved public research ONLY — named DB: deepdives) ---
const db = getFirestore(firebaseApp, "deepdives");

const DEFAULT_USER_SETTINGS = { strictMode: false, theme: "light" };

export const firestoreApi = {
  async ensureUserProfile(user) {
    try {
      const ref = doc(db, "users", user.uid);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        return snap.data();
      }
      const now = Timestamp.now();
      const rawName =
        user.displayName || (user.isAnonymous ? "Demo Investor" : user.email?.split("@")[0] || "Investor");
      const profile = {
        uid: user.uid,
        displayName: String(rawName).slice(0, 80),
        settings: DEFAULT_USER_SETTINGS,
        createdAt: now,
        updatedAt: now,
      };
      await setDoc(ref, profile);
      return profile;
    } catch (err) {
      console.warn("Firestore profile sync unavailable:", err?.message || err);
      return {
        uid: user.uid,
        displayName: user.displayName || (user.isAnonymous ? "Demo Investor" : "Investor"),
        settings: DEFAULT_USER_SETTINGS,
      };
    }
  },

  async saveUserSettings(uid, settings) {
    try {
      const ref = doc(db, "users", uid);
      await updateDoc(ref, {
        settings: {
          strictMode: Boolean(settings.strictMode),
          theme: settings.theme === "dark" ? "dark" : "light",
        },
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn("Could not sync settings to Firestore:", err?.message || err);
    }
  },

  async savePublicResearch(uid, report) {
    const colRef = collection(db, "users", uid, "research");
    const docData = {
      uid,
      ticker: String(report.ticker || "").toUpperCase().slice(0, 10),
      thesis: String(report.thesis || "").slice(0, 2000),
      bull: (report.bull || []).slice(0, 10),
      bear: (report.bear || []).slice(0, 10),
      risks: (report.risks || []).slice(0, 10),
      catalysts: (report.catalysts || []).slice(0, 10),
      sources: (report.sources || []).slice(0, 15),
      model: String(report.model || "gemini-3.8-flash").slice(0, 80),
      createdAt: Timestamp.now(),
    };
    await addDoc(colRef, docData);
  },

  async listPublicResearch(uid) {
    try {
      const q = query(
        collection(db, "users", uid, "research"),
        orderBy("createdAt", "desc"),
        limit(20)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      console.warn("Could not list saved research:", err?.message || err);
      return [];
    }
  },

  async deletePublicResearch(uid, researchId) {
    await deleteDoc(doc(db, "users", uid, "research", researchId));
  },
};

// --- Cloud Functions (Public Market & Research Tools ONLY) ---
const functions = getFunctions(firebaseApp, "us-central1");

const callGetMarketContext = httpsCallable(functions, "getMarketContext");
const callGetTickerResearch = httpsCallable(functions, "getTickerResearch");

export const marketFunctions = {
  async getMarketContext(tickers) {
    const res = await callGetMarketContext({ tickers });
    return res.data;
  },
  async getTickerResearch(ticker) {
    const res = await callGetTickerResearch({ ticker });
    return res.data;
  },
};

// --- Remote Config ---
const RC_DEFAULTS = {
  cloud_model_name: "gemini-3.8-flash",
  prompt_template_version: "v1.0",
  max_portfolio_context_rows: 15,
  private_chat_system_prompt:
    "You are Plutus, a private on-device personal portfolio analyst. Rules: (1) Use ONLY the verified JS-computed numbers (weights, market values, average cost basis, gains) and public headlines provided in the prompt. NEVER invent prices or percentages. (2) Keep answers scannable with 3-5 crisp bullet points. (3) Explicitly reference the user's private notes when relevant. (4) End with a 1-line educational disclaimer (not financial advice).",
  deep_dive_system_prompt:
    "You are Plutus Research, an objective institutional equity analyst running on public data only. Synthesize the supplied Yahoo Finance metrics and Tavily financial news into a balanced thesis, bull case, bear case, key risks, upcoming catalysts, and source list. Cite only facts grounded in the provided articles and metrics. Never speculate on the user's holdings.",
};

let remoteConfig = null;
let rcSource = "local-defaults";

try {
  remoteConfig = getRemoteConfig(firebaseApp);
  remoteConfig.settings.minimumFetchIntervalMillis = isDev ? 60_000 : 300_000;
  remoteConfig.defaultConfig = RC_DEFAULTS;
} catch {
  remoteConfig = null;
}

export async function refreshRemoteConfig() {
  if (!remoteConfig) return getActiveConfig();
  try {
    const activated = await fetchAndActivate(remoteConfig);
    rcSource = activated ? "remote-activated" : "remote-cached";
  } catch {
    rcSource = "local-defaults";
  }
  return getActiveConfig();
}

export function getActiveConfig() {
  if (!remoteConfig) {
    return { ...RC_DEFAULTS, source: rcSource };
  }
  return {
    cloud_model_name: getString(remoteConfig, "cloud_model_name") || RC_DEFAULTS.cloud_model_name,
    prompt_template_version:
      getString(remoteConfig, "prompt_template_version") || RC_DEFAULTS.prompt_template_version,
    max_portfolio_context_rows:
      getNumber(remoteConfig, "max_portfolio_context_rows") || RC_DEFAULTS.max_portfolio_context_rows,
    private_chat_system_prompt:
      getString(remoteConfig, "private_chat_system_prompt") ||
      RC_DEFAULTS.private_chat_system_prompt,
    deep_dive_system_prompt:
      getString(remoteConfig, "deep_dive_system_prompt") || RC_DEFAULTS.deep_dive_system_prompt,
    source: rcSource,
  };
}
