import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { createPool } from "mysql2/promise";
import { serverRuntimeConfig } from "./server-runtime-config";

const NODE_RUNTIME =
  typeof process !== "undefined" && Boolean(process.versions?.node);

const nodePoolGlobal = globalThis as typeof globalThis & {
  __xiaoluoMysqlPool?: Pool;
};

function createMysqlPool() {
  const database = serverRuntimeConfig().database;
  if (database.driver !== "mysql") {
    throw new Error("MySQL 连接池仅在云端数据库模式下可用");
  }
  const { mysql } = database;
  return createPool({
    host: mysql.host,
    port: mysql.port,
    user: mysql.user,
    password: mysql.password,
    database: mysql.database,
    charset: "utf8mb4",
    dateStrings: true,
    connectionLimit: NODE_RUNTIME ? 20 : 10,
    // Cloudflare Workers bind network I/O to the request that created it.
    // Never retain idle MySQL sockets for reuse by a later request.
    maxIdle: NODE_RUNTIME ? 10 : 0,
    idleTimeout: NODE_RUNTIME ? 30_000 : 1_000,
    enableKeepAlive: true,
    waitForConnections: true,
    queueLimit: 0,
    connectTimeout: 8_000,
    disableEval: true,
    ssl:
      mysql.sslMode === "disabled"
        ? undefined
        : {
            rejectUnauthorized: mysql.sslMode === "required",
            ...(mysql.sslCa ? { ca: mysql.sslCa } : {}),
          },
  });
}

export async function getMysqlPool() {
  if (NODE_RUNTIME) {
    // 本地 / Node 部署复用进程级连接池，避免每请求建池耗尽 MySQL 连接。
    nodePoolGlobal.__xiaoluoMysqlPool ??= createMysqlPool();
    return nodePoolGlobal.__xiaoluoMysqlPool;
  }
  // Workers 运行时的 socket 绑定请求上下文，只能按请求新建池。
  return createMysqlPool();
}

async function withMysqlPool<T>(operation: (database: Pool) => Promise<T>) {
  const database = await getMysqlPool();
  try {
    return await operation(database);
  } finally {
    if (!NODE_RUNTIME) await database.end();
  }
}

export async function mysqlRows<T extends RowDataPacket>(
  sql: string,
  values: unknown[] = [],
) {
  return withMysqlPool(async (database) => {
    const [rows] = await database.execute<T[]>(sql, values as never);
    return rows;
  });
}

export async function mysqlExecute(
  sql: string,
  values: unknown[] = [],
) {
  return withMysqlPool(async (database) => {
    const [result] = await database.execute<ResultSetHeader>(
      sql,
      values as never,
    );
    return result;
  });
}

export async function mysqlTransaction<T>(
  operation: (connection: PoolConnection) => Promise<T>,
) {
  return withMysqlPool(async (database) => {
    const connection = await database.getConnection();
    try {
      await connection.beginTransaction();
      const result = await operation(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });
}

export function mysqlNow(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600_000).toISOString().replace("T", " ").replace("Z", "");
}
