/**
 * Identity resolution. Two principals only:
 *  - agent  : bearer AGENT_API_KEY (maker) — drafts and media, never approval.
 *  - human  : Cloudflare Access JWT whose email is in APPROVER_EMAILS (checker).
 */
import type { Env } from "../env";
import { b64urlDecode, timingSafeEqual } from "./crypto";

export type Principal = { kind: "agent" } | { kind: "human"; email: string };

interface Jwk extends JsonWebKey {
  kid?: string;
}

let jwksCache: { domain: string; keys: Jwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 10 * 60 * 1000;

async function getAccessKeys(teamDomain: string, fetcher: typeof fetch): Promise<Jwk[]> {
  if (jwksCache && jwksCache.domain === teamDomain && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const res = await fetcher(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs fetch failed: ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  jwksCache = { domain: teamDomain, keys: body.keys ?? [], fetchedAt: Date.now() };
  return jwksCache.keys;
}

interface AccessClaims {
  aud?: string | string[];
  email?: string;
  iss?: string;
  exp?: number;
  nbf?: number;
}

export async function verifyAccessJwt(
  token: string,
  env: Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD">,
  fetcher: typeof fetch = fetch,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<AccessClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let claims: AccessClaims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
    claims = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
  } catch {
    return null;
  }
  if (header.alg !== "RS256") return null;

  const keys = await getAccessKeys(env.ACCESS_TEAM_DOMAIN, fetcher);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(s), new TextEncoder().encode(`${h}.${p}`));
  if (!valid) return null;

  const aud = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (typeof claims.exp !== "number" || claims.exp <= nowSec) return null;
  if (typeof claims.nbf === "number" && claims.nbf > nowSec + 60) return null;
  return claims;
}

function approverSet(env: Env): Set<string> {
  return new Set(
    env.APPROVER_EMAILS.split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

export async function resolvePrincipal(req: Request, env: Env): Promise<Principal | null> {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const presented = auth.slice("Bearer ".length).trim();
    if (env.AGENT_API_KEY && timingSafeEqual(presented, env.AGENT_API_KEY)) return { kind: "agent" };
    return null;
  }

  if (env.ENVIRONMENT === "development" && env.DEV_APPROVER_EMAIL) {
    return { kind: "human", email: env.DEV_APPROVER_EMAIL.toLowerCase() };
  }

  const jwt = req.headers.get("cf-access-jwt-assertion");
  if (!jwt) return null;
  const claims = await verifyAccessJwt(jwt, env);
  const email = claims?.email?.toLowerCase();
  if (!email || !approverSet(env).has(email)) return null;
  return { kind: "human", email };
}
