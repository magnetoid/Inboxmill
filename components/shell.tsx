"use client";

import Link from "next/link";
import { can, ROLE_LABEL, type Role } from "@/lib/roles";
import { usePathname } from "next/navigation";
import { createContext, use, useState } from "react";
import { signOutAction } from "@/app/(auth)/actions";
import { m } from "@/lib/i18n/translate";
import { useT } from "@/components/i18n";
import {
  LayoutDashboard,
  Send,
  Workflow,
  Users,
  Target,
  PanelsTopLeft,
  Images,
  Megaphone,
  ChartNoAxesCombined,
  Sparkles,
  Settings,
  Search,
  LogOut,
  ChevronsUpDown,
} from "lucide-react";

export type OwnerInfo = { name: string; email: string; role: Role };
const OwnerContext = createContext<OwnerInfo>({ name: "", email: "", role: "viewer" });
export const useOwner = () => use(OwnerContext);
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";

const groups = [
  { label: null, items: [{ href: "/", label: m("Home"), icon: LayoutDashboard }] },
  {
    label: m("Messages"),
    items: [
      { href: "/campaigns", label: m("Campaigns"), icon: Send },
      { href: "/social", label: m("Social"), icon: Megaphone },
      { href: "/flows", label: m("Flows"), icon: Workflow },
      { href: "/forms", label: m("Forms"), icon: PanelsTopLeft },
      { href: "/media", label: m("Media"), icon: Images },
    ],
  },
  {
    label: m("Customers"),
    items: [
      { href: "/audience", label: m("Audience"), icon: Users },
      { href: "/ads", label: m("Ad audiences"), icon: Target },
      { href: "/reports", label: m("Reports"), icon: ChartNoAxesCombined },
    ],
  },
  { label: m("Assistant"), items: [{ href: "/janus", label: "Janus", icon: Sparkles }] },
] as { label: string | null; items: { href: string; label: string; icon: typeof Send; count?: string }[] }[];
const nav = [...groups.flatMap((g) => g.items), { href: "/settings", label: m("Settings"), icon: Settings }];

function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <rect width="28" height="28" rx="7" fill="#2347e6" />
        {/* mill sails made of four envelopes' flaps */}
        <g fill="none" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round">
          <path d="M14 14 L14 5 L20 8 Z" />
          <path d="M14 14 L23 14 L20 20 Z" />
          <path d="M14 14 L14 23 L8 20 Z" />
          <path d="M14 14 L5 14 L8 8 Z" />
        </g>
        <circle cx="14" cy="14" r="1.8" fill="#e9a93a" />
      </svg>
      <span className="font-display text-[19px] font-semibold tracking-tight text-white">Inboxmill</span>
    </div>
  );
}

/** A workspace the person may switch to. `url` is its own address: each workspace lives at one. */
export type WorkspaceLink = { name: string; url: string; current: boolean };

function Switcher({ workspaces }: { workspaces: WorkspaceLink[] }) {
  const t = useT();
  const current = workspaces.find((w) => w.current);
  if (!current) return null;
  if (workspaces.length < 2) return <p className="truncate px-3 pb-4 text-[12.5px] font-medium text-white/60">{t(current.name)}</p>;
  return (
    <details className="relative px-1 pb-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-white/80 hover:bg-white/8 hover:text-white">
        <span className="truncate">{t(current.name)}</span>
        <ChevronsUpDown size={14} className="ml-auto shrink-0 text-white/50" aria-hidden="true" />
        <span className="sr-only">{t("Switch workspace")}</span>
      </summary>
      <div className="absolute left-1 right-1 top-full z-20 rounded-lg bg-white p-1 shadow-lg" aria-label={t("Workspaces")}>
        {workspaces.map((w) => (
          <a
            key={w.url}
            href={w.url}
            aria-current={w.current ? "true" : undefined}
            className={`block truncate rounded-md px-3 py-2 text-[13px] ${w.current ? "bg-mist font-semibold text-ink" : "text-ink hover:bg-mist"}`}
          >
            {t(w.name)}
          </a>
        ))}
      </div>
    </details>
  );
}

export function Shell({ children, owner, sending, workspaces = [] }: { children: React.ReactNode; owner: OwnerInfo; sending: boolean; workspaces?: WorkspaceLink[] }) {
  const t = useT();
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <OwnerContext value={owner}>
    <div className="flex h-full">
      <aside className="hidden w-[232px] shrink-0 flex-col bg-ink px-3 py-4 md:flex">
        <div className="px-2 pb-4">
          <Logo />
        </div>
        <Switcher workspaces={workspaces} />

        <nav className="flex flex-1 flex-col overflow-y-auto" aria-label={t("Main")}>
          {groups.filter((g) => g.label !== "Assistant" || can(owner.role, "manage")).map((g) => (
            <div key={g.label ?? "top"} className="mb-4">
              {g.label && <p className="mb-1 px-3 text-[11.5px] font-medium text-white/40">{t(g.label)}</p>}
              <div className="flex flex-col gap-0.5">
                {g.items.map(({ href, label, icon: Icon, count }) => {
                  const active = isActive(href);
                  return (
                    <Link
                      key={href}
                      href={href}
                      aria-current={active ? "page" : undefined}
                      className={`flex items-center gap-2.5 rounded-lg px-3 py-[7px] text-[13.5px] font-medium ${
                        active ? "bg-white text-ink shadow-sm" : "text-white/72 hover:bg-white/8 hover:text-white"
                      }`}
                    >
                      <Icon size={17} strokeWidth={1.9} className={label === "Janus" && !active ? "text-wheat" : ""} />
                      {t(label)}
                      {count && <span className={`num ml-auto text-[11.5px] font-normal ${active ? "text-muted" : "text-white/40"}`}>{count}</span>}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <Link
          href="/settings"
          aria-current={isActive("/settings") ? "page" : undefined}
          className={`mb-3 flex items-center gap-2.5 rounded-lg px-3 py-[7px] text-[13.5px] font-medium ${
            isActive("/settings") ? "bg-white text-ink" : "text-white/72 hover:bg-white/8 hover:text-white"
          }`}
        >
          <Settings size={17} strokeWidth={1.9} /> {t("Settings")}
        </Link>

        <div className="relative border-t border-white/10 pt-3">
          {menu && (
            <form action={signOutAction} className="absolute bottom-full left-0 right-0 mb-2 rounded-lg bg-white p-1 shadow-lg">
              <p className="truncate px-3 py-1.5 text-xs text-muted">{owner.email}</p>
              <button className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium text-ink hover:bg-mist">
                <LogOut size={15} /> {t("Sign out")}
              </button>
            </form>
          )}
          <button
            onClick={() => setMenu((m) => !m)}
            aria-expanded={menu}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/8"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/12 text-xs font-semibold text-white">{initials(owner.name)}</span>
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium text-white">{owner.name}</span>
              <span className="flex items-center gap-1.5 text-[11.5px] text-white/50">
                <span className="h-1.5 w-1.5 rounded-full bg-[#4ad295]" /> {t(ROLE_LABEL[owner.role])}
              </span>
            </span>
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 md:px-6">
          <div className="md:hidden">
            <span className="font-display text-lg font-semibold">Inboxmill</span>
          </div>
          <form action="/audience" className="relative ml-auto hidden w-full max-w-sm sm:block md:ml-0" role="search">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="search"
              name="q"
              aria-label={t("Search contacts")}
              placeholder={t("Search contacts by name or email")}
              className="h-9 w-full rounded-lg border border-line bg-mist/60 pl-9 pr-3 text-[13px] placeholder:text-muted"
            />
          </form>
          <div className="ml-auto flex items-center gap-2">
            {sending ? (
              <span className="hidden items-center gap-1.5 rounded-full bg-leaf-soft px-2.5 py-1 text-xs font-medium text-leaf lg:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-leaf" />
                {t("Mail provider connected")}
              </span>
            ) : (
              <Link href="/settings" className="hidden items-center gap-1.5 rounded-full bg-wheat-soft px-2.5 py-1 text-xs font-medium text-ink hover:underline lg:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-wheat" />
                {t("Connect a mail provider")}
              </Link>
            )}
          </div>
        </header>

        {/* small-screen nav */}
        <nav className="flex gap-1 overflow-x-auto border-b border-line bg-surface px-3 py-2 md:hidden" aria-label={t("Main")}>
          {nav.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className={`shrink-0 rounded-md px-2.5 py-1 text-[13px] font-medium ${
                isActive(href) ? "bg-ink text-white" : "text-muted"
              }`}
            >
              {t(label)}
            </Link>
          ))}
        </nav>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1240px] px-4 py-6 md:px-8 md:py-8">
            {owner.role === "viewer" && (
              <p role="note" className="mb-5 rounded-lg bg-mist px-4 py-2.5 text-[13px] text-muted">
                {t("You are a viewer: you can look at everything, but not change it. Ask the owner or an admin if you need more.")}
              </p>
            )}
            {children}
          </div>
        </main>
      </div>
    </div>
    </OwnerContext>
  );
}
