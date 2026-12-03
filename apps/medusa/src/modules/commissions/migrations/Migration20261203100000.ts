import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * The anonymous analytics id on a commission (§9.6 item 2341, D-42).
 *
 * The deposit capture, the proof approval and the balance capture are recorded
 * server-side, and they are the funnel steps a customer can leave the page
 * before: the browser cannot report them. Carrying the visitor's anonymous id on
 * the commission is what lets those events join the browser's own funnel instead
 * of splitting it.
 *
 * Nullable because most rows will not have one: analytics is off until a visitor
 * opts in, and a brief started without consent records nothing.
 */
export class Migration20261203100000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "commission" add column if not exists "analytics_id" text null;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "commission" drop column if exists "analytics_id";`);
  }

}
