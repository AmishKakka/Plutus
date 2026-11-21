import { getChatMemo, listChatMessages, saveChatMemo } from "../data/idb.js";
import { buildMemoCompressionPrompt } from "./prompts.js";

const KEEP_RECENT_MESSAGES = 6;

/**
 * Retrieves current rolling memory + the most recent verbatim turns for single-turn Nano.
 */
export async function loadConversationContext(uid) {
  const [messages, memoRec] = await Promise.all([listChatMessages(uid), getChatMemo(uid)]);
  const recentTurns = messages.slice(-KEEP_RECENT_MESSAGES);
  return {
    messages,
    recentTurns,
    memo: memoRec.text || "",
    memoRec,
  };
}

/**
 * Compresses older turns into a <= 90-word rolling memory strictly on-device (never leaks chat to cloud).
 * Runs opportunistically in the background when history exceeds KEEP_RECENT_MESSAGES.
 */
export async function maybeCompressMemoryOnDevice({
  uid,
  privateModel,
  canUseNano,
  messages = null,
  memo = null,
}) {
  if (!canUseNano || !privateModel) return null;

  const allMessages = messages ?? (await listChatMessages(uid));
  const cutoff = allMessages.length - KEEP_RECENT_MESSAGES;
  if (cutoff <= 0) {
    return memo;
  }

  const memoRec = memo ?? (await getChatMemo(uid));
  if (cutoff <= (memoRec.summarizedCount || 0)) {
    return memoRec;
  }

  const turnsToCompress = allMessages.slice(memoRec.summarizedCount || 0, cutoff);
  if (turnsToCompress.length < 2) return memoRec;

  try {
    const prompt = buildMemoCompressionPrompt({
      previousMemo: memoRec.text,
      turnsToCompress,
    });
    const res = await privateModel.generateContent(prompt);
    const compressed = res.response.text().trim().slice(0, 700);
    if (compressed) {
      return await saveChatMemo(uid, compressed, cutoff);
    }
  } catch (err) {
    console.warn("Background on-device memo compression skipped:", err?.message || err);
  }
  return memoRec;
}