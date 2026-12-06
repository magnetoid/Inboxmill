import { describe, expect, it } from "vitest";
import { describeFilter } from "@/lib/contacts/filter-types";
import { personalFields } from "@/lib/email/merge";

describe("what the owner is shown before approving", () => {
  it("says a filter in words", () => {
    expect(describeFilter(null)).toBe("Everyone subscribed");
    expect(
      describeFilter({
        version: 1,
        match: "all",
        conditions: [
          { type: "tag", op: "has", tag: "vip" },
          { type: "field", field: "country", op: "equals", value: "IE" },
          { version: 1, match: "any", conditions: [{ type: "tag", op: "has_not", tag: "staff" }, { type: "field", field: "city", op: "is_set" }] },
        ],
      }),
    ).toBe('Subscribed people who match all of: has the tag "vip"; country is "IE"; (any of: does not have the tag "staff"; city is filled in)');
    expect(describeFilter({ version: 1, match: "all", conditions: [] })).toBe("Everyone subscribed");
  });

  it("lists the personal fields an email uses, and which sit inside links", () => {
    const html = '<p>Hi {{first_name|there}} {{ fields.note }}</p><a href="https://{{fields.u}}/x">Go</a><a href="{{unsubscribe_url}}">Stop</a>';
    expect(personalFields("For {{last_name}}", html)).toEqual({ used: ["fields.note", "fields.u", "first_name", "last_name"], inLinks: ["fields.u"] });
    expect(personalFields("Plain", "<p>Plain</p>")).toEqual({ used: [], inLinks: [] });
  });
});
