// Entry point for Cloudflare, which allows nothing but the handler to be exported here.

import { createWorker } from "./accounts.ts";

export default createWorker();
