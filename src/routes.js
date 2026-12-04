export const CHANNEL = '/api/dsh-rummage-recall'
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/u

export function createRoutes(status) {
  return [
    {
      path: `${CHANNEL}/status`,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        let payload
        try {
          const text = await request.text()
          payload = text === '' ? {} : JSON.parse(text)
        } catch {
          return Response.json({ ok: false, error: { code: 'bad-request', message: 'The request body is not JSON.' } }, { status: 400 })
        }
        const sessionId = payload?.sessionId
        if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
          return Response.json({ ok: false, error: { code: 'bad-request', message: 'sessionId is missing or malformed.' } }, { status: 400 })
        }
        try {
          return Response.json({ ok: true, value: { rummage: await status.read(sessionId) } })
        } catch (error) {
          return Response.json({ ok: false, error: { code: 'failed', message: error instanceof Error ? error.message : String(error) } })
        }
      },
    },
  ]
}
