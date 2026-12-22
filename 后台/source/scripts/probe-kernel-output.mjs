import mysql from "mysql2/promise";

const stage = Number(process.argv[2] || 2);
const canvasId = process.argv[3] || "294762ed-335a-4672-8f40-1c41fbbbd980";
const connection = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});
const [rows] = await connection.execute(
  `SELECT t.node_id, t.output_json FROM xiaoluo_v2_kernel_tasks t
     JOIN xiaoluo_v2_kernel_runs r ON r.id=t.run_id
    WHERE r.canvas_id=? AND t.node_id LIKE ? AND t.status='succeeded'
    ORDER BY t.completed_at DESC LIMIT 1`,
  [canvasId, `planned_rebuild_0${stage}_%`],
);
await connection.end();
if (!rows.length) throw new Error("no row");
const output = JSON.parse(rows[0].output_json);
function walk(value, path, depth) {
  if (depth > 3) return;
  if (typeof value === "string") {
    console.log(`${path} string(${value.length}) ${JSON.stringify(value.slice(0, 80))}`);
    return;
  }
  if (Array.isArray(value)) {
    console.log(`${path} array(${value.length})`);
    if (value[0]) walk(value[0], `${path}[0]`, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    console.log(`${path} object keys=${Object.keys(value).join(",")}`);
    for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`, depth + 1);
    return;
  }
  console.log(`${path} ${String(value)}`);
}
console.log(rows[0].node_id, "output_json", rows[0].output_json.length);
walk(output, "output", 0);
