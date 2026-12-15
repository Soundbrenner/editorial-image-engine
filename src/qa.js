import { DEFAULT_MODELS, fetchWithTimeout, generateEditorialImage } from "./providers.js";

function extractJsonObject(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export const FORENSIC_AI_GIVEAWAY_PROMPT =
  'Does ANYTHING in this photograph give away that it is AI-generated? Be brutally honest and inspect real-world instrument mechanics (metronome arms/weights/scales, guitar pickups/soundholes/strings/tuners, piano black-key 2-and-3 grouping, drum hardware), surface/lighting CGI perfection, hands, faces, garbled text, and physics. Return JSON only: {"looksAiGenerated": boolean, "reason": string | null}. Only return false if a skeptical musician would genuinely mistake this for a real camera photograph.';

export async function checkForensicAiGiveaway({
  buffer,
  mimeType = "image/jpeg",
  openaiApiKey,
  model = DEFAULT_MODELS.qaModel,
  reasoningEffort = "low",
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!buffer?.length || !openaiApiKey) {
    return { looksAiGenerated: false, reason: null, skipped: true };
  }
  try {
    const response = await fetchWithTimeout(
      "https://api.openai.com/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: "You are a skeptical forensic photo editor and working musician. Return valid JSON only.",
            },
            {
              role: "user",
              content: [
                { type: "text", text: FORENSIC_AI_GIVEAWAY_PROMPT },
                {
                  type: "image_url",
                  image_url: { url: `data:${mimeType};base64,${Buffer.from(buffer).toString("base64")}` },
                },
              ],
            },
          ],
        }),
      },
      120000,
      fetchImpl,
    );
    if (!response.ok) return { looksAiGenerated: false, reason: null, skipped: true };
    const payload = await response.json();
    const parsed = extractJsonObject(payload?.choices?.[0]?.message?.content ?? "");
    if (typeof parsed?.looksAiGenerated === "boolean") {
      return {
        looksAiGenerated: parsed.looksAiGenerated,
        reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : null,
        skipped: false,
      };
    }
  } catch (error) {
    logger?.warn?.(`[image-engine] forensic AI-giveaway check skipped: ${error.message}`);
  }
  return { looksAiGenerated: false, reason: null, skipped: true };
}

export async function runEditorialDefectCheck({
  buffer,
  mimeType = "image/jpeg",
  openaiApiKey,
  model = DEFAULT_MODELS.qaModel,
  reasoningEffort = "low",
  styleLabel = "",
  styleKind = "photographic",
  stylePrompt = "",
  articleTitle = "",
  extraRules = [],
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!buffer?.length || !openaiApiKey) {
    return { approved: true, looksAiGenerated: false, aiGiveawayReason: null, issues: [], skipped: true };
  }

  const isPhoto = styleKind === "photographic";
  const prompt = [
    "Run a concise visual QA check on this editorial hero image and return JSON only.",
    `Article title: ${articleTitle || "(untitled)"}`,
    `Assigned style: ${styleLabel || "(unspecified)"} (${styleKind})`,
    stylePrompt ? `Style direction: ${stylePrompt}` : null,
    "",
    "Check for blocking defects actually visible in the pixels:",
    "- Noticeable readable or garbled text, letters, watermarks, fake UI, fake album covers, or brand logos.",
    "- Black letterboxing bars, outer white picture frame borders, or awkwardly sliced faces/main subjects.",
    isPhoto
      ? "- Photographic AI giveaways: impossible instrument mechanics (metronomes, guitar strings/tuners/bridges, piano key grouping, drum hardware), plastic/CGI skin or lighting, extra fingers, duplicated/twin people, or physically impossible geometry."
      : "- Sloppy AI artifacts, deformed anatomy, or muddy/unrecognizable abstract clutter.",
    ...(Array.isArray(extraRules) ? extraRules.map((rule) => `- ${rule}`) : []),
    "",
    'Return JSON only: {"approved": boolean, "looksAiGenerated": boolean, "aiGiveawayReason": string | null, "issues": string[]}.',
  ].filter(Boolean).join("\n");

  let baseReview = { approved: true, looksAiGenerated: false, aiGiveawayReason: null, issues: [], skipped: false };
  try {
    const response = await fetchWithTimeout(
      "https://api.openai.com/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "You are a strict editorial photo and art director. Return valid JSON only." },
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                {
                  type: "image_url",
                  image_url: { url: `data:${mimeType};base64,${Buffer.from(buffer).toString("base64")}` },
                },
              ],
            },
          ],
        }),
      },
      120000,
      fetchImpl,
    );
    if (response.ok) {
      const payload = await response.json();
      const parsed = extractJsonObject(payload?.choices?.[0]?.message?.content ?? "");
      if (typeof parsed?.approved === "boolean") {
        baseReview = {
          approved: parsed.approved && parsed.looksAiGenerated !== true,
          looksAiGenerated: Boolean(parsed.looksAiGenerated),
          aiGiveawayReason: typeof parsed.aiGiveawayReason === "string" && parsed.aiGiveawayReason.trim()
            ? parsed.aiGiveawayReason.trim()
            : null,
          issues: Array.isArray(parsed.issues) ? parsed.issues.map(String).filter(Boolean) : [],
          skipped: false,
        };
      }
    }
  } catch (error) {
    logger?.warn?.(`[image-engine] defect QA skipped: ${error.message}`);
  }

  if (isPhoto && baseReview.approved) {
    const forensic = await checkForensicAiGiveaway({ buffer, mimeType, openaiApiKey, model, reasoningEffort, fetchImpl, logger });
    if (forensic.looksAiGenerated) {
      const reason = forensic.reason || "Forensic check flagged an AI-generated giveaway.";
      return {
        approved: false,
        looksAiGenerated: true,
        aiGiveawayReason: reason,
        issues: [...baseReview.issues, `AI giveaway: ${reason}`],
        skipped: false,
      };
    }
  }

  return baseReview;
}

export async function generateEditorialHeroWithQa({
  route = null,
  explicitModel = null,
  prompt,
  styleLabel = "",
  styleKind = "photographic",
  stylePrompt = "",
  articleTitle = "",
  extraRules = [],
  fallbackRoute = null,
  fallbackPrompt = null,
  fallbackStyleLabel = null,
  keys = {},
  models = {},
  qaReasoningEffort = "low",
  maxRetries = 2,
  falImageSize = "landscape_16_9",
  googleAspectRatio = "16:9",
  googleImageSize = "2K",
  openaiSize = null,
  openaiQuality = null,
  referenceImagePaths = [],
  fetchImpl = fetch,
  logger = console,
} = {}) {
  const qaModel = models.qaModel || DEFAULT_MODELS.qaModel;
  let currentPrompt = prompt;
  let currentRoute = route;
  let currentStyleLabel = styleLabel;
  let lastResult = null;
  let lastQa = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0 && lastQa) {
      const defectSummary = [
        lastQa.looksAiGenerated && lastQa.aiGiveawayReason ? `AI giveaway: ${lastQa.aiGiveawayReason}` : null,
        ...(lastQa.issues ?? []),
      ].filter(Boolean).join("; ");

      if (attempt === maxRetries && styleKind === "photographic" && fallbackPrompt) {
        logger?.warn?.(`[image-engine] pivoting final retry to atmospheric fallback (${fallbackStyleLabel || "fallback"}) after QA rejected: ${defectSummary}`);
        currentRoute = fallbackRoute || currentRoute;
        currentPrompt = fallbackPrompt;
        currentStyleLabel = fallbackStyleLabel || currentStyleLabel;
      } else {
        logger?.warn?.(`[image-engine] retry ${attempt}/${maxRetries} with targeted fix: ${defectSummary}`);
        currentPrompt = `${prompt}\n\nMandatory fix for previous attempt (eliminate completely): ${defectSummary}. Keep zero readable text, zero fake logos, and authentic physical realism.`;
      }
    }

    lastResult = await generateEditorialImage({
      route: currentRoute,
      explicitModel,
      prompt: currentPrompt,
      keys,
      models,
      falImageSize,
      googleAspectRatio,
      googleImageSize,
      openaiSize,
      openaiQuality,
      referenceImagePaths,
      fetchImpl,
      logger,
    });

    lastQa = await runEditorialDefectCheck({
      buffer: lastResult.buffer,
      mimeType: lastResult.mimeType,
      openaiApiKey: keys.openaiApiKey,
      model: qaModel,
      reasoningEffort: qaReasoningEffort,
      styleLabel: currentStyleLabel,
      styleKind,
      stylePrompt,
      articleTitle,
      extraRules,
      fetchImpl,
      logger,
    });

    if (lastQa.approved) {
      return {
        ...lastResult,
        route: currentRoute,
        styleLabel: currentStyleLabel,
        attempts: attempt + 1,
        qa: lastQa,
      };
    }
  }

  return {
    ...lastResult,
    route: currentRoute,
    styleLabel: currentStyleLabel,
    attempts: maxRetries + 1,
    qa: lastQa,
  };
}
