import { upsertContact } from "@/lib/contacts/service";

let n = 0;
export async function makeContact(overrides: Partial<Parameters<typeof upsertContact>[0]> = {}) {
  n += 1;
  const { contact } = await upsertContact({ email: `person${n}@example.com`, firstName: `Person${n}`, ...overrides });
  return contact;
}

export async function makeContacts(count: number) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(await makeContact());
  return out;
}
