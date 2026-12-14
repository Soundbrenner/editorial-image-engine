import sharp from "sharp";

export const transparentProductHeroMarginRatio = 0.12;

const analysisMaxSize = 512;
const minimumBackgroundShare = 0.05;

function encodeFormat(pipeline, { format = "webp", quality = 90 } = {}) {
  if (format === "jpeg" || format === "jpg") {
    return pipeline.jpeg({ quality, mozjpeg: true });
  }
  return pipeline.webp({ quality });
}

export async function frameTransparentProductHero(
  source,
  {
    width = 1696,
    height = 1080,
    marginRatio = transparentProductHeroMarginRatio,
    visualContext = "",
    format = "webp",
    quality = 90,
  } = {},
) {
  if (!looksLikeNeutralCatalogContext(visualContext)) return null;

  const sourceMetadata = await sharp(source, { animated: true }).metadata();
  if (!sourceMetadata.hasAlpha || !(await hasMeaningfulTransparency(source))) return null;

  const analysis = await analyzeNeutralBackgroundProductImage(source);
  if (!analysis.isNeutralBackgroundProduct) return null;

  const sourceWidth = sourceMetadata.autoOrient?.width || sourceMetadata.width || 0;
  const sourceHeight = sourceMetadata.autoOrient?.height || sourceMetadata.height || 0;
  if (!sourceWidth || !sourceHeight) return null;

  const scaleX = sourceWidth / analysis.analysisWidth;
  const scaleY = sourceHeight / analysis.analysisHeight;
  const objectBounds = scaleBounds(analysis.objectBounds, scaleX, scaleY);
  const subjectBounds = scaleBounds(analysis.subjectBounds || analysis.objectBounds, scaleX, scaleY);
  const safetyX = Math.max(2, Math.round(objectBounds.width * 0.025));
  const safetyY = Math.max(2, Math.round(objectBounds.height * 0.025));
  const crop = boundedCrop(
    {
      left: objectBounds.left - safetyX,
      top: objectBounds.top - safetyY,
      width: objectBounds.width + safetyX * 2,
      height: objectBounds.height + safetyY * 2,
    },
    sourceWidth,
    sourceHeight,
  );

  const maximumSubjectWidth = Math.max(1, Math.round(width * (1 - marginRatio * 2)));
  const maximumSubjectHeight = Math.max(1, Math.round(height * (1 - marginRatio * 2)));
  const resizeScale = Math.min(
    1,
    maximumSubjectWidth / subjectBounds.width,
    maximumSubjectHeight / subjectBounds.height,
  );
  const resizedCropWidth = Math.max(1, Math.round(crop.width * resizeScale));
  const resizedCropHeight = Math.max(1, Math.round(crop.height * resizeScale));
  const cropped = await sharp(source, { animated: true })
    .rotate()
    .extract(crop)
    .resize({
      width: resizedCropWidth,
      height: resizedCropHeight,
      fit: "fill",
      kernel: sharp.kernel.lanczos3,
    })
    .toColorspace("srgb")
    .toBuffer();
  const subjectCenterX = (subjectBounds.left - crop.left + subjectBounds.width / 2) * resizeScale;
  const subjectCenterY = (subjectBounds.top - crop.top + subjectBounds.height / 2) * resizeScale;
  const left = clamp(Math.round(width / 2 - subjectCenterX), 0, Math.max(0, width - resizedCropWidth));
  const top = clamp(Math.round(height / 2 - subjectCenterY), 0, Math.max(0, height - resizedCropHeight));

  const bytes = await encodeFormat(
    sharp({
      create: {
        width,
        height,
        channels: 3,
        background: analysis.background,
      },
    })
      .composite([{ input: cropped, left, top }])
      .toColorspace("srgb"),
    { format, quality },
  ).toBuffer();

  return { bytes, analysis, crop, marginRatio };
}

export async function cropOpaqueProductHeroToSubject(
  source,
  {
    width = 1696,
    height = 1080,
    visualContext = "",
    format = "webp",
    quality = 90,
  } = {},
) {
  if (!looksLikeNeutralCatalogContext(visualContext)) return null;

  const sourceMetadata = await sharp(source, { animated: true }).metadata();
  if (sourceMetadata.hasAlpha && (await hasMeaningfulTransparency(source))) return null;

  const analysis = await analyzeNeutralBackgroundProductImage(source);
  if (!analysis.isNeutralBackgroundProduct || !analysis.objectBounds) return null;

  const sourceWidth = sourceMetadata.autoOrient?.width || sourceMetadata.width || 0;
  const sourceHeight = sourceMetadata.autoOrient?.height || sourceMetadata.height || 0;
  if (!sourceWidth || !sourceHeight) return null;

  const scaleX = sourceWidth / analysis.analysisWidth;
  const scaleY = sourceHeight / analysis.analysisHeight;
  const objectBounds = scaleBounds(analysis.objectBounds, scaleX, scaleY);
  const crop = focalCoverCrop(objectBounds, sourceWidth, sourceHeight, width / height);
  const objectCenterX = objectBounds.left + objectBounds.width / 2;
  const objectCenterY = objectBounds.top + objectBounds.height / 2;
  const centeredObjectX = (objectCenterX - crop.left) / crop.width;
  const centeredObjectY = (objectCenterY - crop.top) / crop.height;

  const bytes = await encodeFormat(
    sharp(source, { animated: true })
      .rotate()
      .extract(crop)
      .resize({
        width,
        height,
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      })
      .flatten({ background: { r: 17, g: 17, b: 17 } })
      .toColorspace("srgb"),
    { format, quality },
  ).toBuffer();

  return { bytes, analysis, crop, centeredObjectX, centeredObjectY };
}

export async function frameSquareStudioProductHero(
  source,
  {
    width = 1600,
    height = 900,
    topMargin = 36,
    trimEdges = 4,
    bottomFlush = false,
    format = "jpeg",
    quality = 92,
  } = {},
) {
  const analysis = await analyzeNeutralBackgroundProductImage(source);
  if (!analysis.isNeutralBackgroundProduct) return null;

  const isNearWhite = analysis.background.r >= 244 && analysis.background.g >= 244 && analysis.background.b >= 244;
  const background = isNearWhite ? { r: 255, g: 255, b: 255 } : analysis.background;
  let pipe = sharp(source, { animated: true }).rotate().flatten({ background });
  if (trimEdges > 0) {
    const meta = await sharp(source, { animated: true }).rotate().metadata();
    if ((meta.width || 0) > trimEdges * 2 && (meta.height || 0) > trimEdges * 2) {
      pipe = pipe.extract({
        left: trimEdges,
        top: trimEdges,
        width: meta.width - trimEdges * 2,
        height: meta.height - trimEdges * 2,
      });
    }
  }
  const innerWidth = Math.max(1, width - topMargin * 2);
  const innerHeight = Math.max(1, bottomFlush ? height - topMargin : height - topMargin * 2);
  const resized = await pipe
    .resize({ width: innerWidth, height: innerHeight, fit: "inside", kernel: sharp.kernel.lanczos3 })
    .toBuffer();

  const bytes = await encodeFormat(
    sharp({ create: { width, height, channels: 3, background } })
      .composite([{ input: resized, gravity: bottomFlush ? "south" : "centre" }])
      .toColorspace("srgb"),
    { format, quality },
  ).toBuffer();

  return { bytes, analysis, background };
}

export async function analyzeNeutralBackgroundProductImage(source) {
  const { data, info } = await sharp(source, { animated: true })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({
      width: analysisMaxSize,
      height: analysisMaxSize,
      fit: "inside",
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const cornerSize = Math.max(4, Math.round(Math.min(info.width, info.height) * 0.06));
  const cornerColors = [
    medianRegionColor(data, info, 0, 0, cornerSize, cornerSize),
    medianRegionColor(data, info, info.width - cornerSize, 0, cornerSize, cornerSize),
    medianRegionColor(data, info, 0, info.height - cornerSize, cornerSize, cornerSize),
    medianRegionColor(data, info, info.width - cornerSize, info.height - cornerSize, cornerSize, cornerSize),
  ];
  const background = medianColor(cornerColors);
  const cornerSpread = Math.max(...cornerColors.map((color) => colorDistance(color, background)));
  const backgroundSaturation = colorSaturation(background);

  const cornerDistances = [];
  forEachCornerPixel(data, info, cornerSize, (color) => {
    cornerDistances.push(colorDistance(color, background));
  });
  const backgroundNoise = percentile(cornerDistances, 0.95);
  const foregroundThreshold = clamp(Math.round(backgroundNoise * 2.5 + 12), 22, 52);

  const minimumRowPixels = Math.max(2, Math.round(info.width * 0.008));
  const minimumColumnPixels = Math.max(2, Math.round(info.height * 0.008));
  const foreground = foregroundBounds(data, info, background, foregroundThreshold, minimumRowPixels, minimumColumnPixels);
  const subjectThreshold = Math.max(96, foregroundThreshold + 80);
  const subject = foregroundBounds(data, info, background, subjectThreshold, minimumRowPixels, minimumColumnPixels);
  const foregroundPixels = foreground.pixelCount;
  const foregroundShare = foregroundPixels / (info.width * info.height);
  const backgroundShare = 1 - foregroundShare;
  const objectBounds = foreground.bounds;
  const subjectBounds = subject.bounds || objectBounds;
  const objectShare = objectBounds
    ? (objectBounds.width * objectBounds.height) / (info.width * info.height)
    : 1;
  const neutralCorners = backgroundSaturation <= 0.22 && cornerSpread <= 42;
  const meaningfulObject = Boolean(objectBounds) && foregroundShare >= 0.04 && objectShare <= 0.99;

  return {
    isNeutralBackgroundProduct:
      neutralCorners && meaningfulObject && backgroundShare >= minimumBackgroundShare,
    analysisWidth: info.width,
    analysisHeight: info.height,
    background,
    backgroundSaturation,
    cornerSpread,
    foregroundThreshold,
    subjectThreshold,
    foregroundShare,
    backgroundShare,
    objectBounds,
    subjectBounds,
  };
}

export function looksLikeNeutralCatalogContext(value) {
  return /(?:catalog[- ](?:white|neutral)|white[- ]background|neutral[- ]background|plain[- ]background|transparent[- ]background|isolated|product[- ]only|cutout)/i.test(
    String(value || ""),
  );
}

function scaleBounds(bounds, scaleX, scaleY) {
  return {
    left: Math.floor(bounds.left * scaleX),
    top: Math.floor(bounds.top * scaleY),
    width: Math.ceil(bounds.width * scaleX),
    height: Math.ceil(bounds.height * scaleY),
  };
}

async function hasMeaningfulTransparency(source) {
  const { data, info } = await sharp(source, { animated: true })
    .rotate()
    .resize({
      width: analysisMaxSize,
      height: analysisMaxSize,
      fit: "inside",
      withoutEnlargement: true,
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const alphaIndex = info.channels - 1;
  let transparentPixels = 0;
  for (let offset = alphaIndex; offset < data.length; offset += info.channels) {
    if (data[offset] < 250) transparentPixels += 1;
  }
  return transparentPixels / (info.width * info.height) >= 0.01;
}

function boundedCrop(crop, width, height) {
  const left = clamp(Math.round(crop.left), 0, width - 1);
  const top = clamp(Math.round(crop.top), 0, height - 1);
  const right = clamp(Math.round(crop.left + crop.width), left + 1, width);
  const bottom = clamp(Math.round(crop.top + crop.height), top + 1, height);
  return { left, top, width: right - left, height: bottom - top };
}

function focalCoverCrop(objectBounds, sourceWidth, sourceHeight, targetAspect) {
  const sourceAspect = sourceWidth / sourceHeight;
  if (sourceAspect > targetAspect) {
    const cropWidth = Math.min(sourceWidth, Math.round(sourceHeight * targetAspect));
    const objectCenterX = objectBounds.left + objectBounds.width / 2;
    const left = clamp(Math.round(objectCenterX - cropWidth / 2), 0, sourceWidth - cropWidth);
    return { left, top: 0, width: cropWidth, height: sourceHeight };
  }

  const cropHeight = Math.min(sourceHeight, Math.round(sourceWidth / targetAspect));
  const objectCenterY = objectBounds.top + objectBounds.height / 2;
  const top = clamp(Math.round(objectCenterY - cropHeight / 2), 0, sourceHeight - cropHeight);
  return { left: 0, top, width: sourceWidth, height: cropHeight };
}

function foregroundBounds(data, info, background, threshold, minimumRowPixels, minimumColumnPixels) {
  const rowCounts = new Uint32Array(info.height);
  const columnCounts = new Uint32Array(info.width);
  let pixelCount = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const color = pixelColor(data, info, x, y);
      if (colorDistance(color, background) <= threshold) continue;
      rowCounts[y] += 1;
      columnCounts[x] += 1;
      pixelCount += 1;
    }
  }
  const top = firstQualifyingIndex(rowCounts, minimumRowPixels);
  const bottom = lastQualifyingIndex(rowCounts, minimumRowPixels);
  const left = firstQualifyingIndex(columnCounts, minimumColumnPixels);
  const right = lastQualifyingIndex(columnCounts, minimumColumnPixels);
  const bounds = top >= 0 && bottom >= top && left >= 0 && right >= left
    ? { left, top, width: right - left + 1, height: bottom - top + 1 }
    : null;
  return { bounds, pixelCount };
}

function medianRegionColor(data, info, left, top, width, height) {
  const colors = [];
  for (let y = top; y < top + height; y += 1) {
    for (let x = left; x < left + width; x += 1) {
      colors.push(pixelColor(data, info, x, y));
    }
  }
  return medianColor(colors);
}

function medianColor(colors) {
  return {
    r: median(colors.map((color) => color.r)),
    g: median(colors.map((color) => color.g)),
    b: median(colors.map((color) => color.b)),
  };
}

function pixelColor(data, info, x, y) {
  const offset = (y * info.width + x) * info.channels;
  return { r: data[offset], g: data[offset + 1], b: data[offset + 2] };
}

function forEachCornerPixel(data, info, size, callback) {
  const origins = [
    [0, 0],
    [info.width - size, 0],
    [0, info.height - size],
    [info.width - size, info.height - size],
  ];
  for (const [left, top] of origins) {
    for (let y = top; y < top + size; y += 1) {
      for (let x = left; x < left + size; x += 1) callback(pixelColor(data, info, x, y));
    }
  }
}

function colorDistance(a, b) {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

function colorSaturation(color) {
  const high = Math.max(color.r, color.g, color.b);
  const low = Math.min(color.r, color.g, color.b);
  return high === 0 ? 0 : (high - low) / high;
}

function firstQualifyingIndex(values, minimum) {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] >= minimum) return index;
  }
  return -1;
}

function lastQualifyingIndex(values, minimum) {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (values[index] >= minimum) return index;
  }
  return -1;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}
