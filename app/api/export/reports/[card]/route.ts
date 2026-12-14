import { userForRoute } from "@/lib/session";
import { isDownload } from "@/lib/reports/cards";
import { reportCsv } from "@/lib/reports/csv";

/** Downloads one table of Reports as CSV. Totals without a single address, so everyone who may see Reports may have it. */
export async function GET(req: Request, { params }: { params: Promise<{ card: string }> }): Promise<Response> {
  const who = await userForRoute(req, "view");
  if (who instanceof Response) return who;
  const { card } = await params;
  if (!isDownload(card)) return new Response("There is no such report.", { status: 404 });
  const days = new URL(req.url).searchParams.get("days") === "90" ? 90 : 30;
  return new Response(await reportCsv(card, days), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${card}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
