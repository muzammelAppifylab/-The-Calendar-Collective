import {toDecimal} from '../platform/payment-providers/money';
import type {PrismaClient} from '../platform/db';
import {sha256Hex} from '../platform/auth/encoding';
import {hostNameFor, ownerAddress} from './owner-address';
import {sendNotice} from './booking-notices';

/**
 * Staff ask the site owner for a price: on the built-in payments only the owner can add one, in the dashboard where they
 * manage this site (docs/agent/payments.md: a live site cannot create prices). It goes to the address the owner saved,
 * never to one from the request, and what was typed is a value the platform fills in and escapes.
 */
export async function askOwnerForPrice(
  db: PrismaClient,
  from: {id: number; name: string | null | undefined},
  price: {name: string; amountMinor: number; currency: string; note: string}
): Promise<'sent' | 'no_email' | 'not_sent'> {
  const to = await ownerAddress(db);
  if (!to) return 'no_email';
  const amount = `${toDecimal(price.amountMinor, price.currency)} ${price.currency}`;
  try {
    await sendNotice({
      to,
      subject: 'A new price is needed: {{price}}',
      // The same request again on the same day: one email.
      key: `price-ask-${from.id}-${(await sha256Hex(JSON.stringify([price.name, amount, price.note]))).slice(0, 16)}-${new Date().toISOString().slice(0, 10)}`,
      text: [
        '{{asker}} asks you for a price on your booking site.',
        'Name: {{price}}\nAmount: {{amount}}',
        ...(price.note ? ['{{note}}'] : []),
        'Only you can do that. Open the dashboard where you manage this site: Payments, then Products, then Add product, and choose One-time. It then shows in every service, under Payment. A price never changes its amount: for a new amount, add a new price, then archive the old one.',
      ].join('\n\n'),
      template: {ref: 'price-ask', variables: {asker: hostNameFor(from.name) ?? 'Somebody on your team', price: price.name, amount, ...(price.note ? {note: price.note} : {})}},
    });
    return 'sent';
  } catch (error) {
    console.warn(`[payments] price request: ${(error as Error).message}`);
    return 'not_sent';
  }
}
