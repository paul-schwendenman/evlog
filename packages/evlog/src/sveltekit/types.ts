import type { DrainContext, EnrichContext, EnvironmentContext, RouteConfig, SamplingConfig } from '../types'

/**
 * Enricher function that modifies the event before draining.
 * Same signature as Nitro's evlog:enrich hook.
 */
export type Enricher = (ctx: EnrichContext) => void | Promise<void>

/**
 * Drain function that sends the event to external services.
 * Same signature as Nitro's evlog:drain hook.
 */
export type Drain = (ctx: DrainContext) => void | Promise<void>

export interface SvelteKitModuleOptions {
  /**
   * Enable or disable all logging globally.
   * @default true
   */
  enabled?: boolean

  /**
   * Environment context overrides.
   */
  env?: Partial<EnvironmentContext>

  /**
   * Enable pretty printing.
   * @default true in development, false in production
   */
  pretty?: boolean

  /**
   * Route patterns to include in logging.
   * Supports glob patterns like '/api/**'.
   * If not set, all routes are logged.
   */
  include?: string[]

  /**
   * Route patterns to exclude from logging.
   * Supports glob patterns like '/__data.json'.
   * Exclusions take precedence over inclusions.
   */
  exclude?: string[]

  /**
   * Route-specific service configuration.
   */
  routes?: Record<string, RouteConfig>

  /**
   * Sampling configuration for filtering logs.
   */
  sampling?: SamplingConfig

  /**
   * Enrichers to run after emit, before drain.
   * Use for adding derived context like user agent, geo, etc.
   *
   * @example
   * ```ts
   * import { createUserAgentEnricher, createGeoEnricher } from 'evlog/enrichers'
   *
   * export const handle = createHandle({
   *   enrichers: [createUserAgentEnricher(), createGeoEnricher()],
   * })
   * ```
   */
  enrichers?: Enricher[]

  /**
   * Drain callback called with every emitted event (fire-and-forget).
   * Use this to send logs to external services like Axiom.
   *
   * @example
   * ```ts
   * import { createAxiomDrain } from 'evlog/axiom'
   *
   * export const handle = createHandle({
   *   drain: createAxiomDrain({ dataset: 'logs', token: process.env.AXIOM_TOKEN }),
   * })
   * ```
   */
  drain?: Drain
}
