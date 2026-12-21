import type { Database as SqlJsDatabase, SqlValue } from 'sql.js';
import type { SqlDatabasePort, SqlStatementPort } from '../../shared/sql-port';
import { runMigrations, SCHEMA_DDL } from '../../shared/sql-port';

function normalizeBindParam(val: unknown): SqlValue {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'bigint') return Number(val);
  if (
    typeof val === 'number' ||
    typeof val === 'string' ||
    val instanceof Uint8Array
  ) {
    return val;
  }
  return String(val);
}

/**
 * Bọc `sql.js` WASM Database thành interface đồng bộ `SqlDatabasePort`
 * tương thích 100% với `node:sqlite` (`DatabaseSync`).
 */
export class SqlJsDatabaseAdapter implements SqlDatabasePort {
  readonly raw: SqlJsDatabase;

  constructor(raw: SqlJsDatabase) {
    this.raw = raw;
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  prepare(sql: string): SqlStatementPort {
    const rawDb = this.raw;
    return {
      get(...params: unknown[]): unknown {
        const stmt = rawDb.prepare(sql);
        try {
          if (params.length > 0) {
            stmt.bind(params.map(normalizeBindParam));
          }
          if (!stmt.step()) return undefined;
          return stmt.getAsObject();
        } finally {
          stmt.free();
        }
      },

      all(...params: unknown[]): unknown[] {
        const stmt = rawDb.prepare(sql);
        const rows: unknown[] = [];
        try {
          if (params.length > 0) {
            stmt.bind(params.map(normalizeBindParam));
          }
          while (stmt.step()) {
            rows.push(stmt.getAsObject());
          }
          return rows;
        } finally {
          stmt.free();
        }
      },

      run(...params: unknown[]): {
        changes: number;
        lastInsertRowid: number;
      } {
        const stmt = rawDb.prepare(sql);
        try {
          if (params.length > 0) {
            stmt.bind(params.map(normalizeBindParam));
          }
          stmt.step();
        } finally {
          stmt.free();
        }
        const changes = rawDb.getRowsModified();
        let lastInsertRowid = 0;
        const trimmed = sql.trimStart().toUpperCase();
        if (trimmed.startsWith('INSERT')) {
          const res = rawDb.exec('SELECT last_insert_rowid() AS id;');
          const val = res[0]?.values?.[0]?.[0];
          lastInsertRowid = typeof val === 'number' ? val : Number(val ?? 0);
        }
        return { changes, lastInsertRowid };
      },
    };
  }

  exportBytes(): Uint8Array {
    return this.raw.export();
  }

  close(): void {
    this.raw.close();
  }
}

export function initializeSqlJsSchema(
  adapter: SqlJsDatabaseAdapter,
  defaultDeviceName = 'Galaxy-A56'
): void {
  adapter.exec('PRAGMA foreign_keys = ON;');
  adapter.exec(SCHEMA_DDL);
  runMigrations(adapter, defaultDeviceName);
}

/**
 * Chuyển `Uint8Array` sang Base64 để ghi an toàn qua `@capacitor/filesystem`.
 */
export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface BinaryPersistencePort {
  readDbBytes(): Promise<Uint8Array | null>;
  writeDbBytesAtomic(bytes: Uint8Array): Promise<void>;
}

/**
 * Động cơ SQLite cục bộ chạy hoàn toàn Offline trên Android (Samsung Galaxy A56)
 * sử dụng `sql.js` WASM và ghi nguyên tử xuống `Directory.Data`.
 */
export class ClientSqliteEngine {
  private adapter: SqlJsDatabaseAdapter | null = null;
  private initPromise: Promise<SqlJsDatabaseAdapter> | null = null;
  private persistQueue: Promise<void> = Promise.resolve();
  private readonly persistence: BinaryPersistencePort;
  private readonly deviceName: string;

  constructor(
    persistence: BinaryPersistencePort,
    deviceName = 'Galaxy-A56'
  ) {
    this.persistence = persistence;
    this.deviceName = deviceName;
  }

  async getDb(): Promise<SqlJsDatabaseAdapter> {
    if (this.adapter) return this.adapter;
    if (!this.initPromise) {
      this.initPromise = this.open();
    }
    this.adapter = await this.initPromise;
    return this.adapter;
  }

  private async open(): Promise<SqlJsDatabaseAdapter> {
    const initSqlJs = (await import('sql.js')).default;
    const SQL = await initSqlJs({
      locateFile: (file: string) => `/sqljs/${file}`,
    });
    const existingBytes = await this.persistence.readDbBytes();
    const raw =
      existingBytes && existingBytes.byteLength > 0
        ? new SQL.Database(existingBytes)
        : new SQL.Database();
    const adapter = new SqlJsDatabaseAdapter(raw);
    initializeSqlJsSchema(adapter, this.deviceName);
    if (!existingBytes || existingBytes.byteLength === 0) {
      await this.persistence.writeDbBytesAtomic(adapter.exportBytes());
    }
    return adapter;
  }

  async persist(): Promise<void> {
    const db = await this.getDb();
    const snapshot = db.exportBytes();
    this.persistQueue = this.persistQueue
      .catch(() => undefined)
      .then(() => this.persistence.writeDbBytesAtomic(snapshot));
    await this.persistQueue;
  }

  async runMutation<T>(fn: (db: SqlJsDatabaseAdapter) => T): Promise<T> {
    const db = await this.getDb();
    const result = fn(db);
    await this.persist();
    return result;
  }

  async runQuery<T>(fn: (db: SqlJsDatabaseAdapter) => T): Promise<T> {
    const db = await this.getDb();
    return fn(db);
  }
}
