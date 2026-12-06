import { z } from "zod";

const url = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => /^https?:\/\/[^\s]+$/i.test(u), "Use a link that starts with http:// or https://.");

const block = z.discriminatedUnion("type", [
  z.object({ id: z.string().min(1).max(64), type: z.literal("heading"), text: z.string().max(300), align: z.enum(["left", "center"]).default("left") }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("text"), text: z.string().max(20_000) }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("image"), src: url, alt: z.string().max(300).default(""), href: url.optional().or(z.literal("").transform(() => undefined)) }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("button"), label: z.string().min(1).max(100), href: url }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("divider") }),
  z.object({ id: z.string().min(1).max(64), type: z.literal("spacer"), size: z.enum(["s", "m", "l"]).default("m") }),
]);

export type Block = z.infer<typeof block>;

/** Validates editor content. Throws on anything that is not a known block or uses a non-http link. */
export function parseBlocks(input: unknown): Block[] {
  return z.array(block).max(200).parse(input);
}

export const isHttpUrl = (u: string) => /^https?:\/\/[^\s]+$/i.test(u);
