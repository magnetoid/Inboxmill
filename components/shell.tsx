"use client";

import Link from "next/link";
import { can, ROLE_LABEL, type Role } from "@/lib/roles";
import { usePathname } from "next/navigation";
import { createContext, use, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  Star,
  Search,
  LogOut,
  ChevronsUpDown,
  Menu,
  X,
} from "lucide-react";

export type OwnerInfo = { name: string; email: string; role: Role };
const OwnerContext = createContext<OwnerInfo>({ name: "", email: "", role: "viewer" });
export const useOwner = () => use(OwnerContext);
/** Whether a shop is connected: pages for its customers only show then. */
const ShopContext = createContext(false);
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
    label: m("People"),
    items: [
      { href: "/audience", label: m("Audience"), icon: Users },
      { href: "/reviews", label: m("Reviews"), icon: Star, shop: true },
      { href: "/ads", label: m("Ad audiences"), icon: Target },
      { href: "/reports", label: m("Reports"), icon: ChartNoAxesCombined },
    ],
  },
  { label: m("Assistant"), items: [{ href: "/janus", label: "Janus", icon: Sparkles }] },
] as { label: string | null; items: { href: string; label: string; icon: typeof Send; count?: string; shop?: boolean }[] }[];

function Logo() {
  return <span className="font-display text-[21px] font-semibold tracking-tight text-white">Inboxmill</span>;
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

type Active = (href: string) => boolean;
const row = "flex items-center gap-2.5 rounded-lg px-3 text-[13.5px] font-medium";
/** `marked`: the sliding mark is behind it, so it needs no ground of its own. */
const rowTone = (active: boolean, marked = false) => (active ? (marked ? "text-ink" : "bg-white text-ink shadow-sm") : "text-white/72 hover:bg-white/8 hover:text-white");

/** The pages of the app, in their groups. `roomy` gives each a taller row, for fingers. */
function Nav({ owner, isActive, roomy = false }: { owner: OwnerInfo; isActive: Active; roomy?: boolean }) {
  const t = useT();
  const shop = use(ShopContext);
  const tall = roomy ? "py-2.5" : "py-[7px]";
  const box = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  // Where the mark behind the current page is. Until it is measured the row has its own ground, so nothing flashes.
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const row = el.querySelector<HTMLElement>("[aria-current=page]");
      setMark(row ? { top: row.offsetTop, height: row.offsetHeight } : null);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [pathname]);
  return (
    // Settings scrolls with the rest: pinned below, it covered the last page on a short screen.
    <div ref={box} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
      {mark && <span aria-hidden="true" className="glide absolute inset-x-0 top-0 rounded-lg bg-white shadow-sm" style={{ height: mark.height, transform: `translateY(${mark.top}px)` }} />}
      <nav className="flex flex-1 shrink-0 flex-col" aria-label={t("Main")}>
        {groups.filter((g) => g.label !== "Assistant" || can(owner.role, "manage")).map((g) => (
          <div key={g.label ?? "top"} className={roomy ? "mb-2.5" : "mb-3"}>
            {g.label && <p className="mb-1 px-3 text-[11.5px] font-medium text-white/55">{t(g.label)}</p>}
            <div className="flex flex-col gap-0.5">
              {g.items.filter((x) => shop || !x.shop).map(({ href, label, icon: Icon, count }) => {
                const active = isActive(href);
                return (
                  <Link key={href} href={href} aria-current={active ? "page" : undefined} className={`relative ${row} ${tall} ${rowTone(active, !!mark)}`}>
                    <Icon size={17} strokeWidth={1.9} className={label === "Janus" && !active ? "text-wheat" : ""} />
                    {t(label)}
                    {count && <span className={`num ml-auto text-[11.5px] font-normal ${active ? "text-muted" : "text-white/55"}`}>{count}</span>}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <Link href="/settings" aria-current={isActive("/settings") ? "page" : undefined} className={`relative mb-3 shrink-0 ${row} ${tall} ${rowTone(isActive("/settings"), !!mark)}`}>
        <Settings size={17} strokeWidth={1.9} /> {t("Settings")}
      </Link>
    </div>
  );
}

function Person({ owner }: { owner: OwnerInfo }) {
  const t = useT();
  return (
    <>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/12 text-xs font-semibold text-white">{initials(owner.name)}</span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-white">{owner.name}</span>
        <span className="flex items-center gap-1.5 text-[11.5px] text-white/55">
          <span className="h-1.5 w-1.5 rounded-full bg-[#4ad295]" /> {t(ROLE_LABEL[owner.role])}
        </span>
      </span>
    </>
  );
}

function ContactSearch({ className }: { className: string }) {
  const t = useT();
  return (
    <form action="/audience" className={`relative ${className}`} role="search">
      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
      <input
        type="search"
        name="q"
        aria-label={t("Search contacts")}
        placeholder={t("Search contacts by name or email")}
        className="h-10 w-full rounded-lg border border-line bg-mist pl-9 pr-3 text-base text-ink placeholder:text-muted md:h-9 md:bg-mist/60 md:text-[13px]"
      />
    </form>
  );
}

/** Everything the side menu has, for screens too narrow to show it: opened by a button in the header. */
function PhoneMenu({ owner, workspaces, isActive }: { owner: OwnerInfo; workspaces: WorkspaceLink[]; isActive: Active }) {
  const t = useT();
  const box = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  // The page it was opened on: going to another one closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const close = () => setOpenOn(null);
  useEffect(() => {
    if (!open) return;
    const el = box.current;
    el?.showModal();
    // Turned to landscape, or a window made wider: the side menu is back, and an open dialog nobody sees would block the page.
    const wide = window.matchMedia("(min-width: 768px)");
    const shut = () => setOpenOn(null);
    wide.addEventListener("change", shut);
    return () => {
      wide.removeEventListener("change", shut);
      el?.close();
    };
  }, [open]);
  return (
    <div className="md:hidden">
      <button type="button" aria-haspopup="dialog" aria-label={t("Open the menu")} aria-expanded={open} onClick={() => setOpenOn(pathname)} className="-ml-2 grid h-11 w-11 place-items-center rounded-lg hover:bg-mist">
        <Menu size={20} />
      </button>
      {open && (
        <dialog
          ref={box}
          aria-label={t("Menu")}
          onCancel={(e) => {
            e.preventDefault();
            close();
          }}
          // A link in it goes to its page; the empty space beside it just closes it.
          onClick={(e) => (e.target === e.currentTarget || (e.target as Element).closest("a")) && close()}
          className="slide-in m-0 h-dvh max-h-none w-[300px] max-w-[85vw] bg-ink p-0 text-white backdrop:bg-ink/40"
        >
          <div className="flex h-full flex-col px-3 py-3">
            <div className="flex items-center justify-between pb-3 pl-2">
              <Logo />
              <button type="button" aria-label={t("Close")} onClick={close} className="grid h-11 w-11 place-items-center rounded-lg text-white/80 hover:bg-white/8">
                <X size={20} />
              </button>
            </div>
            <Switcher workspaces={workspaces} />
            <ContactSearch className="mb-4" />
            <Nav owner={owner} isActive={isActive} roomy />
            <div className="border-t border-white/10 pt-3">
              <div className="flex items-center gap-2.5 px-2 py-1.5">
                <Person owner={owner} />
              </div>
              <p className="truncate px-2 text-xs text-white/55">{owner.email}</p>
              <form action={signOutAction}>
                <button className={`${row} mt-1 w-full py-2.5 text-left ${rowTone(false)}`}>
                  <LogOut size={17} /> {t("Sign out")}
                </button>
              </form>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}

export function Shell({ children, owner, sending, shop = false, workspaces = [] }: { children: React.ReactNode; owner: OwnerInfo; sending: "yes" | "check" | "no"; shop?: boolean; workspaces?: WorkspaceLink[] }) {
  const t = useT();
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <OwnerContext value={owner}>
    <ShopContext value={shop}>
    <div className="flex h-full">
      <aside className="hidden w-[232px] shrink-0 flex-col bg-ink px-3 py-4 md:flex">
        <div className="px-2 pb-4">
          <Logo />
        </div>
        <Switcher workspaces={workspaces} />

        <Nav owner={owner} isActive={isActive} />

        <div className="relative border-t border-white/10 pt-3">
          {menu && (
            <form action={signOutAction} className="pop-in absolute bottom-full left-0 right-0 mb-2 rounded-lg bg-white p-1 shadow-lg">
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
            <Person owner={owner} />
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 md:px-6">
          <PhoneMenu owner={owner} workspaces={workspaces} isActive={isActive} />
          <span className="font-display text-lg font-semibold tracking-tight md:hidden">Inboxmill</span>
          <ContactSearch className="hidden w-full max-w-sm md:block" />
          <div className="ml-auto flex items-center gap-2">
            {sending === "yes" ? (
              <span className="hidden items-center gap-1.5 rounded-full bg-leaf-soft px-2.5 py-1 text-xs font-medium text-leaf lg:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-leaf" />
                {t("Mail provider connected")}
              </span>
            ) : (
              <Link href={sending === "check" ? "/settings#mail" : "/settings"} className="hidden items-center gap-1.5 rounded-full bg-wheat-soft px-2.5 py-1 text-xs font-medium text-ink hover:underline lg:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-wheat" />
                {sending === "check" ? t("Check your mail provider") : t("Connect a mail provider")}
              </Link>
            )}
          </div>
        </header>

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
    </ShopContext>
    </OwnerContext>
  );
}
