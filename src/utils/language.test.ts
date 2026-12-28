import test from "node:test";
import assert from "node:assert/strict";
import { detectLanguageTag, formatLanguagePillLabel } from "./language";

test("detectLanguageTag recognizes Devanagari, Telugu, Tamil, Hinglish, Tenglish, and English", () => {
  assert.equal(detectLanguageTag("नमस्ते, क्रोम खोलो"), "HI");
  assert.equal(detectLanguageTag("హలో, సఫారీ తెరువు"), "TE");
  assert.equal(detectLanguageTag("வணக்கம்"), "TA");
  assert.equal(detectLanguageTag("bhai chrome kholo yaar"), "HI");
  assert.equal(detectLanguageTag("browser open chey malli"), "TE");
  assert.equal(detectLanguageTag("Open Google Chrome please"), "EN");
  assert.equal(detectLanguageTag("   "), null);
});

test("formatLanguagePillLabel formats Auto with detected tag and manual overrides", () => {
  assert.equal(formatLanguagePillLabel("auto", null), "Auto");
  assert.equal(formatLanguagePillLabel("auto", "HI"), "Auto · HI");
  assert.equal(formatLanguagePillLabel("auto", "TE"), "Auto · TE");
  assert.equal(formatLanguagePillLabel("en-IN", "HI"), "en-IN");
});
