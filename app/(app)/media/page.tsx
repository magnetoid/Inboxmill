import { PageHeader } from "@/components/ui";
import { listMedia, toView } from "@/lib/media/service";
import { baseUrl } from "@/lib/workspace/context";
import { requireUser } from "@/lib/session";
import { Library } from "./library";

export default async function MediaPage() {
  await requireUser("view");
  return (
    <>
      <PageHeader title="Media" lead="Pictures, videos and PDFs for your emails and posts." />
      <Library items={(await listMedia({ limit: 200 })).map(toView(await baseUrl()))} />
    </>
  );
}
