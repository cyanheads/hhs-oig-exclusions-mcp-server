/**
 * @fileoverview Characterization, folding, alias splitting, and linear-time bounds for name normalization.
 * @module tests/services/leie/normalize-name
 */

import { describe, expect, it } from 'vitest';
import {
  entityNameTokens,
  entityVariantKey,
  fillsEntityField,
  joinedInitials,
  normalizeName,
  splitEntityAliases,
  splitGivenName,
} from '../../../src/services/leie/normalize-name.js';

describe('characterization of existing name normalization', () => {
  it('preserves NFKD diacritics, punctuation, courtesy titles, suffixes, and widths', () => {
    expect(normalizeName('Müller', 'last')).toBe('MULLER');
    expect(normalizeName('Peña', 'last')).toBe('PENA');
    expect(normalizeName('İstanbul', 'last')).toBe('ISTANBUL');
    expect(normalizeName('Jean-Luc', 'first')).toBe('JEAN LUC');
    expect(normalizeName('St. Clair', 'last')).toBe('ST CLAIR');
    expect(normalizeName("O'Brien", 'last')).toBe('OBRIEN');
    expect(normalizeName('O‘Brien', 'last')).toBe('OBRIEN');
    expect(normalizeName('O’Brien', 'last')).toBe('OBRIEN');
    expect(normalizeName('OʼBrien', 'last')).toBe('OBRIEN');
    expect(normalizeName('Dr. Robert Jr.', 'first')).toBe('ROBERT');
    expect(normalizeName('Smith III', 'last')).toBe('SMITH');
    expect(normalizeName('A'.repeat(25), 'last')).toBe('A'.repeat(20));
    expect(normalizeName('A'.repeat(20), 'first')).toBe('A'.repeat(15));
    expect(normalizeName('A'.repeat(20), 'middle')).toBe('A'.repeat(15));
    expect(normalizeName('A'.repeat(35), 'entity')).toBe('A'.repeat(30));
  });

  it('preserves entity designation stripping, leading THE, ampersands, and variant keys', () => {
    expect(normalizeName('The Sunrise Care, Inc.', 'entity')).toBe('SUNRISE CARE');
    expect(normalizeName('Inc.', 'entity')).toBe('');
    expect(normalizeName('The Inc.', 'entity')).toBe('THE');
    expect(normalizeName('A and B Health LLC', 'entity')).toBe('A & B HEALTH');
    expect(entityNameTokens('The Sunrise Care, Inc.')).toBe('SUNRISE CARE INC');
    expect(entityVariantKey('S.H.E. Health & Care LLC')).toBe('SHE HEALTH CARE');
    expect(joinedInitials('J R')).toBe('JR');
    expect(splitGivenName('Dr. Mary Anne Jr.')).toEqual({ first: 'MARY', middle: 'ANNE' });
    expect(fillsEntityField('A'.repeat(29))).toBe(false);
    expect(fillsEntityField('A'.repeat(30))).toBe(true);
  });
});

describe('non-NFKD Latin letters and apostrophe variants (#45)', () => {
  it('folds all mapped non-NFKD Latin letters in both cases and accented precomposed forms', () => {
    expect(normalizeName('Đỗ', 'last')).toBe('DO');
    expect(normalizeName('đỗ', 'last')).toBe('DO');
    expect(normalizeName('Ðan', 'last')).toBe('DAN');
    expect(normalizeName('ðan', 'last')).toBe('DAN');
    expect(normalizeName('Łukasz', 'first')).toBe('LUKASZ');
    expect(normalizeName('łukasz', 'first')).toBe('LUKASZ');
    expect(normalizeName('Østergaard', 'last')).toBe('OSTERGAARD');
    expect(normalizeName('Sørensen', 'last')).toBe('SORENSEN');
    expect(normalizeName('Ǿst', 'last')).toBe('OST');
    expect(normalizeName('ǿst', 'last')).toBe('OST');
    expect(normalizeName('Strauß', 'last')).toBe('STRAUSS');
    expect(normalizeName('STRAUẞ', 'last')).toBe('STRAUSS');
    expect(normalizeName('Ægir', 'first')).toBe('AEGIR');
    expect(normalizeName('ægir', 'first')).toBe('AEGIR');
    expect(normalizeName('Ǽgir', 'first')).toBe('AEGIR');
    expect(normalizeName('ǽgir', 'first')).toBe('AEGIR');
    expect(normalizeName('Œuvre', 'entity')).toBe('OEUVRE');
    expect(normalizeName('Cœur', 'last')).toBe('COEUR');
    expect(normalizeName('Þór', 'first')).toBe('THOR');
    expect(normalizeName('þór', 'first')).toBe('THOR');
    expect(normalizeName('Diyarbakır', 'last')).toBe('DIYARBAKIR');
    expect(normalizeName('Ħal', 'last')).toBe('HAL');
    expect(normalizeName('ħal', 'last')).toBe('HAL');
    expect(normalizeName('Ŧest', 'last')).toBe('TEST');
    expect(normalizeName('ŧest', 'last')).toBe('TEST');
  });

  it('folds all apostrophe variants cleanly for individuals and entities', () => {
    for (const mark of ["'", '‘', '’', 'ʼ', '`', '´', 'ʻ', 'ʽ', '′', '＇', '｀']) {
      expect(
        normalizeName(`O${mark}Brien`, 'last'),
        `mark U+${mark.codePointAt(0)?.toString(16)}`,
      ).toBe('OBRIEN');
      expect(
        normalizeName(`O${mark}Brien Care Inc`, 'entity'),
        `entity mark U+${mark.codePointAt(0)?.toString(16)}`,
      ).toBe('OBRIEN CARE');
    }
  });
});

describe('business alias splitting (#44)', () => {
  it('recognizes punctuated and spaced markers only at word boundaries (#51)', () => {
    for (const marker of [
      'DBA.',
      'd/b/a.',
      '"dba"',
      '[dba',
      '—dba',
      '.dba',
      '“a.k.a.”',
      'D / B / A',
      'A/ K /A',
      'F /K/ A',
      'N\t/\nK / A',
      'T / A',
      '«doing business as»',
      '—now known as—',
      '【formerly known as】',
      '[also known as]',
      '…trading as…',
      '_fka_',
      '🌐nka🌐',
    ]) {
      const sides = splitEntityAliases(`Origin ${marker} Target`);
      expect(
        sides.map((side) => normalizeName(side, 'entity')),
        marker,
      ).toEqual(['ORIGIN', 'TARGET']);
    }
    for (const value of [
      'Adba',
      'Akane',
      'Édba',
      '7dba',
      'dba７',
      'dba\u0301x',
      'e\u0301dba',
      '𐐀aka',
      'fka北',
      'X.D.B.A.Y.',
      'A.K.A.N.E.',
      'D.B.A.C. Health',
      'X.D.B.A.',
      'E\u0301.D.B.A.',
      'D.B.A.𐐀.',
      't.a.',
      'T A',
      'TA',
      'D & B & A',
    ]) {
      expect(splitEntityAliases(value), value).toEqual([]);
    }
  });

  it('splits all supported standalone alias markers and preserves non-markers', () => {
    expect(splitEntityAliases('ABRH Care Inc dba Sunrise Home Health')).toEqual([
      'ABRH Care Inc ',
      ' Sunrise Home Health',
    ]);
    expect(splitEntityAliases('Foo, Inc., d/b/a: Bar')).toEqual(['Foo, Inc., ', ': Bar']);
    expect(splitEntityAliases('Foo (d.b.a. Bar)')).toEqual(['Foo (', ' Bar)']);
    expect(splitEntityAliases('Foo d. b. a. Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo d b a Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo a.k.a. Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo a/k/a Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo f/k/a Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo n/k/a Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo t/a Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo doing business as Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo also known as Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo formerly known as Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo now known as Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('Foo trading as Bar')).toEqual(['Foo ', ' Bar']);
    expect(splitEntityAliases('A Corp dba B LLC fka C Inc')).toEqual([
      'A Corp ',
      ' B LLC ',
      ' C Inc',
    ]);
    expect(splitEntityAliases('DBA RED CROSS HOME CARE, INC')).toEqual([
      '',
      ' RED CROSS HOME CARE, INC',
    ]);
    expect(splitEntityAliases('Adba Care')).toEqual([]);
    expect(splitEntityAliases('Akane Health')).toEqual([]);
    expect(splitEntityAliases('HAKANSON CARE')).toEqual([]);
    expect(splitEntityAliases('WOUND HEALING ASSOCIATES OF TA')).toEqual([]);
    expect(splitEntityAliases('Foo (Bar)')).toEqual([]);
    expect(splitEntityAliases('Foo t a Bar')).toEqual([]);
    expect(splitEntityAliases('Foo t.a. Bar')).toEqual([]);
  });
});

describe('linear-time scaling bounds', () => {
  function threadCpuMicros(fn: () => void): number {
    const start = process.threadCpuUsage();
    fn();
    const delta = process.threadCpuUsage(start);
    return delta.user + delta.system;
  }

  function assertLinearScaling(
    run: (input: string) => void,
    buildInput: (size: number) => string,
    sizes: readonly [number, ...number[]] = [
      5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000,
    ],
  ) {
    const [baseSize, ...largerSizes] = sizes;
    const baseInput = buildInput(baseSize);
    const maxCpuMicros = 2_000_000;
    const baseRepeats = 8;

    // Warm up JIT before timing.
    run(baseInput);

    for (const size of largerSizes) {
      const largeInput = buildInput(size);
      const ratios: number[] = [];
      let minLargeMicros = Number.POSITIVE_INFINITY;
      for (let trial = 0; trial < 5; trial++) {
        const baseBatch = threadCpuMicros(() => {
          for (let r = 0; r < baseRepeats; r++) run(baseInput);
        });
        const largeMicros = threadCpuMicros(() => {
          run(largeInput);
        });
        expect(largeMicros).toBeLessThan(maxCpuMicros);
        minLargeMicros = Math.min(minLargeMicros, largeMicros);
        const baseAvg = Math.max(baseBatch / baseRepeats, 1);
        ratios.push(largeMicros / baseAvg);
      }
      expect(minLargeMicros).toBeLessThan(maxCpuMicros);
      expect(Math.min(...ratios)).toBeLessThan(256);
    }
  }

  it('keeps splitEntityAliases linear across 64x input growth', () => {
    const shapes: Array<(size: number) => string> = [
      (size) => 'a dba (d.b.a. '.repeat(Math.ceil(size / 14)).slice(0, size),
      (size) => `d${' '.repeat(size)} / b / a`,
      (size) => `t /${' '.repeat(size)}!a`,
      (size) => `a.${' '.repeat(size)}k.a.z`,
      (size) => `doing business${' '.repeat(size)}!as`,
      (size) => 'D / B / A—'.repeat(Math.ceil(size / 10)).slice(0, size),
      (size) => `${'('.repeat(size / 2)}dba${')'.repeat(size / 2)}`,
      (size) => `${'§1 x'.repeat(Math.ceil(size / 4)).slice(0, size)}\ny`,
      (size) => '  \r\n'.repeat(Math.ceil(size / 4)).slice(0, size),
    ];
    for (const buildInput of shapes) {
      assertLinearScaling((input) => {
        splitEntityAliases(input);
      }, buildInput);
    }
  }, 0);

  it('keeps normalizeName folding linear across 64x input growth', () => {
    const shapes: Array<(size: number) => string> = [
      (size) => `a${'\u0301\u0327\u0308\u0316'.repeat(Math.ceil(size / 4)).slice(0, size)}`,
      (size) => `${'§1 x'.repeat(Math.ceil(size / 4)).slice(0, size)}\ny`,
      (size) => '  \r\n'.repeat(Math.ceil(size / 4)).slice(0, size),
      (size) => 'ĐßØÆŒÞı´`'.repeat(Math.ceil(size / 9)).slice(0, size),
    ];
    for (const buildInput of shapes) {
      assertLinearScaling((input) => {
        normalizeName(input, 'entity');
      }, buildInput);
    }
  }, 0);
});
