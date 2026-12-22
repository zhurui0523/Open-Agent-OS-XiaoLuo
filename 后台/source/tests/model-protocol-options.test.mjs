import assert from "node:assert/strict";
import test from "node:test";

import {
  builtInModelParameterSchema,
  defaultProtocolForModelType,
  modelProtocolOptionsForType,
  protocolSupportsModelType,
} from "../app/lib/model-protocol-options.ts";

function valuesFor(modelType) {
  return modelProtocolOptionsForType(modelType).map((option) => option.value);
}

test("text models only show text-compatible protocols", () => {
  assert.deepEqual(valuesFor("text"), [
    "openai-compatible",
    "anthropic-compatible",
    "gemini",
    "doc-rest",
  ]);
  assert.equal(valuesFor("text").includes("openai-responses"), false);
  assert.equal(valuesFor("text").includes("ark"), false);
  assert.equal(valuesFor("text").includes("async-video"), false);
});

test("image models hide text-only and video-only protocols", () => {
  assert.deepEqual(valuesFor("image"), [
    "gemini",
    "dall-e-3",
    "runninghub-rh-image-2",
    "runninghub-nano-banana-2",
    "doc-rest",
  ]);
});

test("video models show the supported RunningHub providers", () => {
  assert.deepEqual(valuesFor("video"), [
    "runninghub-sparkvideo-mini-multimodal",
    "runninghub-sparkvideo-multimodal",
    "runninghub-minimax-h3",
    "runninghub-seedance",
    "runninghub-muse-video-economy",
    "runninghub-wan-3-prime",
    "doc-rest",
  ]);
});

test("audio models show the RunningHub music provider", () => {
  assert.deepEqual(valuesFor("audio"), ["runninghub-suno-v5", "doc-rest"]);
  assert.equal(defaultProtocolForModelType("audio"), "runninghub-suno-v5");
});

test("an incompatible protocol falls back to the type default", () => {
  assert.equal(protocolSupportsModelType("gemini", "video"), false);
  assert.equal(protocolSupportsModelType("ark", "text"), false);
  assert.equal(defaultProtocolForModelType("video"), "runninghub-sparkvideo-mini-multimodal");
  assert.equal(defaultProtocolForModelType("image"), "dall-e-3");
  assert.equal(protocolSupportsModelType("dall-e-3", "image"), true);
  assert.equal(protocolSupportsModelType("dall-e-3", "text"), false);
  assert.equal(protocolSupportsModelType("gemini", "image"), true);
});

test("text models do not expose model parameter options", () => {
  assert.deepEqual(
    builtInModelParameterSchema("openai-compatible", "text").properties,
    {},
  );
});

test("image providers expose their own fixed parameter choices", () => {
  const dalle = builtInModelParameterSchema("dall-e-3", "image");

  assert.deepEqual(dalle.properties.size.enum, [
    "1024x1024",
    "1792x1024",
    "1024x1792",
  ]);
  assert.deepEqual(dalle.properties.quality.enum, ["standard", "hd"]);
  assert.deepEqual(dalle.properties.style.enum, ["vivid", "natural"]);
  assert.equal(dalle.properties.response_format, undefined);

  const gemini = builtInModelParameterSchema("gemini", "image");
  assert.deepEqual(gemini.properties.imageSize.enum, ["1K", "2K", "4K"]);
  assert.equal(gemini.properties.imageSize.default, "4K");
  assert.equal(gemini.properties.aspectRatio.default, "16:9");
});

test("video models do not expose placeholder parameter choices", () => {
  const schema = builtInModelParameterSchema("openai-compatible", "video");
  assert.deepEqual(schema.properties, {});
});

test("RunningHub video providers expose their own fixed parameter choices", () => {
  const miniMultimodal = builtInModelParameterSchema(
    "runninghub-sparkvideo-mini-multimodal",
    "video",
  );
  const standardMultimodal = builtInModelParameterSchema(
    "runninghub-sparkvideo-multimodal",
    "video",
  );
  const minimax = builtInModelParameterSchema(
    "runninghub-minimax-h3",
    "video",
  );

  assert.deepEqual(miniMultimodal.properties.conversionSlots.enum, [
    "all",
    "image1",
    "image2",
    "image3",
    "image4",
    "image5",
    "image6",
    "image7",
    "image8",
    "image9",
    "video1",
    "video2",
    "video3",
  ]);
  assert.equal(
    standardMultimodal.properties.resolution.enum.includes("native1080p"),
    true,
  );
  assert.deepEqual(minimax.properties.resolution.enum, ["2K"]);
  assert.deepEqual(minimax.properties.duration.enum, [
    "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15",
  ]);
  assert.deepEqual(minimax.properties.ratio.enum, [
    "adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16",
  ]);

  const seedance = builtInModelParameterSchema("runninghub-seedance", "video");
  assert.deepEqual(seedance.properties.resolution.enum, [
    "480p",
    "720p",
    "1080p",
    "2k",
    "4k",
  ]);
  assert.equal(seedance.properties.duration.enum.length, 28);
  assert.equal(seedance.properties.duration.enum[0], "-1");
  assert.deepEqual(seedance.properties.bitrateMode.enum, ["standard", "high"]);
  assert.equal(seedance.properties.conversionSlots.enum.length, 41);
  assert.equal(seedance.properties.conversionSlots.enum[31], "video1");

  const muse = builtInModelParameterSchema(
    "runninghub-muse-video-economy",
    "video",
  );
  assert.deepEqual(muse.properties.resolution.enum, ["720p"]);
  assert.deepEqual(muse.properties.duration.enum, ["10"]);
  // 文档字段名是 aspectRatio，不是其他家用的 ratio
  assert.deepEqual(muse.properties.aspectRatio.enum, [
    "16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3",
  ]);
  assert.equal(muse.properties.aspectRatio.default, "16:9");
  assert.deepEqual(muse.properties.nsfwCheck.enum, ["true", "false"]);
  assert.equal(muse.properties.ratio, undefined);

  const suno = builtInModelParameterSchema("runninghub-suno-v5", "audio");
  assert.equal(suno.properties.title.maxLength, 80);
  assert.equal(suno.properties.tags.maxLength, 1000);
});

test("Wan 3.0 Prime keeps the field names from its own doc", () => {
  const wan = builtInModelParameterSchema("runninghub-wan-3-prime", "video");

  // 画质枚举是大写，和 sparkvideo/seedance 的小写不通用
  assert.deepEqual(wan.properties.resolution.enum, ["480P", "720P", "1080P"]);
  assert.equal(wan.properties.resolution.default, "1080P");
  assert.deepEqual(wan.properties.aspectRatio.enum, [
    "adaptive", "16:9", "4:3", "1:1", "3:4", "9:16",
  ]);
  assert.equal(wan.properties.duration.enum[0], "auto");
  assert.equal(wan.properties.duration.enum.length, 30);
  assert.equal(wan.properties.duration.enum[29], "30");
  assert.deepEqual(wan.properties.audio.enum, ["true", "false"]);
  assert.deepEqual(wan.properties.promptExtend.enum, ["true", "false"]);
  assert.equal(wan.properties.watermark.default, "false");
  assert.equal(wan.properties.ratio, undefined);
  assert.equal(wan.properties.generateAudio, undefined);
});
