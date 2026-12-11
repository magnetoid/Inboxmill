import { PageHeader } from "@/components/ui";
import { listMedia, toView } from "@/lib/media/service";
import { requireOwner } from "@/lib/session";
import { Library } from "./library";

export default async function MediaPage() {
  await requireOwner();
  return (
    <>
      <PageHeader title="Media" lead="Pictures, videos and PDFs for your emails and posts." />
      <Library items={(await listMedia({ limit: 200 })).map(toView)} />
    </>
  );
}
