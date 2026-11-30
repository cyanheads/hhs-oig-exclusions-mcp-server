/**
 * @fileoverview LEIE query validation for US postal abbreviations.
 * @module services/leie/state
 */

const abbreviations = new Set(
  'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS FM GU MH MP PR PW VI AA AE AP'.split(
    ' ',
  ),
);

/** Check a normalized postal abbreviation, including territories and military mail. */
export function validState(value: string): boolean {
  return abbreviations.has(value);
}
