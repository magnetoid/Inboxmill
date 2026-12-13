import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getCampaign } from "@/lib/campaigns/service";
import { listSavedFilters } from "@/lib/contacts/saved-filters";
import { listFieldNames } from "@/lib/contacts/service";
import { sendingRules, type SendTime } from "@/lib/campaigns/timing";
import { getBrand } from "@/lib/email/brand";
import { getFlow } from "@/lib/flows/service";
import { listSavedBlocks } from "@/lib/email/saved-blocks";
import { getJanusSettings } from "@/lib/janus/settings";
import { Editor } from "./editor";
import { listTopics } from "@/lib/contacts/topics";
import { getShop } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import { getT } from "@/lib/i18n/server";
import { titledBy } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titledBy(m("Campaign"), async (id) => (await getCampaign(id))?.name);

export default async function EditCampaign({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string }> }) {
  const owner = await requireUser("view");
  const t = await getT();
  const { id } = await params;
  const { step } = await searchParams;
  const c = await getCampaign(id).catch(() => null);
  if (!c) notFound();
  if (c.status !== "draft" && c.status !== "scheduled") redirect(`/campaigns/${c.id}`);
  const [saved, fields, brand, topics, shop, rules, savedBlocks, janus] = await Promise.all([listSavedFilters(), listFieldNames(), getBrand(), listTopics(), getShop(), sendingRules(), listSavedBlocks(), getJanusSettings()]);
  const flow = c.flowId ? await getFlow(c.flowId) : null;
  return (
    <>
      {c.declineReason && (
        <p role="status" className="mb-4 rounded-xl bg-wheat-soft px-4 py-3 text-[13px]">
          <span className="font-semibold">{t("You declined a send request for this campaign.")}</span> {t(c.declineReason)}
        </p>
      )}
    <Editor
      campaign={{ id: c.id, name: c.name, subject: c.subject, previewText: c.previewText, mode: c.mode, blocks: c.blocks, html: c.html, styles: c.styles, filter: (c.filter as never) ?? null, topicId: c.topicId, channel: (c.channel as "email" | "sms" | "whatsapp"), text: c.text, abTest: c.abTest, coupon: c.coupon ?? null, couponCode: c.couponCode ?? null, sendTime: c.sendTime as SendTime, sendHour: c.sendHour, ignoreLimit: c.ignoreLimit, resendOf: c.resendOf, holdoutPercent: c.holdoutPercent, side: "a" }}
      resendName={c.resendOf ? ((await getCampaign(c.resendOf))?.name ?? t("a deleted campaign")) : null}
      limitHours={rules.limitHours}
      savedBlocks={savedBlocks.map(({ id, name, block, emails }) => ({ id, name, block, emails }))}
      janus={janus.hasKey}
      savedFilters={saved.map((s) => ({ id: s.id, name: s.name, filter: s.filter, count: s.count }))}
      fields={fields}
      brand={brand}
      flow={flow ? { id: flow.id, name: flow.name } : null}
      ownerEmail={owner.email}
      topics={topics.map((t) => ({ id: t.id, name: t.name }))}
      initialStep={typeof step === "string" ? step : undefined}
      couponShop={!shop ? "none" : shopConnector(shop.kind).createCoupon ? "ok" : "unsupported"}
    />
    </>
  );
}
