import { resolve } from "node:path";

import { config as loadEnv } from "dotenv";

loadEnv({ path: resolve(__dirname, "../../../../.env"), quiet: true });
