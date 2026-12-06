/**
 * Brand ↔ Threads account connection: OAuth (human-only) and token refresh (cron).
 * Tokens are long-lived (60 days) and stored AES-GCM encrypted; plaintext tokens
 * never touch D1, logs, or responses.
 */
import { decryptSecret, encryptSecret, signState, verifyState } from "../lib/crypto";
import type { ThreadsClient } from "../threads/client";
import type { BrandRow, Store } from "../store";

export const THREADS_SCOPES = [
  "threads_basic",
  "threads_content_publish",
  "threads_read_replies",
  "threads_manage_replies",
  "threads_manage_insights",
];

const STATE_TTL_SEC = 10 * 60;
const REFRESH_AFTER_MS = 7 * 24 * 3600_000;

interface OAuthState {
  brand: string;
  by: string;
  nonce: string;
  exp: number;
}

export async function buildAuthorizeUrl(o: {
  authorizeUrl: string;
  appId: string;
  redirectUri: string;
  brandId: string;
  approverEmail: string;
  stateKey: string;
  nowSec: number;
}): Promise<string> {
  const nonce = crypto.randomUUID();
  const state = await signState({ brand: o.brandId, by: o.approverEmail, nonce, exp: o.nowSec + STATE_TTL_SEC }, o.stateKey);
  const q = new URLSearchParams({
    client_id: o.appId,
    redirect_uri: o.redirectUri,
    scope: THREADS_SCOPES.join(","),
    response_type: "code",
    state,
  });
  return `${o.authorizeUrl}?${q}`;
}

export async function completeOAuth(o: {
  store: Store;
  threads: Pick<ThreadsClient, "exchangeCode" | "exchangeLongLived" | "me">;
  code: string;
  state: string;
  redirectUri: string;
  stateKey: string;
  encKey: string;
  /** Email of the human completing the callback; must match the one who started it. */
  approverEmail: string;
  now: Date;
}): Promise<{ brand_id: string; username: string | null }> {
  const st = await verifyState<OAuthState>(o.state, o.stateKey, Math.floor(o.now.getTime() / 1000));
  if (!st) throw new Error("invalid or expired OAuth state");
  if (st.by !== o.approverEmail) throw new Error("OAuth flow was started by a different approver");
  const brand = await o.store.getBrand(st.brand);
  if (!brand) throw new Error(`unknown brand: ${st.brand}`);

  const short = await o.threads.exchangeCode(o.code, o.redirectUri);
  const long = await o.threads.exchangeLongLived(short.access_token);
  const me = await o.threads.me(long.access_token);
  const enc = await encryptSecret(long.access_token, o.encKey);
  const at = o.now.toISOString();

  await o.store.setBrandToken(
    brand.id,
    {
      token_ciphertext: enc.ciphertext,
      token_iv: enc.iv,
      token_expires_at: new Date(o.now.getTime() + long.expires_in * 1000).toISOString(),
      token_refreshed_at: at,
      threads_user_id: String(me.id),
      threads_username: me.username ?? null,
    },
    at,
  );
  await o.store.audit({
    brand_id: brand.id,
    post_id: null,
    actor: o.approverEmail,
    action: "brand.connected",
    detail: { threads_user_id: String(me.id), username: me.username ?? null, scopes: THREADS_SCOPES },
    at,
  });
  return { brand_id: brand.id, username: me.username ?? null };
}

export function tokenDecryptor(encKey: string): (b: BrandRow) => Promise<string> {
  return async (b) => {
    if (!b.token_ciphertext || !b.token_iv) throw new Error("brand has no token");
    return decryptSecret(b.token_ciphertext, b.token_iv, encKey);
  };
}

/** Daily cron: refresh tokens older than 7 days (Meta requires >= 24h age). */
export async function refreshTokens(o: {
  store: Store;
  threads: Pick<ThreadsClient, "refreshLongLived">;
  encKey: string;
  now: Date;
}): Promise<{ refreshed: string[]; failed: string[] }> {
  const cutoff = new Date(o.now.getTime() - REFRESH_AFTER_MS).toISOString();
  const decrypt = tokenDecryptor(o.encKey);
  const refreshed: string[] = [];
  const failed: string[] = [];
  for (const b of await o.store.listBrandsNeedingRefresh(cutoff)) {
    const at = o.now.toISOString();
    try {
      const r = await o.threads.refreshLongLived(await decrypt(b));
      const enc = await encryptSecret(r.access_token, o.encKey);
      await o.store.setBrandToken(
        b.id,
        {
          token_ciphertext: enc.ciphertext,
          token_iv: enc.iv,
          token_expires_at: new Date(o.now.getTime() + r.expires_in * 1000).toISOString(),
          token_refreshed_at: at,
        },
        at,
      );
      await o.store.audit({ brand_id: b.id, post_id: null, actor: "system:cron", action: "token.refreshed", at });
      refreshed.push(b.id);
    } catch (err) {
      await o.store.audit({
        brand_id: b.id,
        post_id: null,
        actor: "system:cron",
        action: "token.refresh_failed",
        detail: { message: err instanceof Error ? err.message : String(err) },
        at,
      });
      failed.push(b.id);
    }
  }
  return { refreshed, failed };
}
