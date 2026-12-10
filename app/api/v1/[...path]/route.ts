import { baseUrl } from "@/lib/workspace/context";
import { handleApi, json } from "@/lib/api/handle";
import { openApi } from "@/lib/api/openapi";

type Ctx = { params: Promise<{ path: string[] }> };

/** The REST API: the same tools agents use, over plain HTTP with an access key from Settings. */
async function handle(req: Request, { params }: Ctx): Promise<Response> {
  const { path } = await params;
  const at = `/${path.join("/")}`;
  // The description of the API is public: it holds no data.
  if (at === "/openapi.json" && req.method === "GET") return json(200, openApi(await baseUrl()));
  return handleApi(req, at);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
