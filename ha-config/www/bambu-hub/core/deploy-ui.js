/**
 * Pure helpers for the System tab deploy controls & outcome watcher.
 * Keeps tag-rollback selection (ops/V-OPS-2) and deploy outcome display (OPS-2)
 * testable outside the browser.
 */

export function buildDeployOptions(sv = {}) {
  const bInfo = Array.isArray(sv.branch_info) && sv.branch_info.length
    ? sv.branch_info
    : (Array.isArray(sv.branches) && sv.branches.length ? sv.branches : ["master"]).map((n) => ({
        name: n,
        version: "",
        commit: "",
        date: "",
        subject: "",
      }));
  const options = bInfo.map((b) => {
    const ver = b.version ? `v${b.version}` : "";
    const head = [b.name === "master" ? "master (Prod)" : b.name, ver].filter(Boolean).join(" · ");
    const sub = [[b.date, b.commit].filter(Boolean).join(" · "), b.subject].filter(Boolean).join(" — ");
    return {
      value: b.name,
      label: head,
      sublabel: sub,
      color: b.name === "master" ? "#36E875" : "#F59E0B",
    };
  });
  const tInfo = Array.isArray(sv.tag_info) && sv.tag_info.length
    ? sv.tag_info.slice(0, 3)
    : (sv.last_master_tag ? [{ name: sv.last_master_tag, version: "", commit: "", date: "" }] : []);
  for (const t of tInfo) {
    if (t && t.name && !options.some((o) => o.value === t.name)) {
      const ver = t.version ? `v${t.version}` : "";
      const head = [t.name, ver].filter(Boolean).join(" · ");
      const sub = ["Rollback tag", t.date, t.commit].filter(Boolean).join(" · ");
      options.push({
        value: t.name,
        label: head,
        sublabel: sub,
        color: "#60A5FA",
      });
    }
  }
  return options;
}

export function resolveSelectedDeployRef(sv = {}, currentSelected = "") {
  const opts = buildDeployOptions(sv);
  const values = opts.map((o) => o.value);
  if (currentSelected && currentSelected !== "detached" && values.includes(currentSelected)) {
    return currentSelected;
  }
  const curBranch = sv.branch || "master";
  if (curBranch === "detached") {
    return values.includes("master") ? "master" : (values[0] || "master");
  }
  if (values.includes(curBranch)) return curBranch;
  return values.includes("master") ? "master" : (values[0] || "master");
}

export function findMatchingTag(sv = {}) {
  const tags = Array.isArray(sv.tag_info) ? sv.tag_info : [];
  const commit = String(sv.commit || "");
  if (commit) {
    const match = tags.find((t) => t && t.commit && (commit.startsWith(t.commit) || t.commit.startsWith(commit)));
    if (match && match.name) return match.name;
  }
  return sv.deploy_tag || "";
}

export function describeDeployBadge(sv = {}) {
  if (!sv.commit) return null;
  if (sv.dirty) {
    return {
      cls: "err",
      text: `DIRTY ${sv.branch || ""} @ ${sv.commit}`.trim(),
      tip: `Uncommitted edits on Pi (${sv.branch || "?"} @ ${sv.commit})`,
    };
  }
  if (sv.branch === "detached") {
    const tag = findMatchingTag(sv);
    return {
      cls: "warn",
      text: tag ? `ROLLED BACK to ${tag}` : `DETACHED @ ${sv.commit}`,
      tip: tag
        ? `Rolled back to tag ${tag} (${sv.commit}). Select master to return to production.`
        : `Detached HEAD at ${sv.commit}. Select master to return to production.`,
    };
  }
  if (sv.branch && sv.branch !== "master") {
    return {
      cls: "warn",
      text: `TEST ${sv.branch} @ ${sv.commit}`,
      tip: `Test branch deployed (${sv.subject || ""})`,
    };
  }
  return {
    cls: "live",
    text: `MAIN v${sv.version || "2.0.0"} @ ${sv.commit}`,
    tip: `${sv.deploy_tag || "master"} · ${sv.subject || ""}`,
  };
}

export function getDeployOutcome(sv = {}) {
  const la = sv.last_attempt && typeof sv.last_attempt === "object" ? sv.last_attempt : null;
  if (la && (la.result || la.verify_status)) {
    return {
      result: String(la.result || la.verify_status).toUpperCase(),
      step: la.step || "",
      error: la.error || "",
      ref: la.ref || sv.branch || "",
      commit: la.commit || sv.commit || "",
      deployed_at: la.deployed_at || sv.deployed_at || "",
      deployed_by: la.deployed_by || sv.deployed_by || "",
    };
  }
  const vs = sv.verify_status ? String(sv.verify_status).toUpperCase() : "";
  return {
    result: vs,
    step: "",
    error: "",
    ref: sv.branch || "",
    commit: sv.commit || "",
    deployed_at: sv.deployed_at || "",
    deployed_by: sv.deployed_by || "",
  };
}

export function evaluateDeployWatchTick(sv, targetRef, prev = {}) {
  if (!sv || typeof sv !== "object") {
    return { done: false, ok: false, statusText: `Deploying ${targetRef}…`, reload: false };
  }
  if (sv.deploying_ref) {
    return { done: false, ok: false, statusText: `Deploying ${sv.deploying_ref}…`, reload: false };
  }
  const outcome = getDeployOutcome(sv);
  const attemptChanged = Boolean(outcome.deployed_at && outcome.deployed_at !== prev.attemptAt);
  const legacyChanged = Boolean(
    (sv.deployed_at && sv.deployed_at !== prev.deployedAt) ||
    (sv.commit && sv.commit !== prev.commit) ||
    (sv.js_version && prev.jsVer && Number(sv.js_version) !== Number(prev.jsVer))
  );
  if (!attemptChanged && !legacyChanged) {
    return { done: false, ok: false, statusText: "", reload: false };
  }
  if (outcome.result && outcome.result !== "PASS") {
    const stepPart = outcome.step ? ` at ${outcome.step}` : "";
    const errPart = outcome.error ? `: ${outcome.error}` : "";
    return {
      done: true,
      ok: false,
      statusText: `Deploy ${outcome.result}${stepPart}${errPart}`,
      reload: false,
    };
  }
  return { done: true, ok: true, statusText: "Deployed! Reloading…", reload: true };
}

export function stepDeployConfirm(armed, targetRef, now = Date.now(), windowMs = 8000) {
  const ref = String(targetRef || "").trim();
  if (!ref) return { confirmed: false, armed: null, label: "Deploy" };
  if (armed && armed.ref === ref && Number(armed.expiresAt) > now) {
    return { confirmed: true, armed: null, label: "Deploy" };
  }
  return {
    confirmed: false,
    armed: { ref, expiresAt: now + Math.max(1000, Number(windowMs) || 8000) },
    label: `Tap again to deploy ${ref}`,
  };
}
