import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const localCi = path.join(repoRoot, "scripts", "local-ci.sh");
const tagGate = path.join(repoRoot, "scripts", "release-tag-gate.sh");
const sha = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const tree = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();

function writeProof(dir, overrides = {}, { tamper = false } = {}) {
  const now = new Date().toISOString();
  const payload = {
    schema: "wardmote.local-ci-proof.v1",
    sha,
    tree,
    mode: "release",
    clean: true,
    passed: true,
    gates: [
      { name: "policy", status: "pass", durationSec: 3 },
      { name: "gate-scripts", status: "pass", durationSec: 2 },
      { name: "typecheck-build-gaps", status: "pass", durationSec: 20 },
      { name: "build", status: "pass", durationSec: 60 },
    ],
    startedAt: now,
    finishedAt: now,
    nodeVersion: process.version,
    ...overrides,
  };
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const record = { ...payload, durationSec: 3, host: "test", digest };
  if (tamper) record.gates = record.gates.map((g) => ({ ...g, durationSec: 99 }));
  writeFileSync(path.join(dir, `${sha}.json`), JSON.stringify(record));
}

function verify(dir, args = [], env = {}) {
  return spawnSync("bash", [localCi, "--verify", sha, "--proof-dir", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function withProofDir(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "wardmote-local-ci-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a clean passing release proof for the exact commit verifies", () => {
  withProofDir((dir) => {
    writeProof(dir);
    const result = verify(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /local-ci proof valid/);
  });
});

test("a missing proof fails", () => {
  withProofDir((dir) => {
    const result = verify(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /proof not found/);
  });
});

test("an edited proof fails its digest", () => {
  withProofDir((dir) => {
    writeProof(dir, {}, { tamper: true });
    const result = verify(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /digest mismatch/);
  });
});

test("a proof from a dirty tree, another tree, a failed gate or changed mode fails", () => {
  const cases = [
    [{ clean: false }, /dirty working tree/],
    [{ tree: "0".repeat(40) }, /tree mismatch/],
    [{ gates: [{ name: "build", status: "fail", durationSec: 1 }] }, /incomplete or failed/],
    [{ mode: "changed" }, /expected 'release'/],
  ];
  for (const [overrides, message] of cases) {
    withProofDir((dir) => {
      writeProof(dir, overrides);
      const result = verify(dir);
      assert.equal(result.status, 1, JSON.stringify(overrides));
      assert.match(result.stderr, message);
    });
  }
});

test("a release proof missing a required gate fails", () => {
  withProofDir((dir) => {
    writeProof(dir, { gates: [{ name: "policy", status: "pass", durationSec: 3 }] });
    const result = verify(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing required gates: gate-scripts, typecheck-build-gaps, build/);
  });
});

test("a changed-mode proof passes only when any mode is accepted", () => {
  withProofDir((dir) => {
    writeProof(dir, { mode: "changed" });
    assert.equal(verify(dir, ["--required-mode", "any"]).status, 0);
  });
});

test("a proof older than the allowed age fails", () => {
  withProofDir((dir) => {
    const old = new Date(Date.now() - 10 * 3_600_000).toISOString();
    writeProof(dir, { startedAt: old, finishedAt: old });
    const result = verify(dir, [], { RELEASE_LOCAL_CI_MAX_AGE_HOURS: "2" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /older than 2h/);
  });
});

test("the tag gate requires the local proof", () => {
  withProofDir((dir) => {
    const env = { ...process.env, WARDMOTE_LOCAL_CI_PROOF_DIR: dir };
    const missing = spawnSync("bash", [tagGate, "require-local-ci", sha], { encoding: "utf8", env });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /no valid local CI proof/);
    writeProof(dir);
    const present = spawnSync("bash", [tagGate, "require-local-ci", sha], { encoding: "utf8", env });
    assert.equal(present.status, 0, present.stderr);
  });
});
