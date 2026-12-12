import { sendCommissionError } from "../commissions/http"

/**
 * The one error boundary the review routes share.
 *
 * It is the commission family's mapper, deliberately not a second copy: two
 * copies of a status table drift, and the stable `{ type, code, message }`
 * contract is what the storefront asserts on. The name exists so a future
 * divergence has an obvious home.
 */
export const sendReviewError = sendCommissionError

/** The actor rule is identical to the commission family's. */
export { requireCustomerActor as requireReviewCustomerActor } from "../commissions/http"
export type { CommissionStoreRequest as ReviewStoreRequest } from "../commissions/http"
