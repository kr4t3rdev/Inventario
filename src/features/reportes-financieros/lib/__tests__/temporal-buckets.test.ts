import { describe, expect, it } from 'vitest';
import { bucketTemporalOccurrences } from '../temporal-buckets';

const dates = (...iso: string[]) => iso.map((value) => new Date(value));

describe('buckets de ocurrencias por calendario civil', () => {
  it('aplica inicio inclusivo y fin exclusivo en la zona del informe', () => {
    const result = bucketTemporalOccurrences(dates(
      '2026-12-01T04:59:59.999Z',
      '2026-12-01T05:00:00.000Z',
      '2026-12-02T01:30:00.000Z',
      '2026-12-02T04:59:59.999Z',
      '2026-12-02T05:00:00.000Z',
    ), 'America/New_York', '2026-12-01', '2026-12-02');

    expect(result.days).toEqual([{ date: '2026-12-01', count: 3 }]);
    expect(result.hours[0]).toBe(1);
    expect(result.hours[20]).toBe(1);
    expect(result.hours[23]).toBe(1);
    expect(result.weekdayHours[2]).toEqual(result.hours); // martes, domingo=0
    expect(result.total).toBe(3);
  });

  it('no depende de la hora local del proceso y permite cambio de día/año', () => {
    const result = bucketTemporalOccurrences(
      dates('2026-12-31T15:00:00.000Z'),
      'Asia/Tokyo', '2027-01-01', '2027-01-02',
    );
    expect(result.days).toEqual([{ date: '2027-01-01', count: 1 }]);
    expect(result.hours[0]).toBe(1);
    expect(result.weekdayHours[5][0]).toBe(1);
  });

  it('conserva las dos ocurrencias de la hora repetida por DST sin duplicarlas', () => {
    const result = bucketTemporalOccurrences(dates(
      '2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z',
    ), 'America/New_York', '2026-11-01', '2026-11-02');

    expect(result.total).toBe(2);
    expect(result.hours[1]).toBe(2);
    expect(result.weekdayHours[0][1]).toBe(2);
    expect(result.days).toEqual([{ date: '2026-11-01', count: 2 }]);
  });

  it('respeta día DST corto y fecha civil ordenada aunque los eventos no lo estén', () => {
    const result = bucketTemporalOccurrences(dates(
      '2026-03-09T04:00:00Z', // 09-mar 00:00, excluido
      '2026-03-08T07:00:00Z', // 08-mar 03:00
      '2026-03-07T22:00:00Z', // 07-mar 17:00
      '2026-03-08T06:59:59.999Z', // 08-mar 01:59
    ), 'America/New_York', '2026-03-07', '2026-03-09');

    expect(result.days).toEqual([
      { date: '2026-03-07', count: 1 }, { date: '2026-03-08', count: 2 },
    ]);
    expect(result.hours[2]).toBe(0);
    expect(result.hours[3]).toBe(1);
    expect(result.hours.reduce((sum, count) => sum + count, 0)).toBe(result.total);
    expect(result.weekdayHours.flat().reduce((sum, count) => sum + count, 0)).toBe(3);
  });

  it('distingue ausencia de ocurrencias sin afirmar qué días abrieron', () => {
    const result = bucketTemporalOccurrences([], 'UTC', '2026-02-01', '2026-03-01');
    expect(result.days).toEqual([]);
    expect(result.hours).toEqual(Array(24).fill(0));
    expect(result.weekdayHours).toEqual(Array.from({ length: 7 }, () => Array(24).fill(0)));
    expect(result.total).toBe(0);
  });

  it.each([
    ['2026-02-30', '2026-03-01'],
    ['2026-01-01', '2026-01-01'],
    ['2026-02-01', '2026-01-01'],
    ['2026-1-01', '2026-02-01'],
  ])('rechaza rango civil inválido %s–%s', (start, end) => {
    expect(() => bucketTemporalOccurrences([], 'UTC', start, end)).toThrow(RangeError);
  });

  it('acepta bisiesto documentado y rechaza una zona implícita', () => {
    const result = bucketTemporalOccurrences(dates('2028-02-29T23:00Z'), 'UTC', '2028-02-29', '2028-03-01');
    expect(result.days).toEqual([{ date: '2028-02-29', count: 1 }]);
    expect(() => bucketTemporalOccurrences([], '', '2026-01-01', '2026-01-02')).toThrow(RangeError);
  });

  it('rechaza zona inválida e instante inválido incluso sin ocurrencias elegibles', () => {
    expect(() => bucketTemporalOccurrences([], 'Bogus/Zone', '2026-01-01', '2026-01-02')).toThrow(RangeError);
    expect(() => bucketTemporalOccurrences(dates('invalid'), 'UTC', '2026-01-01', '2026-01-02')).toThrow(RangeError);
  });
});
