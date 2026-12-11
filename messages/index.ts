// Every translation, by language. One file per area of the app, so areas can be worked on apart.
import type { Catalog } from "@/lib/i18n/translate";
import sr_common from "./sr/common.json";
import sr_campaigns from "./sr/campaigns.json";
import sr_editor from "./sr/editor.json";
import sr_flows from "./sr/flows.json";
import sr_audience from "./sr/audience.json";
import sr_settings from "./sr/settings.json";
import sr_social from "./sr/social.json";
import sr_customer from "./sr/customer.json";
import de_common from "./de/common.json";
import de_campaigns from "./de/campaigns.json";
import de_editor from "./de/editor.json";
import de_flows from "./de/flows.json";
import de_audience from "./de/audience.json";
import de_settings from "./de/settings.json";
import de_social from "./de/social.json";
import de_customer from "./de/customer.json";

/** The areas, in order. A text found in two areas takes the translation of the later one. */
export const AREAS = ["common", "campaigns", "editor", "flows", "audience", "settings", "social", "customer"] as const;
export type Area = (typeof AREAS)[number];
export const PARTS: Record<"sr" | "de", Record<Area, Catalog>> = {
  sr: { common: sr_common, campaigns: sr_campaigns, editor: sr_editor, flows: sr_flows, audience: sr_audience, settings: sr_settings, social: sr_social, customer: sr_customer },
  de: { common: de_common, campaigns: de_campaigns, editor: de_editor, flows: de_flows, audience: de_audience, settings: de_settings, social: de_social, customer: de_customer },
};
export const CATALOGS: Record<"sr" | "de", Catalog> = { sr: Object.assign({}, ...Object.values(PARTS.sr)), de: Object.assign({}, ...Object.values(PARTS.de)) };
