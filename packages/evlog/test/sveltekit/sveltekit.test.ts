import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { RequestEvent } from '@sveltejs/kit'
import { createHandle, createHandleError, useLogger } from '../../src/sveltekit'

// Mock crypto.randomUUID for consistent testing
const mockUUID = '12345678-1234-1234-1234-123456789012'
vi.stubGlobal('crypto', { randomUUID: () => mockUUID })

function createMockRequestEvent(options: {
  method?: string
  pathname?: string
  headers?: Record<string, string>
  platform?: unknown
} = {}): RequestEvent {
  const {
    method = 'GET',
    pathname = '/test',
    headers = {},
  } = options

  const headerObj = new Headers(headers)

  return {
    url: new URL(`http://localhost${pathname}`),
    request: {
      method,
      headers: headerObj,
    },
    platform: options.platform,
    locals: {} as Record<string, unknown>,
  } as unknown as RequestEvent
}

describe('SvelteKit Integration', () => {
  let consoleLogs: string[]
  let originalConsoleLog: typeof console.log
  let originalConsoleError: typeof console.error

  beforeEach(() => {
    consoleLogs = []
    originalConsoleLog = console.log
    originalConsoleError = console.error
    console.log = vi.fn((...args) => {
      consoleLogs.push(args.map(String).join(' '))
    })
    console.error = vi.fn((...args) => {
      consoleLogs.push(args.map(String).join(' '))
    })
  })

  afterEach(() => {
    console.log = originalConsoleLog
    console.error = originalConsoleError
    vi.clearAllMocks()
  })

  describe('createHandle', () => {
    it('should create a handle function', () => {
      const handle = createHandle()
      expect(typeof handle).toBe('function')
    })

    it('should attach logger to event.locals', async () => {
      const handle = createHandle({ pretty: false })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      expect(event.locals.log).toBeDefined()
      expect(typeof event.locals.log.set).toBe('function')
      expect(typeof event.locals.log.emit).toBe('function')
    })

    it('should set requestId in locals', async () => {
      const handle = createHandle({ pretty: false })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      expect(event.locals.requestId).toBe(mockUUID)
    })

    it('should use x-request-id header if provided', async () => {
      const handle = createHandle({ pretty: false })
      const event = createMockRequestEvent({
        headers: { 'x-request-id': 'custom-request-id' },
      })
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      expect(event.locals.requestId).toBe('custom-request-id')
    })

    it('should skip logging for excluded paths', async () => {
      const handle = createHandle({
        exclude: ['/__data.json'],
        pretty: false,
      })
      const event = createMockRequestEvent({ pathname: '/__data.json' })
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      expect(event.locals.log).toBeUndefined()
    })

    it('should only log included paths', async () => {
      const handle = createHandle({
        include: ['/api/**'],
        pretty: false,
      })

      const apiEvent = createMockRequestEvent({ pathname: '/api/users' })
      const pageEvent = createMockRequestEvent({ pathname: '/about' })
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event: apiEvent, resolve })
      expect(apiEvent.locals.log).toBeDefined()

      await handle({ event: pageEvent, resolve })
      expect(pageEvent.locals.log).toBeUndefined()
    })

    it('should emit log with status after resolve', async () => {
      // Use drain to capture emitted event for verification
      const drainEvents: unknown[] = []
      const drain = vi.fn((ctx) => {
        drainEvents.push(ctx.event)
      })
      const handle = createHandle({ pretty: false, drain })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      // Wait for async operations
      await new Promise(r => setTimeout(r, 10))

      expect(drainEvents.length).toBe(1)
      const emittedEvent = drainEvents[0] as Record<string, unknown>
      expect(emittedEvent.status).toBe(200)
      expect(emittedEvent.method).toBe('GET')
      expect(emittedEvent.path).toBe('/test')
    })

    it('should call drain with emitted event', async () => {
      const drain = vi.fn()
      const handle = createHandle({ pretty: false, drain })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      // Wait for async operations
      await new Promise(r => setTimeout(r, 10))

      expect(drain).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({
            method: 'GET',
            path: '/test',
            status: 200,
          }),
          request: expect.objectContaining({
            method: 'GET',
            path: '/test',
          }),
        }),
      )
    })

    it('should call enrichers before drain', async () => {
      const callOrder: string[] = []
      const enricher = vi.fn((ctx) => {
        callOrder.push('enricher')
        ctx.event.enriched = true
      })
      const drain = vi.fn(() => {
        callOrder.push('drain')
      })

      const handle = createHandle({
        pretty: false,
        enrichers: [enricher],
        drain,
      })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      // Wait for async operations
      await new Promise(r => setTimeout(r, 10))

      expect(callOrder).toEqual(['enricher', 'drain'])
      expect(enricher).toHaveBeenCalled()
      expect(drain).toHaveBeenCalled()
    })

    it('should filter sensitive headers for drain', async () => {
      const drain = vi.fn()
      const handle = createHandle({ pretty: false, drain })
      const event = createMockRequestEvent({
        headers: {
          'authorization': 'Bearer secret',
          'cookie': 'session=abc',
          'user-agent': 'test-agent',
          'x-custom': 'value',
        },
      })
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      // Wait for async operations
      await new Promise(r => setTimeout(r, 10))

      const drainCall = drain.mock.calls[0][0]
      expect(drainCall.headers).not.toHaveProperty('authorization')
      expect(drainCall.headers).not.toHaveProperty('cookie')
      expect(drainCall.headers).toHaveProperty('user-agent')
      expect(drainCall.headers).toHaveProperty('x-custom')
    })

    it('should set route-specific service', async () => {
      const drainEvents: unknown[] = []
      const drain = vi.fn((ctx) => {
        drainEvents.push(ctx.event)
      })
      const handle = createHandle({
        pretty: false,
        drain,
        routes: {
          '/api/auth/**': { service: 'auth-service' },
        },
      })
      const event = createMockRequestEvent({ pathname: '/api/auth/login' })
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      // Wait for async operations
      await new Promise(r => setTimeout(r, 10))

      expect(drainEvents.length).toBe(1)
      const emittedEvent = drainEvents[0] as Record<string, unknown>
      expect(emittedEvent.service).toBe('auth-service')
    })

    it('should use waitUntil when available on platform', async () => {
      const waitUntil = vi.fn()
      const drain = vi.fn()
      const handle = createHandle({ pretty: false, drain })
      const event = createMockRequestEvent({
        platform: { context: { waitUntil } },
      })
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise))
    })
  })

  describe('createHandleError', () => {
    it('should create a handleError function', () => {
      const handleError = createHandleError()
      expect(typeof handleError).toBe('function')
    })

    it('should log errors via the request logger', async () => {
      const drainEvents: unknown[] = []
      const drain = vi.fn((ctx) => {
        drainEvents.push(ctx.event)
      })
      const handleError = createHandleError({ drain })

      // Manually set up event with logger (simulating what handle would do)
      const event = createMockRequestEvent()
      const { createRequestLogger } = await import('../../src/logger')
      event.locals.log = createRequestLogger({
        method: 'GET',
        path: '/test',
        requestId: mockUUID,
      })
      event.locals.requestId = mockUUID

      const error = new Error('Test error')
      await handleError({ error, event, status: 500, message: 'Internal error' })

      // Wait for async operations
      await new Promise(r => setTimeout(r, 10))

      expect(drainEvents.length).toBe(1)
      const emittedEvent = drainEvents[0] as Record<string, unknown>
      expect(emittedEvent.level).toBe('error')
      expect((emittedEvent.error as Record<string, unknown>).message).toBe('Test error')
    })

    it('should mark event as emitted to prevent double logging', async () => {
      const handleError = createHandleError()

      const event = createMockRequestEvent()
      const { createRequestLogger } = await import('../../src/logger')
      event.locals.log = createRequestLogger({
        method: 'GET',
        path: '/test',
        requestId: mockUUID,
      })

      const error = new Error('Test error')
      await handleError({ error, event, status: 500, message: 'Internal error' })

      expect(event.locals._evlogEmitted).toBe(true)
    })

    it('should extract status from error object', async () => {
      const drainEvents: unknown[] = []
      const drain = vi.fn((ctx) => {
        drainEvents.push(ctx.event)
      })
      const handleError = createHandleError({ drain })

      const event = createMockRequestEvent()
      const { createRequestLogger } = await import('../../src/logger')
      event.locals.log = createRequestLogger({
        method: 'GET',
        path: '/test',
        requestId: mockUUID,
      })
      event.locals.requestId = mockUUID

      const error = Object.assign(new Error('Not found'), { status: 404 })
      await handleError({ error, event, status: 500, message: 'Not found' })

      await new Promise(r => setTimeout(r, 10))

      expect(drainEvents.length).toBe(1)
      const emittedEvent = drainEvents[0] as Record<string, unknown>
      expect(emittedEvent.status).toBe(404)
    })

    it('should call drain with error event', async () => {
      const drain = vi.fn()
      const handleError = createHandleError({ drain })

      const event = createMockRequestEvent()
      const { createRequestLogger } = await import('../../src/logger')
      event.locals.log = createRequestLogger({
        method: 'GET',
        path: '/test',
        requestId: mockUUID,
      })
      event.locals.requestId = mockUUID

      const error = new Error('Test error')
      await handleError({ error, event, status: 500, message: 'Internal error' })

      await new Promise(r => setTimeout(r, 10))

      expect(drain).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({
            level: 'error',
          }),
        }),
      )
    })

    it('should not emit if already emitted', async () => {
      const drain = vi.fn()
      const handleError = createHandleError({ drain })

      const event = createMockRequestEvent()
      const { createRequestLogger } = await import('../../src/logger')
      event.locals.log = createRequestLogger({
        method: 'GET',
        path: '/test',
        requestId: mockUUID,
      })
      event.locals._evlogEmitted = true // Already emitted

      const error = new Error('Test error')
      await handleError({ error, event, status: 500, message: 'Internal error' })

      await new Promise(r => setTimeout(r, 10))

      expect(drain).not.toHaveBeenCalled()
    })
  })

  describe('useLogger', () => {
    it('should return logger from event.locals', async () => {
      const handle = createHandle({ pretty: false })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      const log = useLogger(event)
      expect(log).toBe(event.locals.log)
    })

    it('should create new logger if not in locals', () => {
      const event = createMockRequestEvent()
      const log = useLogger(event)

      expect(log).toBeDefined()
      expect(typeof log.set).toBe('function')
    })

    it('should set service override', async () => {
      const handle = createHandle({ pretty: false })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      const log = useLogger(event, 'custom-service')
      const context = log.getContext()
      expect(context.service).toBe('custom-service')
    })

    it('should support typed fields', async () => {
      interface MyFields {
        user: { id: string; plan: string }
        action: string
      }

      const handle = createHandle({ pretty: false })
      const event = createMockRequestEvent()
      const resolve = vi.fn().mockResolvedValue(new Response('OK', { status: 200 }))

      await handle({ event, resolve })

      const log = useLogger<MyFields>(event)
      log.set({ user: { id: '123', plan: 'pro' } })
      log.set({ action: 'checkout' })

      const context = log.getContext()
      expect(context.user).toEqual({ id: '123', plan: 'pro' })
      expect(context.action).toBe('checkout')
    })
  })
})
