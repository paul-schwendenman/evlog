import type { Handle, RequestEvent } from '@sveltejs/kit'
import type { DrainContext, EnrichContext, RequestLogger, WideEvent } from '../types'
import type { SvelteKitModuleOptions } from './types'
import { createRequestLogger, initLogger, isEnabled } from '../logger'
import { shouldLog, getServiceForPath } from '../nitro'
import { filterSafeHeaders } from '../utils'

declare module '@sveltejs/kit' {
  interface Locals {
    log: RequestLogger
    requestId?: string
    _evlogEmitted?: boolean
  }
}

let initialized = false

function headersToRecord(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key] = value
  })
  return result
}

async function runEnrichers(
  enrichers: SvelteKitModuleOptions['enrichers'],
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
  drain: SvelteKitModuleOptions['drain'],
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
  // SvelteKit exposes platform-specific context via event.platform
  // Cloudflare: event.platform?.context?.waitUntil
  // Vercel Edge: event.platform?.waitUntil
  const platform = event.platform as {
    context?: { waitUntil?: (promise: Promise<unknown>) => void }
    waitUntil?: (promise: Promise<unknown>) => void
  } | undefined

  return platform?.context?.waitUntil ?? platform?.waitUntil
}

/**
 * Create a SvelteKit handle hook for evlog request logging.
 *
 * @example
 * ```ts
 * // hooks.server.ts
 * import { createHandle } from 'evlog/sveltekit'
 *
 * export const handle = createHandle({
 *   env: { service: 'my-app' },
 *   exclude: ['/__data.json', '/favicon.ico'],
 * })
 * ```
 *
 * @example
 * ```ts
 * // With enrichers and drain
 * import { createHandle } from 'evlog/sveltekit'
 * import { createAxiomDrain } from 'evlog/axiom'
 * import { createUserAgentEnricher } from 'evlog/enrichers'
 *
 * export const handle = createHandle({
 *   env: { service: 'my-app' },
 *   enrichers: [createUserAgentEnricher()],
 *   drain: createAxiomDrain({ dataset: 'logs', token: process.env.AXIOM_TOKEN }),
 * })
 * ```
 */
export function createHandle(options: SvelteKitModuleOptions = {}): Handle {
  const { enabled = true, env, pretty, include, exclude, routes, sampling, enrichers, drain } = options

  return async ({ event, resolve }) => {
    // Initialize logger once
    if (!initialized) {
      initLogger({
        enabled,
        env,
        pretty,
        sampling,
      })
      initialized = true
    }

    // Skip logging if disabled
    if (!isEnabled()) {
      return resolve(event)
    }

    const path = event.url.pathname
    const method = event.request.method

    // Check include/exclude patterns
    if (!shouldLog(path, include, exclude)) {
      return resolve(event)
    }

    // Generate request ID
    const requestId = event.request.headers.get('x-request-id')
      ?? event.request.headers.get('x-vercel-id')
      ?? crypto.randomUUID()

    // Determine service for this route
    const service = getServiceForPath(path, routes)

    // Create request logger
    const log = createRequestLogger({
      method,
      path,
      requestId,
    })

    // Set service if route-specific
    if (service) {
      log.set({ service })
    }

    // Store in locals
    event.locals.log = log
    event.locals.requestId = requestId

    const startTime = Date.now()
    let response: Response

    try {
      response = await resolve(event)
    } catch (error) {
      // Error handling is done in handleError hook
      // Just re-throw after marking as emitted to prevent double logging
      throw error
    }

    // Skip if already emitted (e.g., by handleError)
    if (event.locals._evlogEmitted) {
      return response
    }

    // Emit the log
    const status = response.status
    log.set({ status })

    const emitted = log.emit()

    if (emitted) {
      event.locals._evlogEmitted = true

      const requestHeaders = headersToRecord(event.request.headers)
      const safeHeaders = filterSafeHeaders(requestHeaders)

      // Build enrich context
      const enrichCtx: EnrichContext = {
        event: emitted,
        request: { method, path, requestId },
        headers: safeHeaders,
        response: {
          status,
          headers: headersToRecord(response.headers),
        },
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
        // Fire and forget
        work().catch((err) => {
          console.error('[evlog] post-emit processing failed:', err)
        })
      }
    }

    return response
  }
}
