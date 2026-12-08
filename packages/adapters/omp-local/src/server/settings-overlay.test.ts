import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

vi.mock("@tickernelz/wardmote-adapter-utils/execution-target", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, runAdapterExecutionTargetShellCommand: vi.fn() };
});

import {
  OMP_CONTEXT_MANAGEMENT_MIN_VERSION,
  ompVersionAtLeast,
  buildOmpSettingsOverlay,
  renderOmpSettingsOverlay,
  writeOmpSettingsOverlay,
} from "./settings-overlay.js";
import { runAdapterExecutionTargetShellCommand } from "@tickernelz/wardmote-adapter-utils/execution-target";

const runShellMock = vi.mocked(runAdapterExecutionTargetShellCommand);

function ompRegistersTaskTool(overlay: Record<string, unknown>, taskDepth = 0): boolean {
  const task = overlay.task as { maxRecursionDepth?: number } | undefined;
  const max = task?.maxRecursionDepth ?? 2;
  return max < 0 || taskDepth < max;
}

describe("OMP settings overlay", () => {
  afterEach(() => {
    runShellMock.mockReset();
  });

  it("zeroes task recursion so OMP never registers the task tool", () => {
    for (const config of [{}, { task: { maxRecursionDepth: 5 } }, { noTools: false }]) {
      const overlay = buildOmpSettingsOverlay(config);
      expect(overlay.task).toEqual({ maxRecursionDepth: 0 });
      for (const depth of [0, 1, 2, 7]) {
        expect(ompRegistersTaskTool(overlay, depth)).toBe(false);
      }
    }
  });

  it("leaves the task tool registered when the gate is absent, proving the control discriminates", () => {
    const withoutTask = { ...buildOmpSettingsOverlay({}) };
    delete withoutTask.task;
    expect(ompRegistersTaskTool(withoutTask, 0)).toBe(true);
  });

  it("renders task.maxRecursionDepth into the yaml OMP reads", () => {
    expect(parseYaml(renderOmpSettingsOverlay({}))).toEqual({
      advisor: { enabled: false },
      prewalk: { enabled: false },
      lsp: { enabled: true },
      skills: { enabled: true },
      task: { maxRecursionDepth: 0 },
      compaction: { experimentalContextManagement: true },
      omitThinking: false,
    });
  });

  it("turns notes-backed context windows on by default and off when the agent disables them", () => {
    const compaction = (config: Record<string, unknown>) =>
      (parseYaml(renderOmpSettingsOverlay(config)) as { compaction: Record<string, unknown> }).compaction;
    expect(compaction({})).toEqual({ experimentalContextManagement: true });
    expect(compaction({ experimentalContextManagement: false })).toEqual({ experimentalContextManagement: false });
  });

  it("injects the agent's fallback chain keyed by the run model, primary first", () => {
    const overlay = buildOmpSettingsOverlay({
      model: "anthropic/claude-opus",
      fallbackModels: ["openai/gpt-5", " anthropic/claude-opus ", "google/gemini", "openai/gpt-5", ""],
    });
    expect(overlay.retry).toEqual({
      modelFallback: true,
      baseDelayMs: 4000,
      maxDelayMs: 30000,
      fallbackRevertPolicy: "cooldown-expiry",
      fallbackChains: { "anthropic/claude-opus": ["openai/gpt-5", "google/gemini"] },
    });
  });

  it("leaves retry settings untouched when the agent has no fallback models", () => {
    for (const config of [{}, { model: "anthropic/claude-opus" }, { model: "anthropic/claude-opus", fallbackModels: [] }, { fallbackModels: ["openai/gpt-5"] }]) {
      expect(buildOmpSettingsOverlay(config)).not.toHaveProperty("retry");
    }
  });

  it("writes the probation first-response limit the server sets for a run on a just-released model", () => {
    const yaml = parseYaml(renderOmpSettingsOverlay({ ompSettings: { "providers.streamFirstEventTimeoutSeconds": 60 } })) as Record<string, unknown>;
    expect(yaml.providers).toEqual({ streamFirstEventTimeoutSeconds: 60 });
  });

  it("keeps the owner's other fallback chains when OMP deep-merges the overlay", () => {
    const deepMerge = (base: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> => {
      const result = { ...base };
      for (const [key, override] of Object.entries(overrides)) {
        const baseValue = base[key];
        result[key] = override && typeof override === "object" && !Array.isArray(override) &&
          baseValue && typeof baseValue === "object" && !Array.isArray(baseValue)
          ? deepMerge(baseValue as Record<string, unknown>, override as Record<string, unknown>)
          : override;
      }
      return result;
    };
    const userConfig = { retry: { fallbackChains: { web: ["web/perplexity", "web/exa"] } } };
    const overlay = parseYaml(renderOmpSettingsOverlay({ model: "a/primary", fallbackModels: ["b/backup"] })) as Record<string, unknown>;
    const merged = deepMerge(userConfig, overlay) as { retry: { fallbackChains: Record<string, string[]> } };
    expect(merged.retry.fallbackChains).toEqual({
      web: ["web/perplexity", "web/exa"],
      "a/primary": ["b/backup"],
    });
  });

  it("compares OMP versions against the context-management minimum", () => {
    expect(ompVersionAtLeast("omp/18.4.2\n", OMP_CONTEXT_MANAGEMENT_MIN_VERSION)).toBe(true);
    expect(ompVersionAtLeast("omp/18.1.16", OMP_CONTEXT_MANAGEMENT_MIN_VERSION)).toBe(true);
    expect(ompVersionAtLeast("omp/18.1.15", OMP_CONTEXT_MANAGEMENT_MIN_VERSION)).toBe(false);
    expect(ompVersionAtLeast("omp/17.9.30", OMP_CONTEXT_MANAGEMENT_MIN_VERSION)).toBe(false);
    expect(ompVersionAtLeast("omp/19.0.0", OMP_CONTEXT_MANAGEMENT_MIN_VERSION)).toBe(true);
    expect(ompVersionAtLeast("omp dev build", OMP_CONTEXT_MANAGEMENT_MIN_VERSION)).toBeNull();
  });

  it("writes the same overlay content to the remote execution target", async () => {
    const config = { advisor: true, prewalk: true, noLsp: true };
    const overlay = await writeOmpSettingsOverlay({
      runId: "run-remote",
      target: null,
      remote: true,
      config,
      remoteRootDir: "/remote/root",
      cwd: "/remote/work",
      env: {},
      timeoutSec: 30,
      graceSec: 5,
    });

    expect(overlay.path).toBe("/remote/root/settings-overlay/config.yml");
    const heredoc = runShellMock.mock.calls[0]?.[2] ?? "";
    const written = heredoc.split("<<'WARDMOTE_OMP_OVERLAY'\n")[1].split("\nWARDMOTE_OMP_OVERLAY")[0];
    expect(parseYaml(written)).toEqual(parseYaml(renderOmpSettingsOverlay(config)));
    expect((parseYaml(written) as { task: { maxRecursionDepth: number } }).task.maxRecursionDepth).toBe(0);
  });

  it("writes the same overlay content to a per-run temp file locally", async () => {
    const config = { advisor: true, prewalk: true, noLsp: true };
    const overlay = await writeOmpSettingsOverlay({
      runId: "run-local",
      target: null,
      remote: false,
      config,
      remoteRootDir: null,
      cwd: os.tmpdir(),
      env: {},
      timeoutSec: 30,
      graceSec: 5,
    });

    expect(path.dirname(overlay.path)).toContain("wardmote-omp-overlay-");
    const written = parseYaml(await fs.readFile(overlay.path, "utf8"));
    expect(written).toEqual(parseYaml(renderOmpSettingsOverlay(config)));
    expect(runShellMock).not.toHaveBeenCalled();
  });

  it("moves the local overlay to the fallback root when the system temp dir hits EDQUOT", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "omp-overlay-edquot-"));
    const primaryRoot = path.join(base, "tmpfs");
    const fallbackRoot = path.join(base, "fallback");
    await fs.mkdir(primaryRoot);
    const originalWriteFile = fs.writeFile;
    vi.spyOn(fs, "writeFile").mockImplementation((async (...args: Parameters<typeof fs.writeFile>) => {
      if (String(args[0]).startsWith(primaryRoot + path.sep)) {
        throw Object.assign(new Error("Unknown system error -122, write"), { errno: -122, code: "Unknown system error -122" });
      }
      return originalWriteFile.apply(fs, args);
    }) as typeof fs.writeFile);
    try {
      const config = { advisor: true };
      const overlay = await writeOmpSettingsOverlay({
        runId: "run-local",
        target: null,
        remote: false,
        config,
        remoteRootDir: null,
        cwd: base,
        env: {},
        timeoutSec: 30,
        graceSec: 5,
        tempDirOptions: { primaryRoot, fallbackRoot, minFreeBytes: 0 },
      });

      expect(path.dirname(path.dirname(overlay.path))).toBe(fallbackRoot);
      expect(parseYaml(await fs.readFile(overlay.path, "utf8"))).toEqual(parseYaml(renderOmpSettingsOverlay(config)));
      await expect(fs.readdir(primaryRoot)).resolves.toEqual([]);
      await overlay.cleanup();
      await expect(fs.readdir(fallbackRoot)).resolves.toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it("reports scratch_unavailable before OMP starts when every temp root is out of space", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "omp-overlay-enospc-"));
    const originalWriteFile = fs.writeFile;
    vi.spyOn(fs, "writeFile").mockImplementation((async (...args: Parameters<typeof fs.writeFile>) => {
      if (String(args[0]).startsWith(base + path.sep)) {
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), { errno: -28, code: "ENOSPC" });
      }
      return originalWriteFile.apply(fs, args);
    }) as typeof fs.writeFile);
    try {
      await fs.mkdir(path.join(base, "tmpfs"));
      const error = await writeOmpSettingsOverlay({
        runId: "run-local",
        target: null,
        remote: false,
        config: {},
        remoteRootDir: null,
        cwd: base,
        env: {},
        timeoutSec: 30,
        graceSec: 5,
        tempDirOptions: { primaryRoot: path.join(base, "tmpfs"), fallbackRoot: path.join(base, "fallback"), minFreeBytes: 0 },
      }).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: "scratch_unavailable", providerWorkStarted: false });
    } finally {
      vi.restoreAllMocks();
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
