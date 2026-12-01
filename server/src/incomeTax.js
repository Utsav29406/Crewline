/**
 * Monthly income tax (TDS on salary, section 192) under the new tax regime, the default for salaried people.
 *
 * Figures from the Union Budget 2025 (FY 2025-26 onwards): standard deduction ₹75,000; slabs of ₹4 lakh at
 * 0/5/10/15/20/25/30%; a rebate (section 87A) that brings tax to nil up to ₹12 lakh of taxable income, with
 * marginal relief just above it; then 4% health and education cess. Without a PAN, section 206AA asks for at least
 * 20%. If a later budget changes these, this file is the one place to update.
 */
export const STANDARD_DEDUCTION = 75_000;
export const SLABS = [
  [400_000, 0], [800_000, 0.05], [1_200_000, 0.1], [1_600_000, 0.15], [2_000_000, 0.2], [2_400_000, 0.25], [Infinity, 0.3],
];
export const REBATE_LIMIT = 1_200_000;
export const CESS = 0.04;
export const NO_PAN_RATE = 0.2;

/** Tax for a whole year on `taxable` income (after the standard deduction), cess included. */
export function annualTax(taxable, hasPan = true) {
  if (!(taxable > 0)) return 0;
  let tax = 0;
  let floor = 0;
  for (const [top, rate] of SLABS) {
    if (taxable > floor) tax += (Math.min(taxable, top) - floor) * rate;
    floor = top;
  }
  if (taxable <= REBATE_LIMIT) tax = 0;
  else tax = Math.min(tax, taxable - REBATE_LIMIT); // marginal relief: never more tax than income above the limit
  tax *= 1 + CESS;
  if (!hasPan && tax > 0) tax = Math.max(tax, taxable * NO_PAN_RATE);
  return Math.round(tax);
}

/** "2026-11" → the financial year's first month, "2026-04", and how many months are left including this one. */
export function financialYear(month) {
  const [y, m] = month.split('-').map(Number);
  const startYear = m >= 4 ? y : y - 1;
  const index = m >= 4 ? m - 4 : m + 8; // April = 0 … March = 11
  return { start: `${startYear}-04`, monthsLeft: 12 - index };
}

/**
 * This month's TDS: tax on the year's expected income (paid so far + this month + the rest of the year at the
 * current salary), less what was already deducted, spread evenly over the months left.
 */
export function monthlyTds({ month, incomeSoFar = 0, tdsSoFar = 0, thisMonth = 0, monthlySalary = 0, hasPan = true }) {
  const { monthsLeft } = financialYear(month);
  const expected = incomeSoFar + thisMonth + monthlySalary * (monthsLeft - 1);
  const tax = annualTax(Math.max(expected - STANDARD_DEDUCTION, 0), hasPan);
  return Math.max(Math.round((tax - tdsSoFar) / monthsLeft), 0);
}
