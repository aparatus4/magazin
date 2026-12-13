import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203051701 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "quote_analysis" drop constraint if exists "quote_analysis_job_id_unique";`);
    this.addSql(`alter table if exists "quote_asset" drop constraint if exists "quote_asset_quarantine_key_unique";`);
    this.addSql(`alter table if exists "quote_asset" drop constraint if exists "quote_asset_staging_key_unique";`);
    this.addSql(`alter table if exists "quote_asset" drop constraint if exists "quote_asset_public_asset_id_unique";`);
    this.addSql(`create table if not exists "quote" ("id" text not null, "owner_customer_id" text not null, "status" text check ("status" in ('draft', 'upload_pending', 'quarantined', 'processing', 'review_required', 'estimated', 'sent', 'accepted', 'converted', 'expired', 'cancelled', 'rejected')) not null, "process_key" text not null, "material_key" text not null, "finish_key" text not null, "quantity" integer not null, "infill_percent" real null, "layer_height_mm" real null, "customer_notes" text null, "aggregate_version" integer not null default 1, "spec_revision" integer not null default 1, "currency_code" text not null default 'ron', "total_minor" integer null, "pricing_version" text null, "pricing_snapshot" jsonb null, "snapshot_sha256" text null, "assigned_staff_user_id" text null, "expires_at" timestamptz null, "accepted_at" timestamptz null, "converted_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "quote_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_deleted_at" ON "quote" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "quote_asset" ("id" text not null, "public_asset_id" text not null, "role" text check ("role" in ('model')) not null, "spec_revision" integer not null, "original_filename" text not null, "extension" text not null, "declared_content_type" text not null, "staging_key" text null, "quarantine_key" text null, "claimed_byte_size" integer not null, "byte_size" integer null, "client_sha256_claim" text null, "sha256" text null, "state" text check ("state" in ('intent', 'uploaded', 'quarantined', 'processing', 'retryable_error', 'accepted', 'rejected', 'deleted', 'expired', 'abandoned')) not null, "intent_expires_at" timestamptz null, "finalized_at" timestamptz null, "retention_deadline" timestamptz null, "sign_count" integer not null default 0, "finalize_attempt_count" integer not null default 0, "parse_attempt_count" integer not null default 0, "analysis_job_id" text null, "virus_scan_state" text check ("virus_scan_state" in ('pending', 'clean', 'infected', 'error')) not null default 'pending', "virus_scanner_version" text null, "virus_scan_completed_at" timestamptz null, "quote_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "quote_asset_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_asset_public_asset_id_unique" ON "quote_asset" ("public_asset_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_asset_staging_key_unique" ON "quote_asset" ("staging_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_asset_quarantine_key_unique" ON "quote_asset" ("quarantine_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_asset_quote_id" ON "quote_asset" ("quote_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_asset_deleted_at" ON "quote_asset" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "quote_analysis" ("id" text not null, "job_id" text not null, "input_sha256" text not null, "spec_revision" integer not null, "schema_version" integer not null, "parser_version" text not null, "analysis_state" text check ("analysis_state" in ('valid', 'review_required', 'rejected')) not null, "unit" text check ("unit" in ('mm', 'inch', 'unknown')) null, "bounds_x_mm" real null, "bounds_y_mm" real null, "bounds_z_mm" real null, "volume_mm3" real null, "vertex_count" integer null, "triangle_count" integer null, "component_count" integer null, "watertight" boolean null, "manifold" boolean null, "rejection_reason" text null, "completed_at" timestamptz not null, "quote_id" text not null, "asset_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "quote_analysis_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_analysis_job_id_unique" ON "quote_analysis" ("job_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_analysis_quote_id" ON "quote_analysis" ("quote_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_analysis_asset_id" ON "quote_analysis" ("asset_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_analysis_deleted_at" ON "quote_analysis" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "quote_event" ("id" text not null, "event_type" text not null, "actor_type" text check ("actor_type" in ('customer', 'user', 'system', 'worker')) not null, "actor_id" text null, "from_status" text null, "to_status" text null, "public_message" text null, "aggregate_version" integer not null, "spec_revision" integer not null, "occurred_at" timestamptz not null, "quote_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "quote_event_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_event_quote_id" ON "quote_event" ("quote_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_quote_event_deleted_at" ON "quote_event" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "quote_asset" add constraint "quote_asset_quote_id_foreign" foreign key ("quote_id") references "quote" ("id") on update cascade;`);

    this.addSql(`alter table if exists "quote_analysis" add constraint "quote_analysis_quote_id_foreign" foreign key ("quote_id") references "quote" ("id") on update cascade;`);
    this.addSql(`alter table if exists "quote_analysis" add constraint "quote_analysis_asset_id_foreign" foreign key ("asset_id") references "quote_asset" ("id") on update cascade;`);

    this.addSql(`alter table if exists "quote_event" add constraint "quote_event_quote_id_foreign" foreign key ("quote_id") references "quote" ("id") on update cascade;`);

    // The extension allowlist, enforced by the database because the column is
    // `text`: a Medusa DML enum value may not begin with a digit, and `"3mf"`
    // makes every CLI that loads the module die inside `db:generate` (see the
    // model comment). The contract owns the same three values.
    this.addSql(
      `alter table if exists "quote_asset" add constraint "quote_asset_extension_check" check ("extension" in ('stl', 'obj', '3mf'));`
    );

    // Supplemental indexes the generator does not emit (§9.7 item 2559).
    //
    // One live asset per spec revision: it is what makes "the file for this
    // revision" a single answer, so a retried finalize cannot attach a second
    // model to a revision the parser already read.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_asset_live_revision" ON "quote_asset" ("quote_id", "spec_revision") WHERE "deleted_at" IS NULL AND "state" NOT IN ('deleted', 'expired', 'abandoned');`
    );
    // Analysis idempotency: a redelivered worker result must land on the same
    // row rather than appending a second verdict.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_analysis_idempotency" ON "quote_analysis" ("asset_id", "parser_version", "input_sha256") WHERE "deleted_at" IS NULL;`
    );
    // Customer reads scope by owner, the Admin board filters by status and
    // assignment, and the expiry sweep scans by `expires_at`.
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_owner_customer_id" ON "quote" ("owner_customer_id") WHERE "deleted_at" IS NULL;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_status" ON "quote" ("status") WHERE "deleted_at" IS NULL;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_assigned_staff_user_id" ON "quote" ("assigned_staff_user_id") WHERE "deleted_at" IS NULL;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_expires_at" ON "quote" ("expires_at") WHERE "deleted_at" IS NULL;`
    );
    // Intent sweep: a staging object whose intent expired and was never
    // finalized (item 2578).
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_asset_state_expiry" ON "quote_asset" ("state", "intent_expires_at") WHERE "deleted_at" IS NULL;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "quote_asset" drop constraint if exists "quote_asset_extension_check";`);
    this.addSql(`alter table if exists "quote_asset" drop constraint if exists "quote_asset_quote_id_foreign";`);

    this.addSql(`alter table if exists "quote_analysis" drop constraint if exists "quote_analysis_quote_id_foreign";`);

    this.addSql(`alter table if exists "quote_event" drop constraint if exists "quote_event_quote_id_foreign";`);

    this.addSql(`alter table if exists "quote_analysis" drop constraint if exists "quote_analysis_asset_id_foreign";`);

    this.addSql(`drop table if exists "quote" cascade;`);

    this.addSql(`drop table if exists "quote_asset" cascade;`);

    this.addSql(`drop table if exists "quote_analysis" cascade;`);

    this.addSql(`drop table if exists "quote_event" cascade;`);
  }

}