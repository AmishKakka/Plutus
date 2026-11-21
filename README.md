<h1 align="center">
  <img src="./web/public/plutus-icon.svg" alt="Plutus" width="60" height="60" valign="middle" />&nbsp;Plutus
</h1>

> **Public research in the cloud. Personal advice on your device.**

- **Live App:** [https://plutus-ak1304.web.app](https://plutus-ak1304.web.app)
- **Platform:** Web (Chrome Desktop with Gemini Nano + Cloud fallback)
- **License:** [MIT](./LICENSE)

## Value Proposition

Plutus is a privacy-first portfolio research assistant. It keeps your personal holdings, cost basis, and private notes on your device for local AI analysis, while using the cloud only for public market research. If on-device AI is unavailable, you can either fail closed or review and approve an anonymized fallback before anything leaves your browser.

Built with **Firebase AI Logic** (`ONLY_ON_DEVICE` for private chat and memory, `ONLY_IN_CLOUD` for Deep Dive research and consented fallback), **Firebase App Check**, **Auth**, **Firestore**, **Cloud Functions**, **Remote Config**, and **Hosting**.

## Testing Instructions (No Account Required)

1. Open **[https://plutus-ak1304.web.app](https://plutus-ak1304.web.app)** in **Chrome Desktop** and click **Try Demo Portfolio (Guest)** to load a synthetic 12-holding portfolio in local IndexedDB.
2. Click **Refresh** on the Holdings table to fetch live Yahoo Finance quotes and Tavily headlines, or import [`docs/sample-portfolio.csv`](./docs/sample-portfolio.csv) locally via **Add Position → CSV**.
3. Ask questions in **Personal advisor** (**On-device** or **Cloud** mode) and expand any response's **Privacy Receipt** to inspect the inference source and cloud bytes sent.
4. Open **Options** (`tune` icon in the left rail) to test **Simulate Nano Offline** and **Strict On-Device** (fail-closed vs. anonymized Privacy Gate modal) on any machine.
5. Open **Deep Dive** (`biotech` icon) to generate a structured cloud equity report and save it to Firestore, then view live routing telemetry in **Privacy** (`shield_lock` icon).

*To enable Gemini Nano in Chrome Desktop:* set `chrome://flags/#optimization-guide-on-device-model` to **Enabled BypassPerfRequirement** and `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` to **Enabled**, relaunch Chrome, then click the **Nano Status** (`memory`) icon in the bottom-left rail.

## Local Setup & Deployment

**Prerequisites:** Node.js `22+`, Firebase CLI (`npx -y firebase-tools@latest`), and a Firebase project with AI Logic, Auth, App Check (reCAPTCHA Enterprise), Firestore database `deepdives`, and Blaze plan (for 2nd-gen Functions + Secret Manager).

```bash
# 1. Install dependencies
npm --prefix web install
npm --prefix functions install

# 2. Configure frontend env (never commit web/.env.local)
cp web/.env.example web/.env.local

# 3. Set backend Tavily secret in Secret Manager
npx -y firebase-tools@latest functions:secrets:set TAVILY_API_KEY --project <project-id>

# 4. Run locally
npm --prefix web run dev

# 5. Build & deploy
npm --prefix web run build
npm --prefix functions run build
npx -y firebase-tools@latest deploy --only firestore:rules,functions,hosting,remoteconfig --project <project-id>
```

## Firebase Docs

- [Firebase AI Logic — Hybrid Inference on Web](https://firebase.google.com/docs/ai-logic/hybrid/web/get-started)
- [Chrome Built-in AI — Prompt API (Gemini Nano)](https://developer.chrome.com/docs/ai/prompt-api)

> Educational research tool using synthetic or user-entered holdings only — not financial advice. No production secrets or user PII are committed to this repository.
