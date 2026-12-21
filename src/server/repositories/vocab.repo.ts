import type { SqlDatabasePort } from '../../shared/sql-port';
import type { Language } from '../../shared/types';

export interface UpsertVocabInput {
  lang: Language;
  baseTarget: string;
  baseVi: string;
  itemType?: 'WORD' | 'PHRASE';
}

export function normalizeVocabTargetKey(baseTarget: string): string {
  return baseTarget.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Upsert từ / cụm từ gốc vào `vocab_items` (chống trùng lặp theo `(lang, lower(base_target))`),
 * trả về `{ id, insertedOrUpdated }`.
 */
export function upsertVocabItem(
  db: SqlDatabasePort,
  input: UpsertVocabInput,
  nowIso: string = new Date().toISOString()
): { id: number } {
  const cleanTarget = input.baseTarget.trim();
  const cleanVi = input.baseVi.trim();
  const baseTargetNorm = normalizeVocabTargetKey(cleanTarget);
  const itemType =
    input.itemType ?? (cleanTarget.includes(' ') ? 'PHRASE' : 'WORD');

  db.prepare(
    `INSERT INTO vocab_items (lang, item_type, base_target, base_target_norm, base_vi, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(lang, base_target_norm) DO UPDATE SET
       base_vi = excluded.base_vi,
       base_target = excluded.base_target`
  ).run(input.lang, itemType, cleanTarget, baseTargetNorm, cleanVi, nowIso);

  const row = db
    .prepare(
      'SELECT id FROM vocab_items WHERE lang = ? AND base_target_norm = ?'
    )
    .get(input.lang, baseTargetNorm) as { id: number };

  return { id: Number(row.id) };
}
