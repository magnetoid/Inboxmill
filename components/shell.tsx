"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Send,
  Workflow,
  Users,
  PanelsTopLeft,
  ChartNoAxesCombined,
  Sparkles,
  Settings,
  Search,
  Bell,
  ChevronsUpDown,
} from "lucide-react";

const nav = [
  { href: "/", label: "Home", icon: LayoutDashboard },
  { href: "/campaigns", label: "Campaigns", icon: Send },
  { href: "/flows", label: "Flows", icon: Workflow },
  { href: "/audience", label: "Audience", icon: Users },
  { href: "/forms", label: "Forms", icon: PanelsTopLeft },
  { href: "/reports", label: "Reports", icon: ChartNoAxesCombined },
  { href: "/copilot", label: "Copilot", icon: Sparkles },
  { href: "/settings", label: "Settings", icon: Settings },
];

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

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <div className="flex h-full">
      <aside className="hidden w-[232px] shrink-0 flex-col bg-ink px-3 py-4 md:flex">
        <div className="px-2 pb-5">
          <Logo />
        </div>

        <button className="mb-4 flex items-center justify-between rounded-lg bg-white/7 px-3 py-2 text-left hover:bg-white/12">
          <span>
            <span className="block text-[13px] font-medium text-white">Fern &amp; Kettle</span>
            <span className="block text-xs text-white/55">fernandkettle.shop</span>
          </span>
          <ChevronsUpDown size={15} className="text-white/50" />
        </button>

        <nav className="flex flex-1 flex-col gap-0.5" aria-label="Main">
          {nav.map(({ href, label, icon: Icon }) => {
            const active = isActive(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] font-medium ${
                  active ? "bg-white text-ink" : "text-white/72 hover:bg-white/8 hover:text-white"
                }`}
              >
                <Icon size={17} strokeWidth={1.9} className={label === "Copilot" && !active ? "text-wheat" : ""} />
                {label}
              </Link>
            );
          })}
        </nav>

        <div className="rounded-lg border border-white/12 p-3 text-xs text-white/65">
          <p className="font-medium text-white">Self-hosted</p>
          <p className="mt-0.5">Sending through your own Amazon SES. No contact limits.</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 md:px-6">
          <div className="md:hidden">
            <span className="font-display text-lg font-semibold">Inboxmill</span>
          </div>
          <label className="relative ml-auto hidden w-full max-w-sm sm:block md:ml-0">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="search"
              placeholder="Search contacts, campaigns, flows"
              className="h-9 w-full rounded-lg border border-line bg-mist/60 pl-9 pr-3 text-[13px] placeholder:text-muted"
            />
          </label>
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full bg-leaf-soft px-2.5 py-1 text-xs font-medium text-leaf lg:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-leaf" />
              Sending healthy
            </span>
            <button aria-label="Notifications" className="grid h-9 w-9 place-items-center rounded-lg text-muted hover:bg-mist">
              <Bell size={17} />
            </button>
            <span className="grid h-8 w-8 place-items-center rounded-full bg-ink text-xs font-semibold text-white">MT</span>
          </div>
        </header>

        {/* small-screen nav */}
        <nav className="flex gap-1 overflow-x-auto border-b border-line bg-surface px-3 py-2 md:hidden" aria-label="Main">
          {nav.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className={`shrink-0 rounded-md px-2.5 py-1 text-[13px] font-medium ${
                isActive(href) ? "bg-ink text-white" : "text-muted"
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1240px] px-4 py-6 md:px-8 md:py-8">{children}</div>
        </main>
      </div>
    </div>
  );
}
