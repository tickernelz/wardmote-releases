import { describe, expect, it } from "vitest";
import { classifyOmpFailure } from "./failure.js";

const CREDIT_EXHAUSTED =
  "Provider requested 1800000ms wait, exceeds retry.maxDelayMs (300000ms). Original error: 400 credit insufficient balance: balance=14655 required=14892 (request id: 20260929100202236343137c955d568mVpQoJbd)\ncredit insufficient balance: balance=14655 required=14892 (type=api_error param=insufficient_user_quota)";

const classify = (parsedError: string) =>
  classifyOmpFailure({ parsedError, stderr: "", timedOut: false, exitCode: 1, signal: null });

describe("classifyOmpFailure", () => {
  it("treats an exhausted provider credit balance as a quota failure with the provider's wait", () => {
    const before = Date.now();
    const result = classify(CREDIT_EXHAUSTED);
    expect(result.errorCode).toBe("omp_provider_quota");
    expect(result.errorFamily).toBe("provider_quota");
    const retryAt = Date.parse(result.retryNotBefore ?? "");
    expect(retryAt - before).toBeGreaterThanOrEqual(1_800_000 - 1_000);
    expect(retryAt - before).toBeLessThanOrEqual(1_800_000 + 5_000);
  });

  it.each([
    "402 insufficient balance on this account",
    "insufficient funds to complete the request",
    "Error: insufficient credit",
  ])("recognises %s as a quota failure", (message) => {
    expect(classify(message).errorFamily).toBe("provider_quota");
  });

  it("retries a start that OMP aborted because the system prompt kept changing before dispatch", () => {
    expect(
      classify("System prompt changed repeatedly during before_agent_start; original input was not delivered."),
    ).toEqual({
      errorCode: "omp_agent_start_policy_changed",
      errorFamily: "transient_upstream",
      retryNotBefore: null,
    });
  });

  it.each([
    "Upstream response stream was interrupted",
    "Upstream response stream ended before completion",
  ])("classifies %s as an interrupted stream that retries quickly", (message) => {
    expect(classify(message)).toEqual({
      errorCode: "omp_stream_interrupted",
      errorFamily: "transient_upstream",
      retryNotBefore: null,
    });
  });

  it("keeps the existing transient upstream code for failures that already matched", () => {
    expect(classify("upstream stream error")).toMatchObject({ errorCode: "omp_transient_upstream", errorFamily: "transient_upstream" });
    expect(classify("503 No available accounts: no available accounts (type=api_error)")).toMatchObject({ errorCode: "omp_transient_upstream" });
    expect(classify("ECONNRESET: The socket connection was closed unexpectedly.")).toMatchObject({ errorCode: "omp_transient_upstream" });
  });

  it("lets a quota message win over an interrupted stream", () => {
    expect(classify("429 rate limit: Upstream response stream was interrupted").errorFamily).toBe("provider_quota");
  });

  it("classifies a provider 4xx invalid_request_error as a rejected request", () => {
    expect(
      classify(
        "400 The request contains image input, but this combo has no confirmed vision-capable target (type=invalid_request_error)\nraw-http-request=/tmp/x.json",
      ),
    ).toEqual({
      errorCode: "omp_provider_request_rejected",
      errorFamily: "provider_request_rejected",
      retryNotBefore: null,
    });
  });

  it("treats a disabled API key as a transient upstream outage so fallback models take over", () => {
    expect(classify('401 {"code":"API_KEY_DISABLED","message":"API key is disabled"}')).toEqual({
      errorCode: "omp_provider_key_disabled",
      errorFamily: "transient_upstream",
      retryNotBefore: null,
    });
    expect(classify("401 API key is disabled (type=API_KEY_DISABLED)").errorFamily).toBe("transient_upstream");
  });

  it("treats a 401 invalid_api_key as a rejected request so the issue blocks after one fresh retry", () => {
    expect(
      classify("401 Incorrect API key provided: sk-***. (type=invalid_request_error, code=invalid_api_key)").errorFamily,
    ).toBe("provider_request_rejected");
  });

  it("separates a context-window overflow from other rejected requests", () => {
    expect(
      classify('400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 1194922 tokens > 1000000 maximum"}}'),
    ).toEqual({ errorCode: "omp_prompt_too_long", errorFamily: "prompt_too_long", retryNotBefore: null });
    expect(classify("400 This model's maximum context length is 128000 tokens (code=context_length_exceeded)").errorFamily).toBe("prompt_too_long");
  });

  it("keeps a 429 invalid_request_error on the quota path", () => {
    expect(classify("429 Too many requests (type=invalid_request_error)").errorFamily).toBe("provider_quota");
  });

  it("classifies a gateway concurrency cap as a short quota wait, not an upstream outage", () => {
    const before = Date.now();
    const result = classify("429 Concurrency limit exceeded for user, please retry later (gateway_concurrency_limit)");
    expect(result.errorFamily).toBe("provider_quota");
    expect(result.errorCode).toBe("omp_provider_concurrency_limit");
    const wait = Date.parse(result.retryNotBefore ?? "") - before;
    expect(wait).toBeGreaterThanOrEqual(29_000);
    expect(wait).toBeLessThanOrEqual(35_000);
  });

  it("keeps an unrelated exit as a plain exit code", () => {
    expect(classify("tool crashed unexpectedly")).toEqual({
      errorCode: "omp_exit_1",
      errorFamily: null,
      retryNotBefore: null,
    });
  });
});
