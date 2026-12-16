import { Decimal } from "decimal.js";

/** Display only: retain decimal precision without converting money to Number.
 * Whole amounts show without ".00" (owner request, 16 December 2026: "862729.00" reads as 862,729);
 * an amount with paisa keeps them, so nothing is hidden or rounded away. */
export function decimalDisplay(
  value: string | number | null | undefined,
  places = 2,
): string {
  if (value === null || value === undefined || value === "")
    return "Not entered";
  try {
    const decimal = new Decimal(value);
    if (!decimal.isFinite()) return "Not available";
    const [signed, fraction] = decimal
      .toFixed(places, Decimal.ROUND_HALF_UP)
      .split(".");
    const whole = /^-0+$/.test(signed) && (!fraction || /^0+$/.test(fraction)) ? "0" : signed;
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined || /^0+$/.test(fraction) ? "" : `.${fraction}`}`;
  } catch {
    return "Not available";
  }
}

export const money = (value: string | number | null | undefined) =>
  decimalDisplay(value, 2);

/** Whole-rupee presentation for Management portfolios; stored values remain exact. */
export const wholeMoney = (value: string | number | null | undefined) =>
  decimalDisplay(value, 0);
