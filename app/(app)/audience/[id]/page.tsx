import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Panel } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { requireOwner } from "@/lib/session";
import { getContact } from "@/lib/contacts/service";
import { ContactEditor } from "./contact-editor";

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOwner();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const c = await getContact(id);
  if (!c) notFound();
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/audience" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> Audience
      </Link>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-[26px] font-semibold tracking-tight">{name || c.email}</h1>
        <StatusBadge status={c.status} />
      </div>
      <Panel>
        <ContactEditor
          contact={{ id: c.id, email: c.email, firstName: c.firstName ?? "", lastName: c.lastName ?? "", tags: c.tags, status: c.status, fields: c.fields }}
        />
      </Panel>
      <p className="mt-3 text-xs text-muted">
        Added {c.createdAt.toLocaleDateString("en-IE", { day: "numeric", month: "long", year: "numeric" })}
        {c.source ? `. ${c.source}.` : ""}
      </p>
    </div>
  );
}
