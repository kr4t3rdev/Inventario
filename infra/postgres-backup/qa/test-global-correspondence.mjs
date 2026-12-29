import assert from 'node:assert/strict';
import test from 'node:test';
import { compareGlobalQaFixture } from './global-correspondence.fixture.mjs';

// Independent literal oracle for this fictional model, not the application schema.
const sample = () => ({
  tenants: [{id:'T-A'}, {id:'T-B'}],
  companies: [{id:'E-A1',tenant:'T-A'}, {id:'E-A2',tenant:'T-A'}, {id:'E-B1',tenant:'T-B'}],
  products: [{id:'P-A1',company:'E-A1'}, {id:'P-A2',company:'E-A2'}, {id:'P-B1',company:'E-B1'}],
  stock: [{id:'S-A1',product:'P-A1',units:7}, {id:'S-A2',product:'P-A2',units:4}, {id:'S-B1',product:'P-B1',units:9}],
  sales: [{id:'V-A1',company:'E-A1',currency:'USD',cents:2500}, {id:'V-B1',company:'E-B1',currency:'USD',cents:3300}],
  saleLines: [{id:'L-A1',sale:'V-A1',product:'P-A1',units:2,unitCents:1250}, {id:'L-B1',sale:'V-B1',product:'P-B1',units:1,unitCents:3300}],
  journals: [{id:'J-A1',sale:'V-A1',company:'E-A1'}, {id:'J-B1',sale:'V-B1',company:'E-B1'}],
  journalLines: [
    {id:'JL-A1-D',journal:'J-A1',debit:2500,credit:0}, {id:'JL-A1-C',journal:'J-A1',debit:0,credit:2500},
    {id:'JL-B1-D',journal:'J-B1',debit:3300,credit:0}, {id:'JL-B1-C',journal:'J-B1',debit:0,credit:3300},
  ],
});
test('all 21 literal rows must match', () => {
  const input = sample();
  assert.equal(Object.values(input).flat().length, 21);
  assert.equal(compareGlobalQaFixture(input), 'equal');
  assert.deepEqual(input, sample());
});
test('row order is immaterial', () => {
  const input = sample();
  for (const rows of Object.values(input)) rows.reverse();
  assert.equal(compareGlobalQaFixture(input), 'equal');
});
test('any changed relationship is not certified', () => {
  const input = sample();
  input.companies[0].tenant = 'T-B';
  assert.equal(compareGlobalQaFixture(input), 'not-certified');
});
test('numbers cannot be changed or coerced', () => {
  const input = sample();
  input.stock[0].units = '7';
  assert.equal(compareGlobalQaFixture(input), 'not-certified');
  input.stock[0].units = 8;
  assert.equal(compareGlobalQaFixture(input), 'not-certified');
  const amounts = sample();
  amounts.sales[0].cents = 2501;
  assert.equal(compareGlobalQaFixture(amounts), 'not-certified');
});
test('missing, additional and duplicate rows are not certified', () => {
  const missing = sample();
  missing.stock.pop();
  assert.equal(compareGlobalQaFixture(missing), 'not-certified');
  const extra = sample();
  extra.stock.push({id:'S-X',product:'P-A1',units:3});
  assert.equal(compareGlobalQaFixture(extra), 'not-certified');
  const duplicate = sample();
  duplicate.stock[2] = duplicate.stock[0];
  assert.equal(compareGlobalQaFixture(duplicate), 'not-certified');
});
test('malformed or out-of-sample table sets are not certified', () => {
  assert.equal(compareGlobalQaFixture(null), 'not-certified');
  const missing = sample();
  delete missing.tenants;
  assert.equal(compareGlobalQaFixture(missing), 'not-certified');
  const extra = sample();
  extra.unknown = [];
  assert.equal(compareGlobalQaFixture(extra), 'not-certified');
  const malformed = sample();
  malformed.stock = {};
  assert.equal(compareGlobalQaFixture(malformed), 'not-certified');
});
