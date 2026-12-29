import assert from "node:assert/strict";

const modUrl = process.argv[2];
if (!modUrl) {
  console.error("Usage: node tests/js/deploy-ui.test.mjs <file-url-to-deploy-ui.js>");
  process.exit(2);
}

const {
  buildDeployOptions,
  resolveSelectedDeployRef,
  describeDeployBadge,
  evaluateDeployWatchTick,
} = await import(modUrl);

const sv = {
  version: "2.5.0",
  branch: "master",
  commit: "abc1234",
  deploy_tag: "deploy-2026-12-28-0900",
  last_master_tag: "deploy-2026-12-28-0900",
  branches: ["master", "fix/test"],
  branch_info: [
    { name: "master", version: "2.5.0", commit: "abc1234", date: "Dec 28", subject: "main" },
    { name: "fix/test", version: "2.5.0", commit: "def5678", date: "Dec 28", subject: "test" },
  ],
  tag_info: [
    { name: "deploy-2026-12-28-0900", version: "2.5.0", commit: "abc1234", date: "Dec 28 09:00" },
    { name: "deploy-2026-12-27-0900", version: "2.4.9", commit: "1112223", date: "Dec 27 09:00" },
    { name: "deploy-2026-12-26-0900", version: "2.4.8", commit: "4445556", date: "Dec 26 09:00" },
    { name: "deploy-2026-12-25-0900", version: "2.4.7", commit: "7778889", date: "Dec 25 09:00" },
  ],
};

// V-OPS-2: options include branches + first 3 tags, and selecting the 2nd tag sticks across redraws
const opts = buildDeployOptions(sv);
assert.ok(opts.some((o) => o.value === "deploy-2026-12-27-0900"));
assert.ok(!opts.some((o) => o.value === "deploy-2026-12-25-0900"));
assert.equal(resolveSelectedDeployRef(sv, "deploy-2026-12-27-0900"), "deploy-2026-12-27-0900");

// V-OPS-2: detached HEAD after tag rollback defaults to master and shows ROLLED BACK badge
const detachedSv = { ...sv, branch: "detached", commit: "1112223" };
assert.equal(resolveSelectedDeployRef(detachedSv, "detached"), "master");
assert.equal(resolveSelectedDeployRef(detachedSv, ""), "master");
const badge = describeDeployBadge(detachedSv);
assert.equal(badge.cls, "warn");
assert.equal(badge.text, "ROLLED BACK to deploy-2026-12-27-0900");

// OPS-2: failed attempt must NOT report "Deployed! Reloading…" or trigger reload
const failSv = {
  ...sv,
  commit: "bad9999",
  verify_status: "FAIL",
  last_attempt: {
    result: "FAIL",
    step: "verify",
    error: "verify-stack.sh returned non-zero",
    deployed_at: "2026-12-28T22:10:00+00:00",
  },
};
const failTick = evaluateDeployWatchTick(failSv, "fix/test", {
  attemptAt: "2026-12-28T22:00:00+00:00",
  deployedAt: "2026-12-28T22:00:00+00:00",
  commit: "abc1234",
  jsVer: 10,
});
assert.equal(failTick.done, true);
assert.equal(failTick.ok, false);
assert.equal(failTick.reload, false);
assert.match(failTick.statusText, /FAIL/);
assert.match(failTick.statusText, /verify/);

// OPS-2: PASS attempt triggers reload
const passSv = {
  ...sv,
  commit: "new1234",
  verify_status: "PASS",
  last_attempt: {
    result: "PASS",
    step: "complete",
    error: null,
    deployed_at: "2026-12-28T22:20:00+00:00",
  },
};
const passTick = evaluateDeployWatchTick(passSv, "master", {
  attemptAt: "2026-12-28T22:00:00+00:00",
  deployedAt: "2026-12-28T22:00:00+00:00",
  commit: "abc1234",
  jsVer: 10,
});
assert.equal(passTick.done, true);
assert.equal(passTick.ok, true);
assert.equal(passTick.reload, true);
assert.equal(passTick.statusText, "Deployed! Reloading…");

console.log("deploy-ui.test.mjs: ALL PASSED");
