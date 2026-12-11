"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, RefreshCw } from "lucide-react";
import { useT } from "@/components/i18n";
import { Badge } from "@/components/ui";
import { PLATFORMS, platformLabel } from "@/lib/social/platforms";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { choosePagesAction, chooseProfileAction, connectChannelAction, hideChannelAction, refreshChannelsAction } from "./actions";

export type ChannelView = { id: string; platform: string; name: string; handle: string; status: string; hidden: boolean };
type Option = { id: string; name: string; detail: string | null };

const ErrorLine = ({ error }: { error: string | null }) =>
  error && (
    <p role="alert" className="text-[13px] text-stamp">
      {error}
    </p>
  );

export function ConnectChannel() {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState("instagram");
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const kind = PLATFORMS[platform].connect;
  const input = (name: string, label: string, help: string, secret = false) => (
    <label className="block text-[13px] font-medium">
      {label}
      <input type={secret ? "password" : "text"} autoComplete="off" required className={`${field} mt-1`} value={values[name] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))} />
      <span className="mt-1 block text-xs font-normal text-muted">{help}</span>
    </label>
  );
  return (
    <>
      <button className={quiet} onClick={() => setOpen(true)}>
        <Plus size={15} /> {t("Connect a channel")}
      </button>
      {open && (
        <Dialog label={t("Connect a channel")} title={t("Connect a channel")} onClose={() => setOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                setError(null);
                const r = await connectChannelAction(platform, values);
                if ("error" in r) return setError(r.error);
                if (r.url) return window.location.assign(r.url);
                setOpen(false);
                setValues({});
                router.push(r.choose ? "/social?choose=1" : "/social");
                router.refresh();
              });
            }}
          >
            <label className="block text-[13px] font-medium">
              {t("Network")}
              <select className={`${field} mt-1`} value={platform} onChange={(e) => setPlatform(e.target.value)}>
                {Object.entries(PLATFORMS).map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {kind === "login" && <p className="text-[13px] text-muted">{t("You log in on {platform} and come back here.", { platform: platformLabel(platform) })}</p>}
            {kind === "bluesky" && (
              <>
                {input("identifier", t("Handle"), t("For example yourshop.bsky.social."))}
                {input("appPassword", t("App password"), t("Make one in Bluesky under Settings, App passwords. It goes to Zernio and is not kept here."), true)}
              </>
            )}
            {kind === "telegram" && input("chatId", t("Channel"), t("The @name of your channel. Make the Zernio bot an admin of it first."))}
            <ErrorLine error={error} />
            <button className={primary} disabled={pending}>
              {pending ? t("Connecting") : t("Continue")}
            </button>
          </form>
        </Dialog>
      )}
    </>
  );
}

/** After a login that reaches several pages: which ones? */
export function ChoosePages({ options }: { options: Option[] }) {
  const t = useT();
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const close = () => router.replace("/social");
  return (
    <Dialog label={t("Choose pages")} title={t("Which ones should Inboxmill post to?")} onClose={close}>
      <ul className="max-h-[50vh] space-y-1 overflow-y-auto">
        {options.map((o) => (
          <li key={o.id}>
            <label className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13.5px] hover:bg-mist">
              <input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))} />
              <span>
                {o.name}
                {o.detail && <span className="block text-xs text-muted">{o.detail}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <ErrorLine error={error} />
      <button
        className={primary}
        disabled={pending || !picked.length}
        onClick={() =>
          start(async () => {
            const r = await choosePagesAction(picked);
            if ("error" in r) return setError(r.error);
            close();
            router.refresh();
          })
        }
      >
        {pending ? t("Connecting") : t("Connect")}
      </button>
    </Dialog>
  );
}

export function Channels({ channels, profiles, profileId }: { channels: ChannelView[]; profiles: { id: string; name: string }[]; profileId: string | null }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true } | { error: string }>) =>
    start(async () => {
      const r = await fn();
      setError("error" in r ? r.error : null);
      router.refresh();
    });
  return (
    <div className="space-y-3">
      {channels.length === 0 && <p className="text-[13px] text-muted">{t("No channels yet. Connect the first one.")}</p>}
      <ul className="divide-y divide-line">
        {channels.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-3 py-2">
            <span className={`min-w-0 ${c.hidden ? "opacity-50" : ""}`}>
              <span className="block truncate text-[13.5px] font-medium">{c.name}</span>
              <span className="block truncate text-xs text-muted">
                {platformLabel(c.platform)}
                {c.handle && `, @${c.handle}`}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {c.status === "reconnect" && <Badge tone="wheat">{t("Log in again")}</Badge>}
              <button className="text-xs font-medium text-muted hover:text-ink" disabled={pending} aria-label={c.hidden ? t("Use {name}", { name: c.name }) : t("Hide {name}", { name: c.name })} onClick={() => run(() => hideChannelAction(c.id, !c.hidden))}>
                {c.hidden ? t("Use") : t("Hide")}
              </button>
            </span>
          </li>
        ))}
      </ul>
      {profiles.length > 1 && (
        <label className="block text-[13px] font-medium">
          {t("Zernio profile")}
          <select className={`${field} mt-1`} value={profileId ?? ""} disabled={pending} onChange={(e) => run(() => chooseProfileAction(e.target.value))}>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-muted">{t("Only the channels of this profile are used here.")}</span>
        </label>
      )}
      <ErrorLine error={error} />
      <div className="flex flex-wrap gap-2">
        <ConnectChannel />
        <button className={quiet} disabled={pending} onClick={() => run(refreshChannelsAction)}>
          <RefreshCw size={14} /> {pending ? t("Checking") : t("Check again")}
        </button>
      </div>
    </div>
  );
}
