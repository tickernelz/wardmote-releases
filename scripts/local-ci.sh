#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${0}")/.." && pwd)"
MODE="changed"
BASE_REF="${LOCAL_CI_BASE_REF:-origin/main}"
PROOF_DIR="${WARDMOTE_LOCAL_CI_PROOF_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/wardmote-local-ci}"
CPU_QUOTA="${LOCAL_CI_CPU_QUOTA:-300%}"
MEM_MAX="${LOCAL_CI_MEM_MAX:-8G}"
NICE_LEVEL="${LOCAL_CI_NICE:-15}"
TEST_WORKERS="${LOCAL_CI_WORKERS:-2}"
BUILD_CONCURRENCY="${LOCAL_CI_BUILD_CONCURRENCY:-2}"
CARGO_JOBS="${LOCAL_CI_CARGO_JOBS:-2}"
USE_SYSTEMD="${LOCAL_CI_USE_SYSTEMD:-auto}"
MAX_AGE_HOURS="${RELEASE_LOCAL_CI_MAX_AGE_HOURS:-168}"
REQUIRED_MODE="${RELEASE_LOCAL_CI_REQUIRED_MODE:-release}"

dry_run=false
allow_dirty=false
verify_sha=""
trailers_sha=""
run_step=""

usage() {
  cat <<'EOF'
Usage:
  ./scripts/local-ci.sh [--mode changed|release] [--base <ref>] [--proof-dir <dir>]
                        [--cpu-quota 300%] [--mem-max 8G] [--nice 15] [--workers 2]
                        [--allow-dirty] [--dry-run]
  ./scripts/local-ci.sh --verify <sha> [--required-mode release|any] [--proof-dir <dir>]
  ./scripts/local-ci.sh --trailers <sha> [--proof-dir <dir>]
                        Verify, then print the Local-CI-Proof-* tag trailers.
  Internal: --run-step policy|gate-scripts runs one gate body for the bounded runner.

Runs bounded local CI gates under nice and optional systemd-run CPU/memory caps,
recording a per-SHA proof JSON file on success. The proof is procedural evidence,
not tamper-proof: its digest only detects accidental edits, because anyone with
write access to the proof directory can regenerate a valid digest.

Modes:
  changed   Static policy checks, gate script tests, and targeted checks for files
            changed since --base (default: origin/main).
  release   Full release readiness gate: policy checks, gate script tests,
            typecheck:build-gaps, and workspace build. Requires a clean worktree
            for release-eligible proof.
EOF
}

fail() {
  echo "Error: $*" >&2
  exit 1
}

info() {
  echo "$@"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --mode)
      shift
      [ $# -gt 0 ] || fail "--mode requires a value."
      MODE="$1"
      ;;
    --base)
      shift
      [ $# -gt 0 ] || fail "--base requires a value."
      BASE_REF="$1"
      ;;
    --proof-dir)
      shift
      [ $# -gt 0 ] || fail "--proof-dir requires a value."
      PROOF_DIR="$1"
      ;;
    --cpu-quota)
      shift
      [ $# -gt 0 ] || fail "--cpu-quota requires a value."
      CPU_QUOTA="$1"
      ;;
    --mem-max)
      shift
      [ $# -gt 0 ] || fail "--mem-max requires a value."
      MEM_MAX="$1"
      ;;
    --nice)
      shift
      [ $# -gt 0 ] || fail "--nice requires a value."
      NICE_LEVEL="$1"
      ;;
    --workers)
      shift
      [ $# -gt 0 ] || fail "--workers requires a value."
      TEST_WORKERS="$1"
      ;;
    --no-systemd)
      USE_SYSTEMD="0"
      ;;
    --allow-dirty)
      allow_dirty=true
      ;;
    --dry-run)
      dry_run=true
      ;;
    --verify)
      shift
      [ $# -gt 0 ] || fail "--verify requires a commit sha."
      verify_sha="$1"
      ;;
    --trailers)
      shift
      [ $# -gt 0 ] || fail "--trailers requires a commit sha."
      trailers_sha="$1"
      ;;
    --run-step)
      shift
      [ $# -gt 0 ] || fail "--run-step requires a value."
      run_step="$1"
      ;;
    --required-mode)
      shift
      [ $# -gt 0 ] || fail "--required-mode requires a value."
      REQUIRED_MODE="$1"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "unexpected argument: $1"
      ;;
  esac
  shift
done

verify_proof() {
  local target_sha="$1"
  local proof_file="${PROOF_DIR}/${target_sha}.json"
  local expected_tree=""

  if git -C "${REPO_ROOT}" rev-parse --verify --quiet "${target_sha}^{tree}" >/dev/null 2>&1; then
    expected_tree="$(git -C "${REPO_ROOT}" rev-parse "${target_sha}^{tree}")"
  fi

  node - "${proof_file}" "${target_sha}" "${expected_tree}" "${REQUIRED_MODE}" "${MAX_AGE_HOURS}" <<'NODE'
const { createHash } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");

const [proofFile, expectedSha, expectedTree, requiredMode, maxAgeHoursRaw] = process.argv.slice(2);
if (!existsSync(proofFile)) {
  console.error(`Error: local CI proof not found at ${proofFile}`);
  process.exit(1);
}

let proof;
try {
  proof = JSON.parse(readFileSync(proofFile, "utf8"));
} catch (err) {
  console.error(`Error: local CI proof is not valid JSON: ${err.message}`);
  process.exit(1);
}

if (proof.schema !== "wardmote.local-ci-proof.v1") {
  console.error(`Error: unsupported local CI proof schema: ${proof.schema}`);
  process.exit(1);
}
if (proof.sha !== expectedSha) {
  console.error(`Error: local CI proof sha mismatch: expected ${expectedSha}, found ${proof.sha}`);
  process.exit(1);
}
if (expectedTree && proof.tree !== expectedTree) {
  console.error(`Error: local CI proof tree mismatch: expected ${expectedTree}, found ${proof.tree}`);
  process.exit(1);
}
if (proof.passed !== true) {
  console.error("Error: local CI proof did not pass.");
  process.exit(1);
}
if (proof.clean !== true) {
  console.error("Error: local CI proof was recorded on a dirty working tree.");
  process.exit(1);
}
if (requiredMode !== "any" && proof.mode !== requiredMode) {
  console.error(`Error: local CI proof mode is '${proof.mode}', expected '${requiredMode}'.`);
  process.exit(1);
}
if (!Array.isArray(proof.gates) || proof.gates.length === 0 || proof.gates.some((g) => g.status !== "pass")) {
  console.error("Error: local CI proof gates are incomplete or failed.");
  process.exit(1);
}
if (proof.mode === "release") {
  const requiredGates = ["policy", "gate-scripts", "typecheck-build-gaps", "build"];
  const passedGates = new Set(proof.gates.filter((g) => g.status === "pass").map((g) => g.name));
  const missingGates = requiredGates.filter((g) => !passedGates.has(g));
  if (missingGates.length > 0) {
    console.error(`Error: local CI release proof is missing required gates: ${missingGates.join(", ")}.`);
    process.exit(1);
  }
}

const canonical = JSON.stringify({
  schema: proof.schema,
  sha: proof.sha,
  tree: proof.tree,
  mode: proof.mode,
  clean: proof.clean,
  passed: proof.passed,
  gates: proof.gates,
  startedAt: proof.startedAt,
  finishedAt: proof.finishedAt,
  nodeVersion: proof.nodeVersion,
});
const expectedDigest = createHash("sha256").update(canonical).digest("hex");
if (proof.digest !== expectedDigest) {
  console.error("Error: local CI proof digest mismatch.");
  process.exit(1);
}

const maxAgeHours = Number(maxAgeHoursRaw);
if (Number.isFinite(maxAgeHours) && maxAgeHours > 0) {
  const finishedMs = Date.parse(proof.finishedAt);
  const ageHours = (Date.now() - finishedMs) / 3_600_000;
  if (!Number.isFinite(finishedMs) || ageHours > maxAgeHours) {
    console.error(`Error: local CI proof is older than ${maxAgeHours}h.`);
    process.exit(1);
  }
}

console.log(`  local-ci proof valid for ${proof.sha} (mode=${proof.mode}, gates=${proof.gates.length}, finishedAt=${proof.finishedAt})`);
NODE
}

if [ -n "${verify_sha}" ]; then
  verify_proof "${verify_sha}"
  exit 0
fi

if [ -n "${trailers_sha}" ]; then
  verify_proof "${trailers_sha}" >/dev/null
  node - "${PROOF_DIR}/${trailers_sha}.json" <<'NODE'
const { readFileSync } = require("node:fs");
const proof = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(`Local-CI-Proof-Sha: ${proof.sha}`);
console.log(`Local-CI-Proof-Tree: ${proof.tree}`);
console.log(`Local-CI-Proof-Digest: ${proof.digest}`);
NODE
  exit 0
fi

case "${MODE}" in
  changed|release) ;;
  *) fail "unsupported --mode '${MODE}' (expected changed or release)." ;;
esac

HEAD_SHA="$(git -C "${REPO_ROOT}" rev-parse HEAD)"
TREE_SHA="$(git -C "${REPO_ROOT}" rev-parse "HEAD^{tree}")"
STATUS_SNAPSHOT="$(git -C "${REPO_ROOT}" status --porcelain)"
IS_CLEAN=true
if [ -n "$(git -C "${REPO_ROOT}" status --porcelain)" ]; then
  IS_CLEAN=false
  if [ "${MODE}" = "release" ] && [ "${allow_dirty}" != true ] && [ "${dry_run}" != true ]; then
    fail "working tree is not clean. Commit changes before running --mode release, or pass --allow-dirty for a non-releasable check."
  fi
fi

can_use_systemd() {
  [ "${USE_SYSTEMD}" = "0" ] && return 1
  command -v systemd-run >/dev/null 2>&1 || return 1
  systemd-run --user --scope -q --collect true >/dev/null 2>&1
}

SYSTEMD_ACTIVE=false
if can_use_systemd; then
  SYSTEMD_ACTIVE=true
fi

run_bounded() {
  local label="$1"
  shift
  local env_args=(
    "WARDMOTE_SERVER_TEST_WORKERS=${TEST_WORKERS}"
    "STANDALONE_BUILD_CONCURRENCY=${BUILD_CONCURRENCY}"
    "CARGO_BUILD_JOBS=${CARGO_JOBS}"
    "RAYON_NUM_THREADS=${CARGO_JOBS}"
  )

  if [ "${SYSTEMD_ACTIVE}" = true ]; then
    local unit="wardmote-local-ci-${label//[^a-zA-Z0-9_-]/-}-$$"
    systemd-run --user --scope -q --collect       -u "${unit}"       -p "CPUQuota=${CPU_QUOTA}"       -p "MemoryMax=${MEM_MAX}"       env -u NODE_ENV -u npm_config_production "${env_args[@]}"       nice -n "${NICE_LEVEL}" "$@"
  else
    env -u NODE_ENV -u npm_config_production "${env_args[@]}"       nice -n "${NICE_LEVEL}" "$@"
  fi
}

GATE_RESULTS_FILE="$(mktemp "${TMPDIR:-/tmp}/wardmote-local-ci-gates.XXXXXX")"
trap 'rm -f "${GATE_RESULTS_FILE}"' EXIT

run_gate() {
  local name="$1"
  shift
  info "==> Gate: ${name}"
  if [ "${dry_run}" = true ]; then
    printf '  [dry-run] %s\n' "$*"
    printf '%s\tpass\t0\n' "${name}" >> "${GATE_RESULTS_FILE}"
    return 0
  fi

  local t0 t1 dur
  t0="$(date +%s)"
  if (cd "${REPO_ROOT}" && run_bounded "${name}" "$@"); then
    t1="$(date +%s)"
    dur=$((t1 - t0))
    info "  PASS ${name} (${dur}s)"
    printf '%s\tpass\t%s\n' "${name}" "${dur}" >> "${GATE_RESULTS_FILE}"
  else
    t1="$(date +%s)"
    dur=$((t1 - t0))
    echo "  FAIL ${name} (${dur}s)" >&2
    printf '%s\tfail\t%s\n' "${name}" "${dur}" >> "${GATE_RESULTS_FILE}"
    exit 1
  fi
}

collect_changed_files() {
  local merge_base=""
  if git -C "${REPO_ROOT}" rev-parse --verify --quiet "${BASE_REF}^{commit}" >/dev/null 2>&1; then
    merge_base="$(git -C "${REPO_ROOT}" merge-base "${BASE_REF}" HEAD 2>/dev/null || true)"
  fi
  if [ -n "${merge_base}" ]; then
    {
      git -C "${REPO_ROOT}" diff --name-only "${merge_base}..HEAD"
      git -C "${REPO_ROOT}" diff --name-only
      git -C "${REPO_ROOT}" diff --cached --name-only
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard
    } | sort -u
  else
    {
      git -C "${REPO_ROOT}" diff --name-only HEAD~1..HEAD 2>/dev/null || true
      git -C "${REPO_ROOT}" diff --name-only
      git -C "${REPO_ROOT}" diff --cached --name-only
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard
    } | sort -u
  fi
}

run_policy_checks() {
  pnpm check:node-version
  node ./scripts/check-no-git-push.mjs
  node ./scripts/check-no-coauthor-trailer.mjs
  pnpm check:legacy-name
  pnpm check:module-boundaries
  pnpm check:mcp-tools
  node ./scripts/check-docker-deps-stage.mjs
  node ./scripts/release-package-map.mjs check
  bash ./scripts/check-docker-omp-pin.sh Dockerfile
  node ./scripts/generate-local-browser-protocol.mjs --check
  node ./scripts/sync-local-browser-shared.mjs --check
  node ./scripts/check-local-browser-artifacts.mjs
}

GATE_SCRIPT_TEST_FILES=(
  ./scripts/check-no-git-push.test.mjs
  ./scripts/check-no-coauthor-trailer.test.mjs
  ./scripts/check-legacy-name.test.mjs
  ./scripts/check-module-boundaries.test.mjs
  ./scripts/__tests__/run-vitest-stable-shard.test.mjs
  ./scripts/__tests__/e2e-shard.test.mjs
  ./scripts/__tests__/ci-timing-report.test.mjs
  ./scripts/__tests__/server-vitest-exit-code.test.mjs
  ./scripts/__tests__/build-standalone-concurrency.test.mjs
  ./scripts/release-tag-gate.test.mjs
  ./scripts/release-publish-conflict.test.mjs
  ./scripts/obfuscate-dist.test.mjs
  ./scripts/local-ci.test.mjs
)

is_gate_script_test() {
  local candidate="./$1" entry
  for entry in "${GATE_SCRIPT_TEST_FILES[@]}"; do
    [ "${entry}" = "${candidate}" ] && return 0
  done
  return 1
}

run_gate_script_tests() {
  node --test --test-concurrency=1 "${GATE_SCRIPT_TEST_FILES[@]}"
}

case "${run_step}" in
  "") ;;
  policy)
    cd "${REPO_ROOT}"
    run_policy_checks
    exit 0
    ;;
  gate-scripts)
    cd "${REPO_ROOT}"
    run_gate_script_tests
    exit 0
    ;;
  *) fail "unknown --run-step '${run_step}'." ;;
esac

STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
START_EPOCH="$(date +%s)"

info "==> Wardmote Local CI"
info "  Commit: ${HEAD_SHA}"
info "  Mode: ${MODE}"
info "  Clean tree: ${IS_CLEAN}"
info "  Bounds: nice=${NICE_LEVEL} cpu=${CPU_QUOTA} mem=${MEM_MAX} workers=${TEST_WORKERS} systemd=${SYSTEMD_ACTIVE}"

run_gate "policy" bash "${REPO_ROOT}/scripts/local-ci.sh" --run-step policy
run_gate "gate-scripts" bash "${REPO_ROOT}/scripts/local-ci.sh" --run-step gate-scripts

if [ "${MODE}" = "release" ]; then
  run_gate "typecheck-build-gaps" pnpm run typecheck:build-gaps
  run_gate "build" pnpm build
else
  CHANGED_FILES="$(collect_changed_files)"
  if [ -z "${CHANGED_FILES}" ]; then
    info "  No changed files detected relative to ${BASE_REF}; policy and gate-script checks complete."
  else
    touch_server=false
    touch_cli=false
    touch_ui=false
    touch_runner=false
    touch_lockfile=false
    changed_vitest=()
    changed_node_tests=()
    declare -A changed_pkg_dirs=()

    while IFS= read -r file; do
      [ -n "${file}" ] || continue
      case "${file}" in
        server/*) touch_server=true ;;
        cli/*) touch_cli=true ;;
        ui/*) touch_ui=true ;;
        packages/wardmote-runner/*) touch_runner=true ;;
        package.json|pnpm-lock.yaml|pnpm-workspace.yaml) touch_lockfile=true ;;
        packages/*)
          pkg_dir="$(dirname "${file}")"
          while [ "${pkg_dir}" != "packages" ] && [ "${pkg_dir}" != "." ] && [ ! -f "${REPO_ROOT}/${pkg_dir}/package.json" ]; do
            pkg_dir="$(dirname "${pkg_dir}")"
          done
          if [ -f "${REPO_ROOT}/${pkg_dir}/package.json" ]; then
            changed_pkg_dirs["${pkg_dir}"]=1
          fi
          ;;
      esac
      if [ -f "${REPO_ROOT}/${file}" ]; then
        case "${file}" in
          *.test.ts|*.test.tsx)
            if [[ "${file}" != *vitest-chat-shards.test.ts ]] && [[ "${file}" != packages/wardmote-runner/* ]]; then
              changed_vitest+=("${file}")
            fi
            ;;
          scripts/*.test.mjs|scripts/__tests__/*.test.mjs)
            if ! is_gate_script_test "${file}"; then
              changed_node_tests+=("${file}")
            fi
            ;;
        esac
      fi
    done <<< "${CHANGED_FILES}"

    if [ "${#changed_node_tests[@]}" -gt 0 ]; then
      run_gate "changed-script-tests" node --test "${changed_node_tests[@]}"
    fi
    if [ "${touch_lockfile}" = true ]; then
      run_gate "lockfile" pnpm install --frozen-lockfile --lockfile-only --ignore-scripts
    fi
    if [ "${#changed_pkg_dirs[@]}" -gt 0 ]; then
      while IFS= read -r pkg_dir; do
        pkg_name="$(node -e 'const p=require(process.argv[1]);process.stdout.write(p.scripts&&p.scripts.typecheck?p.name:"")' "${REPO_ROOT}/${pkg_dir}/package.json" 2>/dev/null || true)"
        if [ -n "${pkg_name}" ]; then
          run_gate "typecheck-${pkg_name}" pnpm --filter "${pkg_name}" typecheck
        else
          info "  Skipping typecheck for ${pkg_dir} (no typecheck script)"
        fi
      done <<< "$(printf '%s\n' "${!changed_pkg_dirs[@]}" | sort)"
    fi
    if [ "${touch_server}" = true ]; then
      run_gate "typecheck-server" pnpm --filter @tickernelz/wardmote-server typecheck
    fi
    if [ "${touch_cli}" = true ]; then
      run_gate "typecheck-cli" pnpm --filter @tickernelz/wardmote typecheck
    fi
    if [ "${touch_ui}" = true ]; then
      run_gate "typecheck-ui" pnpm --filter @tickernelz/wardmote-ui typecheck
    fi
    if [ "${touch_runner}" = true ]; then
      run_gate "runner-static" pnpm --filter @tickernelz/wardmote-runner check:static
    fi
    if [ "${#changed_vitest[@]}" -gt 0 ]; then
      run_gate "changed-vitest" pnpm exec vitest run --maxWorkers="${TEST_WORKERS}" "${changed_vitest[@]}"
    fi
  fi
fi

if [ "${dry_run}" = true ]; then
  info "Dry run complete (no proof written)."
  exit 0
fi

FINAL_HEAD_SHA="$(git -C "${REPO_ROOT}" rev-parse HEAD)"
FINAL_TREE_SHA="$(git -C "${REPO_ROOT}" rev-parse "HEAD^{tree}")"
FINAL_STATUS="$(git -C "${REPO_ROOT}" status --porcelain)"
if [ "${FINAL_HEAD_SHA}" != "${HEAD_SHA}" ] || [ "${FINAL_TREE_SHA}" != "${TREE_SHA}" ] || [ "${FINAL_STATUS}" != "${STATUS_SNAPSHOT}" ]; then
  fail "working tree changed while the gates ran; no proof written. Rerun on a stable tree."
fi

FINISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
DURATION_SEC=$(( $(date +%s) - START_EPOCH ))
mkdir -p "${PROOF_DIR}"
PROOF_FILE="${PROOF_DIR}/${HEAD_SHA}.json"
PROOF_TMP="$(mktemp "${PROOF_DIR}/.proof.XXXXXX")"

node - "${PROOF_TMP}" "${GATE_RESULTS_FILE}" "${HEAD_SHA}" "${TREE_SHA}" "${MODE}" "${IS_CLEAN}" "${STARTED_AT}" "${FINISHED_AT}" "${DURATION_SEC}" <<'NODE'
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const os = require("node:os");

const [outPath, gatesFile, sha, tree, mode, cleanRaw, startedAt, finishedAt, durationRaw] = process.argv.slice(2);
const gates = readFileSync(gatesFile, "utf8")
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [name, status, dur] = line.split("\t");
    return { name, status, durationSec: Number(dur) };
  });

const payload = {
  schema: "wardmote.local-ci-proof.v1",
  sha,
  tree,
  mode,
  clean: cleanRaw === "true",
  passed: true,
  gates,
  startedAt,
  finishedAt,
  nodeVersion: process.version,
};
const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
const record = {
  ...payload,
  durationSec: Number(durationRaw),
  host: os.hostname(),
  digest,
};
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
NODE

mv "${PROOF_TMP}" "${PROOF_FILE}"
info "==> Local CI passed in ${DURATION_SEC}s"
info "  Proof: ${PROOF_FILE}"
