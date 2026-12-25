// Runs one of the TypeScript scripts here through Vite, because plain Node cannot follow
// the extensionless imports in src/. No server is started and nothing is sent anywhere.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const [file, ...args] = process.argv.slice(2);
const { module } = await runnerImport(resolve(here, file), { root: resolve(here, ".."), configFile: false, logLevel: "error" });
process.exitCode = await module.main(args);
