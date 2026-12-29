import { preview } from './retention-preview.fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const asOf='2026-12-26T00:00:00.000Z';
const digest='a'.repeat(64);
const make=(id,createdAt,kind='tenant',scopeId='qa-a',extra={})=>{
  const scope=extra.scope??{kind,id:scopeId};
  return {
    fixtureId:'qa-'+id,createdAt,scope,protected:false,
    originPlan:{id:'qa-plan-a',scope:{...scope}},planProof:true,
    readback:{ok:true,digest},restore:{ok:true,digest},scopeProof:true,...extra
  };
};
const old='2026-10-01T00:00:00.000Z', recent='2026-12-01T00:00:00.000Z';
const run=(entries,extra={})=>preview({asOf,days:30,catalogComplete:true,entries,...extra});
const decisions=r=>Object.fromEntries(r.items.map(x=>[x.fixtureId,x.decision]));
test('recent and exact inclusive UTC boundary',()=>{
  assert.deepEqual(decisions(run([make('boundary','2026-11-26T00:00:00.000Z'),make('recent',recent)])),{'qa-boundary':'retain','qa-recent':'retain'});
});
test('older verified copy review only; latest retained',()=>{
  const r=run([make('old',old),make('recent',recent)]);
  assert.deepEqual(decisions(r),{'qa-old':'review','qa-recent':'retain'});
  assert.equal(r.destructiveActions,0);
});
test('last verified is retained even outside window; ties safe',()=>{
  assert.deepEqual(decisions(run([make('a',old),make('b',old)])),{'qa-a':'retain','qa-b':'retain'});
});
test('protected old copy stays retained',()=>{
  assert.equal(decisions(run([make('old',old,'tenant','qa-a',{protected:true}),make('recent',recent)]))['qa-old'],'retain');
});
test('company, tenant and global cannot replace each other',()=>{
  const entries=[make('company',old,'company','qa-a',{scope:{kind:'company',id:'qa-a',tenantId:'qa-a'}}),make('tenant',old,'tenant','qa-a'),make('global',recent,'global','qa-all'),make('b',old,'tenant','qa-b')];
  assert.deepEqual(Object.values(decisions(run(entries))),['retain','retain','retain','retain']);
});
test('missing restore, divergent checksum, unproved scope hold',()=>{
  const bad=[make('missing',old,'tenant','qa-a',{restore:null}),make('checksum',old,'tenant','qa-b',{restore:{ok:true,digest:'b'.repeat(64)}}),make('scope',old,'tenant','qa-c',{scopeProof:false})];
  assert.deepEqual(Object.values(decisions(run(bad))),['hold','hold','hold']);
});
test('unknown scope evidence blocks review within same scope',()=>{
  const r=run([make('old',old),make('recent',recent),make('unknown',old,'tenant','qa-a',{scopeProof:false})]);
  assert.equal(decisions(r)['qa-old'],'hold');
});
test('incomplete catalog and unsupported policy fail closed',()=>{
  for(const extra of [{catalogComplete:false},{days:31}]) {
    const r=run([make('old',old),make('recent',recent)],extra);
    assert.equal(r.summary.hold,2);assert.equal(r.summary.review,0);
  }
});
test('malformed, future and duplicate inputs hold all',()=>{
  for(const entries of [[make('bad','invalid'),make('recent',recent)],[make('future','2027-01-01T00:00:00.000Z'),make('recent',recent)],[make('same',old),make('same',recent)]]) {
    const r=run(entries);assert.equal(r.summary.hold,2);assert.equal(r.summary.review,0);
  }
});
test('empty catalog explicitly insufficient, no candidates',()=>{
  const r=run([]); assert.equal(r.catalogEvidence,'insufficient');assert.deepEqual(r.summary,{retain:0,review:0,hold:0});
});
test('stable order, input immutable and no actionable output',()=>{
  const input=[make('z',old),make('a',recent)];const original=JSON.stringify(input);
  const r=run(input); assert.deepEqual(r,run([...input].reverse()));assert.equal(JSON.stringify(input),original);
  assert.equal(r.mode,'dry-run');assert.equal(r.policy,'proposed-not-active');assert.equal(r.destructiveActions,0);
  assert.ok(r.items.every(x=>['retain','review','hold'].includes(x.decision)));
});
test('malformed root and non-array entries never permit review',()=>{
  for(const input of [null,undefined,[],42,'bad',{entries:{}},{entries:null}]) {
    const r=preview(input);
    assert.equal(r.catalogEvidence,'insufficient');
    assert.equal(r.summary.review,0);
    assert.equal(r.destructiveActions,0);
  }
});
test('sparse slots and malformed record hold every entry',()=>{
  for(const entries of [[make('old',old),,make('recent',recent)],[make('old',old),null,make('recent',recent)],[make('old',old),{fixtureId:{x:1}},make('recent',recent)]]) {
    const r=run(entries);
    assert.equal(r.summary.hold,3);
    assert.equal(r.summary.review,0);
    assert.equal(r.items.filter(x=>x.fixtureId===null).length,1);
  }
});
test('company requires explicit tenant identity and global identity canonical',()=>{
  const invalid=[make('company',old,'company','qa-a'),make('global',recent,'global','qa-b'),make('tenant',recent,'tenant','qa-a',{scope:{kind:'tenant',id:'qa-a',tenantId:'qa-a'}})];
  for(const e of invalid) assert.equal(run([make('old',old),e]).summary.hold,2);
});
test('equal company IDs in distinct tenants never replace each other',()=>{
  const company=(id,tenantId,date)=>make(id,date,'company','qa-c',{scope:{kind:'company',id:'qa-c',tenantId}});
  const r=run([company('a','qa-a',old),company('b','qa-b',recent)]);
  assert.deepEqual(decisions(r),{'qa-a':'retain','qa-b':'retain'});
});
test('one millisecond before cutoff is review, exact cutoff retained',()=>{
  const r=run([make('older','2026-11-25T23:59:59.999Z'),make('boundary','2026-11-26T00:00:00.000Z'),make('recent',recent)]);
  assert.deepEqual(decisions(r),{'qa-boundary':'retain','qa-older':'review','qa-recent':'retain'});
});
test('leap-day exact cutoff and UTC canonical form',()=>{
  const base={asOf:'2024-03-30T00:00:00.000Z'};
  const r=run([make('older','2024-02-28T23:59:59.999Z'),make('boundary','2024-02-29T00:00:00.000Z')],base);
  assert.deepEqual(decisions(r),{'qa-boundary':'retain','qa-older':'review'});
  assert.equal(run([make('invalid','2024-02-29T00:00:00Z')],base).summary.hold,1);
});
test('digest type must be a string and invalid evidence stays held',()=>{
  const fake=[digest];
  const r=run([make('bad',old,'tenant','qa-a',{readback:{ok:true,digest:fake},restore:{ok:true,digest:fake}})]);
  assert.equal(r.summary.hold,1);
});
test('binary ordering deterministic for QA IDs and missing IDs',()=>{
  const entries=[make('aa',old),make('a-0',recent),make('a0',recent),null];
  const r=run(entries);
  assert.deepEqual(r.items.map(x=>x.fixtureId),['qa-a-0','qa-a0','qa-aa',null]);
  assert.deepEqual(r,run([...entries].reverse()));
});
test('each originating plan keeps its last verified copy in the same scope',()=>{
  const planB={originPlan:{id:'qa-plan-b',scope:{kind:'tenant',id:'qa-a'}}};
  const r=run([make('older','2026-09-01T00:00:00.000Z'),make('last-a',old),make('last-b',recent,'tenant','qa-a',planB)]);
  assert.deepEqual(decisions(r),{'qa-last-a':'retain','qa-last-b':'retain','qa-older':'review'});
  assert.equal(r.items.find(x=>x.fixtureId==='qa-last-a').reason,'latest-verified');
  assert.equal(r.destructiveActions,0);
});
test('missing, malformed, unproved or mismatched originating plan blocks review in its scope',()=>{
  for(const extra of [
    {originPlan:null},
    {originPlan:{id:'real-id',scope:{kind:'tenant',id:'qa-a'}}},
    {planProof:false},
    {originPlan:{id:'qa-plan-a',scope:{kind:'tenant',id:'qa-b'}}},
  ]) {
    const r=run([make('old',old),make('recent',recent),make('unknown',old,'tenant','qa-a',extra)]);
    assert.deepEqual(decisions(r),{'qa-old':'hold','qa-recent':'retain','qa-unknown':'hold'});
    assert.equal(r.destructiveActions,0);
  }
});
test('ambiguous plan provenance does not contaminate a distinct verified scope',()=>{
  const r=run([make('unknown',old,'tenant','qa-a',{planProof:false}),
    make('older-b',old,'tenant','qa-b'),make('last-b',recent,'tenant','qa-b')]);
  assert.deepEqual(decisions(r),{'qa-last-b':'retain','qa-older-b':'review','qa-unknown':'hold'});
  assert.equal(r.destructiveActions,0);
});
