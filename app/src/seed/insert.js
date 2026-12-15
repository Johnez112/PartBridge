/**
 * Bulk insert helper for the seed: multi-row INSERT statements that stay below
 * PostgreSQL's limit of 65 535 parameters per statement.
 */

const MAX_PARAMS = 60000;

/**
 * Inserts rows (plain objects with the same keys) into a table in chunks.
 * @param {object} client pg client inside a transaction
 * @param {string} table table name
 * @param {Array<object>} rows rows to insert
 * @returns {Promise<number>} number of inserted rows
 */
export async function bulkInsert(client, table, rows) {
  if (rows.length === 0) return 0;
  const columns = Object.keys(rows[0]);
  const perChunk = Math.max(1, Math.floor(MAX_PARAMS / columns.length));
  for (let start = 0; start < rows.length; start += perChunk) {
    const chunk = rows.slice(start, start + perChunk);
    const values = [];
    const tuples = chunk.map((row, r) => {
      const placeholders = columns.map((col, c) => {
        values.push(row[col]);
        return `$${r * columns.length + c + 1}`;
      });
      return `(${placeholders.join(',')})`;
    });
    await client.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${tuples.join(',')}`, values);
  }
  return rows.length;
}
