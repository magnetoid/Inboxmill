import { describe, expect, test } from "vitest";
import { watchFields, type Field } from "@/components/watch-fields";

/** As much of a field as the watch looks at. */
const input = (value: string, more: Partial<{ type: string; checked: boolean; form: unknown; isConnected: boolean }> = {}) => ({ type: "text", value, checked: false, form: {}, isConnected: true, ...more });
type Fake = ReturnType<typeof input>;
const as = (f: Fake) => f as unknown as Field;
function type(w: ReturnType<typeof watchFields>, f: Fake, value: string) {
  w.seen(as(f));
  f.value = value;
  w.typed(as(f));
}

describe("a dialog about to be closed", () => {
  test("has nothing to lose when it was only looked at", () => {
    const w = watchFields();
    w.seen(as(input("a")));
    expect(w.changed()).toBe(false);
  });
  test("has something to lose after typing, and not once it is put back", () => {
    const w = watchFields();
    const f = input("a");
    type(w, f, "ab");
    expect(w.changed()).toBe(true);
    type(w, f, "a");
    expect(w.changed()).toBe(false);
  });
  test("counts a tick", () => {
    const w = watchFields();
    const f = input("on", { type: "checkbox" });
    w.seen(as(f));
    f.checked = true;
    w.typed(as(f));
    expect(w.changed()).toBe(true);
  });
  test("does not count a search box outside a form, or a field that is gone", () => {
    const w = watchFields();
    type(w, input("", { form: null }), "tea");
    const gone = input("");
    type(w, gone, "x");
    gone.isConnected = false;
    expect(w.changed()).toBe(false);
  });
  test("does not count a value the app itself put in", () => {
    const w = watchFields();
    const f = input("");
    w.seen(as(f));
    f.value = "loaded";
    expect(w.changed()).toBe(false);
  });
  test("starts afresh after a save that leaves it open", () => {
    const w = watchFields();
    const f = input("a");
    type(w, f, "b");
    w.start([as(f)]);
    expect(w.changed()).toBe(false);
    type(w, f, "c");
    expect(w.changed()).toBe(true);
  });
});
