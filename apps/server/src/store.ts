import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { RoomEvent } from "./events.ts";

export interface StoredRoom {
  roomId: string;
  code: string;
  createdAt: number;
}

/**
 * The append-only event log in SQLite (spec: Architecture). Every room's
 * events are kept in order; scores, flags, and the whole room are rebuilt
 * from them after a restart. Rows are never updated or deleted.
 */
export class EventStore {
  private readonly db: DatabaseSync;
  private readonly insert: StatementSync;
  private readonly select: StatementSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        room_id TEXT NOT NULL REFERENCES rooms(room_id),
        seq INTEGER NOT NULL,
        at INTEGER NOT NULL,
        type TEXT NOT NULL,
        body TEXT NOT NULL,
        PRIMARY KEY (room_id, seq)
      );
    `);
    this.insert = this.db.prepare("INSERT INTO events (room_id, seq, at, type, body) VALUES (?, ?, ?, ?, ?)");
    this.select = this.db.prepare("SELECT body FROM events WHERE room_id = ? ORDER BY seq");
  }

  createRoom(roomId: string, code: string, createdAt: number): void {
    this.db.prepare("INSERT INTO rooms (room_id, code, created_at) VALUES (?, ?, ?)").run(roomId, code, createdAt);
  }

  codeTaken(code: string): boolean {
    return this.db.prepare("SELECT 1 FROM rooms WHERE code = ?").get(code) !== undefined;
  }

  /** Append one event. The primary key refuses a second event with the same number. */
  append(roomId: string, event: RoomEvent): void {
    this.insert.run(roomId, event.seq, event.at, event.type, JSON.stringify(event));
  }

  /** Append several events in one transaction. */
  appendAll(roomId: string, events: readonly RoomEvent[]): void {
    this.db.exec("BEGIN");
    try {
      for (const e of events) this.append(roomId, e);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  load(roomId: string): RoomEvent[] {
    return this.select.all(roomId).map((row) => JSON.parse(String((row as { body: string }).body)) as RoomEvent);
  }

  rooms(): StoredRoom[] {
    return this.db
      .prepare("SELECT room_id, code, created_at FROM rooms ORDER BY created_at")
      .all()
      .map((r) => {
        const row = r as { room_id: string; code: string; created_at: number };
        return { roomId: row.room_id, code: row.code, createdAt: Number(row.created_at) };
      });
  }

  close(): void {
    this.db.close();
  }
}
