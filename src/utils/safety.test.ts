import test from "node:test";
import assert from "node:assert/strict";
import {
  DoubleEscTracker,
  detectSensitiveAction,
  detectVoiceApproval,
  extractCoords,
  isControlTool,
} from "./safety";

test("isControlTool separates guidance tools from input control tools", () => {
  assert.equal(isControlTool("click"), true);
  assert.equal(isControlTool("type_text"), true);
  assert.equal(isControlTool("press_hotkey"), true);
  assert.equal(isControlTool("scroll"), true);
  assert.equal(isControlTool("click_ui_element"), true);
  assert.equal(isControlTool("send_message"), true);
  assert.equal(isControlTool("annotate"), false);
  assert.equal(isControlTool("clear_annotations"), false);
  assert.equal(isControlTool("get_desktop_state"), false);
  assert.equal(isControlTool("get_ui_elements"), false);
  assert.equal(isControlTool("open_app"), false);
});

test("detectSensitiveAction catches explicit flag and dangerous keywords", () => {
  assert.deepEqual(detectSensitiveAction("click", { is_sensitive: true, reason: "Confirm" }), {
    sensitive: true,
    trigger: "flagged by model",
  });

  assert.equal(detectSensitiveAction("type_text", { text: "sudo rm -rf /tmp/demo", reason: "Clean" }).sensitive, true);
  assert.equal(detectSensitiveAction("click", { reason: "Click Send button" }).sensitive, true);
  assert.equal(detectSensitiveAction("click", { reason: "Submit payment" }).sensitive, true);
  assert.equal(detectSensitiveAction("click", { reason: "Open Finder window" }).sensitive, false);
  assert.equal(detectSensitiveAction("annotate", { label: "Delete button here" }).sensitive, false);
});

test("DoubleEscTracker triggers only when two Escape presses occur within 500ms", () => {
  const tracker = new DoubleEscTracker(500);
  assert.equal(tracker.registerPress(1000), false);
  assert.equal(tracker.registerPress(1600), false); // 600ms apart: resets window
  assert.equal(tracker.registerPress(1950), true);  // 350ms apart: trips!
  assert.equal(tracker.registerPress(2100), false); // fresh press after trip
});

test("extractCoords clamps and rounds valid coordinates", () => {
  assert.deepEqual(extractCoords({ x: 333.7, y: 1200 }), { x: 334, y: 1000 });
  assert.equal(extractCoords({ text: "hello" }), undefined);
});

test("detectVoiceApproval matches approve/deny phrases and prioritizes deny", () => {
  assert.equal(detectVoiceApproval("yes"), "approve");
  assert.equal(detectVoiceApproval("Yeah, send it!"), "approve");
  assert.equal(detectVoiceApproval("go ahead"), "approve");
  assert.equal(detectVoiceApproval("ok send"), "approve");
  assert.equal(detectVoiceApproval("haan bhej do"), "approve");
  assert.equal(detectVoiceApproval("no"), "deny");
  assert.equal(detectVoiceApproval("cancel"), "deny");
  assert.equal(detectVoiceApproval("no, don't send that"), "deny");
  assert.equal(detectVoiceApproval("tell me the weather"), null);

  assert.deepEqual(detectSensitiveAction("send_message", { message: "hi", reason: "greet" }), {
    sensitive: true,
    trigger: "send message",
  });
});
