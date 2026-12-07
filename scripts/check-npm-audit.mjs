import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

/**
 * npm audit gate.
 *
 * The repository carries a single dated, dev-only exception. It is exact: the
 * flagged package set, every resolved version, every severity and the advisory
 * itself must match the recorded exception, and every flagged package must be a
 * dev dependency in the lockfile. Any new finding, version drift, severity
 * change or additional advisory fails the gate so it is reviewed instead of
 * being absorbed.
 */

// No dev-only audit exception is currently recorded.
//
// The previous entry (asOf 2026-10-31) allowed GHSA-g3hv-75wg-m249 across the
// dev-only eslint/minimatch toolchain. npm's advisory database no longer
// reports that advisory, so the recorded allow-list stopped matching the
// findings - and a stale allow-list silently masks whatever it still names.
// The toolchain is unchanged and still resolves minimatch 3.1.5 through
// @eslint/eslintrc, so if the advisory is reinstated the gate fails and the
// finding must be reviewed and recorded deliberately before merging.
//
// Keep `packages` empty so the gate runs at zero findings, per the exit
// criteria this exception always carried.
const DEV_ONLY_EXCEPTION = {
  asOf: "2026-12-07",
  advisories: [],
  packages: {},
};

function fail(message) {
  console.error(`npm audit check failed: ${message}`);
  process.exit(1);
}

const audit = spawnSync("npm", ["audit", "--json"], {
  encoding: "utf8",
  shell: process.platform === "win32",
});
if (audit.error) fail(`could not execute npm audit: ${audit.error.message}`);
if (![0, 1].includes(audit.status)) {
  fail(`npm audit exited unexpectedly with status ${audit.status}`);
}

let report;
try {
  report = JSON.parse(audit.stdout);
} catch {
  fail("npm audit did not return valid JSON");
}

const vulnerabilities = report.vulnerabilities ?? {};
const names = Object.keys(vulnerabilities).sort();
if (names.length === 0) {
  console.log("npm audit found no vulnerabilities");
  process.exit(0);
}

// --- The flagged set must match the exception exactly ---------------------
const expected = Object.keys(DEV_ONLY_EXCEPTION.packages).sort();
const unexpected = names.filter((name) => !expected.includes(name));
const missing = expected.filter((name) => !names.includes(name));
if (unexpected.length || missing.length) {
  fail(
    [
      unexpected.length ? `unexpected vulnerable packages: ${unexpected.join(", ")}` : null,
      missing.length ? `findings no longer reported: ${missing.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join("; ") + ` (exception recorded ${DEV_ONLY_EXCEPTION.asOf})`,
  );
}

// --- Severity must not move ----------------------------------------------
for (const name of names) {
  const found = vulnerabilities[name];
  const approved = DEV_ONLY_EXCEPTION.packages[name];
  if (found.severity !== approved.severity) {
    fail(
      `severity changed for ${name}: ${approved.severity} approved, ${found.severity} reported`,
    );
  }
}

// --- Only the recorded advisory may be the root cause ---------------------
// Every other `via` entry must be another flagged package, i.e. a dependency
// path inside this set, so a genuinely new advisory cannot ride along.
const advisories = [];
for (const name of names) {
  for (const via of vulnerabilities[name].via ?? []) {
    if (typeof via === "string") {
      if (!names.includes(via)) {
        fail(`${name} is flagged through ${via}, which is not part of the approved set`);
      }
      continue;
    }
    advisories.push({
      package: name,
      url: String(via.url ?? via.source ?? ""),
      title: String(via.title ?? ""),
      severity: String(via.severity ?? ""),
    });
  }
}
const unapproved = advisories.filter(
  (advisory) =>
    !DEV_ONLY_EXCEPTION.advisories.some((id) => advisory.url.includes(id)),
);
if (unapproved.length) {
  fail(
    `unapproved advisories: ${[
      ...new Set(unapproved.map((advisory) => advisory.title || advisory.url)),
    ].join("; ")}`,
  );
}
// If the advisory disappears the findings are no longer the recorded ones, so
// the exception has to be re-reviewed rather than silently reused.
if (!advisories.length) {
  fail("no advisory source is reported, so the dev-only exception no longer applies");
}
if (!advisories.some((advisory) => advisory.severity === "moderate")) {
  fail("the recorded advisory is no longer reported as moderate");
}

// --- Every flagged package must still be a dev-only, unchanged resolution --
let lock;
try {
  lock = JSON.parse(
    readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
  );
} catch {
  fail("package-lock.json could not be read as JSON");
}
for (const [name, approved] of Object.entries(DEV_ONLY_EXCEPTION.packages)) {
  const node = lock.packages?.[`node_modules/${name}`];
  if (!node) fail(`${name} is not resolved in package-lock.json`);
  if (node.dev !== true) {
    fail(`${name} is flagged but is not a dev dependency in package-lock.json`);
  }
  if (node.version !== approved.version) {
    fail(
      `the dev-only lockfile shape changed for ${name}: ${approved.version} approved, ${node.version} installed`,
    );
  }
}

console.warn(
  `Allowed dev-only advisory ${DEV_ONLY_EXCEPTION.advisories.join(", ")} across ` +
    `${names.length} lint/contracts packages, all dev-only and resolved to the ` +
    `recorded versions (exception recorded ${DEV_ONLY_EXCEPTION.asOf}). All other ` +
    `npm audit findings remain blocking.`,
);
