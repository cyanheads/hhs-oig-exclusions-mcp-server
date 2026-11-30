/**
 * @fileoverview Date-aware §1128 program scope against the Balanced Budget Act of 1997 effective date.
 * @module tests/services/leie/authority-reference
 */
import { describe, expect, it } from 'vitest';
import { exclusionType } from '../../../src/services/leie/authority-reference.js';

const federal = 'Federal health care programs except the Federal Employees Health Benefits Program';
const prior =
  'Medicare, Medicaid, and the Maternal and Child Health Services and Social Services block grants';

describe('exclusionType scope', () => {
  it('applies the narrower pre-1997 scope through August 4, 1997', () => {
    expect(exclusionType('1128a1', '1997-08-04').scope).toBe(prior);
    expect(exclusionType('1128b4', '1990-01-01').scope).toBe(prior);
  });

  it('applies Federal health care program scope from August 5, 1997', () => {
    expect(exclusionType('1128a1', '1997-08-05').scope).toBe(federal);
    expect(exclusionType('1128B7', '2026-11-19')).toMatchObject({ code: '1128B7', scope: federal });
  });

  it('states the boundary when no effective date is known and keeps §1156 scope fixed', () => {
    expect(exclusionType('1128a1').scope).toBe(
      `From 1997-08-05: ${federal}. Before 1997-08-05: ${prior}.`,
    );
    expect(exclusionType('1156', '1990-01-01').scope).toBe(
      'Medicare and state health care programs',
    );
  });
});
