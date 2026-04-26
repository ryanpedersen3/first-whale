import { config } from "dotenv";
import { resolve } from "path";
import { envSchema } from "@first-whale/shared";

config({ path: resolve(__dirname, "../../../.env") });
config();

export const env = envSchema.parse(process.env);
