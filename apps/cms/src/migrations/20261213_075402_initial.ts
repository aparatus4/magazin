import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  // Not emitted by the generator, and load-bearing: `schemaName: "payload"`
  // qualifies every object below with "payload". but nothing creates the schema.
  // Written here rather than left to `createdb`-style manual setup so a restore
  // into an empty database is one command (`payload migrate`) with no side
  // channel. Idempotent, so re-running an interrupted migration is safe.
  await db.execute(sql`CREATE SCHEMA IF NOT EXISTS "payload";`);
  await db.execute(sql`
   CREATE TYPE "payload"."_locales" AS ENUM('ro', 'en');
  CREATE TYPE "payload"."enum_projects_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__projects_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__projects_v_published_locale" AS ENUM('ro', 'en');
  CREATE TYPE "payload"."enum_journal_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__journal_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__journal_v_published_locale" AS ENUM('ro', 'en');
  CREATE TYPE "payload"."enum_materials_processes" AS ENUM('FDM', 'SLA', 'SLS', 'MJF');
  CREATE TYPE "payload"."enum_materials_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__materials_v_version_processes" AS ENUM('FDM', 'SLA', 'SLS', 'MJF');
  CREATE TYPE "payload"."enum__materials_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__materials_v_published_locale" AS ENUM('ro', 'en');
  CREATE TYPE "payload"."enum_testimonials_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__testimonials_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__testimonials_v_published_locale" AS ENUM('ro', 'en');
  CREATE TYPE "payload"."enum_homepage_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__homepage_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__homepage_v_published_locale" AS ENUM('ro', 'en');
  CREATE TYPE "payload"."enum_about_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__about_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "payload"."enum__about_v_published_locale" AS ENUM('ro', 'en');
  CREATE TABLE "payload"."users_sessions" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"created_at" timestamp(3) with time zone,
  	"expires_at" timestamp(3) with time zone NOT NULL
  );
  
  CREATE TABLE "payload"."users" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"email" varchar NOT NULL,
  	"reset_password_token" varchar,
  	"reset_password_expiration" timestamp(3) with time zone,
  	"salt" varchar,
  	"hash" varchar,
  	"reset_password_requested_at" timestamp(3) with time zone,
  	"login_attempts" numeric DEFAULT 0,
  	"lock_until" timestamp(3) with time zone
  );
  
  CREATE TABLE "payload"."media" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"alt" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"url" varchar,
  	"thumbnail_u_r_l" varchar,
  	"filename" varchar,
  	"mime_type" varchar,
  	"filesize" numeric,
  	"width" numeric,
  	"height" numeric,
  	"focal_x" numeric,
  	"focal_y" numeric,
  	"sizes_thumbnail_url" varchar,
  	"sizes_thumbnail_width" numeric,
  	"sizes_thumbnail_height" numeric,
  	"sizes_thumbnail_mime_type" varchar,
  	"sizes_thumbnail_filesize" numeric,
  	"sizes_thumbnail_filename" varchar,
  	"sizes_card_url" varchar,
  	"sizes_card_width" numeric,
  	"sizes_card_height" numeric,
  	"sizes_card_mime_type" varchar,
  	"sizes_card_filesize" numeric,
  	"sizes_card_filename" varchar,
  	"sizes_full_url" varchar,
  	"sizes_full_width" numeric,
  	"sizes_full_height" numeric,
  	"sizes_full_mime_type" varchar,
  	"sizes_full_filesize" numeric,
  	"sizes_full_filename" varchar
  );
  
  CREATE TABLE "payload"."projects_services" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"name" varchar
  );
  
  CREATE TABLE "payload"."projects_products_used" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"handle" varchar
  );
  
  CREATE TABLE "payload"."projects_gallery" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"image_id" integer
  );
  
  CREATE TABLE "payload"."projects" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"slug" varchar,
  	"year" numeric,
  	"cover_id" integer,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "payload"."enum_projects_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "payload"."projects_locales" (
  	"title" varchar,
  	"client" varchar,
  	"location" varchar,
  	"materials" varchar,
  	"duration" varchar,
  	"brief" jsonb,
  	"challenge" jsonb,
  	"process" jsonb,
  	"result" jsonb,
  	"client_quote" varchar,
  	"seo_title" varchar,
  	"seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_projects_v_version_services" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_projects_v_version_products_used" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"handle" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_projects_v_version_gallery" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"image_id" integer,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_projects_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_slug" varchar,
  	"version_year" numeric,
  	"version_cover_id" integer,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "payload"."enum__projects_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"snapshot" boolean,
  	"published_locale" "payload"."enum__projects_v_published_locale",
  	"latest" boolean
  );
  
  CREATE TABLE "payload"."_projects_v_locales" (
  	"version_title" varchar,
  	"version_client" varchar,
  	"version_location" varchar,
  	"version_materials" varchar,
  	"version_duration" varchar,
  	"version_brief" jsonb,
  	"version_challenge" jsonb,
  	"version_process" jsonb,
  	"version_result" jsonb,
  	"version_client_quote" varchar,
  	"version_seo_title" varchar,
  	"version_seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."journal_categories" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"name" varchar
  );
  
  CREATE TABLE "payload"."journal_related_products" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"handle" varchar
  );
  
  CREATE TABLE "payload"."journal" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"slug" varchar,
  	"cover_id" integer,
  	"author" varchar,
  	"published_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "payload"."enum_journal_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "payload"."journal_locales" (
  	"title" varchar,
  	"excerpt" varchar,
  	"body" jsonb,
  	"seo_title" varchar,
  	"seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_journal_v_version_categories" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_journal_v_version_related_products" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"handle" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_journal_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_slug" varchar,
  	"version_cover_id" integer,
  	"version_author" varchar,
  	"version_published_at" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "payload"."enum__journal_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"snapshot" boolean,
  	"published_locale" "payload"."enum__journal_v_published_locale",
  	"latest" boolean
  );
  
  CREATE TABLE "payload"."_journal_v_locales" (
  	"version_title" varchar,
  	"version_excerpt" varchar,
  	"version_body" jsonb,
  	"version_seo_title" varchar,
  	"version_seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."materials_processes" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "payload"."enum_materials_processes",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "payload"."materials_colors" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"hex" varchar
  );
  
  CREATE TABLE "payload"."materials_colors_locales" (
  	"name" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" varchar NOT NULL
  );
  
  CREATE TABLE "payload"."materials_compatible_products" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"handle" varchar
  );
  
  CREATE TABLE "payload"."materials" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"slug" varchar,
  	"image_id" integer,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "payload"."enum_materials_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "payload"."materials_locales" (
  	"name" varchar,
  	"properties_strength" varchar,
  	"properties_heat_resistance" varchar,
  	"properties_food_safe" varchar,
  	"properties_uv_stability" varchar,
  	"care" jsonb,
  	"description" jsonb,
  	"seo_title" varchar,
  	"seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_materials_v_version_processes" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "payload"."enum__materials_v_version_processes",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "payload"."_materials_v_version_colors" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"hex" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_materials_v_version_colors_locales" (
  	"name" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_materials_v_version_compatible_products" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"handle" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_materials_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_slug" varchar,
  	"version_image_id" integer,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "payload"."enum__materials_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"snapshot" boolean,
  	"published_locale" "payload"."enum__materials_v_published_locale",
  	"latest" boolean
  );
  
  CREATE TABLE "payload"."_materials_v_locales" (
  	"version_name" varchar,
  	"version_properties_strength" varchar,
  	"version_properties_heat_resistance" varchar,
  	"version_properties_food_safe" varchar,
  	"version_properties_uv_stability" varchar,
  	"version_care" jsonb,
  	"version_description" jsonb,
  	"version_seo_title" varchar,
  	"version_seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."testimonials" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"product_or_service" varchar,
  	"permission" boolean DEFAULT false,
  	"image_id" integer,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "payload"."enum_testimonials_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "payload"."testimonials_locales" (
  	"quote" varchar,
  	"context" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_testimonials_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_name" varchar,
  	"version_product_or_service" varchar,
  	"version_permission" boolean DEFAULT false,
  	"version_image_id" integer,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "payload"."enum__testimonials_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"snapshot" boolean,
  	"published_locale" "payload"."enum__testimonials_v_published_locale",
  	"latest" boolean
  );
  
  CREATE TABLE "payload"."_testimonials_v_locales" (
  	"version_quote" varchar,
  	"version_context" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."payload_kv" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"key" varchar NOT NULL,
  	"data" jsonb NOT NULL
  );
  
  CREATE TABLE "payload"."payload_locked_documents" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"global_slug" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload"."payload_locked_documents_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer,
  	"media_id" integer,
  	"projects_id" integer,
  	"journal_id" integer,
  	"materials_id" integer,
  	"testimonials_id" integer
  );
  
  CREATE TABLE "payload"."payload_preferences" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"key" varchar,
  	"value" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload"."payload_preferences_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer
  );
  
  CREATE TABLE "payload"."payload_migrations" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"batch" numeric,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload"."homepage_hero_slides_ctas" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"href" varchar
  );
  
  CREATE TABLE "payload"."homepage_hero_slides" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"eyebrow" varchar,
  	"title" varchar,
  	"copy" varchar,
  	"image_id" integer
  );
  
  CREATE TABLE "payload"."homepage_selected_products" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"handle" varchar
  );
  
  CREATE TABLE "payload"."homepage_selected_projects" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"slug" varchar
  );
  
  CREATE TABLE "payload"."homepage" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"announcement_enabled" boolean DEFAULT false,
  	"featured_collection" varchar,
  	"_status" "payload"."enum_homepage_status" DEFAULT 'draft',
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  
  CREATE TABLE "payload"."homepage_locales" (
  	"announcement_text" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_homepage_v_version_hero_slides_ctas" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"href" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_homepage_v_version_hero_slides" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"eyebrow" varchar,
  	"title" varchar,
  	"copy" varchar,
  	"image_id" integer,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_homepage_v_version_selected_products" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"handle" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_homepage_v_version_selected_projects" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"slug" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_homepage_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"version_announcement_enabled" boolean DEFAULT false,
  	"version_featured_collection" varchar,
  	"version__status" "payload"."enum__homepage_v_version_status" DEFAULT 'draft',
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"snapshot" boolean,
  	"published_locale" "payload"."enum__homepage_v_published_locale",
  	"latest" boolean
  );
  
  CREATE TABLE "payload"."_homepage_v_locales" (
  	"version_announcement_text" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."about_team" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"photo_id" integer
  );
  
  CREATE TABLE "payload"."about_team_locales" (
  	"role" varchar,
  	"bio" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" varchar NOT NULL
  );
  
  CREATE TABLE "payload"."about_machines" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"name" varchar
  );
  
  CREATE TABLE "payload"."about_machines_locales" (
  	"purpose" varchar,
  	"specs" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" varchar NOT NULL
  );
  
  CREATE TABLE "payload"."about_values" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"title" varchar,
  	"copy" varchar
  );
  
  CREATE TABLE "payload"."about_gallery" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"image_id" integer
  );
  
  CREATE TABLE "payload"."about_press" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"outlet" varchar,
  	"url" varchar,
  	"date" timestamp(3) with time zone
  );
  
  CREATE TABLE "payload"."about" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"_status" "payload"."enum_about_status" DEFAULT 'draft',
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  
  CREATE TABLE "payload"."about_locales" (
  	"story" jsonb,
  	"seo_title" varchar,
  	"seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_about_v_version_team" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"photo_id" integer,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_about_v_version_team_locales" (
  	"role" varchar,
  	"bio" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_about_v_version_machines" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_about_v_version_machines_locales" (
  	"purpose" varchar,
  	"specs" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  CREATE TABLE "payload"."_about_v_version_values" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"title" varchar,
  	"copy" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_about_v_version_gallery" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"image_id" integer,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_about_v_version_press" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"outlet" varchar,
  	"url" varchar,
  	"date" timestamp(3) with time zone,
  	"_uuid" varchar
  );
  
  CREATE TABLE "payload"."_about_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"version__status" "payload"."enum__about_v_version_status" DEFAULT 'draft',
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"snapshot" boolean,
  	"published_locale" "payload"."enum__about_v_published_locale",
  	"latest" boolean
  );
  
  CREATE TABLE "payload"."_about_v_locales" (
  	"version_story" jsonb,
  	"version_seo_title" varchar,
  	"version_seo_description" varchar,
  	"id" serial PRIMARY KEY NOT NULL,
  	"_locale" "payload"."_locales" NOT NULL,
  	"_parent_id" integer NOT NULL
  );
  
  ALTER TABLE "payload"."users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."projects_services" ADD CONSTRAINT "projects_services_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."projects"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."projects_products_used" ADD CONSTRAINT "projects_products_used_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."projects"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."projects_gallery" ADD CONSTRAINT "projects_gallery_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."projects_gallery" ADD CONSTRAINT "projects_gallery_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."projects"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."projects" ADD CONSTRAINT "projects_cover_id_media_id_fk" FOREIGN KEY ("cover_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."projects_locales" ADD CONSTRAINT "projects_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."projects"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v_version_services" ADD CONSTRAINT "_projects_v_version_services_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_projects_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v_version_products_used" ADD CONSTRAINT "_projects_v_version_products_used_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_projects_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v_version_gallery" ADD CONSTRAINT "_projects_v_version_gallery_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v_version_gallery" ADD CONSTRAINT "_projects_v_version_gallery_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_projects_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v" ADD CONSTRAINT "_projects_v_parent_id_projects_id_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."projects"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v" ADD CONSTRAINT "_projects_v_version_cover_id_media_id_fk" FOREIGN KEY ("version_cover_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_projects_v_locales" ADD CONSTRAINT "_projects_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_projects_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."journal_categories" ADD CONSTRAINT "journal_categories_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."journal"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."journal_related_products" ADD CONSTRAINT "journal_related_products_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."journal"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."journal" ADD CONSTRAINT "journal_cover_id_media_id_fk" FOREIGN KEY ("cover_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."journal_locales" ADD CONSTRAINT "journal_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."journal"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_journal_v_version_categories" ADD CONSTRAINT "_journal_v_version_categories_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_journal_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_journal_v_version_related_products" ADD CONSTRAINT "_journal_v_version_related_products_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_journal_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_journal_v" ADD CONSTRAINT "_journal_v_parent_id_journal_id_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."journal"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_journal_v" ADD CONSTRAINT "_journal_v_version_cover_id_media_id_fk" FOREIGN KEY ("version_cover_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_journal_v_locales" ADD CONSTRAINT "_journal_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_journal_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."materials_processes" ADD CONSTRAINT "materials_processes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."materials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."materials_colors" ADD CONSTRAINT "materials_colors_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."materials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."materials_colors_locales" ADD CONSTRAINT "materials_colors_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."materials_colors"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."materials_compatible_products" ADD CONSTRAINT "materials_compatible_products_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."materials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."materials" ADD CONSTRAINT "materials_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."materials_locales" ADD CONSTRAINT "materials_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."materials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v_version_processes" ADD CONSTRAINT "_materials_v_version_processes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."_materials_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v_version_colors" ADD CONSTRAINT "_materials_v_version_colors_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_materials_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v_version_colors_locales" ADD CONSTRAINT "_materials_v_version_colors_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_materials_v_version_colors"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v_version_compatible_products" ADD CONSTRAINT "_materials_v_version_compatible_products_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_materials_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v" ADD CONSTRAINT "_materials_v_parent_id_materials_id_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."materials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v" ADD CONSTRAINT "_materials_v_version_image_id_media_id_fk" FOREIGN KEY ("version_image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_materials_v_locales" ADD CONSTRAINT "_materials_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_materials_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."testimonials" ADD CONSTRAINT "testimonials_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."testimonials_locales" ADD CONSTRAINT "testimonials_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."testimonials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_testimonials_v" ADD CONSTRAINT "_testimonials_v_parent_id_testimonials_id_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."testimonials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_testimonials_v" ADD CONSTRAINT "_testimonials_v_version_image_id_media_id_fk" FOREIGN KEY ("version_image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_testimonials_v_locales" ADD CONSTRAINT "_testimonials_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_testimonials_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "payload"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_media_fk" FOREIGN KEY ("media_id") REFERENCES "payload"."media"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_projects_fk" FOREIGN KEY ("projects_id") REFERENCES "payload"."projects"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_journal_fk" FOREIGN KEY ("journal_id") REFERENCES "payload"."journal"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_materials_fk" FOREIGN KEY ("materials_id") REFERENCES "payload"."materials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_testimonials_fk" FOREIGN KEY ("testimonials_id") REFERENCES "payload"."testimonials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "payload"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "payload"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."homepage_hero_slides_ctas" ADD CONSTRAINT "homepage_hero_slides_ctas_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."homepage_hero_slides"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."homepage_hero_slides" ADD CONSTRAINT "homepage_hero_slides_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."homepage_hero_slides" ADD CONSTRAINT "homepage_hero_slides_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."homepage"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."homepage_selected_products" ADD CONSTRAINT "homepage_selected_products_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."homepage"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."homepage_selected_projects" ADD CONSTRAINT "homepage_selected_projects_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."homepage"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."homepage_locales" ADD CONSTRAINT "homepage_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."homepage"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_homepage_v_version_hero_slides_ctas" ADD CONSTRAINT "_homepage_v_version_hero_slides_ctas_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_homepage_v_version_hero_slides"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_homepage_v_version_hero_slides" ADD CONSTRAINT "_homepage_v_version_hero_slides_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_homepage_v_version_hero_slides" ADD CONSTRAINT "_homepage_v_version_hero_slides_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_homepage_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_homepage_v_version_selected_products" ADD CONSTRAINT "_homepage_v_version_selected_products_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_homepage_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_homepage_v_version_selected_projects" ADD CONSTRAINT "_homepage_v_version_selected_projects_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_homepage_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_homepage_v_locales" ADD CONSTRAINT "_homepage_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_homepage_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_team" ADD CONSTRAINT "about_team_photo_id_media_id_fk" FOREIGN KEY ("photo_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."about_team" ADD CONSTRAINT "about_team_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_team_locales" ADD CONSTRAINT "about_team_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about_team"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_machines" ADD CONSTRAINT "about_machines_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_machines_locales" ADD CONSTRAINT "about_machines_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about_machines"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_values" ADD CONSTRAINT "about_values_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_gallery" ADD CONSTRAINT "about_gallery_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."about_gallery" ADD CONSTRAINT "about_gallery_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_press" ADD CONSTRAINT "about_press_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."about_locales" ADD CONSTRAINT "about_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."about"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_team" ADD CONSTRAINT "_about_v_version_team_photo_id_media_id_fk" FOREIGN KEY ("photo_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_team" ADD CONSTRAINT "_about_v_version_team_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_team_locales" ADD CONSTRAINT "_about_v_version_team_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v_version_team"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_machines" ADD CONSTRAINT "_about_v_version_machines_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_machines_locales" ADD CONSTRAINT "_about_v_version_machines_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v_version_machines"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_values" ADD CONSTRAINT "_about_v_version_values_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_gallery" ADD CONSTRAINT "_about_v_version_gallery_image_id_media_id_fk" FOREIGN KEY ("image_id") REFERENCES "payload"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_gallery" ADD CONSTRAINT "_about_v_version_gallery_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_version_press" ADD CONSTRAINT "_about_v_version_press_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload"."_about_v_locales" ADD CONSTRAINT "_about_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "payload"."_about_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_sessions_order_idx" ON "payload"."users_sessions" USING btree ("_order");
  CREATE INDEX "users_sessions_parent_id_idx" ON "payload"."users_sessions" USING btree ("_parent_id");
  CREATE INDEX "users_updated_at_idx" ON "payload"."users" USING btree ("updated_at");
  CREATE INDEX "users_created_at_idx" ON "payload"."users" USING btree ("created_at");
  CREATE UNIQUE INDEX "users_email_idx" ON "payload"."users" USING btree ("email");
  CREATE INDEX "media_updated_at_idx" ON "payload"."media" USING btree ("updated_at");
  CREATE INDEX "media_created_at_idx" ON "payload"."media" USING btree ("created_at");
  CREATE UNIQUE INDEX "media_filename_idx" ON "payload"."media" USING btree ("filename");
  CREATE INDEX "media_sizes_thumbnail_sizes_thumbnail_filename_idx" ON "payload"."media" USING btree ("sizes_thumbnail_filename");
  CREATE INDEX "media_sizes_card_sizes_card_filename_idx" ON "payload"."media" USING btree ("sizes_card_filename");
  CREATE INDEX "media_sizes_full_sizes_full_filename_idx" ON "payload"."media" USING btree ("sizes_full_filename");
  CREATE INDEX "projects_services_order_idx" ON "payload"."projects_services" USING btree ("_order");
  CREATE INDEX "projects_services_parent_id_idx" ON "payload"."projects_services" USING btree ("_parent_id");
  CREATE INDEX "projects_services_locale_idx" ON "payload"."projects_services" USING btree ("_locale");
  CREATE INDEX "projects_products_used_order_idx" ON "payload"."projects_products_used" USING btree ("_order");
  CREATE INDEX "projects_products_used_parent_id_idx" ON "payload"."projects_products_used" USING btree ("_parent_id");
  CREATE INDEX "projects_gallery_order_idx" ON "payload"."projects_gallery" USING btree ("_order");
  CREATE INDEX "projects_gallery_parent_id_idx" ON "payload"."projects_gallery" USING btree ("_parent_id");
  CREATE INDEX "projects_gallery_image_idx" ON "payload"."projects_gallery" USING btree ("image_id");
  CREATE UNIQUE INDEX "projects_slug_idx" ON "payload"."projects" USING btree ("slug");
  CREATE INDEX "projects_cover_idx" ON "payload"."projects" USING btree ("cover_id");
  CREATE INDEX "projects_updated_at_idx" ON "payload"."projects" USING btree ("updated_at");
  CREATE INDEX "projects_created_at_idx" ON "payload"."projects" USING btree ("created_at");
  CREATE INDEX "projects__status_idx" ON "payload"."projects" USING btree ("_status");
  CREATE UNIQUE INDEX "projects_locales_locale_parent_id_unique" ON "payload"."projects_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "projects_locales_parent_id_idx" ON "payload"."projects_locales" USING btree ("_parent_id");
  CREATE INDEX "_projects_v_version_services_order_idx" ON "payload"."_projects_v_version_services" USING btree ("_order");
  CREATE INDEX "_projects_v_version_services_parent_id_idx" ON "payload"."_projects_v_version_services" USING btree ("_parent_id");
  CREATE INDEX "_projects_v_version_services_locale_idx" ON "payload"."_projects_v_version_services" USING btree ("_locale");
  CREATE INDEX "_projects_v_version_products_used_order_idx" ON "payload"."_projects_v_version_products_used" USING btree ("_order");
  CREATE INDEX "_projects_v_version_products_used_parent_id_idx" ON "payload"."_projects_v_version_products_used" USING btree ("_parent_id");
  CREATE INDEX "_projects_v_version_gallery_order_idx" ON "payload"."_projects_v_version_gallery" USING btree ("_order");
  CREATE INDEX "_projects_v_version_gallery_parent_id_idx" ON "payload"."_projects_v_version_gallery" USING btree ("_parent_id");
  CREATE INDEX "_projects_v_version_gallery_image_idx" ON "payload"."_projects_v_version_gallery" USING btree ("image_id");
  CREATE INDEX "_projects_v_parent_idx" ON "payload"."_projects_v" USING btree ("parent_id");
  CREATE INDEX "_projects_v_version_version_slug_idx" ON "payload"."_projects_v" USING btree ("version_slug");
  CREATE INDEX "_projects_v_version_version_cover_idx" ON "payload"."_projects_v" USING btree ("version_cover_id");
  CREATE INDEX "_projects_v_version_version_updated_at_idx" ON "payload"."_projects_v" USING btree ("version_updated_at");
  CREATE INDEX "_projects_v_version_version_created_at_idx" ON "payload"."_projects_v" USING btree ("version_created_at");
  CREATE INDEX "_projects_v_version_version__status_idx" ON "payload"."_projects_v" USING btree ("version__status");
  CREATE INDEX "_projects_v_created_at_idx" ON "payload"."_projects_v" USING btree ("created_at");
  CREATE INDEX "_projects_v_updated_at_idx" ON "payload"."_projects_v" USING btree ("updated_at");
  CREATE INDEX "_projects_v_snapshot_idx" ON "payload"."_projects_v" USING btree ("snapshot");
  CREATE INDEX "_projects_v_published_locale_idx" ON "payload"."_projects_v" USING btree ("published_locale");
  CREATE INDEX "_projects_v_latest_idx" ON "payload"."_projects_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_projects_v_locales_locale_parent_id_unique" ON "payload"."_projects_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_projects_v_locales_parent_id_idx" ON "payload"."_projects_v_locales" USING btree ("_parent_id");
  CREATE INDEX "journal_categories_order_idx" ON "payload"."journal_categories" USING btree ("_order");
  CREATE INDEX "journal_categories_parent_id_idx" ON "payload"."journal_categories" USING btree ("_parent_id");
  CREATE INDEX "journal_categories_locale_idx" ON "payload"."journal_categories" USING btree ("_locale");
  CREATE INDEX "journal_related_products_order_idx" ON "payload"."journal_related_products" USING btree ("_order");
  CREATE INDEX "journal_related_products_parent_id_idx" ON "payload"."journal_related_products" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "journal_slug_idx" ON "payload"."journal" USING btree ("slug");
  CREATE INDEX "journal_cover_idx" ON "payload"."journal" USING btree ("cover_id");
  CREATE INDEX "journal_updated_at_idx" ON "payload"."journal" USING btree ("updated_at");
  CREATE INDEX "journal_created_at_idx" ON "payload"."journal" USING btree ("created_at");
  CREATE INDEX "journal__status_idx" ON "payload"."journal" USING btree ("_status");
  CREATE UNIQUE INDEX "journal_locales_locale_parent_id_unique" ON "payload"."journal_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "journal_locales_parent_id_idx" ON "payload"."journal_locales" USING btree ("_parent_id");
  CREATE INDEX "_journal_v_version_categories_order_idx" ON "payload"."_journal_v_version_categories" USING btree ("_order");
  CREATE INDEX "_journal_v_version_categories_parent_id_idx" ON "payload"."_journal_v_version_categories" USING btree ("_parent_id");
  CREATE INDEX "_journal_v_version_categories_locale_idx" ON "payload"."_journal_v_version_categories" USING btree ("_locale");
  CREATE INDEX "_journal_v_version_related_products_order_idx" ON "payload"."_journal_v_version_related_products" USING btree ("_order");
  CREATE INDEX "_journal_v_version_related_products_parent_id_idx" ON "payload"."_journal_v_version_related_products" USING btree ("_parent_id");
  CREATE INDEX "_journal_v_parent_idx" ON "payload"."_journal_v" USING btree ("parent_id");
  CREATE INDEX "_journal_v_version_version_slug_idx" ON "payload"."_journal_v" USING btree ("version_slug");
  CREATE INDEX "_journal_v_version_version_cover_idx" ON "payload"."_journal_v" USING btree ("version_cover_id");
  CREATE INDEX "_journal_v_version_version_updated_at_idx" ON "payload"."_journal_v" USING btree ("version_updated_at");
  CREATE INDEX "_journal_v_version_version_created_at_idx" ON "payload"."_journal_v" USING btree ("version_created_at");
  CREATE INDEX "_journal_v_version_version__status_idx" ON "payload"."_journal_v" USING btree ("version__status");
  CREATE INDEX "_journal_v_created_at_idx" ON "payload"."_journal_v" USING btree ("created_at");
  CREATE INDEX "_journal_v_updated_at_idx" ON "payload"."_journal_v" USING btree ("updated_at");
  CREATE INDEX "_journal_v_snapshot_idx" ON "payload"."_journal_v" USING btree ("snapshot");
  CREATE INDEX "_journal_v_published_locale_idx" ON "payload"."_journal_v" USING btree ("published_locale");
  CREATE INDEX "_journal_v_latest_idx" ON "payload"."_journal_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_journal_v_locales_locale_parent_id_unique" ON "payload"."_journal_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_journal_v_locales_parent_id_idx" ON "payload"."_journal_v_locales" USING btree ("_parent_id");
  CREATE INDEX "materials_processes_order_idx" ON "payload"."materials_processes" USING btree ("order");
  CREATE INDEX "materials_processes_parent_idx" ON "payload"."materials_processes" USING btree ("parent_id");
  CREATE INDEX "materials_colors_order_idx" ON "payload"."materials_colors" USING btree ("_order");
  CREATE INDEX "materials_colors_parent_id_idx" ON "payload"."materials_colors" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "materials_colors_locales_locale_parent_id_unique" ON "payload"."materials_colors_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "materials_colors_locales_parent_id_idx" ON "payload"."materials_colors_locales" USING btree ("_parent_id");
  CREATE INDEX "materials_compatible_products_order_idx" ON "payload"."materials_compatible_products" USING btree ("_order");
  CREATE INDEX "materials_compatible_products_parent_id_idx" ON "payload"."materials_compatible_products" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "materials_slug_idx" ON "payload"."materials" USING btree ("slug");
  CREATE INDEX "materials_image_idx" ON "payload"."materials" USING btree ("image_id");
  CREATE INDEX "materials_updated_at_idx" ON "payload"."materials" USING btree ("updated_at");
  CREATE INDEX "materials_created_at_idx" ON "payload"."materials" USING btree ("created_at");
  CREATE INDEX "materials__status_idx" ON "payload"."materials" USING btree ("_status");
  CREATE UNIQUE INDEX "materials_locales_locale_parent_id_unique" ON "payload"."materials_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "materials_locales_parent_id_idx" ON "payload"."materials_locales" USING btree ("_parent_id");
  CREATE INDEX "_materials_v_version_processes_order_idx" ON "payload"."_materials_v_version_processes" USING btree ("order");
  CREATE INDEX "_materials_v_version_processes_parent_idx" ON "payload"."_materials_v_version_processes" USING btree ("parent_id");
  CREATE INDEX "_materials_v_version_colors_order_idx" ON "payload"."_materials_v_version_colors" USING btree ("_order");
  CREATE INDEX "_materials_v_version_colors_parent_id_idx" ON "payload"."_materials_v_version_colors" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "_materials_v_version_colors_locales_locale_parent_id_unique" ON "payload"."_materials_v_version_colors_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_materials_v_version_colors_locales_parent_id_idx" ON "payload"."_materials_v_version_colors_locales" USING btree ("_parent_id");
  CREATE INDEX "_materials_v_version_compatible_products_order_idx" ON "payload"."_materials_v_version_compatible_products" USING btree ("_order");
  CREATE INDEX "_materials_v_version_compatible_products_parent_id_idx" ON "payload"."_materials_v_version_compatible_products" USING btree ("_parent_id");
  CREATE INDEX "_materials_v_parent_idx" ON "payload"."_materials_v" USING btree ("parent_id");
  CREATE INDEX "_materials_v_version_version_slug_idx" ON "payload"."_materials_v" USING btree ("version_slug");
  CREATE INDEX "_materials_v_version_version_image_idx" ON "payload"."_materials_v" USING btree ("version_image_id");
  CREATE INDEX "_materials_v_version_version_updated_at_idx" ON "payload"."_materials_v" USING btree ("version_updated_at");
  CREATE INDEX "_materials_v_version_version_created_at_idx" ON "payload"."_materials_v" USING btree ("version_created_at");
  CREATE INDEX "_materials_v_version_version__status_idx" ON "payload"."_materials_v" USING btree ("version__status");
  CREATE INDEX "_materials_v_created_at_idx" ON "payload"."_materials_v" USING btree ("created_at");
  CREATE INDEX "_materials_v_updated_at_idx" ON "payload"."_materials_v" USING btree ("updated_at");
  CREATE INDEX "_materials_v_snapshot_idx" ON "payload"."_materials_v" USING btree ("snapshot");
  CREATE INDEX "_materials_v_published_locale_idx" ON "payload"."_materials_v" USING btree ("published_locale");
  CREATE INDEX "_materials_v_latest_idx" ON "payload"."_materials_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_materials_v_locales_locale_parent_id_unique" ON "payload"."_materials_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_materials_v_locales_parent_id_idx" ON "payload"."_materials_v_locales" USING btree ("_parent_id");
  CREATE INDEX "testimonials_image_idx" ON "payload"."testimonials" USING btree ("image_id");
  CREATE INDEX "testimonials_updated_at_idx" ON "payload"."testimonials" USING btree ("updated_at");
  CREATE INDEX "testimonials_created_at_idx" ON "payload"."testimonials" USING btree ("created_at");
  CREATE INDEX "testimonials__status_idx" ON "payload"."testimonials" USING btree ("_status");
  CREATE UNIQUE INDEX "testimonials_locales_locale_parent_id_unique" ON "payload"."testimonials_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "testimonials_locales_parent_id_idx" ON "payload"."testimonials_locales" USING btree ("_parent_id");
  CREATE INDEX "_testimonials_v_parent_idx" ON "payload"."_testimonials_v" USING btree ("parent_id");
  CREATE INDEX "_testimonials_v_version_version_image_idx" ON "payload"."_testimonials_v" USING btree ("version_image_id");
  CREATE INDEX "_testimonials_v_version_version_updated_at_idx" ON "payload"."_testimonials_v" USING btree ("version_updated_at");
  CREATE INDEX "_testimonials_v_version_version_created_at_idx" ON "payload"."_testimonials_v" USING btree ("version_created_at");
  CREATE INDEX "_testimonials_v_version_version__status_idx" ON "payload"."_testimonials_v" USING btree ("version__status");
  CREATE INDEX "_testimonials_v_created_at_idx" ON "payload"."_testimonials_v" USING btree ("created_at");
  CREATE INDEX "_testimonials_v_updated_at_idx" ON "payload"."_testimonials_v" USING btree ("updated_at");
  CREATE INDEX "_testimonials_v_snapshot_idx" ON "payload"."_testimonials_v" USING btree ("snapshot");
  CREATE INDEX "_testimonials_v_published_locale_idx" ON "payload"."_testimonials_v" USING btree ("published_locale");
  CREATE INDEX "_testimonials_v_latest_idx" ON "payload"."_testimonials_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_testimonials_v_locales_locale_parent_id_unique" ON "payload"."_testimonials_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_testimonials_v_locales_parent_id_idx" ON "payload"."_testimonials_v_locales" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload"."payload_kv" USING btree ("key");
  CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload"."payload_locked_documents" USING btree ("global_slug");
  CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload"."payload_locked_documents" USING btree ("updated_at");
  CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload"."payload_locked_documents" USING btree ("created_at");
  CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload"."payload_locked_documents_rels" USING btree ("order");
  CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload"."payload_locked_documents_rels" USING btree ("parent_id");
  CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload"."payload_locked_documents_rels" USING btree ("path");
  CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload"."payload_locked_documents_rels" USING btree ("users_id");
  CREATE INDEX "payload_locked_documents_rels_media_id_idx" ON "payload"."payload_locked_documents_rels" USING btree ("media_id");
  CREATE INDEX "payload_locked_documents_rels_projects_id_idx" ON "payload"."payload_locked_documents_rels" USING btree ("projects_id");
  CREATE INDEX "payload_locked_documents_rels_journal_id_idx" ON "payload"."payload_locked_documents_rels" USING btree ("journal_id");
  CREATE INDEX "payload_locked_documents_rels_materials_id_idx" ON "payload"."payload_locked_documents_rels" USING btree ("materials_id");
  CREATE INDEX "payload_locked_documents_rels_testimonials_id_idx" ON "payload"."payload_locked_documents_rels" USING btree ("testimonials_id");
  CREATE INDEX "payload_preferences_key_idx" ON "payload"."payload_preferences" USING btree ("key");
  CREATE INDEX "payload_preferences_updated_at_idx" ON "payload"."payload_preferences" USING btree ("updated_at");
  CREATE INDEX "payload_preferences_created_at_idx" ON "payload"."payload_preferences" USING btree ("created_at");
  CREATE INDEX "payload_preferences_rels_order_idx" ON "payload"."payload_preferences_rels" USING btree ("order");
  CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload"."payload_preferences_rels" USING btree ("parent_id");
  CREATE INDEX "payload_preferences_rels_path_idx" ON "payload"."payload_preferences_rels" USING btree ("path");
  CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload"."payload_preferences_rels" USING btree ("users_id");
  CREATE INDEX "payload_migrations_updated_at_idx" ON "payload"."payload_migrations" USING btree ("updated_at");
  CREATE INDEX "payload_migrations_created_at_idx" ON "payload"."payload_migrations" USING btree ("created_at");
  CREATE INDEX "homepage_hero_slides_ctas_order_idx" ON "payload"."homepage_hero_slides_ctas" USING btree ("_order");
  CREATE INDEX "homepage_hero_slides_ctas_parent_id_idx" ON "payload"."homepage_hero_slides_ctas" USING btree ("_parent_id");
  CREATE INDEX "homepage_hero_slides_ctas_locale_idx" ON "payload"."homepage_hero_slides_ctas" USING btree ("_locale");
  CREATE INDEX "homepage_hero_slides_order_idx" ON "payload"."homepage_hero_slides" USING btree ("_order");
  CREATE INDEX "homepage_hero_slides_parent_id_idx" ON "payload"."homepage_hero_slides" USING btree ("_parent_id");
  CREATE INDEX "homepage_hero_slides_locale_idx" ON "payload"."homepage_hero_slides" USING btree ("_locale");
  CREATE INDEX "homepage_hero_slides_image_idx" ON "payload"."homepage_hero_slides" USING btree ("image_id");
  CREATE INDEX "homepage_selected_products_order_idx" ON "payload"."homepage_selected_products" USING btree ("_order");
  CREATE INDEX "homepage_selected_products_parent_id_idx" ON "payload"."homepage_selected_products" USING btree ("_parent_id");
  CREATE INDEX "homepage_selected_projects_order_idx" ON "payload"."homepage_selected_projects" USING btree ("_order");
  CREATE INDEX "homepage_selected_projects_parent_id_idx" ON "payload"."homepage_selected_projects" USING btree ("_parent_id");
  CREATE INDEX "homepage__status_idx" ON "payload"."homepage" USING btree ("_status");
  CREATE UNIQUE INDEX "homepage_locales_locale_parent_id_unique" ON "payload"."homepage_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "homepage_locales_parent_id_idx" ON "payload"."homepage_locales" USING btree ("_parent_id");
  CREATE INDEX "_homepage_v_version_hero_slides_ctas_order_idx" ON "payload"."_homepage_v_version_hero_slides_ctas" USING btree ("_order");
  CREATE INDEX "_homepage_v_version_hero_slides_ctas_parent_id_idx" ON "payload"."_homepage_v_version_hero_slides_ctas" USING btree ("_parent_id");
  CREATE INDEX "_homepage_v_version_hero_slides_ctas_locale_idx" ON "payload"."_homepage_v_version_hero_slides_ctas" USING btree ("_locale");
  CREATE INDEX "_homepage_v_version_hero_slides_order_idx" ON "payload"."_homepage_v_version_hero_slides" USING btree ("_order");
  CREATE INDEX "_homepage_v_version_hero_slides_parent_id_idx" ON "payload"."_homepage_v_version_hero_slides" USING btree ("_parent_id");
  CREATE INDEX "_homepage_v_version_hero_slides_locale_idx" ON "payload"."_homepage_v_version_hero_slides" USING btree ("_locale");
  CREATE INDEX "_homepage_v_version_hero_slides_image_idx" ON "payload"."_homepage_v_version_hero_slides" USING btree ("image_id");
  CREATE INDEX "_homepage_v_version_selected_products_order_idx" ON "payload"."_homepage_v_version_selected_products" USING btree ("_order");
  CREATE INDEX "_homepage_v_version_selected_products_parent_id_idx" ON "payload"."_homepage_v_version_selected_products" USING btree ("_parent_id");
  CREATE INDEX "_homepage_v_version_selected_projects_order_idx" ON "payload"."_homepage_v_version_selected_projects" USING btree ("_order");
  CREATE INDEX "_homepage_v_version_selected_projects_parent_id_idx" ON "payload"."_homepage_v_version_selected_projects" USING btree ("_parent_id");
  CREATE INDEX "_homepage_v_version_version__status_idx" ON "payload"."_homepage_v" USING btree ("version__status");
  CREATE INDEX "_homepage_v_created_at_idx" ON "payload"."_homepage_v" USING btree ("created_at");
  CREATE INDEX "_homepage_v_updated_at_idx" ON "payload"."_homepage_v" USING btree ("updated_at");
  CREATE INDEX "_homepage_v_snapshot_idx" ON "payload"."_homepage_v" USING btree ("snapshot");
  CREATE INDEX "_homepage_v_published_locale_idx" ON "payload"."_homepage_v" USING btree ("published_locale");
  CREATE INDEX "_homepage_v_latest_idx" ON "payload"."_homepage_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_homepage_v_locales_locale_parent_id_unique" ON "payload"."_homepage_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_homepage_v_locales_parent_id_idx" ON "payload"."_homepage_v_locales" USING btree ("_parent_id");
  CREATE INDEX "about_team_order_idx" ON "payload"."about_team" USING btree ("_order");
  CREATE INDEX "about_team_parent_id_idx" ON "payload"."about_team" USING btree ("_parent_id");
  CREATE INDEX "about_team_photo_idx" ON "payload"."about_team" USING btree ("photo_id");
  CREATE UNIQUE INDEX "about_team_locales_locale_parent_id_unique" ON "payload"."about_team_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "about_team_locales_parent_id_idx" ON "payload"."about_team_locales" USING btree ("_parent_id");
  CREATE INDEX "about_machines_order_idx" ON "payload"."about_machines" USING btree ("_order");
  CREATE INDEX "about_machines_parent_id_idx" ON "payload"."about_machines" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "about_machines_locales_locale_parent_id_unique" ON "payload"."about_machines_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "about_machines_locales_parent_id_idx" ON "payload"."about_machines_locales" USING btree ("_parent_id");
  CREATE INDEX "about_values_order_idx" ON "payload"."about_values" USING btree ("_order");
  CREATE INDEX "about_values_parent_id_idx" ON "payload"."about_values" USING btree ("_parent_id");
  CREATE INDEX "about_values_locale_idx" ON "payload"."about_values" USING btree ("_locale");
  CREATE INDEX "about_gallery_order_idx" ON "payload"."about_gallery" USING btree ("_order");
  CREATE INDEX "about_gallery_parent_id_idx" ON "payload"."about_gallery" USING btree ("_parent_id");
  CREATE INDEX "about_gallery_image_idx" ON "payload"."about_gallery" USING btree ("image_id");
  CREATE INDEX "about_press_order_idx" ON "payload"."about_press" USING btree ("_order");
  CREATE INDEX "about_press_parent_id_idx" ON "payload"."about_press" USING btree ("_parent_id");
  CREATE INDEX "about__status_idx" ON "payload"."about" USING btree ("_status");
  CREATE UNIQUE INDEX "about_locales_locale_parent_id_unique" ON "payload"."about_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "about_locales_parent_id_idx" ON "payload"."about_locales" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_team_order_idx" ON "payload"."_about_v_version_team" USING btree ("_order");
  CREATE INDEX "_about_v_version_team_parent_id_idx" ON "payload"."_about_v_version_team" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_team_photo_idx" ON "payload"."_about_v_version_team" USING btree ("photo_id");
  CREATE UNIQUE INDEX "_about_v_version_team_locales_locale_parent_id_unique" ON "payload"."_about_v_version_team_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_about_v_version_team_locales_parent_id_idx" ON "payload"."_about_v_version_team_locales" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_machines_order_idx" ON "payload"."_about_v_version_machines" USING btree ("_order");
  CREATE INDEX "_about_v_version_machines_parent_id_idx" ON "payload"."_about_v_version_machines" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "_about_v_version_machines_locales_locale_parent_id_unique" ON "payload"."_about_v_version_machines_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_about_v_version_machines_locales_parent_id_idx" ON "payload"."_about_v_version_machines_locales" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_values_order_idx" ON "payload"."_about_v_version_values" USING btree ("_order");
  CREATE INDEX "_about_v_version_values_parent_id_idx" ON "payload"."_about_v_version_values" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_values_locale_idx" ON "payload"."_about_v_version_values" USING btree ("_locale");
  CREATE INDEX "_about_v_version_gallery_order_idx" ON "payload"."_about_v_version_gallery" USING btree ("_order");
  CREATE INDEX "_about_v_version_gallery_parent_id_idx" ON "payload"."_about_v_version_gallery" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_gallery_image_idx" ON "payload"."_about_v_version_gallery" USING btree ("image_id");
  CREATE INDEX "_about_v_version_press_order_idx" ON "payload"."_about_v_version_press" USING btree ("_order");
  CREATE INDEX "_about_v_version_press_parent_id_idx" ON "payload"."_about_v_version_press" USING btree ("_parent_id");
  CREATE INDEX "_about_v_version_version__status_idx" ON "payload"."_about_v" USING btree ("version__status");
  CREATE INDEX "_about_v_created_at_idx" ON "payload"."_about_v" USING btree ("created_at");
  CREATE INDEX "_about_v_updated_at_idx" ON "payload"."_about_v" USING btree ("updated_at");
  CREATE INDEX "_about_v_snapshot_idx" ON "payload"."_about_v" USING btree ("snapshot");
  CREATE INDEX "_about_v_published_locale_idx" ON "payload"."_about_v" USING btree ("published_locale");
  CREATE INDEX "_about_v_latest_idx" ON "payload"."_about_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_about_v_locales_locale_parent_id_unique" ON "payload"."_about_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_about_v_locales_parent_id_idx" ON "payload"."_about_v_locales" USING btree ("_parent_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "payload"."users_sessions" CASCADE;
  DROP TABLE "payload"."users" CASCADE;
  DROP TABLE "payload"."media" CASCADE;
  DROP TABLE "payload"."projects_services" CASCADE;
  DROP TABLE "payload"."projects_products_used" CASCADE;
  DROP TABLE "payload"."projects_gallery" CASCADE;
  DROP TABLE "payload"."projects" CASCADE;
  DROP TABLE "payload"."projects_locales" CASCADE;
  DROP TABLE "payload"."_projects_v_version_services" CASCADE;
  DROP TABLE "payload"."_projects_v_version_products_used" CASCADE;
  DROP TABLE "payload"."_projects_v_version_gallery" CASCADE;
  DROP TABLE "payload"."_projects_v" CASCADE;
  DROP TABLE "payload"."_projects_v_locales" CASCADE;
  DROP TABLE "payload"."journal_categories" CASCADE;
  DROP TABLE "payload"."journal_related_products" CASCADE;
  DROP TABLE "payload"."journal" CASCADE;
  DROP TABLE "payload"."journal_locales" CASCADE;
  DROP TABLE "payload"."_journal_v_version_categories" CASCADE;
  DROP TABLE "payload"."_journal_v_version_related_products" CASCADE;
  DROP TABLE "payload"."_journal_v" CASCADE;
  DROP TABLE "payload"."_journal_v_locales" CASCADE;
  DROP TABLE "payload"."materials_processes" CASCADE;
  DROP TABLE "payload"."materials_colors" CASCADE;
  DROP TABLE "payload"."materials_colors_locales" CASCADE;
  DROP TABLE "payload"."materials_compatible_products" CASCADE;
  DROP TABLE "payload"."materials" CASCADE;
  DROP TABLE "payload"."materials_locales" CASCADE;
  DROP TABLE "payload"."_materials_v_version_processes" CASCADE;
  DROP TABLE "payload"."_materials_v_version_colors" CASCADE;
  DROP TABLE "payload"."_materials_v_version_colors_locales" CASCADE;
  DROP TABLE "payload"."_materials_v_version_compatible_products" CASCADE;
  DROP TABLE "payload"."_materials_v" CASCADE;
  DROP TABLE "payload"."_materials_v_locales" CASCADE;
  DROP TABLE "payload"."testimonials" CASCADE;
  DROP TABLE "payload"."testimonials_locales" CASCADE;
  DROP TABLE "payload"."_testimonials_v" CASCADE;
  DROP TABLE "payload"."_testimonials_v_locales" CASCADE;
  DROP TABLE "payload"."payload_kv" CASCADE;
  DROP TABLE "payload"."payload_locked_documents" CASCADE;
  DROP TABLE "payload"."payload_locked_documents_rels" CASCADE;
  DROP TABLE "payload"."payload_preferences" CASCADE;
  DROP TABLE "payload"."payload_preferences_rels" CASCADE;
  DROP TABLE "payload"."payload_migrations" CASCADE;
  DROP TABLE "payload"."homepage_hero_slides_ctas" CASCADE;
  DROP TABLE "payload"."homepage_hero_slides" CASCADE;
  DROP TABLE "payload"."homepage_selected_products" CASCADE;
  DROP TABLE "payload"."homepage_selected_projects" CASCADE;
  DROP TABLE "payload"."homepage" CASCADE;
  DROP TABLE "payload"."homepage_locales" CASCADE;
  DROP TABLE "payload"."_homepage_v_version_hero_slides_ctas" CASCADE;
  DROP TABLE "payload"."_homepage_v_version_hero_slides" CASCADE;
  DROP TABLE "payload"."_homepage_v_version_selected_products" CASCADE;
  DROP TABLE "payload"."_homepage_v_version_selected_projects" CASCADE;
  DROP TABLE "payload"."_homepage_v" CASCADE;
  DROP TABLE "payload"."_homepage_v_locales" CASCADE;
  DROP TABLE "payload"."about_team" CASCADE;
  DROP TABLE "payload"."about_team_locales" CASCADE;
  DROP TABLE "payload"."about_machines" CASCADE;
  DROP TABLE "payload"."about_machines_locales" CASCADE;
  DROP TABLE "payload"."about_values" CASCADE;
  DROP TABLE "payload"."about_gallery" CASCADE;
  DROP TABLE "payload"."about_press" CASCADE;
  DROP TABLE "payload"."about" CASCADE;
  DROP TABLE "payload"."about_locales" CASCADE;
  DROP TABLE "payload"."_about_v_version_team" CASCADE;
  DROP TABLE "payload"."_about_v_version_team_locales" CASCADE;
  DROP TABLE "payload"."_about_v_version_machines" CASCADE;
  DROP TABLE "payload"."_about_v_version_machines_locales" CASCADE;
  DROP TABLE "payload"."_about_v_version_values" CASCADE;
  DROP TABLE "payload"."_about_v_version_gallery" CASCADE;
  DROP TABLE "payload"."_about_v_version_press" CASCADE;
  DROP TABLE "payload"."_about_v" CASCADE;
  DROP TABLE "payload"."_about_v_locales" CASCADE;
  DROP TYPE "payload"."_locales";
  DROP TYPE "payload"."enum_projects_status";
  DROP TYPE "payload"."enum__projects_v_version_status";
  DROP TYPE "payload"."enum__projects_v_published_locale";
  DROP TYPE "payload"."enum_journal_status";
  DROP TYPE "payload"."enum__journal_v_version_status";
  DROP TYPE "payload"."enum__journal_v_published_locale";
  DROP TYPE "payload"."enum_materials_processes";
  DROP TYPE "payload"."enum_materials_status";
  DROP TYPE "payload"."enum__materials_v_version_processes";
  DROP TYPE "payload"."enum__materials_v_version_status";
  DROP TYPE "payload"."enum__materials_v_published_locale";
  DROP TYPE "payload"."enum_testimonials_status";
  DROP TYPE "payload"."enum__testimonials_v_version_status";
  DROP TYPE "payload"."enum__testimonials_v_published_locale";
  DROP TYPE "payload"."enum_homepage_status";
  DROP TYPE "payload"."enum__homepage_v_version_status";
  DROP TYPE "payload"."enum__homepage_v_published_locale";
  DROP TYPE "payload"."enum_about_status";
  DROP TYPE "payload"."enum__about_v_version_status";
  DROP TYPE "payload"."enum__about_v_published_locale";`)
}
