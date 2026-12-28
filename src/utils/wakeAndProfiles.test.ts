import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VOICE_PROFILES,
  canProfileUseFullControl,
  renderGreetingTemplate,
  type VoiceProfile,
} from "./voiceProfiles";

test("renderGreetingTemplate substitutes {name} and {alt}", () => {
  const owner = DEFAULT_VOICE_PROFILES[0];
  assert.equal(renderGreetingTemplate("Right back, {name}.", owner), "Right back, Friend.");
  assert.equal(
    renderGreetingTemplate("Back on desk, {alt}.", { ...owner, altAddress: "boss" }),
    "Back on desk, boss.",
  );
});

test("canProfileUseFullControl enforces Owner-Only Full Control Lock", () => {
  const owner = DEFAULT_VOICE_PROFILES[0];
  const mom: VoiceProfile = {
    id: "mom",
    name: "Mom",
    preferredAddress: "Mom",
    altAddress: "",
    role: "family",
    allowFullControl: true,
    greetingStyle: "warm",
    enrolledSamples: 0,
  };

  assert.equal(canProfileUseFullControl(owner, true), true);
  assert.equal(canProfileUseFullControl(mom, true), false); // locked out when ownerOnlyLock=true
  assert.equal(canProfileUseFullControl(mom, false), true); // allowed when lock is off & profile allows
  assert.equal(canProfileUseFullControl({ ...mom, allowFullControl: false }, false), false);
});
