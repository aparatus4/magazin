import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * First names for review attribution, and only first names.
 *
 * A published review shows "Maya" or nothing — never a surname, an email or a
 * customer id. Resolving here (rather than storing a name on the review row)
 * means a customer who later changes their name is shown correctly, and a
 * deleted customer leaves the review intact with no name.
 */
export async function customerFirstNames(
  container: MedusaContainer,
  customerIds: string[],
): Promise<Record<string, string | null>> {
  const unique = [...new Set(customerIds.filter((id) => typeof id === "string" && id.length > 0))]
  if (unique.length === 0) return {}

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = (await query.graph({
    entity: "customer",
    fields: ["id", "first_name"],
    filters: { id: unique },
  })) as { data: Array<{ id: string; first_name: string | null }> }

  const names: Record<string, string | null> = {}
  for (const customer of data ?? []) {
    const first = typeof customer.first_name === "string" ? customer.first_name.trim() : ""
    names[customer.id] = first.length > 0 ? first.slice(0, 60) : null
  }
  return names
}
