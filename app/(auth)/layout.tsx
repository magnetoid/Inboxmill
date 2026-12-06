export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-full place-items-center bg-ink p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <svg width="30" height="30" viewBox="0 0 28 28" aria-hidden="true">
            <rect width="28" height="28" rx="7" fill="#2347e6" />
            <g fill="none" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round">
              <path d="M14 14 L14 5 L20 8 Z" />
              <path d="M14 14 L23 14 L20 20 Z" />
              <path d="M14 14 L14 23 L8 20 Z" />
              <path d="M14 14 L5 14 L8 8 Z" />
            </g>
            <circle cx="14" cy="14" r="1.8" fill="#e9a93a" />
          </svg>
          <span className="font-display text-xl font-semibold text-white">Inboxmill</span>
        </div>
        <div className="rounded-2xl bg-surface p-6 shadow-xl">{children}</div>
      </div>
    </div>
  );
}
