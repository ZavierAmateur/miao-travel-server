import { migrate } from "./schema.js";
await migrate(process.env);
console.log("PostgreSQL test schema ready");
