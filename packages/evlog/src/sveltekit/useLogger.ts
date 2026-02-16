import type { RequestEvent } from '@sveltejs/kit'
import type { RequestLogger } from '../types'
import { createRequestLogger } from '../logger'

/**
 * Get the request-scoped logger from a SvelteKit event.
 *
 * @example
 * ```ts
 * // +server.ts
 * import { useLogger } from 'evlog/sveltekit'
 *
 * export async function POST(event) {
 *   const log = useLogger(event)
 *   log.set({ user: { id: '123' } })
 *   return json({ success: true })
 * }
 * ```
 *
 * @example
 * ```ts
 * // With typed fields
 * interface MyFields {
 *   user: { id: string; plan: string }
 *   action: string
 * }
 *
 * const log = useLogger<MyFields>(event)
 * log.set({ user: { id: '123', plan: 'pro' } })
 * ```
 *
 * @example
 * ```ts
 * // With service override
 * const log = useLogger(event, 'checkout-service')
 * ```
 */
export function useLogger<T extends object = Record<string, unknown>>(
  event: RequestEvent,
  service?: string,
): RequestLogger<T> {
  let log = event.locals?.log as RequestLogger<T> | undefined

  // If no logger exists, create a new one (fallback for edge cases)
  if (!log) {
    log = createRequestLogger<T>({
      method: event.request.method,
      path: event.url.pathname,
      requestId: event.locals?.requestId ?? crypto.randomUUID(),
    })

    // Store it in locals if possible
    if (event.locals) {
      event.locals.log = log as RequestLogger
    }
  }

  // Set service override if provided
  if (service) {
    log.set({ service } as Parameters<RequestLogger<T>['set']>[0])
  }

  return log
}
