/**
 * @file Formats one stored fault as a table row, from what the report carries.
 */
import type { FaultCode } from './runtime.ts';

/**
 * The two-byte DTC from F_HEX_CODE as four hex digits ("27-C3-22" -> "27C3").
 * @param v - a byte array or a string
 * @returns '' when absent
 */
export function hexDigits(v: unknown): string {
  if (v == null || v === '') return '';
  const text = Array.isArray(v)
    ? v.map((b) => (Number(b) & 0xff).toString(16).padStart(2, '0')).join('')
    : String(v);
  return text
    .trim()
    .toUpperCase()
    .replace(/^0X/, '')
    .replace(/[^0-9A-F]/g, '')
    .slice(0, 4);
}

/**
 * The DTC a fault text starts with, or ''.
 * @param text - F_ORT_TEXT
 * @returns
 */
export function leadingCode(text: unknown): string {
  const m = /^([0-9A-F]{3,5})\b/i.exec(String(text || '').trim());
  return m ? (m[1] as string).toUpperCase() : '';
}

/**
 * A fault's code: the hex DTC, else the text's leading code, else the location number.
 * @param c
 * @returns '' when there is none
 */
export function faultCode(c: FaultCode): string {
  const hex = hexDigits(c.F_HEX_CODE);
  if (hex) return hex;
  const lead = leadingCode(c.F_ORT_TEXT);
  if (lead) return lead;
  const nr = c.F_ORT_NR;
  if (nr != null && String(nr).trim() !== '') return String(nr).trim();
  return '';
}

/**
 * The fault text, minus a leading code equal to `code`.
 * @param c
 * @param code - what faultCode returned
 * @returns
 */
export function faultText(c: FaultCode, code: string): string {
  const text = String(c.F_ORT_TEXT || '').trim();
  const lead = leadingCode(text);
  if (lead && lead === code) return text.slice(lead.length).trim();
  return text;
}

/**
 * How often the fault occurred: F_HFK, else F_LZ.
 * @param c
 * @returns
 */
export function faultCount(c: FaultCode): string {
  const n = c.F_HFK ?? c.F_LZ;
  return n == null || n === '' ? '' : String(n);
}

/**
 * Whether the fault is present now, from the German or English status text.
 * @param c
 * @returns 'present', 'stored', or '' when unknown
 */
export function faultState(c: FaultCode): string {
  const vt = String(c.F_VORHANDEN_TEXT || '').toLowerCase();
  if (!vt) return '';
  const says = /momentan vorhanden|currently present/.test(vt);
  const denies = /nicht vorhanden|not (currently )?present/.test(vt);
  return says && !denies ? 'present' : 'stored';
}

/** A fault reduced to what a table row shows. */
export interface FaultRow {
  code: string;
  text: string;
  count: string;
  state: string;
}

/**
 * One fault as a table row.
 * @param c
 * @returns
 */
export function faultRow(c: FaultCode): FaultRow {
  const code = faultCode(c);
  return {
    code,
    text: faultText(c, code),
    count: faultCount(c),
    state: faultState(c),
  };
}
