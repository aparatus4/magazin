import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * The parser's review reasons (§9.7 item 2574).
 *
 * Additive and nullable: an analysis written before this column existed, or a
 * clean file with nothing to report, stays readable and projects `[]`. The
 * check is deliberately about shape only — a JSON array of at most eight
 * entries — because the vocabulary itself is the shared contract's enum and is
 * enforced on write; the database's job is to refuse a scalar or a runaway
 * document, not to duplicate a list that will grow.
 */
export class Migration20261203170426 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "quote_analysis" add column if not exists "review_reasons" jsonb null;`
    );
    this.addSql(
      `alter table if exists "quote_analysis" drop constraint if exists "quote_analysis_review_reasons_check";`
    );
    this.addSql(
      `alter table if exists "quote_analysis" add constraint "quote_analysis_review_reasons_check" check ("review_reasons" is null or (jsonb_typeof("review_reasons") = 'array' and jsonb_array_length("review_reasons") <= 8));`
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "quote_analysis" drop constraint if exists "quote_analysis_review_reasons_check";`
    );
    this.addSql(
      `alter table if exists "quote_analysis" drop column if exists "review_reasons";`
    );
  }
}
