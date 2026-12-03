import { connection } from "next/server";

/**
 * Order reads are private and request-scoped. Blocking the segment here stops
 * Next.js from prerendering a static shell for the dynamic `[id]` route, so the
 * page can answer a real 307 (signed out) and 404 (unknown or foreign order)
 * instead of streaming the not-found UI into a `200` shell.
 */
export const instant = false;

export default async function AccountOrdersLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();

  return children;
}
