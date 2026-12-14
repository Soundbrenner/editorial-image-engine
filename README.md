# Editorial Image Engine

Shared multi-provider editorial image generation, forensic AI-giveaway QA, and smart product-hero framing engine used across publications while preserving each publication's own style palette.

## Exports

- `@soundbrenner/editorial-image-engine`:
  - `resolveBackend`, `generateEditorialImage`, `generateFalImage`, `generateGoogleImage`, `generateOpenAIImage`
  - `checkForensicAiGiveaway`, `runEditorialDefectCheck`, `generateEditorialHeroWithQa`
- `@soundbrenner/editorial-image-engine/framing`:
  - `frameTransparentProductHero`, `cropOpaqueProductHeroToSubject`, `analyzeNeutralBackgroundProductImage`, `looksLikeNeutralCatalogContext`

## Default routing

- `fal-photo` -> `fal-ai/flux-2-max`
- `fal-still` -> `fal-ai/flux-2-pro`
- `google-print` / `google-collage` -> `gemini-nano-banana-3`
- `openai-print` / `openai-graphic` -> `gpt-image-2.6-sunburst`
- Defect + forensic AI-giveaway QA -> `gpt-6.3-astra`
