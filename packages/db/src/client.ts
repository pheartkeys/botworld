import { readdir, readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export type DbRow = Record<string, any>;

export interface DbQueryResult<R extends DbRow = DbRow> {
  rows: R[];
  rowCount: number | null;
}

export interface DbClient {
  query<R extends DbRow = any>(text: string, values?: any[]): Promise<DbQueryResult<R>>;
}

export interface DbPoolClient extends DbClient {
  release(): void;
}

export interface DbPool {
  query<R extends DbRow = any>(text: string, values?: any[]): Promise<DbQueryResult<R>>;
  connect(): Promise<DbPoolClient>;
  end(): Promise<void>;
}

export interface TenantContext {
  workspaceId: string;
  occupantId?: string;
}

async function probeTcpReachable(connectionString: string, timeoutMs = 250): Promise<boolean> {
  let host = '127.0.0.1';
  let port = 5432;
  try {
    const parsed = new URL(connectionString);
    if (parsed.hostname) {
      host = parsed.hostname;
    }
    if (parsed.port) {
      port = Number(parsed.port);
    }
  } catch {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };

    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function parsePgliteDataDir(connectionString: string): string | undefined {
  if (!connectionString.startsWith('pglite://')) {
    return undefined;
  }
  const suffix = connectionString.slice('pglite://'.length).trim();
  if (suffix.length === 0 || suffix === 'memory' || suffix === ':memory:') {
    return undefined;
  }
  return suffix;
}

function createPgBackend(connectionString: string): DbPool {
  const pool = new pg.Pool({ connectionString });
  return {
    async query<R extends DbRow = any>(text: string, values?: any[]): Promise<DbQueryResult<R>> {
      const res =
        values === undefined ? await pool.query<R>(text) : await pool.query<R>(text, values);
      return {
        rows: res.rows,
        rowCount: res.rowCount,
      };
    },
    async connect(): Promise<DbPoolClient> {
      const client = await pool.connect();
      let released = false;
      return {
        async query<R extends DbRow = any>(
          text: string,
          values?: any[],
        ): Promise<DbQueryResult<R>> {
          if (released) {
            throw new Error('Cannot execute query on a released DbPoolClient');
          }
          const res =
            values === undefined
              ? await client.query<R>(text)
              : await client.query<R>(text, values);
          return {
            rows: res.rows,
            rowCount: res.rowCount,
          };
        },
        release() {
          if (!released) {
            released = true;
            client.release();
          }
        },
      };
    },
    async end(): Promise<void> {
      await pool.end();
    },
  };
}

async function createPgliteBackend(dataDir?: string): Promise<DbPool> {
  const db = dataDir ? new PGlite(dataDir) : new PGlite();
  await db.waitReady;

  let locked = false;
  let closed = false;
  const waiters: Array<() => void> = [];

  const acquireLease = async (): Promise<() => void> => {
    if (closed) {
      throw new Error('DbPool has already been ended');
    }
    if (locked) {
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    }
    if (closed) {
      const next = waiters.shift();
      if (next) next();
      throw new Error('DbPool has already been ended');
    }
    locked = true;

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiters.shift();
      if (next) {
        next();
      } else {
        locked = false;
      }
    };
  };

  const executeOnPglite = async <R extends DbRow = any>(
    text: string,
    values?: any[],
  ): Promise<DbQueryResult<R>> => {
    if (values === undefined) {
      const results = await db.exec(text);
      const last = results[results.length - 1];
      const rows = (last?.rows ?? []) as R[];
      const rowCount = last ? (last.affectedRows ?? rows.length) : 0;
      return { rows, rowCount };
    }
    const res = await db.query<R>(text, values);
    return {
      rows: res.rows,
      rowCount: res.affectedRows ?? res.rows.length,
    };
  };

  const connect = async (): Promise<DbPoolClient> => {
    const releaseLease = await acquireLease();
    let clientReleased = false;
    return {
      async query<R extends DbRow = any>(
        text: string,
        values?: any[],
      ): Promise<DbQueryResult<R>> {
        if (clientReleased) {
          throw new Error('Cannot execute query on a released DbPoolClient');
        }
        return executeOnPglite<R>(text, values);
      },
      release() {
        if (!clientReleased) {
          clientReleased = true;
          releaseLease();
        }
      },
    };
  };

  return {
    connect,
    async query<R extends DbRow = any>(text: string, values?: any[]): Promise<DbQueryResult<R>> {
      const client = await connect();
      try {
        return await client.query<R>(text, values);
      } finally {
        client.release();
      }
    },
    async end(): Promise<void> {
      if (closed) return;
      const releaseLease = await acquireLease();
      closed = true;
      try {
        if (!db.closed) {
          await db.close();
        }
      } finally {
        releaseLease();
      }
    },
  };
}

export function createDbPool(connectionString?: string): DbPool {
  const connStr = (connectionString ?? process.env.DATABASE_URL ?? 'pglite://memory').trim();
  let backendPromise: Promise<DbPool> | null = null;
  let ended = false;

  const resolveBackend = (): Promise<DbPool> => {
    if (!backendPromise) {
      backendPromise = (async () => {
        if (connStr.startsWith('pglite://')) {
          return createPgliteBackend(parsePgliteDataDir(connStr));
        }
        if (connStr.startsWith('postgres://') || connStr.startsWith('postgresql://')) {
          if (process.env.FORCE_TCP_PG === '1') {
            return createPgBackend(connStr);
          }
          const reachable = await probeTcpReachable(connStr);
          if (reachable) {
            return createPgBackend(connStr);
          }
          return createPgliteBackend();
        }
        throw new Error(`Unsupported database connection string scheme: ${connStr}`);
      })();
    }
    return backendPromise;
  };

  return {
    async query<R extends DbRow = any>(text: string, values?: any[]): Promise<DbQueryResult<R>> {
      const backend = await resolveBackend();
      return backend.query<R>(text, values);
    },
    async connect(): Promise<DbPoolClient> {
      const backend = await resolveBackend();
      return backend.connect();
    },
    async end(): Promise<void> {
      if (ended) return;
      ended = true;
      if (backendPromise) {
        const backend = await backendPromise;
        await backend.end();
      }
    },
  };
}

export async function runMigrations(pool: DbPool, migrationsDir?: string): Promise<void> {
  const resolvedDir = migrationsDir ?? fileURLToPath(new URL('../migrations', import.meta.url));
  const entries = await readdir(resolvedDir);
  const sqlFiles = entries.filter((name) => name.endsWith('.sql')).sort();

  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at_ms BIGINT NOT NULL
      )
    `);

    const appliedRes = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations',
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const filename of sqlFiles) {
      if (applied.has(filename)) {
        continue;
      }
      const fullPath = path.join(resolvedDir, filename);
      const sql = await readFile(fullPath, 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, applied_at_ms) VALUES ($1, $2)',
          [filename, Date.now()],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    client.release();
  }
}

export async function withTenantContext<T>(
  pool: DbPool,
  ctx: TenantContext,
  fn: (tx: DbClient) => Promise<T>,
): Promise<T> {
  if (!ctx.workspaceId || ctx.workspaceId.trim().length === 0) {
    throw new Error('withTenantContext requires a non-empty workspaceId');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE botworld_app');
    await client.query(`SELECT set_config('app.current_workspace_id', $1, true)`, [
      ctx.workspaceId,
    ]);
    await client.query(`SELECT set_config('app.current_occupant_id', $1, true)`, [
      ctx.occupantId ?? '',
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure on aborted connection
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function withPublicCivicContext<T>(
  pool: DbPool,
  fn: (tx: DbClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE botworld_app');
    await client.query(`SELECT set_config('app.current_workspace_id', '', true)`);
    await client.query(`SELECT set_config('app.current_occupant_id', '', true)`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure on aborted connection
    }
    throw err;
  } finally {
    client.release();
  }
}
