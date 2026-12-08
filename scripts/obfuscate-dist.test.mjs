import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  SERVER_OBFUSCATOR_OPTIONS,
  minifyPackageDist,
  obfuscateServerDist,
  obfuscateReleaseArtifacts,
} from "./obfuscate-dist.mjs";

function fixture() {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "wardmote-obfuscate-"));
  const write = (rel, text) => {
    const file = path.join(repoRoot, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  return { repoRoot, write };
}

const MODULE = `export class RetryableError extends Error {}
export function computeTotal(items) {
  const secretMarker = "wardmote-internal-marker";
  let localAccumulator = 0;
  for (const item of items) localAccumulator += item.price * item.quantity;
  return { runningTotal: localAccumulator, secretMarker, errorName: RetryableError.name, fnName: computeTotal.name };
}
//# sourceMappingURL=mod.js.map
`;

test("the server preset keeps the expensive transforms off", () => {
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.controlFlowFlattening, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.deadCodeInjection, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.selfDefending, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.debugProtection, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.renameGlobals, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.renameProperties, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.sourceMap, false);
  assert.equal(SERVER_OBFUSCATOR_OPTIONS.stringArray, true);
});

test("minify drops source maps, shrinks code and keeps behaviour and names", async () => {
  const { repoRoot, write } = fixture();
  try {
    const file = write("packages/demo/dist/mod.js", MODULE);
    write("packages/demo/dist/mod.js.map", "{}");
    const before = await import(pathToFileURL(file).href + "?before");
    const expected = before.computeTotal([{ price: 3, quantity: 2 }, { price: 1, quantity: 4 }]);

    const result = await minifyPackageDist(path.join(repoRoot, "packages/demo/dist"), { repoRoot });

    assert.equal(result.removedMaps, 1);
    assert.equal(existsSync(path.join(repoRoot, "packages/demo/dist/mod.js.map")), false);
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(code, /sourceMappingURL/);
    assert.doesNotMatch(code, /localAccumulator/);
    const after = await import(pathToFileURL(file).href + "?after");
    assert.deepEqual(after.computeTotal([{ price: 3, quantity: 2 }, { price: 1, quantity: 4 }]), expected);
    assert.equal(expected.errorName, "RetryableError");
    assert.equal(expected.fnName, "computeTotal");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("server obfuscation hides string literals and keeps exports working", async () => {
  const { repoRoot, write } = fixture();
  try {
    const file = write("server/dist/mod.js", MODULE);
    const result = await obfuscateServerDist(path.join(repoRoot, "server/dist"), { repoRoot, useWorkers: false });
    assert.equal(result.jsFileCount, 1);
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(code, /localAccumulator/);
    const mod = await import(pathToFileURL(file).href + "?obf");
    assert.deepEqual(mod.computeTotal([{ price: 2, quantity: 5 }]), {
      runningTotal: 10,
      secretMarker: "wardmote-internal-marker",
      errorName: "RetryableError",
      fnName: "computeTotal",
    });
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("a second obfuscation run refuses to reprocess its own output", async () => {
  const { repoRoot, write } = fixture();
  try {
    const file = write("server/dist/index.js", MODULE);
    await obfuscateReleaseArtifacts({ repoRoot, packageDirs: ["server"] });
    await assert.rejects(
      obfuscateReleaseArtifacts({ repoRoot, packageDirs: ["server"] }),
      /already carries the output of a previous obfuscation run/,
    );
    const forced = await obfuscateReleaseArtifacts({ repoRoot, packageDirs: ["server"], force: true });
    assert.ok(forced.layer2.jsFiles > 0);
    const mod = await import(pathToFileURL(file).href + "?forced");
    assert.equal(mod.computeTotal([{ price: 1, quantity: 2 }]).runningTotal, 2);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("source-serialized files, cjs entrypoints and shebangs survive untouched or intact", async () => {
  const { repoRoot, write } = fixture();
  try {
    const vendored = write("server/dist/vendor/wardmote-runner/index.js", MODULE);
    const script = write("server/dist/services/scripts/helper.mjs", MODULE);
    const codec = write("packages/adapter-utils/dist/sandbox-callback-bridge-body.js", MODULE);
    const cjs = write("server/dist/tool.cjs", "module.exports = { answer: 42 };\n");
    const bin = write("server/dist/bin.js", "#!/usr/bin/env node\nexport const greeting = 'hello';\n");

    await obfuscateReleaseArtifacts({ repoRoot, packageDirs: ["server", "packages/adapter-utils"] });

    for (const file of [vendored, script, codec]) {
      assert.equal(readFileSync(file, "utf8"), MODULE, path.relative(repoRoot, file));
    }
    assert.match(readFileSync(cjs, "utf8"), /answer/);
    assert.equal(execFileSync(process.execPath, ["-p", `require(${JSON.stringify(cjs)}).answer`], { encoding: "utf8" }).trim(), "42");
    const binCode = readFileSync(bin, "utf8");
    assert.ok(binCode.startsWith("#!/usr/bin/env node\n"));
    const mod = await import(pathToFileURL(bin).href + "?bin");
    assert.equal(mod.greeting, "hello");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
