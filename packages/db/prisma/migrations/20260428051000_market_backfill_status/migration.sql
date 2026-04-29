-- Add market-level backfill progress tracking for historical ingestion.
CREATE TABLE IF NOT EXISTS "public"."market_backfill_status" (
  "condition_id" TEXT NOT NULL,
  "market_title" TEXT NOT NULL,
  "market_slug" TEXT,
  "closed" BOOLEAN NOT NULL,
  "volume" DECIMAL(30,10),
  "last_offset" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL,
  "error_message" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "market_backfill_status_pkey" PRIMARY KEY ("condition_id")
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'large_bets'
      AND column_name = 'is_first_bet'
  ) THEN
    ALTER TABLE "public"."large_bets" ALTER COLUMN "is_first_bet" DROP NOT NULL;
    ALTER TABLE "public"."large_bets" ALTER COLUMN "is_first_bet" DROP DEFAULT;
  END IF;
END $$;
