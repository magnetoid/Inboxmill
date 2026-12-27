export type Boxes = { sms: boolean; whatsapp: boolean };

const plain = (number: string) => number.replace(/[\s().-]/g, "").replace(/^00/, "+");

/**
 * The boxes after the number in the dialog went `from` one text `to` another; null leaves them as they are. They speak of one number:
 * another one starts with none ticked, and back at the number the person agreed for they say again what is known.
 */
export function boxesFor(contact: { phone: string | null; sms: string | null; whatsapp: string | null }, from: string, to: string): Boxes | null {
  // Without a number from before, a tick can only be for the one being typed.
  if (!contact.phone || plain(from) === plain(to)) return null;
  const back = plain(to) === contact.phone;
  return { sms: back && !!contact.sms, whatsapp: back && !!contact.whatsapp };
}
