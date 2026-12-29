// QA-only retention prototype; no I/O, no real catalog.
const DAY = 86400000;
function utc(text) {
  const t = typeof text === 'string' ? Date.parse(text) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString() === text ? t : NaN;
}
function qaId(value) { return typeof value === 'string' && /^qa-[a-z0-9-]+$/.test(value); }
function validScope(s) {
  if (!s || !qaId(s.id)) return false;
  if (s.kind === 'global') return s.id === 'qa-all' && s.tenantId === undefined;
  if (s.kind === 'tenant') return s.tenantId === undefined;
  return s.kind === 'company' && qaId(s.tenantId);
}
function scope(e) { return JSON.stringify([e.scope.kind, e.scope.id, e.scope.tenantId ?? null]); }
function provenPlan(e) {
  return e.planProof === true && e.originPlan && typeof e.originPlan === 'object' &&
    !Array.isArray(e.originPlan) && qaId(e.originPlan.id) &&
    validScope(e.originPlan.scope) && scope(e.originPlan) === scope(e);
}
function planScope(e) { return JSON.stringify([scope(e),e.originPlan.id]); }
function verified(e) {
  return e.scopeProof === true && provenPlan(e) && e.readback?.ok === true &&
    e.restore?.ok === true && typeof e.readback.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(e.readback.digest) &&
    e.readback.digest === e.restore.digest;
}
export function preview(input) {
  const {asOf, days, catalogComplete, entries} = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = utc(asOf);
  const ids = new Set();
  const valid = e => {
    if (!e || !qaId(e.fixtureId) || !validScope(e.scope) ||
        typeof e.protected !== 'boolean' || !Number.isFinite(utc(e.createdAt)) ||
        utc(e.createdAt) > now || ids.has(e.fixtureId)) return false;
    ids.add(e.fixtureId);
    return true;
  };
  const records = Array.isArray(entries) ? Array.from(entries) : [];
  const complete = catalogComplete === true && days === 30 &&
    Number.isFinite(now) && Array.isArray(entries) && records.every(valid);
  const newest = new Map(), incomplete = new Set();
  if (complete) for (const e of records) {
    const key = scope(e);
    if (!verified(e)) incomplete.add(key);
    else newest.set(planScope(e), Math.max(newest.get(planScope(e)) ?? -Infinity, utc(e.createdAt)));
  }
  const items = records.map(e => {
    const result = (decision,reason,evidence) => ({fixtureId:qaId(e?.fixtureId)?e.fixtureId:null,decision,reason,evidence});
    if (!complete) return result('hold','catalog-or-policy-invalid','incomplete');
    if (!verified(e)) return result('hold','evidence-incomplete','incomplete');
    if (e.protected) return result('retain','protected','verified');
    if (utc(e.createdAt) >= now - days*DAY) return result('retain','within-window','verified');
    if (utc(e.createdAt) === newest.get(planScope(e))) return result('retain','latest-verified','verified');
    if (incomplete.has(scope(e))) return result('hold','scope-evidence-incomplete','verified');
    return result('review','outside-proposed-window','verified');
  }).sort((a,b)=>a.fixtureId === b.fixtureId ? 0 :
    a.fixtureId === null ? 1 : b.fixtureId === null ? -1 : a.fixtureId < b.fixtureId ? -1 : 1);
  const summary = {retain:0,review:0,hold:0};
  for (const item of items) summary[item.decision]++;
  return {mode:'dry-run',policy:'proposed-not-active',catalogEvidence:complete&&records.length?'complete-input':'insufficient',
    summary,items,destructiveActions:0};
}