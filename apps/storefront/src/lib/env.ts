import "server-only";

export class MissingMedusaConfigError extends Error {
  constructor() {
    super(
      "MEDUSA_BACKEND_URL and MEDUSA_PUBLISHABLE_KEY must be set to read the catalogue.",
    );
    this.name = "MissingMedusaConfigError";
  }
}

export interface MedusaEnv {
  baseUrl: string;
  publishableKey: string;
}

function isPlaceholder(value: string) {
  return /replace|example|changeme/i.test(value);
}

export function getMedusaEnv(): MedusaEnv {
  const baseUrl = process.env.MEDUSA_BACKEND_URL?.trim();
  const publishableKey = process.env.MEDUSA_PUBLISHABLE_KEY?.trim();

  if (!baseUrl || !publishableKey || isPlaceholder(publishableKey)) {
    throw new MissingMedusaConfigError();
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    publishableKey,
  };
}

export function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  return (configured || "http://localhost:3000").replace(/\/+$/, "");
}
