import { describe, expect, it, vi } from "vitest";
import type { AdapterRuntimeEvent } from "@tickernelz/wardmote-adapter-utils";
import { createOmpModelFallbackTracker, ompFallbackChain, ompFallbackHold, stripOmpThinkingSuffix } from "./model-fallback.js";

describe("OMP model fallback tracker", () => {
  it("reports an in-run switch with the reason and retry-after of the error that caused it", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({ type: "auto_retry_start", errorMessage: "429 Too Many Requests retry-after-ms: 90000" });
    await tracker.ingest({ type: "retry_fallback_applied", from: "a/primary:high", to: "b/backup:high", role: "a/primary" });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![0]).toMatchObject({
      eventType: "model.fallback",
      payload: { phase: "in_run", from: "a/primary", to: "b/backup", primary: "a/primary", reason: "rate_limit", retryAfterMs: 90000, retryAfterSource: "provider" },
    });
    expect(tracker.snapshot()).toMatchObject({ primary: "a/primary", active: "b/backup" });
  });

  it("defaults the cooldown to five minutes and labels server errors as upstream", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({ type: "auto_retry_start", errorMessage: "503 Service Unavailable" });
    await tracker.ingest({ type: "retry_fallback_applied", from: "a/primary", to: "b/backup", role: "a/primary" });
    expect(emit.mock.calls[0]![0]).toMatchObject({ payload: { reason: "upstream", retryAfterMs: 300000, retryAfterSource: "default" } });
  });

  it("classifies a switch from the reason OMP puts on the event, which arrives before auto_retry_start", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({
      type: "retry_fallback_applied",
      from: "a/primary:high",
      to: "b/backup:max",
      role: "a/primary",
      reason: "Request failed: Refusal (reasoning_extraction): This request was blocked as it seems to violate Anthropic's Terms of Service restrictions on reverse engineering or duplicating model outputs.",
    });
    await tracker.ingest({ type: "auto_retry_start", errorMessage: "Refusal (reasoning_extraction): blocked" });
    await tracker.ingest({
      type: "retry_fallback_applied",
      from: "b/backup",
      to: "c/last",
      role: "a/primary",
      reason: "Request failed: 503 {\"error\":{\"message\":\"No available accounts: no available accounts\",\"type\":\"api_error\"}}",
    });
    expect(emit.mock.calls[0]![0]).toMatchObject({
      payload: { reason: "refusal", errorKind: "refusal", error: expect.stringMatching(/^Refusal \(reasoning_extraction\)/) },
    });
    expect(emit.mock.calls[0]![0].message).toContain("refusal — Refusal (reasoning_extraction)");
    expect(emit.mock.calls[1]![0]).toMatchObject({
      payload: { reason: "upstream", errorKind: "no_accounts", retryAfterMs: 300000, retryAfterSource: "default" },
    });
  });

  it("treats a gateway concurrency cap as a short provider-timed rate limit", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({
      type: "retry_fallback_applied",
      from: "a/primary",
      to: "b/backup",
      role: "a/primary",
      reason: "Request failed: 429 Concurrency limit exceeded for user, please retry later (gateway_concurrency_limit)",
    });
    expect(emit.mock.calls[0]![0]).toMatchObject({
      payload: { reason: "rate_limit", errorKind: "concurrency_limit", retryAfterMs: 30000, retryAfterSource: "default" },
    });
  });

  it("ignores switches of other roles and reports the return to the primary", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({ type: "retry_fallback_applied", from: "c/smol", to: "d/smol", role: "smol" });
    expect(emit).not.toHaveBeenCalled();
    await tracker.ingest({ type: "retry_fallback_applied", from: "a/primary", to: "b/backup", role: "a/primary" });
    await tracker.ingest({ type: "message_end", message: { role: "assistant", provider: "a", model: "primary" } });
    expect(emit.mock.calls[1]![0]).toMatchObject({ eventType: "model.fallback_restored", payload: { from: "b/backup", to: "a/primary" } });
    expect(tracker.snapshot().active).toBe("a/primary");
  });

  it("keeps the fallback active when the run's abort cancels a request on the primary", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({ type: "retry_fallback_applied", from: "a/primary:xhigh", to: "b/backup:max", role: "a/primary" });
    await tracker.ingest({ type: "message_end", message: { role: "assistant", provider: "b", model: "backup", stopReason: "error", errorMessage: "429 retry-after-ms=50854000" } });
    await tracker.ingest({ type: "message_end", message: { role: "assistant", provider: "a", model: "primary", stopReason: "aborted", errorMessage: "Request was aborted" } });
    expect(emit.mock.calls.map(([event]) => event.eventType)).toEqual(["model.fallback"]);
    expect(tracker.snapshot().active).toBe("b/backup");
  });

  it("attributes a primary error after OMP silently restored the primary, so the next switch is reported", async () => {
    const emit = vi.fn(async (_event: AdapterRuntimeEvent) => {});
    const tracker = createOmpModelFallbackTracker({ primary: "a/primary", start: "a/primary", emit });
    await tracker.ingest({ type: "auto_retry_start", errorMessage: "429 Too Many Requests retry-after-ms: 60000" });
    await tracker.ingest({ type: "retry_fallback_applied", from: "a/primary", to: "b/backup", role: "a/primary" });
    await tracker.ingest({ type: "message_end", message: { role: "assistant", provider: "a", model: "primary", stopReason: "error", errorMessage: "429 retry-after-ms: 900000" } });
    expect(tracker.snapshot().active).toBe("a/primary");
    await tracker.ingest({ type: "auto_retry_start", errorMessage: "429 Too Many Requests retry-after-ms: 900000" });
    await tracker.ingest({ type: "retry_fallback_applied", from: "a/primary", to: "b/backup", role: "a/primary" });
    expect(emit.mock.calls.map(([event]) => event.eventType)).toEqual(["model.fallback", "model.fallback"]);
    expect(tracker.snapshot().switches.map((entry) => [entry.from, entry.to, entry.retryAfterMs])).toEqual([
      ["a/primary", "b/backup", 60000],
      ["a/primary", "b/backup", 900000],
    ]);
  });

  it("reports the chain and the probation limit for the run extension", () => {
    expect(ompFallbackHold({ model: "a/x", fallbackModels: [] }, "a/x")).toBeNull();
    expect(ompFallbackHold({
      model: "a/x",
      fallbackModels: ["b/y", "c/z"],
      modelEfforts: { "b/y": "max" },
      modelProbation: { selector: "a/x:high", firstEventTimeoutSec: 60 },
    }, "a/x")).toEqual({
      primary: "a/x",
      start: "a/x",
      selectors: ["a/x", "b/y", "c/z"],
      probation: { selector: "a/x", firstEventTimeoutSec: 60 },
    });
  });

  it("builds the chain from config and strips thinking suffixes only", () => {
    expect(ompFallbackChain({ model: "a/x", fallbackModels: ["b/y", "a/x", "b/y"] })).toEqual({ key: "a/x", chain: ["b/y"] });
    expect(ompFallbackChain({ model: "a/x", fallbackModels: [] })).toBeNull();
    expect(ompFallbackChain({ model: "a/x", fallbackModels: ["b/y", "c/z"], modelEfforts: { "b/y": "xhigh", "c/z": "low" } })).toEqual({ key: "a/x", chain: ["b/y:xhigh", "c/z:low"] });
    expect(ompFallbackChain({ model: "a/x", fallbackModels: ["b/y:high"], modelEfforts: { "b/y": "low" } })).toEqual({ key: "a/x", chain: ["b/y:high"] });
    expect(ompFallbackChain({ model: "a/x", fallbackModels: ["b/y"], modelEfforts: {} })).toEqual({ key: "a/x", chain: ["b/y"] });
    expect(stripOmpThinkingSuffix("b/y:xhigh")).toBe("b/y");
    expect(stripOmpThinkingSuffix("ollama/llama3:8b")).toBe("ollama/llama3:8b");
    expect(stripOmpThinkingSuffix("a/x:xhigh")).toBe("a/x");
  });
});
