import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  OMP_ASYNC_BASH_TIMEOUT_SEC,
  OMP_READ_ONLY_BLOCK_REASON,
  OMP_TOOL_GUARD_FILE_NAME,
  renderOmpToolGuardExtension,
  writeOmpToolGuardExtension,
} from "./tool-guard.js";
import type { RunToolProfile } from "@tickernelz/wardmote-adapter-utils/tool-profile";
import { OMP_SUBAGENT_BLOCK_REASON } from "./subagent-gate.js";

type ToolCallHandler = (event: {
  type: "tool_call";
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}) => { input?: Record<string, unknown>; block?: boolean; reason?: string } | undefined;

async function loadGuard(dir: string, profile: RunToolProfile): Promise<ToolCallHandler> {
  const file = path.join(dir, `${profile}-${OMP_TOOL_GUARD_FILE_NAME}`);
  await fs.writeFile(file, renderOmpToolGuardExtension(profile), "utf8");
  const module = (await import(pathToFileURL(file).href)) as {
    default: (pi: { on: (event: string, fn: ToolCallHandler) => void }) => void;
  };
  const registered: Array<{ event: string; fn: ToolCallHandler }> = [];
  module.default({ on: (event, fn) => registered.push({ event, fn }) });
  expect(registered.map((entry) => entry.event)).toEqual(["tool_call"]);
  return registered[0]!.fn;
}

describe("OMP tool guard extension", () => {
  let dir: string;
  let handler: ToolCallHandler;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wardmote-omp-guard-test-"));
    handler = await loadGuard(dir, "full");
  });

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function call(toolName: string, input: Record<string, unknown>) {
    return handler({ type: "tool_call", toolCallId: "call-1", toolName, input });
  }

  it("gives an async bash job without a timeout the OMP maximum", () => {
    const input = { command: "pnpm test", async: true };
    expect(call("bash", input)).toEqual({
      input: { command: "pnpm test", async: true, timeout: OMP_ASYNC_BASH_TIMEOUT_SEC },
    });
    expect(input).toEqual({ command: "pnpm test", async: true });
  });

  it("drops a ready spec that carries no condition and fills the async timeout in the same call", () => {
    expect(call("bash", { command: "pnpm build", async: true, ready: {} })).toEqual({
      input: { command: "pnpm build", async: true, timeout: OMP_ASYNC_BASH_TIMEOUT_SEC },
    });
    expect(call("bash", { command: "ls", ready: { log: " ", host: "" } })).toEqual({
      input: { command: "ls" },
    });
  });

  it("keeps an explicit async timeout", () => {
    expect(call("bash", { command: "pnpm test", async: true, timeout: 600 })).toBeUndefined();
  });

  it("keeps a ready spec that carries a condition when no service name is given", () => {
    expect(call("bash", { command: "serve", ready: { port: 3000 } })).toBeUndefined();
    expect(call("bash", { command: "serve", ready: { timeout: 30 } })).toBeUndefined();
  });

  it("leaves service calls with a name untouched", () => {
    expect(call("bash", { command: "serve", name: "web", ready: {} })).toBeUndefined();
    expect(call("bash", { command: "serve", name: "web", async: true })).toBeUndefined();
  });

  it("leaves synchronous bash and other tools untouched", () => {
    expect(call("bash", { command: "ls" })).toBeUndefined();
    expect(call("bash", { command: "ls", async: false })).toBeUndefined();
    expect(call("read", { path: "a.ts", async: true, ready: {} })).toBeUndefined();
  });

  it("lets a full-profile run call write tools", () => {
    expect(call("write", { path: "x.txt", content: "hello" })).toBeUndefined();
    expect(call("edit", { path: "x.txt", input: "patch" })).toBeUndefined();
    expect(call("lsp", { action: "rename", file: "a.ts", new_name: "b" })).toBeUndefined();
  });

  it("writes the extension for the run profile with a cleanup that removes it", async () => {
    for (const profile of ["full", "read_only"] as const) {
      const extension = await writeOmpToolGuardExtension({
        runId: `run-guard-${profile}`,
        target: null,
        remote: false,
        env: {},
        remoteRootDir: null,
        cwd: dir,
        timeoutSec: 0,
        graceSec: 0,
        profile,
      });
      expect(path.basename(extension.path)).toBe(OMP_TOOL_GUARD_FILE_NAME);
      expect(await fs.readFile(extension.path, "utf8")).toBe(renderOmpToolGuardExtension(profile));
      await extension.cleanup();
      await expect(fs.access(extension.path)).rejects.toThrow();
    }
  });
});

describe("OMP tool guard extension in a read_only run", () => {
  let dir: string;
  let handler: ToolCallHandler;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wardmote-omp-guard-ro-test-"));
    handler = await loadGuard(dir, "read_only");
  });

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function call(toolName: string, input: Record<string, unknown>) {
    return handler({ type: "tool_call", toolCallId: "call-1", toolName, input });
  }

  const blocked = { block: true, reason: OMP_READ_ONLY_BLOCK_REASON };

  it.each([
    ["write", { path: "x.txt", content: "hello" }],
    ["write", { path: "[x.txt#ABCD]", content: "hello" }],
    ["write", { path: "xd://a:conflict://1", content: "x" }],
    ["write", { path: "xd://x:conflict://*", content: "x" }],
    ["write", { path: "[xd://x:conflict://1]", content: "x" }],
    ["write", { path: "xd://ast_edit:raw", content: "{}" }],
    ["write", { path: "xd://lsp/notes", content: "{}" }],
    ["write", { path: "xd://", content: "{}" }],
    ["edit", { path: "x.txt", input: "patch" }],
    ["apply_patch", { input: "*** Begin Patch" }],
    ["ast_edit", { ops: [{ pat: "a", out: "b" }], paths: ["src"] }],
    ["lsp", { action: "rename", file: "a.ts", symbol: "a", new_name: "b" }],
    ["lsp", { action: "rename_file", file: "a.ts", new_name: "b.ts" }],
    ["lsp", { action: "code_actions", file: "a.ts", apply: true, query: "fix" }],
    ["lsp", { action: "request", query: "workspace/executeCommand" }],
    ["github", { op: "pr_create", title: "t" }],
    ["github", { op: "pr_push" }],
    ["gitlab", { op: "mr_create", repo: "g/p", title: "t" }],
    ["gitlab", { op: "mr_note", repo: "g/p", mr: "1", body: "hi" }],
    ["gitlab", { op: "mr_push" }],
    ["gitlab", { op: "job_retry", repo: "g/p", job: "5" }],
    ["hub", { op: "send", to: "peer", message: "do it" }],
    ["tts", { text: "hi", output_path: "a.wav" }],
    ["retain", { items: [] }],
    ["memory_edit", { op: "forget", id: "m" }],
    ["learn", { lesson: "x" }],
    ["manage_skill", { op: "create" }],
  ])("blocks %s with the read-only reason (%j)", (toolName, input) => {
    expect(call(toolName, input)).toEqual(blocked);
  });

  it.each([
    ["read", { path: "a.ts" }],
    ["grep", { pattern: "x" }],
    ["glob", { pattern: "*.ts" }],
    ["ast_grep", { pat: "x" }],
    ["bash", { command: "cat a.ts" }],
    ["eval", { language: "py", code: "1" }],
    ["web_search", { query: "x" }],
    ["browser", { action: "open" }],
    ["write", { path: "xd://resolve", content: "reason" }],
    ["write", { path: "xd://lsp", content: "{}" }],
    ["lsp", { action: "references", file: "a.ts", symbol: "a" }],
    ["lsp", { action: "diagnostics", file: "a.ts" }],
    ["lsp", { action: "rename", file: "a.ts", symbol: "a", new_name: "b", apply: false }],
    ["lsp", { action: "code_actions", file: "a.ts" }],
    ["github", { op: "file_read", path: "README.md" }],
    ["gitlab", { op: "search_mrs", repo: "g/p" }],
    ["gitlab", { op: "job_log", repo: "g/p", job: "5" }],
    ["hub", { op: "inbox" }],
    ["recall", { query: "x" }],
  ])("lets %s through (%j)", (toolName, input) => {
    expect(call(toolName, input)).toBeUndefined();
  });

  it("keeps the async bash timeout fix in a read_only run", () => {
    expect(call("bash", { command: "pnpm test", async: true })).toEqual({
      input: { command: "pnpm test", async: true, timeout: OMP_ASYNC_BASH_TIMEOUT_SEC },
    });
  });
});

describe.each((["full", "read_only"] as const))("OMP tool guard extension subagent gate in a %s run", (profile) => {
  let dir: string;
  let handler: ToolCallHandler;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), `wardmote-omp-guard-subagent-${profile}-`));
    handler = await loadGuard(dir, profile);
  });

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function call(toolName: string, input: unknown) {
    return handler({ type: "tool_call", toolCallId: "call-1", toolName, input } as Parameters<ToolCallHandler>[0]);
  }

  const blocked = { block: true, reason: OMP_SUBAGENT_BLOCK_REASON };

  it("points the agent at Wardmote child issues instead of a way around the refusal", () => {
    expect(OMP_SUBAGENT_BLOCK_REASON).toContain("wardmoteCreateChildIssue");
    expect(OMP_SUBAGENT_BLOCK_REASON).toContain("wardmoteCreateIssue");
    expect(OMP_SUBAGENT_BLOCK_REASON).toMatch(/Do not retry/);
  });

  it.each([
    ["task", { agent: "task", task: "edit" }],
    ["task", { agent: "scout", task: "find the bug" }],
    ["task", { context: "c", tasks: [{ agent: "task", task: "edit", isolated: true }] }],
    ["vibe_spawn", { task: "x" }],
    ["vibe_send", { id: "x", message: "y" }],
  ])("blocks the OMP %s tool (%j)", (toolName, input) => {
    expect(call(toolName, input)).toEqual(blocked);
  });

  it.each([
    'const h = await agents.spawn({ name: "a", task: "x" }); return h;',
    'return await agents.run({ task: "x" });',
    'await agents . spawn({ task: "x" });',
    'await agents?.create({ name: "a" });',
    'await agents.handoff({ task: "x" });',
    'await agents.tell({ id: "a", message: "x" });',
    'await workflow.agent("do x", { label: "x" });',
    'await council.run({ question: "x" });',
    'await rlm.query({ question: "x" });',
    'await mesh.publish({ topic: "t", payload: 1 });',
    'await mesh.put({ key: "k", value: 1 });',
    'return await agent("do x");',
    'return await workflow.parallel([() => workflow.agent("x")]);',
    'return await parallel([() => agent("x")]);',
    'const out = `result: ${await agents.run({ task: "x" })}`; return out;',
    '/* agents.run( */ await agents.run({ task: "x" });',
    'const q = /\'/.test(s); await agents.spawn({ task: "x" });',
    'const note = "agents.run( is off"; await workflow.agent(note);',
  ])("blocks a fabric_exec program that starts Fabric agents (%s)", (code) => {
    expect(call("fabric_exec", { code })).toEqual(blocked);
  });

  it("reads the program from a code array or a bare string input", () => {
    expect(call("fabric_exec", { code: ["const a = 1;", "await agents.spawn({ task: 'x' });"] })).toEqual(blocked);
    expect(call("fabric_exec", "await agents.run({ task: 'x' });")).toEqual(blocked);
  });

  it.each([
    "const agents = await listAgents(); return agents.filter((a) => a.active).map((a) => a.name);",
    'const body = "Never call agents.spawn(...) or workflow.agent(...)"; return body;',
    "// agents.run( stays off\nreturn 1;",
    "/* workflow.agent(x) */ return 1;",
    "const body = `Never use agents.spawn(...) or workflow.agent(...)`; return body;",
    "return `${items.map((i) => `agents.run(${i})`)}`;",
    "const q = /'/.test(s); return \"agents.spawn(x)\";",
    "return await agents.list();",
    "return await agents.wait({ id: 'a' });",
    'workflow.phase("scan"); workflow.log("x"); return 1;',
    "return await mesh.read({ topic: 't' });",
    "function agent(user) { return user.role; } return users.filter((u) => agent(u) === 'x');",
    "const parallel = (n) => n; return parallel(2);",
    "return await parallel(files, (f) => omp.read(f));",
    "return await workflow.parallel(ids.map((id) => () => extensions.mcp__wardmote_wardmotegetissue({ issueId: id })), 4);",
    "return await workflow.pipeline(items, readStage, parseStage);",
    "return await extensions.mcp__wardmote_wardmotecreatechildissue({ title: 'x' });",
  ])("lets a fabric_exec program through that only mentions agents (%s)", (code) => {
    expect(call("fabric_exec", { code })).toBeUndefined();
  });

  it("leaves other tools and an empty fabric_exec call alone", () => {
    expect(call("bash", { command: "echo agents.spawn(x)" })).toBeUndefined();
    expect(call("read", { path: "agents.spawn.ts" })).toBeUndefined();
    expect(call("fabric_exec", {})).toBeUndefined();
    expect(call("fabric_exec", { code: 7 })).toBeUndefined();
  });
});

type HoldHandler = (event: Record<string, unknown>, ctx: { modelRegistry: FakeRegistry }) => void;

class FakeRegistry {
  readonly suppressed = new Map<string, number>();
  suppressSelector(selector: string, until: number) {
    this.suppressed.set(selector, until);
  }
  isSelectorSuppressed(selector: string) {
    return (this.suppressed.get(selector) ?? 0) > Date.now();
  }
  clearSuppressedSelector(selector: string) {
    this.suppressed.delete(selector);
  }
}

async function loadHold(dir: string, name: string, probation: boolean) {
  const file = path.join(dir, `hold-${name}-${OMP_TOOL_GUARD_FILE_NAME}`);
  await fs.writeFile(file, renderOmpToolGuardExtension("full", {
    primary: "a/primary",
    start: "a/primary",
    selectors: ["a/primary", "b/backup", "c/last"],
    probation: probation ? { selector: "a/primary", firstEventTimeoutSec: 60 } : null,
  }), "utf8");
  const module = (await import(pathToFileURL(file).href)) as {
    default: (pi: { on: (event: string, fn: HoldHandler) => void }) => void;
  };
  const handlers = new Map<string, HoldHandler>();
  module.default({ on: (event, fn) => handlers.set(event, fn) });
  const registry = new FakeRegistry();
  const fire = (event: Record<string, unknown>) => handlers.get(String(event.type))?.({ ...event }, { modelRegistry: registry });
  const failOn = (provider: string, model: string, errorMessage: string) =>
    fire({ type: "message_end", message: { role: "assistant", provider, model, stopReason: "error", errorMessage } });
  return { registry, fire, failOn, held: () => [...registry.suppressed.keys()].filter((key) => registry.isSelectorSuppressed(key)).sort() };
}

describe("OMP probation limit", () => {
  let dir: string;
  const saved = process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wardmote-omp-hold-test-"));
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS;
    else process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS = saved;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("never suppresses a fallback selector, so OMP can switch models in the same run", async () => {
    const hold = await loadHold(dir, "nosuppress", false);
    hold.fire({ type: "turn_start" });
    hold.failOn("a", "primary", "503 No available accounts: no available accounts (type=api_error)");
    hold.failOn("a", "primary", "401 API_KEY_DISABLED");
    hold.fire({ type: "auto_retry_end", success: false, attempt: 1 });
    hold.fire({ type: "retry_fallback_applied", from: "a/primary:high", to: "b/backup:max", role: "a/primary" });
    hold.failOn("b", "backup", "503 Service Unavailable");
    expect(hold.held()).toEqual([]);
    expect(hold.registry.suppressed.size).toBe(0);
  });

  it("leaves cooldowns recorded by OMP itself untouched", async () => {
    const hold = await loadHold(dir, "untouched", false);
    hold.registry.suppressSelector("a/primary", Date.now() + 300_000);
    hold.fire({ type: "turn_start" });
    hold.failOn("a", "primary", "503 Service Unavailable");
    hold.fire({ type: "retry_fallback_applied", from: "a/primary", to: "b/backup", role: "a/primary" });
    expect(hold.held()).toEqual(["a/primary"]);
  });

  it("limits the first response only while the model on probation is active", async () => {
    delete process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS;
    const hold = await loadHold(dir, "probation", true);
    expect(process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS).toBe("60000");
    hold.fire({ type: "turn_start" });
    hold.failOn("a", "primary", "stream timed out while waiting for the first event");
    expect(process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS).toBe("60000");
    hold.fire({ type: "retry_fallback_applied", from: "a/primary", to: "b/backup", role: "a/primary" });
    expect(process.env.PI_STREAM_FIRST_EVENT_TIMEOUT_MS).toBeUndefined();
    expect(hold.held()).toEqual([]);
  });
});
