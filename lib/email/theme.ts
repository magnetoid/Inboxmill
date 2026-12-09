// How an email looks. Used in the browser too, so nothing here may touch the database.
import { z } from "zod";

const color = z.string().regex(/^#[0-9a-f]{6}$/i);
export const FONTS = {
  sans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "'Courier New', Courier, monospace",
} as const;

export const themeSchema = z
  .object({ accent: color, ink: color, background: color, surface: color, font: z.enum(["sans", "serif", "mono"]), corners: z.enum(["round", "square"]) })
  .partial();
export type ThemePatch = z.infer<typeof themeSchema>;
export type Theme = Required<ThemePatch>;

export const DEFAULT_THEME: Theme = { accent: "#2347e6", ink: "#14213d", background: "#f3f5f8", surface: "#ffffff", font: "sans", corners: "round" };

/** The default look, then the brand's, then this email's own. */
export function resolveTheme(...patches: (ThemePatch | null | undefined)[]): Theme {
  const out = { ...DEFAULT_THEME };
  for (const p of patches) {
    const ok = themeSchema.safeParse(p ?? {});
    if (ok.success) for (const [k, v] of Object.entries(ok.data)) if (v !== undefined) Object.assign(out, { [k]: v });
  }
  return out;
}

export const brandSchema = z.object({
  theme: themeSchema.default({}),
  logo: z.string().max(2000).regex(/^(https?:\/\/\S+)?$/i).default(""),
  /** Under every email: the business name and postal address many countries ask for. */
  footer: z.string().max(1000).default(""),
});
export type Brand = z.infer<typeof brandSchema>;
export const NO_BRAND: Brand = { theme: {}, logo: "", footer: "" };
