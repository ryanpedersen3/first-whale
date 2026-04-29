import { config } from "dotenv";
import pino from "pino";
import { resolve } from "path";
import { runIngestion } from "./ingestLargeBets";

config({ path: resolve(__dirname, "../../../.env"), override: true });

const logger = pino({ name: "large-bet-service" });

async function main(): Promise<void> {
  await runIngestion("live");
}

main().catch((error) => {
  logger.error({ err: error }, "service crashed");
  process.exit(1);
});
