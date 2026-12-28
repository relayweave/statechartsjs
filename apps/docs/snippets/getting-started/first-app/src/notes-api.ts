/**
 * A stand-in for your server. The first request fails with a 503 so you can
 * watch the machine reach `failed` and `RETRY`; every later request succeeds.
 */
export function createNotesApi() {
  let requests = 0

  return (body: string): { status: number; body: string } => {
    requests += 1

    if (requests === 1) return { status: 503, body: "Service unavailable" }

    const { title } = JSON.parse(body) as { title: string }

    return {
      status: 201,
      body: JSON.stringify({ id: `note-${requests}`, title }),
    }
  }
}
