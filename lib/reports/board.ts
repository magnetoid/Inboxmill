// Which cards of Reports a person sees, and in what order. Each person has their own.
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { m } from "@/lib/i18n/translate";
import { cleanCards, FIRST_CARDS, type CardId } from "./cards";

const key = (userId: string) => `report_board:${userId}`;

export async function readBoard(userId: string): Promise<CardId[]> {
  const chosen = cleanCards((await readSetting<{ cards: unknown }>(key(userId)))?.cards);
  return chosen.length ? chosen : FIRST_CARDS;
}
export async function saveBoard(userId: string, raw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const cards = cleanCards(raw);
  if (!cards.length) return { ok: false, error: m("Choose at least one card.") };
  await writeSetting(key(userId), { cards });
  return { ok: true };
}
