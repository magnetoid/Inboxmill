import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { csvCell, exportContacts } from "@/lib/contacts/export";
import { setStatus, setTags } from "@/lib/contacts/service";

async function collect(filter: Parameters<typeof exportContacts>[0], batch?: number) {
  let out = "";
  for await (const chunk of exportContacts(filter, { batch })) out += chunk;
  return out;
}

describe("contact export", () => {
  beforeEach(resetDb);

  it("guards cells a spreadsheet would run as a formula, and quotes what needs it", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@x")).toBe("'@x");
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(null)).toBe("");
  });

  it("writes every contact with tags and custom fields, in batches, and only those a filter keeps", async () => {
    const a = await makeContact({ email: "a@example.com", firstName: "Ann", fields: { plan: "pro" } });
    const b = await makeContact({ email: "b@example.com", fields: { city: "Cork" } });
    await setStatus(b.id, "unsubscribed");
    await makeContact({ email: "c@example.com" });
    await setTags(a.id, ["vip", "tea"]);

    const csv = await collect(null, 2);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("email,first_name,last_name,status,phone,sms_consent,whatsapp_consent,tags,created_at,city,plan");
    expect(lines).toHaveLength(4);
    const ann = lines.find((l) => l.startsWith("a@example.com"))!;
    expect(ann).toMatch(/^a@example\.com,Ann,[^,]*,subscribed,,no,no,tea; vip,\d{4}-\d\d-\d\dT[^,]+,,pro$/);
    expect(lines.find((l) => l.startsWith("b@example.com"))).toContain(",unsubscribed,");

    const vip = await collect({ version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] });
    expect(vip.trimEnd().split("\r\n").slice(1).map((l) => l.split(",")[0])).toEqual(["a@example.com"]);
  });
});
