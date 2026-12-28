export type LanguagePreference = "auto" | "en-IN" | "hi-IN" | "te-IN" | "en-US";

export const LANGUAGE_OPTIONS: Array<{ value: LanguagePreference; label: string; short: string }> = [
  { value: "auto", label: "Auto-detect", short: "Auto" },
  { value: "en-IN", label: "English (India)", short: "en-IN" },
  { value: "hi-IN", label: "Hindi (हिन्दी)", short: "hi-IN" },
  { value: "te-IN", label: "Telugu (తెలుగు)", short: "te-IN" },
  { value: "en-US", label: "English (US)", short: "en-US" },
];

const HINGLISH_MARKERS =
  /\b(kya|kaise|kaisa|kaisi|karo|kardo|kholo|batao|bata|mera|meri|mere|mera|nahi|haan|acha|accha|chalu|shuru|kaam|band|dekho|sunao|samjhao|yeh|woh|bhai|yaar|aur|lekin|matlab)\b/i;
const TENGLISH_MARKERS =
  /\b(enti|ela|cheppu|chey|cheyyi|teruvu|open\s+chey|choodu|chudu|naa|naku|meeru|manam|undi|ledu|avunu|kadu|pani|start\s+chey|aapu|malli|ikkada|akkada)\b/i;

/**
 * Detect short uppercase ISO-like language tag ("EN", "HI", "TE", "TA", etc.)
 * from incoming user transcript or typed message text for live Auto-pill display.
 */
export function detectLanguageTag(text: string): string | null {
  const sample = text.trim();
  if (!sample) return null;

  if (/[\u0900-\u097F]/.test(sample)) return "HI"; // Devanagari
  if (/[\u0C00-\u0C7F]/.test(sample)) return "TE"; // Telugu
  if (/[\u0B80-\u0BFF]/.test(sample)) return "TA"; // Tamil
  if (/[\u0C80-\u0CFF]/.test(sample)) return "KN"; // Kannada
  if (/[\u0D00-\u0D7F]/.test(sample)) return "ML"; // Malayalam
  if (/[\u0980-\u09FF]/.test(sample)) return "BN"; // Bengali
  if (/[\u0A80-\u0AFF]/.test(sample)) return "GU"; // Gujarati
  if (/[\u0A00-\u0A7F]/.test(sample)) return "PA"; // Gurmukhi
  if (/[\u0600-\u06FF]/.test(sample)) return "UR"; // Arabic/Urdu
  if (/[\u3040-\u30FF]/.test(sample)) return "JA"; // Japanese
  if (/[\uAC00-\uD7AF]/.test(sample)) return "KO"; // Korean
  if (/[\u4E00-\u9FFF]/.test(sample)) return "ZH"; // CJK

  if (/[A-Za-z]/.test(sample)) {
    if (TENGLISH_MARKERS.test(sample)) return "TE";
    if (HINGLISH_MARKERS.test(sample)) return "HI";
    return "EN";
  }

  return null;
}

export function formatLanguagePillLabel(
  pref: LanguagePreference,
  detectedTag: string | null,
): string {
  if (pref === "auto") {
    return detectedTag ? `Auto · ${detectedTag}` : "Auto";
  }
  return pref;
}
