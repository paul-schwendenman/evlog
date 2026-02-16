import type { HandleServerError, RequestEvent } from '@sveltejs/kit'
import type { DrainContext, EnrichContext } from '../types'
import type { Drain, Enricher, SvelteKitModuleOptions } from './types'
import { resolveEvlogError, extractErrorStatus } from '../nitro'
import { filterSafeHeaders } from '../utils'

function headersToRecord(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key] = value
  })
  return result
}

async function runEnrichers(
  enrichers: Enricher[] | undefined,
  ctx: EnrichContext,
): Promise<void> {
  if (!enrichers?.length) return
  for (const enricher of enrichers) {
    try {
      await enricher(ctx)
    } catch (err) {
      console.error('[evlog] enricher failed:', err)
    }
  }
}

async function runDrain(
  drain: Drain | undefined,
  ctx: DrainContext,
): Promise<void> {
  if (!drain) return
  try {
    await drain(ctx)
  } catch (err) {
    console.error('[evlog] drain failed:', err)
  }
}

function getWaitUntil(event: RequestEvent): ((promise: Promise<unknown>) => void) | undefined {
  const platform = event.platform as {
    context?: { waitUntil?: (promise: Promise<unknown>) => void }
    waitUntil?: (promise: Promise<unknown>) => void
  } | undefined

  return platform?.context?.waitUntil ?? platform?.waitUntil
}

export interface HandleErrorOptions {
  /**
   * Enrichers to run after emit, before drain.
   */
  enrichers?: Enricher[]

  /**
   * Drain callback for sending logs to external services.
   */
  drain?: Drain
}

/**
 * Create a SvelteKit handleError hook for evlog error logging.
 *
 * @example
 * ```ts
 * // hooks.server.ts
 * import { createHandle, createHandleError } from 'evlog/sveltekit'
 *
 * export const handle = createHandle({ env: { service: 'my-app' } })
 * export const handleError = createHandleError()
 * ```
 *
 * @example
 * ```ts
 * // With shared enrichers and drain
 * const enrichers = [createUserAgentEnricher()]
 * const drain = createAxiomDrain({ dataset: 'logs', token: process.env.AXIOM_TOKEN })
 *
 * export const handle = createHandle({ enrichers, drain })
 * export const handleError = createHandleError({ enrichers, drain })
 * ```
 */
export function createHandleError(options: HandleErrorOptions = {}): HandleServerError {
  const { enrichers, drain } = options

  return async ({ error, event, status, message }) => {
    const log = event.locals?.log
    if (!log) {
      // Logger not initialized (shouldn't happen if handle runs first)
      console.error('[evlog] handleError called without logger in locals:', error)
      return
    }

    // Skip if already emitted
    if (event.locals._evlogEmitted) {
      return
    }

    // Check if this is a wrapped EvlogError
    const evlogError = error instanceof Error ? resolveEvlogError(error) : null
    const actualError = evlogError ?? error

    // Log the error
    if (actualError instanceof Error) {
      log.error(actualError)
    } else {
      log.error(String(actualError))
    }

    // Set status from error or SvelteKit's status parameter
    const errorStatus = actualError instanceof Error
      ? extractErrorStatus(actualError)
      : status

    log.set({ status: errorStatus })

    // Emit the log
    const emitted = log.emit()

    if (emitted) {
      event.locals._evlogEmitted = true

      const path = event.url.pathname
      const method = event.request.method
      const requestId = event.locals.requestId

      const requestHeaders = headersToRecord(event.request.headers)
      const safeHeaders = filterSafeHeaders(requestHeaders)

      // Build enrich context
      const enrichCtx: EnrichContext = {
        event: emitted,
        request: { method, path, requestId },
        headers: safeHeaders,
        response: { status: errorStatus },
      }

      // Build drain context
      const drainCtx: DrainContext = {
        event: emitted,
        request: { method, path, requestId },
        headers: safeHeaders,
      }

      // Run enrichers and drain
      const work = async () => {
        await runEnrichers(enrichers, enrichCtx)
        await runDrain(drain, drainCtx)
      }

      const waitUntil = getWaitUntil(event)
      if (waitUntil) {
        waitUntil(work())
      } else {
        work().catch((err) => {
          console.error('[evlog] post-emit processing failed:', err)
        })
      }
    }

    // Return undefined to let SvelteKit handle the error response
    // Or return a custom error object if needed
    return
  }
}
