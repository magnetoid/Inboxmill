import { expect, test } from "vitest";
import { decodeCsv } from "@/app/(app)/audience/import/decode";

const bytes = (...b: number[]) => new Uint8Array(b).buffer;
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

test("a UTF-8 file is read as UTF-8, with or without a byte order mark", () => {
  const utf8 = new TextEncoder().encode("email,name\na@example.com,Đorđe Müller\n");
  expect(decodeCsv(utf8.buffer as ArrayBuffer, "en")).toBe("email,name\na@example.com,Đorđe Müller\n");
  expect(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]).buffer, "sr")).toBe("email,name\na@example.com,Đorđe Müller\n");
});

test("one damaged letter in a UTF-8 file does not break the others", () => {
  const good = [...new TextEncoder().encode("ime\nČedić\nĐorđe\n")];
  expect(decodeCsv(bytes(...good, ...ascii("M"), 0xfc, ...ascii("ller")), "sr")).toBe("ime\nČedić\nĐorđe\nM\ufffdller");
  // With a byte order mark it is UTF-8, however little of it can be read.
  expect(decodeCsv(bytes(0xef, 0xbb, 0xbf, ...ascii("email,name\nM"), 0xfc, ...ascii("ller")), "de")).toBe("email,name\nM\ufffdller");
});

test("an Excel file in a Windows code page keeps its letters", () => {
  // "Müller,Weiß" as Windows-1252
  expect(decodeCsv(bytes(...ascii("M"), 0xfc, ...ascii("ller,Wei"), 0xdf), "de")).toBe("Müller,Weiß");
  expect(decodeCsv(bytes(...ascii("M"), 0xfc, ...ascii("ller,Wei"), 0xdf), "en")).toBe("Müller,Weiß");
  // "Čedić,Đorđe,Šaša,Žika" as Windows-1250
  expect(decodeCsv(bytes(0xc8, ...ascii("edi"), 0xe6, ...ascii(","), 0xd0, ...ascii("or"), 0xf0, ...ascii("e,"), 0x8a, ...ascii("a"), 0x9a, ...ascii("a,"), 0x8e, ...ascii("ika")), "sr")).toBe("Čedić,Đorđe,Šaša,Žika");
  // The same German bytes read well in Serbian too.
  expect(decodeCsv(bytes(...ascii("M"), 0xfc, ...ascii("ller,Wei"), 0xdf), "sr")).toBe("Müller,Weiß");
});
