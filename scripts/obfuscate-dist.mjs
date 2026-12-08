#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { transform } from "esbuild";

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = path.dirname(scriptPath);
const defaultRepoRoot = path.resolve(scriptDir, "..");

export const SERVER_OBFUSCATOR_OPTIONS = Object.freeze({
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: "hexadecimal",
  log: false,
  numbersToExpressions: false,
  renameGlobals: false,
  renameProperties: false,
  selfDefending: false,
  simplify: true,
  sourceMap: false,
  splitStrings: false,
  stringArray: true,
  stringArrayCallsTransform: false,
  stringArrayEncoding: [],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersParametersMaxCount: 2,
  stringArrayWrappersType: "variable",
  stringArrayThreshold: 0.75,
  target: "node",
  unicodeEscapeSequence: false,
});

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const SKIP_DIR_NAMES = new Set(["node_modules", "pi-provision-inputs"]);

export const SOURCE_SERIALIZED_PATHS = Object.freeze([
  "server/dist/vendor/",
  "server/dist/services/scripts/",
  "packages/adapter-utils/dist/sandbox-callback-bridge-body.js",
]);

function isSourceSerialized(repoRoot, filePath) {
  const rel = path.relative(repoRoot, filePath).split(path.sep).join("/");
  return SOURCE_SERIALIZED_PATHS.some((entry) => (entry.endsWith("/") ? rel.startsWith(entry) : rel === entry));
}

function resolveConcurrency(itemCount) {
  const raw = process.env.OBFUSCATE_CONCURRENCY;
  if (raw !== undefined && raw !== "") {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.min(parsed, itemCount));
    }
  }
  let cpus = 4;
  try {
    cpus = availableParallelism();
  } catch {}
  return Math.max(1, Math.min(4, cpus, itemCount));
}

async function runPool(items, limit, worker) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const size = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: size }, () => next()));
  return results;
}

export function collectDistFiles(rootDir) {
  const jsFiles = [];
  const mapFiles = [];
  if (!existsSync(rootDir)) return { jsFiles, mapFiles };

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".map")) {
        mapFiles.push(fullPath);
        continue;
      }
      const ext = path.extname(entry.name);
      if (JS_EXTENSIONS.has(ext)) {
        jsFiles.push(fullPath);
      }
    }
  }

  walk(rootDir);
  jsFiles.sort();
  mapFiles.sort();
  return { jsFiles, mapFiles };
}

export function stripSourceMapsInDir(rootDir) {
  const { mapFiles } = collectDistFiles(rootDir);
  for (const mapFile of mapFiles) {
    rmSync(mapFile, { force: true });
  }
  return mapFiles.length;
}

export async function minifyJsFile(filePath) {
  const source = readFileSync(filePath, "utf8");
  const ext = path.extname(filePath);
  const result = await transform(source, {
    loader: "js",
    format: ext === ".cjs" ? "cjs" : "esm",
    target: "node24",
    minify: true,
    keepNames: true,
    legalComments: "none",
    sourcemap: false,
    sourcefile: path.basename(filePath),
  });
  writeFileSync(filePath, result.code, "utf8");
  return {
    beforeBytes: Buffer.byteLength(source, "utf8"),
    afterBytes: Buffer.byteLength(result.code, "utf8"),
  };
}

export async function minifyPackageDist(distDir, { concurrency, repoRoot = defaultRepoRoot } = {}) {
  const collected = collectDistFiles(distDir);
  const mapFiles = collected.mapFiles;
  const jsFiles = collected.jsFiles.filter((file) => !isSourceSerialized(repoRoot, file));
  for (const mapFile of mapFiles) {
    rmSync(mapFile, { force: true });
  }
  const limit = concurrency ?? resolveConcurrency(Math.max(1, jsFiles.length));
  const sizes = await runPool(jsFiles, limit, (filePath) => minifyJsFile(filePath));
  let beforeBytes = 0;
  let afterBytes = 0;
  for (const item of sizes) {
    beforeBytes += item.beforeBytes;
    afterBytes += item.afterBytes;
  }
  return {
    jsFileCount: jsFiles.length,
    removedMaps: mapFiles.length,
    beforeBytes,
    afterBytes,
  };
}

async function loadObfuscator() {
  const mod = await import("javascript-obfuscator");
  return mod.default ?? mod;
}

export async function obfuscateJsFileInProcess(filePath, options = SERVER_OBFUSCATOR_OPTIONS, obfuscator = null) {
  const jsObfuscator = obfuscator ?? (await loadObfuscator());
  const source = readFileSync(filePath, "utf8");
  const hasShebang = source.startsWith("#!");
  let shebang = "";
  let body = source;
  if (hasShebang) {
    const nl = source.indexOf("\n");
    if (nl >= 0) {
      shebang = source.slice(0, nl + 1);
      body = source.slice(nl + 1);
    }
  }
  const obfuscated = jsObfuscator.obfuscate(body, { ...options }).getObfuscatedCode();
  const output = shebang ? `${shebang}${obfuscated}` : obfuscated;
  writeFileSync(filePath, output, "utf8");
  return {
    beforeBytes: Buffer.byteLength(source, "utf8"),
    afterBytes: Buffer.byteLength(output, "utf8"),
  };
}

function runWorkerBatch(files, options) {
  return new Promise((resolvePromise, rejectPromise) => {
    const worker = new Worker(scriptPath, {
      workerData: { mode: "obfuscate-worker", files, options },
    });
    let summary = null;
    worker.on("message", (msg) => {
      summary = msg;
    });
    worker.on("error", rejectPromise);
    worker.on("exit", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`obfuscation worker exited with code ${code}`));
        return;
      }
      resolvePromise(summary ?? { count: 0, beforeBytes: 0, afterBytes: 0 });
    });
  });
}

export async function obfuscateServerDist(
  serverDistDir,
  { options = SERVER_OBFUSCATOR_OPTIONS, concurrency, useWorkers = true, skipSubdirs = [], repoRoot = defaultRepoRoot } = {},
) {
  const jsFiles = collectDistFiles(serverDistDir).jsFiles.filter((file) => !isSourceSerialized(repoRoot, file));
  const skipPrefixes = skipSubdirs.map((sub) => path.resolve(serverDistDir, sub) + path.sep);
  const targetFiles = jsFiles.filter((file) => {
    if (path.extname(file) === ".cjs") return false;
    return !skipPrefixes.some((prefix) => file.startsWith(prefix));
  });

  if (targetFiles.length === 0) {
    return { jsFileCount: 0, beforeBytes: 0, afterBytes: 0 };
  }

  const limit = concurrency ?? resolveConcurrency(targetFiles.length);
  if (!useWorkers || limit === 1 || targetFiles.length <= 8) {
    const obfuscator = await loadObfuscator();
    let beforeBytes = 0;
    let afterBytes = 0;
    for (const file of targetFiles) {
      const res = await obfuscateJsFileInProcess(file, options, obfuscator);
      beforeBytes += res.beforeBytes;
      afterBytes += res.afterBytes;
    }
    return { jsFileCount: targetFiles.length, beforeBytes, afterBytes };
  }

  const buckets = Array.from({ length: limit }, () => []);
  const sortedBySize = [...targetFiles].sort((a, b) => statSync(b).size - statSync(a).size);
  sortedBySize.forEach((file, index) => {
    buckets[index % limit].push(file);
  });

  const workerResults = await Promise.all(
    buckets.filter((b) => b.length > 0).map((files) => runWorkerBatch(files, options)),
  );

  let beforeBytes = 0;
  let afterBytes = 0;
  for (const res of workerResults) {
    beforeBytes += res.beforeBytes;
    afterBytes += res.afterBytes;
  }
  return { jsFileCount: targetFiles.length, beforeBytes, afterBytes };
}

function listPublicPackageDirs(repoRoot) {
  const mapScript = path.join(repoRoot, "scripts", "release-package-map.mjs");
  const raw = execFileSync(process.execPath, [mapScript, "list"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  if (!raw) return [];
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [dir, name] = line.split("\t");
      return { dir, name };
    });
}

function hashFile(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function readObfuscationMarker(repoRoot) {
  const markerPath = path.join(repoRoot, "node_modules/.cache/wardmote-obfuscated.json");
  if (!existsSync(markerPath)) return null;
  try {
    return JSON.parse(readFileSync(markerPath, "utf8"));
  } catch {
    return null;
  }
}

export async function obfuscateReleaseArtifacts({
  repoRoot = defaultRepoRoot,
  layer1 = true,
  layer2 = true,
  packageDirs = null,
  force = false,
} = {}) {
  const sentinel = path.join(repoRoot, "server/dist/index.js");
  if (existsSync(sentinel)) {
    const marker = readObfuscationMarker(repoRoot);
    if (marker && marker.file === "server/dist/index.js" && marker.sha256 === hashFile(sentinel) && !force) {
      throw new Error("server/dist already carries the output of a previous obfuscation run; rebuild first, or pass --force.");
    }
  }
  const startedAt = Date.now();
  const packages = packageDirs
    ? packageDirs.map((dir) => ({ dir, name: dir }))
    : listPublicPackageDirs(repoRoot);

  const summary = {
    layer1: { packages: 0, jsFiles: 0, removedMaps: 0, beforeBytes: 0, afterBytes: 0 },
    layer2: { jsFiles: 0, beforeBytes: 0, afterBytes: 0 },
    durationMs: 0,
  };

  if (layer1) {
    for (const pkg of packages) {
      if (pkg.dir === "ui") {
        summary.layer1.removedMaps += stripSourceMapsInDir(path.join(repoRoot, pkg.dir, "dist"));
        continue;
      }
      const distDir = path.join(repoRoot, pkg.dir, "dist");
      if (!existsSync(distDir)) continue;
      const res = await minifyPackageDist(distDir, { repoRoot });
      summary.layer1.packages += 1;
      summary.layer1.jsFiles += res.jsFileCount;
      summary.layer1.removedMaps += res.removedMaps;
      summary.layer1.beforeBytes += res.beforeBytes;
      summary.layer1.afterBytes += res.afterBytes;
    }
    summary.layer1.removedMaps += stripSourceMapsInDir(path.join(repoRoot, "server", "ui-dist"));
  }

  if (layer2) {
    const serverDistDir = path.join(repoRoot, "server", "dist");
    if (existsSync(serverDistDir)) {
      const res = await obfuscateServerDist(serverDistDir, { repoRoot });
      summary.layer2.jsFiles = res.jsFileCount;
      summary.layer2.beforeBytes = res.beforeBytes;
      summary.layer2.afterBytes = res.afterBytes;
    }
  }

  if (existsSync(sentinel)) {
    const markerPath = path.join(repoRoot, "node_modules/.cache/wardmote-obfuscated.json");
    mkdirSync(path.dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, JSON.stringify({ file: "server/dist/index.js", sha256: hashFile(sentinel) }, null, 2) + "\n", "utf8");
  }

  summary.durationMs = Date.now() - startedAt;
  return summary;
}

if (!isMainThread && workerData?.mode === "obfuscate-worker") {
  const obfuscator = await loadObfuscator();
  let beforeBytes = 0;
  let afterBytes = 0;
  for (const file of workerData.files) {
    const res = await obfuscateJsFileInProcess(file, workerData.options, obfuscator);
    beforeBytes += res.beforeBytes;
    afterBytes += res.afterBytes;
  }
  parentPort.postMessage({ count: workerData.files.length, beforeBytes, afterBytes });
} else if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const args = process.argv.slice(2);
  let layer2 = true;
  let force = false;
  let packageDirs = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--layer1-only") {
      layer2 = false;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--packages") {
      i += 1;
      if (!args[i]) {
        console.error("--packages requires a comma-separated list of directories");
        process.exit(1);
      }
      packageDirs = args[i].split(",").map((s) => s.trim()).filter(Boolean);
    } else if (arg === "-h" || arg === "--help") {
      console.log("Usage: obfuscate-dist.mjs [--layer1-only] [--force] [--packages dir1,dir2]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  const summary = await obfuscateReleaseArtifacts({ layer1: true, layer2, packageDirs, force });
  console.log(
    `Obfuscation complete in ${(summary.durationMs / 1000).toFixed(1)}s: ` +
      `layer1=${summary.layer1.jsFiles} files across ${summary.layer1.packages} packages (removed ${summary.layer1.removedMaps} maps, ` +
      `${(summary.layer1.beforeBytes / 1024).toFixed(0)}KB -> ${(summary.layer1.afterBytes / 1024).toFixed(0)}KB), ` +
      `layer2=${summary.layer2.jsFiles} server files (${(summary.layer2.beforeBytes / 1024).toFixed(0)}KB -> ${(summary.layer2.afterBytes / 1024).toFixed(0)}KB)`,
  );
}
