import { customerLocale, customerT } from "@/lib/i18n/server";
import { formatFor } from "@/lib/format";
import { allowCaller } from "@/lib/site/limit";
import { readReviewLink } from "@/lib/reviews/link";
import { writeReview } from "@/lib/reviews/service";
import { thankFor } from "@/lib/reviews/thanks";
import { PHOTO_MB, PHOTOS } from "@/lib/reviews/types";
import { m } from "@/lib/i18n/translate";

const MOST = (PHOTOS * PHOTO_MB + 1) * 1024 * 1024;
const json = (status: number, body: object) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** One review from the page in someone's email. The signed address says who writes and about which order. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const t = await customerT();
  const no = (status: number, error: string) => json(status, { error: t(error) });
  const link = readReviewLink((await params).token);
  if (!link) return no(404, m("This link is no longer valid."));
  if (!allowCaller("review", req, 10)) return no(429, m("Too many tries. Wait a minute."));
  // Read whole only when it says how big it is and that is not too much.
  const size = Number(req.headers.get("content-length") ?? NaN);
  if (!(size <= MOST)) return no(413, m("The pictures are too large."));
  const form = await req.formData().catch(() => null);
  if (!form) return no(400, m("Something went wrong. Try again."));
  const text = (name: string) => {
    const v = form.get(name);
    return typeof v === "string" ? v : "";
  };
  const files = form.getAll("photo").filter((f): f is File => typeof f !== "string" && f.size > 0);
  if (files.length > PHOTOS) return no(400, m("That is too many pictures."));
  const r = await writeReview(link, {
    product: text("product"),
    rating: Number(text("rating")),
    title: text("title"),
    text: text("text"),
    author: text("author"),
    keep: form.getAll("keep").filter((x): x is string => typeof x === "string"),
    photos: await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer()))),
  });
  if (!r.ok) return no(400, r.error);
  const thanks = await thankFor(link.orderId);
  return json(200, { ok: true, status: r.status, thanks: thanks && { code: thanks.code, until: formatFor(await customerLocale()).date(thanks.expiresAt, { day: "numeric", month: "long", year: "numeric" }) } });
}
