export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;

  ENVIRONMENT: string;
  THREADS_GRAPH_BASE: string;
  THREADS_OAUTH_BASE: string;
  THREADS_AUTHORIZE_URL: string;

  // Secrets (deployment-specific values are secrets so the public repo stays operator-neutral)
  PUBLIC_BASE_URL: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  APPROVER_EMAILS: string;
  THREADS_APP_ID: string;
  THREADS_APP_SECRET: string;
  AGENT_API_KEY: string;
  TOKEN_ENC_KEY: string;
  STATE_HMAC_KEY: string;
  /** Local development only: bypass Access with this email when ENVIRONMENT=development. */
  DEV_APPROVER_EMAIL?: string;
}
