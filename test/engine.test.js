import test from "node:test";
import assert from "node:assert/strict";
import {
  generateEditorialHeroWithQa,
  generateEditorialImage,
  redactSecrets,
  resolveBackend,
} from "../src/index.js";

const TINY_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test("resolveBackend routes multi-model editorial styles and falls back gracefully without FAL_KEY", () => {
  const keys = { falApiKey: "fal-secret-key", googleApiKey: "g-secret-key", openaiApiKey: "o-secret-key" };
  assert.deepEqual(resolveBackend({ route: "fal-photo", keys }), { provider: "fal", model: "fal-ai/flux-2-max" });
  assert.deepEqual(resolveBackend({ route: "fal-still", keys }), { provider: "fal", model: "fal-ai/flux-2-pro" });
  assert.deepEqual(resolveBackend({ route: "google-print", keys }), { provider: "google", model: "gemini-nano-banana-3" });
  assert.deepEqual(resolveBackend({ route: "openai-graphic", keys }), { provider: "openai", model: "gpt-image-2.6-sunburst" });

  // Without FAL_KEY, photographic routes fall back cleanly to Google or OpenAI.
  assert.deepEqual(resolveBackend({ route: "fal-photo", keys: { googleApiKey: "g-key", openaiApiKey: "o-key" } }), {
    provider: "google",
    model: "gemini-nano-banana-3",
  });
  assert.deepEqual(resolveBackend({ route: "fal-photo", keys: { openaiApiKey: "o-key" } }), {
    provider: "openai",
    model: "gpt-image-2.6-sunburst",
  });
});

test("generateEditorialImage dispatches fal.ai FLUX.2, Google Nano Banana 3, and OpenAI GPT Image 2.6", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts?.method || "GET", body: opts?.body ? JSON.parse(opts.body) : null });
    if (String(url).startsWith("https://fal.run/")) {
      return { ok: true, json: async () => ({ images: [{ url: "https://cdn.fal.test/out.jpg" }] }) };
    }
    if (url === "https://cdn.fal.test/out.jpg") {
      return { ok: true, arrayBuffer: async () => TINY_JPG };
    }
    if (String(url).includes("generativelanguage.googleapis.com")) {
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: TINY_JPG.toString("base64") } }] } }],
        }),
      };
    }
    if (url === "https://api.openai.com/v1/images/generations") {
      return { ok: true, json: async () => ({ data: [{ b64_json: TINY_JPG.toString("base64") }] }) };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const keys = { falApiKey: "fal-key-1234", googleApiKey: "goog-key-1234", openaiApiKey: "oa-key-1234" };
  const r1 = await generateEditorialImage({ route: "fal-photo", prompt: "Moody night club", keys, fetchImpl, logger: null });
  assert.equal(r1.provider, "fal");
  assert.equal(r1.model, "fal-ai/flux-2-max");

  const r2 = await generateEditorialImage({ route: "google-print", prompt: "Linocut snare drum", keys, fetchImpl, logger: null });
  assert.equal(r2.provider, "google");
  assert.equal(r2.model, "gemini-nano-banana-3");

  const r3 = await generateEditorialImage({ route: "openai-graphic", prompt: "Cut-paper collage", keys, fetchImpl, logger: null });
  assert.equal(r3.provider, "openai");
  assert.equal(r3.model, "gpt-image-2.6-sunburst");
  assert.equal(calls.find((c) => c.url === "https://api.openai.com/v1/images/generations").body.size, "1536x1024");
});

test("generateEditorialHeroWithQa catches forensic AI giveaway, retries with targeted fix, and pivots on final attempt", async () => {
  let genCount = 0;
  let forensicCount = 0;
  const promptsSeen = [];

  const fetchImpl = async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : null;
    if (String(url).startsWith("https://fal.run/")) {
      genCount += 1;
      promptsSeen.push(body.prompt);
      return { ok: true, json: async () => ({ images: [{ url: `https://cdn.fal.test/${genCount}.jpg` }] }) };
    }
    if (String(url).startsWith("https://cdn.fal.test/")) {
      return { ok: true, arrayBuffer: async () => TINY_JPG };
    }
    if (url === "https://api.openai.com/v1/chat/completions") {
      assert.equal(body.reasoning_effort, "low");
      const userText = body.messages?.[1]?.content?.[0]?.text ?? "";
      if (userText.includes("Does ANYTHING in this photograph give away")) {
        forensicCount += 1;
        // Fail forensic check twice, pass on attempt 3 (atmospheric fallback).
        const fail = forensicCount <= 2;
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ looksAiGenerated: fail, reason: fail ? "Fake guitar tuners" : null }) } }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ approved: true, looksAiGenerated: false, aiGiveawayReason: null, issues: [] }) } }],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await generateEditorialHeroWithQa({
    route: "fal-photo",
    prompt: "Lo-fi audio room snapshot",
    styleLabel: "Lo-fi audio-room snapshot",
    styleKind: "photographic",
    fallbackRoute: "fal-photo",
    fallbackPrompt: "Ambient night photography of glowing street rain outside a venue",
    fallbackStyleLabel: "Ambient night photography",
    keys: { falApiKey: "fal-test-1234", openaiApiKey: "oa-test-1234" },
    maxRetries: 2,
    fetchImpl,
    logger: null,
  });

  assert.equal(result.attempts, 3);
  assert.equal(result.qa.approved, true);
  assert.equal(result.styleLabel, "Ambient night photography");
  assert.ok(promptsSeen[1].includes("Fake guitar tuners"));
  assert.ok(promptsSeen[2].includes("Ambient night photography"));
});

test("redactSecrets masks API keys in error messages", () => {
  assert.equal(redactSecrets("Error with key sk-secret-9999 failed", ["sk-secret-9999"]), "Error with key [REDACTED] failed");
});
