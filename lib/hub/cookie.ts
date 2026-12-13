import { baseUrl } from "@/lib/workspace/context";
import { SESSION_DAYS } from "./session";

/** For this host only, so each workspace's customers are its own, and out of reach of scripts. */
export const cookieOptions = async () => ({ httpOnly: true, sameSite: "lax" as const, secure: (await baseUrl()).startsWith("https:"), path: "/", maxAge: SESSION_DAYS * 86_400 });
