import { Pool as NeonPool, neonConfig } from "@neondatabase/serverless";
import { Pool as PgPool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export interface DbClient {
  query<T extends QueryResultRow = Record<string, unknown>>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
  release(): void;
}

export interface DbPool {
  query<T extends QueryResultRow = Record<string, unknown>>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
  connect(): Promise<DbClient>;
  end(): Promise<void>;
}

const globalForDb = globalThis as unknown as {
  __growspherePools?: Map<string, DbPool>;
};

function getPoolMap(): Map<string, DbPool> {
  if (!globalForDb.__growspherePools) {
    globalForDb.__growspherePools = new Map();
  }
  return globalForDb.__growspherePools;
}

function isLocalhostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1"
    );
  } catch {
    return url.includes("localhost") || url.includes("127.0.0.1");
  }
}

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL environment variable is not set");
  }
  return url;
}

export function getPool(connectionString?: string): DbPool {
  const url = connectionString || getDatabaseUrl();
  const pools = getPoolMap();
  const existing = pools.get(url);
  if (existing) {
    return existing;
  }

  let pool: DbPool;
  if (isLocalhostUrl(url)) {
    pool = new PgPool({
      connectionString: url,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    }) as unknown as DbPool;
  } else {
    // @neondatabase/serverless Pool for Neon in Node.js runtime
    if (typeof WebSocket !== "undefined") {
      neonConfig.webSocketConstructor = WebSocket;
    }
    pool = new NeonPool({
      connectionString: url,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    }) as unknown as DbPool;
  }

  pools.set(url, pool);
  return pool;
}

function isTransientConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("connection terminated") ||
    msg.includes("econnreset") ||
    msg.includes("econnrefused") ||
    msg.includes("timeout") ||
    msg.includes("socket hang up") ||
    msg.includes("57p01")
  );
}

/**
 * Execute a query with a single retry on transient Neon cold-start errors.
 */
export async function queryWithRetry<T extends QueryResultRow = Record<string, unknown>>(
  text: string,
  params?: unknown[],
  connectionString?: string
): Promise<QueryResult<T>> {
  const pool = getPool(connectionString);
  try {
    return await pool.query<T>(text, params);
  } catch (err) {
    if (isTransientConnectionError(err)) {
      return await pool.query<T>(text, params);
    }
    throw err;
  }
}

/**
 * Run a callback inside an interactive SQL transaction with BEGIN/COMMIT/ROLLBACK
 * and guaranteed client release in finally.
 */
export async function withTransaction<T>(
  fn: (client: DbClient) => Promise<T>,
  connectionString?: string
): Promise<T> {
  const pool = getPool(connectionString);
  let client: DbClient;
  try {
    client = await pool.connect();
  } catch (err) {
    if (isTransientConnectionError(err)) {
      client = await pool.connect();
    } else {
      throw err;
    }
  }

  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

export type { PoolClient };
