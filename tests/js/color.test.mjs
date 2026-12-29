const m = await import(process.argv[2]);
const assert = (c, msg) => { if (!c) { console.error("FAIL", msg); process.exit(1); } };
assert(m.colorFamily("#000000") === "Black" && m.colorFamily("#FFFFFF") === "White", "bw");
assert(m.colorFamily("#FF0000") === "Red" && m.colorFamily("#0000FF") === "Blue" && m.colorFamily("#00FF00") === "Green", "primaries");
assert(m.colorFamily("#808080") === "Gray" && m.colorFamily("nope") === "Other", "gray/other");
assert(m.hueSortKey("#000000") < m.hueSortKey("#FF0000"), "neutral first");
assert(m.hueSortKey("#FF0000") < m.hueSortKey("#0000FF"), "hue order");
const a = m.shelfAdvice([
  { material: "PLA", color: "#000000", remaining_g: 100 }, { material: "PLA", color: "#FFFFFF", remaining_g: 900 },
  { material: "PETG", color: "#FF0000", remaining_g: 0, archived: true }]);
assert(a.reorder.some((r) => r.key === "PLA|Black"), "low black");
assert(!a.reorder.some((r) => r.key === "PLA|White"), "white ok");
assert(a.gaps.some((g) => g.family === "Red") && !a.gaps.some((g) => g.family === "White"), "gaps");
const q = m.shelfAdvice([{ material: "PLA", color: "#FFFFFF", remaining_g: 400 }], { queueNeedG: { "PLA|White": 500 } });
assert(q.reorder[0]?.reason === "queue", "queue shortfall");
assert(m.spoolFamily({ colors: ["#FF0000", "#0000FF"] }) === "Multicolor", "multicolor");
assert(m.spoolFamily({ colors: ["#FF0000", "#EE1111"] }) === "Red", "same-family gradient");
assert(m.shelfAdvice([{ material: "PLA", color: "#000000", remaining_g: 472 }]).reorder.length === 1, "under half roll");
console.log("color.js: all checks passed");
