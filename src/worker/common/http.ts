import type { QuotaDetail } from "../../../packages/contracts/src/ops";
import { hasRecentAuth } from "../../../packages/contracts/src/security";

export function jsonResponse(body: object, status = 200, headers?: HeadersInit): Response {
  const result = new Headers(headers);
  if (!result.has("Cache-Control")) result.set("Cache-Control", "no-store");
  return Response.json(body, { status, headers: result });
}

export function dataResponse(data: unknown, status = 200, headers?: HeadersInit): Response {
  return jsonResponse({ data }, status, headers);
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  headers?: HeadersInit
): Response {
  return jsonResponse({ error: { code, message } }, status, headers);
}

export function quotaExceededResponse(message: string, quota: QuotaDetail): Response {
  return jsonResponse({ error: { code: "quota_exceeded", message, quota } }, 403);
}

/** Refuses a sensitive action unless the browser session confirmed its identity recently. */
export function requireRecentAuth(user: { readonly recentAuthUntil?: number }): Response | null {
  if (hasRecentAuth(user.recentAuthUntil)) return null;
  return errorResponse(403, "reauth_required", "Confirm your identity to continue.");
}
