/**
 * Bookings a host approves first, and clients who offer several times (docs/API.md "Requests"). Browser-safe and pure:
 * the booking page uses it for its words, the server decides with it.
 */

/** When a booking waits for its host: never, always, when it starts soon, or when the address is a free mail address. */
export const APPROVAL_RULES = ['OFF', 'ALWAYS', 'SHORT_NOTICE', 'FREE_EMAIL'] as const;
export type ApprovalRule = (typeof APPROVAL_RULES)[number];

/** Mail companies that give anyone an address: one of these says nothing about where a person works. */
const FREE_MAIL = new Set([
  'aol.com',
  'fastmail.com',
  'gmail.com',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'googlemail.com',
  'hey.com',
  'hotmail.com',
  'icloud.com',
  'inbox.com',
  'live.com',
  'mac.com',
  'mail.com',
  'mail.ru',
  'me.com',
  'msn.com',
  'naver.com',
  'outlook.com',
  'pm.me',
  'proton.me',
  'protonmail.com',
  'qq.com',
  'rediffmail.com',
  'rocketmail.com',
  'tuta.com',
  'tutanota.com',
  'web.de',
  'yahoo.com',
  'yandex.com',
  'yandex.ru',
  'ymail.com',
  'zoho.com',
  '126.com',
  '163.com',
]);
/** The country versions of the big ones: `yahoo.co.uk`, `hotmail.fr`, `outlook.com.br`. */
const FREE_MAIL_RE = /^(?:yahoo|hotmail|outlook|live)\.(?:[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

export function isFreeMail(email: string | null | undefined): boolean {
  const domain = email?.slice(email.lastIndexOf('@') + 1).trim().toLowerCase() ?? '';
  return FREE_MAIL.has(domain) || FREE_MAIL_RE.test(domain);
}

export interface ApprovalService {
  approval: ApprovalRule;
  approvalNoticeMin: number;
  /** A paid service is confirmed by its payment: nobody is asked to pay for a booking that may be refused. */
  paid: boolean;
  /** Paid online, but only once its host said yes (`approve_then_pay`): it always waits. */
  approveThenPay?: boolean;
}

/** Whether a booking of this service waits for its host. `offers`: how many times the client offered. */
export function needsApproval(s: ApprovalService, b: {start: Date; now: Date; email: string | null; offers: number}): boolean {
  if (s.paid) return s.approveThenPay === true;
  if (b.offers > 1 || s.approval === 'ALWAYS') return true;
  if (s.approval === 'SHORT_NOTICE') return b.start.getTime() - b.now.getTime() < s.approvalNoticeMin * 60_000;
  // An account without an address (the site owner's own) says nothing either.
  if (s.approval === 'FREE_EMAIL') return !b.email || isFreeMail(b.email);
  return false;
}
