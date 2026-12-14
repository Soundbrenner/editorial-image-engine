import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_MODELS = Object.freeze({
  falPhoto: "fal-ai/flux-2-max",
  falStill: "fal-ai/flux-2-pro",
  googleImage: "gemini-nano-banana-3",
  openaiImage: "gpt-image-2.6-sunburst",
  qaModel: "gpt-6.3-astra",
});

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (secret && typeof secret === "string" && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 180000, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function mimeTypeForPath(filePath) {
  const ext = path.extname(String(filePath ?? "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

export function resolveBackend({
  route = null,
  explicitModel = null,
  keys = {},
  models = {},
} = {}) {
  const mergedModels = { ...DEFAULT_MODELS, ...models };
  const explicit = String(explicitModel ?? "").trim();
  if (explicit) {
    if (explicit.startsWith("fal-ai/")) return { provider: "fal", model: explicit };
    if (explicit.startsWith("gpt-image")) return { provider: "openai", model: explicit };
    return { provider: "google", model: explicit };
  }

  if (route === "fal-photo" && keys.falApiKey) {
    return { provider: "fal", model: mergedModels.falPhoto };
  }
  if (route === "fal-still" && keys.falApiKey) {
    return { provider: "fal", model: mergedModels.falStill };
  }
  if ((route === "openai-print" || route === "openai-graphic") && keys.openaiApiKey) {
    return { provider: "openai", model: mergedModels.openaiImage };
  }
  if (route === "google-print" || route === "google-collage") {
    if (keys.googleApiKey) return { provider: "google", model: mergedModels.googleImage };
    if (keys.openaiApiKey) return { provider: "openai", model: mergedModels.openaiImage };
  }

  if ((route === "fal-photo" || route === "fal-still") && !keys.falApiKey) {
    if (keys.googleApiKey) return { provider: "google", model: mergedModels.googleImage };
    if (keys.openaiApiKey) return { provider: "openai", model: mergedModels.openaiImage };
  }

  const fallback = mergedModels.googleImage || DEFAULT_MODELS.googleImage;
  if (fallback.startsWith("fal-ai/") && keys.falApiKey) return { provider: "fal", model: fallback };
  if (fallback.startsWith("gpt-image") && keys.openaiApiKey) return { provider: "openai", model: fallback };
  if (keys.googleApiKey) return { provider: "google", model: fallback };
  if (keys.openaiApiKey) return { provider: "openai", model: mergedModels.openaiImage };
  if (keys.falApiKey) return { provider: "fal", model: mergedModels.falPhoto };
  return { provider: "google", model: fallback };
}

export async function generateFalImage({
  falApiKey,
  model = DEFAULT_MODELS.falPhoto,
  prompt,
  imageSize = "landscape_16_9",
  outputFormat = "jpeg",
  safetyTolerance = "4",
  maxAttempts = 3,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!falApiKey) throw new Error(`FAL_KEY is required when using ${model}.`);
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      logger?.log?.(`[image-engine] fal attempt ${attempt}/${maxAttempts} using ${model}`);
      const response = await fetchWithTimeout(
        `https://fal.run/${model}`,
        {
          method: "POST",
          headers: {
            Authorization: `Key ${falApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            prompt,
            image_size: imageSize,
            output_format: outputFormat,
            safety_tolerance: safetyTolerance,
          }),
        },
        180000,
        fetchImpl,
      );
      if (!response.ok) {
        const text = redactSecrets(await response.text().catch(() => ""), [falApiKey]);
        throw new Error(`fal.ai image generation failed: ${response.status} ${response.statusText}${text ? ` ${text.slice(0, 400)}` : ""}`);
      }
      const payload = await response.json();
      const imageUrl = payload?.images?.[0]?.url;
      if (!imageUrl) throw new Error("fal.ai returned no image URL.");
      const download = await fetchWithTimeout(imageUrl, {}, 60000, fetchImpl);
      if (!download.ok) throw new Error(`fal.ai image download failed: ${download.status} ${download.statusText}`);
      const buffer = Buffer.from(await download.arrayBuffer());
      if (!buffer.length) throw new Error("fal.ai image download returned empty bytes.");
      const mimeType = outputFormat === "png" ? "image/png" : "image/jpeg";
      return { buffer, base64: buffer.toString("base64"), mimeType, provider: "fal", model };
    } catch (error) {
      lastError = error;
      logger?.warn?.(`[image-engine] fal attempt ${attempt} failed: ${redactSecrets(error.message, [falApiKey])}`);
      if (attempt < maxAttempts) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastError ?? new Error("fal.ai image generation failed.");
}

export async function generateGoogleImage({
  googleApiKey,
  model = DEFAULT_MODELS.googleImage,
  prompt,
  aspectRatio = "16:9",
  imageSize = "2K",
  referenceImagePaths = [],
  maxAttempts = 3,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!googleApiKey) throw new Error(`GOOGLE_API_KEY is required when using ${model}.`);
  const referenceParts = [];
  for (const filePath of referenceImagePaths ?? []) {
    const data = await fs.readFile(filePath);
    referenceParts.push({
      inlineData: {
        mimeType: mimeTypeForPath(filePath),
        data: data.toString("base64"),
      },
    });
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      logger?.log?.(`[image-engine] google attempt ${attempt}/${maxAttempts} using ${model}`);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${googleApiKey}`;
      const response = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [...referenceParts, { text: prompt }] }],
            generationConfig: {
              responseModalities: ["TEXT", "IMAGE"],
              imageConfig: { aspectRatio, imageSize },
            },
          }),
        },
        180000,
        fetchImpl,
      );
      if (!response.ok) {
        const text = redactSecrets(await response.text().catch(() => ""), [googleApiKey]);
        throw new Error(`Google image generation failed: ${response.status} ${response.statusText}${text ? ` ${text.slice(0, 400)}` : ""}`);
      }
      const payload = await response.json();
      const parts = (payload?.candidates ?? []).flatMap((c) => c?.content?.parts ?? []);
      const inline = parts.find((p) => p?.inlineData?.data)?.inlineData ?? null;
      if (!inline?.data) throw new Error("Google image generation returned no image bytes.");
      const buffer = Buffer.from(inline.data, "base64");
      return {
        buffer,
        base64: inline.data,
        mimeType: inline.mimeType || "image/png",
        provider: "google",
        model,
      };
    } catch (error) {
      lastError = error;
      logger?.warn?.(`[image-engine] google attempt ${attempt} failed: ${redactSecrets(error.message, [googleApiKey])}`);
      if (attempt < maxAttempts) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastError ?? new Error("Google image generation failed.");
}

export async function generateOpenAIImage({
  openaiApiKey,
  model = DEFAULT_MODELS.openaiImage,
  prompt,
  size = null,
  quality = null,
  endpoint = "https://api.openai.com/v1/images/generations",
  maxAttempts = 3,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!openaiApiKey) throw new Error(`OPENAI_API_KEY is required when using ${model}.`);
  const resolvedSize = size || (/^gpt-image-(?:1|2\.6)/.test(model) ? "1536x1024" : "2048x1152");
  const resolvedQuality = quality || "high";
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      logger?.log?.(`[image-engine] openai attempt ${attempt}/${maxAttempts} using ${model}`);
      const response = await fetchWithTimeout(
        endpoint,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openaiApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            prompt,
            size: resolvedSize,
            quality: resolvedQuality,
            n: 1,
          }),
        },
        180000,
        fetchImpl,
      );
      if (!response.ok) {
        const text = redactSecrets(await response.text().catch(() => ""), [openaiApiKey]);
        throw new Error(`OpenAI image generation failed: ${response.status} ${response.statusText}${text ? ` ${text.slice(0, 400)}` : ""}`);
      }
      const payload = await response.json();
      const b64 = payload?.data?.[0]?.b64_json;
      if (!b64) throw new Error("OpenAI image generation returned no image bytes.");
      const buffer = Buffer.from(b64, "base64");
      return { buffer, base64: b64, mimeType: "image/png", provider: "openai", model };
    } catch (error) {
      lastError = error;
      logger?.warn?.(`[image-engine] openai attempt ${attempt} failed: ${redactSecrets(error.message, [openaiApiKey])}`);
      if (attempt < maxAttempts) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastError ?? new Error("OpenAI image generation failed.");
}

export async function generateEditorialImage({
  route = null,
  explicitModel = null,
  prompt,
  keys = {},
  models = {},
  falImageSize = "landscape_16_9",
  googleAspectRatio = "16:9",
  googleImageSize = "2K",
  openaiSize = null,
  openaiQuality = null,
  openaiEndpoint = "https://api.openai.com/v1/images/generations",
  referenceImagePaths = [],
  maxAttempts = 3,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  const backend = resolveBackend({ route, explicitModel, keys, models });
  if (backend.provider === "fal") {
    return generateFalImage({
      falApiKey: keys.falApiKey,
      model: backend.model,
      prompt,
      imageSize: falImageSize,
      maxAttempts,
      fetchImpl,
      logger,
    });
  }
  if (backend.provider === "openai") {
    return generateOpenAIImage({
      openaiApiKey: keys.openaiApiKey,
      model: backend.model,
      prompt,
      size: openaiSize,
      quality: openaiQuality,
      endpoint: openaiEndpoint,
      maxAttempts,
      fetchImpl,
      logger,
    });
  }
  return generateGoogleImage({
    googleApiKey: keys.googleApiKey,
    model: backend.model,
    prompt,
    aspectRatio: googleAspectRatio,
    imageSize: googleImageSize,
    referenceImagePaths,
    maxAttempts,
    fetchImpl,
    logger,
  });
}
