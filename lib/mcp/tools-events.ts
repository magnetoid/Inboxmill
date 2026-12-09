import { z } from "zod";
import { eventsOf, KEEP_DAYS, trackEvent } from "@/lib/events/custom";
import { getContact } from "@/lib/contacts/service";
import { idArg, tool, ToolError } from "./tool";

export const eventTools = [
  tool({
    name: "track_event",
    title: "Record an event about a contact",
    description:
      `Records something a person did elsewhere, such as "Started trial" or "Viewed pricing", with optional properties. ` +
      `It shows on the contact and goes to webhook addresses that want it. An address that is not a contact yet is kept with the event and joined when the contact is added; no contact is created. Kept ${KEEP_DAYS} days.`,
    access: "prepare",
    input: {
      email: z.string().trim().max(320),
      name: z.string().trim().min(1).max(100).describe('What happened, for example "Started trial".'),
      properties: z.record(z.string().max(100), z.unknown()).optional().describe("Details, as a flat object. At most 8 KB."),
      occurred_at: z.string().max(40).optional().describe("When it happened, with a time zone, for example 2027-03-01T09:00:00Z. Default: now."),
    },
    summary: (a) => `"${a.name.slice(0, 60)}"`,
    async run(a, key) {
      const at = a.occurred_at ? new Date(a.occurred_at) : undefined;
      if (a.occurred_at && (Number.isNaN(at!.getTime()) || !/(Z|[+-]\d\d:?\d\d)$/.test(a.occurred_at))) throw new ToolError("occurred_at must be a date and time with a time zone, for example 2027-03-01T09:00:00Z.");
      const r = await trackEvent({ email: a.email, name: a.name, properties: a.properties, occurredAt: at, keyId: key.id });
      if (!r.ok) throw new ToolError(r.error);
      return r.event;
    },
  }),
  tool({
    name: "list_contact_events",
    title: "A contact's events",
    description: "The latest 50 events recorded about one contact through track_event, newest first.",
    access: "read",
    input: { id: idArg("contact") },
    summary: (a) => `contact ${a.id}`,
    async run(a) {
      if (!(await getContact(a.id))) throw new ToolError("No contact with that id.");
      return { events: (await eventsOf(a.id)).map((e) => ({ id: e.id, name: e.name, properties: e.properties, occurred_at: e.occurredAt.toISOString() })) };
    },
  }),
];
