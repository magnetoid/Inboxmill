import { LogoMark } from "@/components/logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-full place-items-center bg-ink p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <LogoMark width={34} />
          <span className="font-display text-xl font-semibold text-white">Inboxmill</span>
        </div>
        <div className="rounded-2xl bg-surface p-6 shadow-xl">{children}</div>
      </div>
    </div>
  );
}
