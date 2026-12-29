import { isDeepStrictEqual } from 'node:util';

// Fixed artificial fixture; no application records, SQL, I/O or runtime access.
const expected = {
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
};
export function compareGlobalQaFixture(actual) {
  try {
    const tables = Object.keys(expected).sort();
    if (!actual || !isDeepStrictEqual(Object.keys(actual).sort(), tables)) {
      return 'not-certified';
    }
    for (const table of tables) {
      const rows = actual[table];
      if (!Array.isArray(rows) || rows.length !== expected[table].length ||
          Object.keys(rows).length !== rows.length ||
          !rows.every(row => row && typeof row.id === 'string')) {
        return 'not-certified';
      }
      // Match every literal row exactly; consumed matches cannot be reused.
      const unmatched = [...rows];
      for (const row of expected[table]) {
        const index = unmatched.findIndex(candidate => isDeepStrictEqual(candidate, row));
        if (index < 0) return 'not-certified';
        unmatched.splice(index, 1);
      }
    }
    return 'equal';
  } catch {
    return 'not-certified';
  }
}
