//#region client
export type Profile = { id: string; name: string }

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

/** The only thing the machine knows about the network. */
export interface ProfileApi {
  loadProfile(id: string, signal: AbortSignal): Promise<Profile>
}

export function createProfileApi(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): ProfileApi {
  return {
    async loadProfile(id, signal) {
      const response = await fetchImpl(`${baseUrl}/profiles/${id}`, { signal })

      if (!response.ok)
        throw new ApiError(response.status, `Profile request failed`)

      // The cast documents an assumption; validate untrusted data in real code.
      return (await response.json()) as Profile
    },
  }
}
//#endregion client

//#region machine
import {
  assign,
  event,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

export const maxAttempts = 3

export type ProfileContext = {
  id: string
  profile: Profile | null
  error: string | null
  attempts: number
}

export function createProfileMachine(api: ProfileApi) {
  return setup<{ context: ProfileContext }>()({
    events: {
      LOAD: payload<{ id: string }>(),
      CANCEL: event(),
      RETRY: event(),
    },
    actors: {
      loadProfile: fromPromise<Profile, { id: string }>(({ input, signal }) =>
        api.loadProfile(input.id, signal),
      ),
    },
  })
    .extend({
      guards: {
        hasAttemptsLeft: ({ context }) => context.attempts < maxAttempts,
      },
      delays: { backoff: ({ context }) => 100 * 2 ** (context.attempts - 1) },
    })
    .createMachine({
      id: "profile",
      context: { id: "", profile: null, error: null, attempts: 0 },
      initial: "idle",
      states: {
        idle: {
          on: {
            LOAD: {
              target: "loading",
              actions: assign(({ event: load }) => ({
                id: load.id,
                attempts: 0,
              })),
            },
          },
        },
        loading: {
          entry: assign(({ context }) => ({
            attempts: context.attempts + 1,
            error: null,
          })),
          invoke: {
            src: "loadProfile",
            input: ({ context }) => ({ id: context.id }),
            onDone: {
              target: "loaded",
              actions: assign(({ event: done }) => ({ profile: done.output })),
            },
            onError: {
              target: "failed",
              actions: assign(({ event: failure }) => ({
                error:
                  failure.error instanceof Error
                    ? failure.error.message
                    : "Unknown error",
              })),
            },
          },
          on: { CANCEL: "idle" },
        },
        failed: {
          after: {
            backoff: { guard: "hasAttemptsLeft", target: "loading" },
          },
          on: {
            RETRY: {
              target: "loading",
              actions: assign({ attempts: 0 }),
            },
          },
        },
        loaded: {},
      },
    })
}
//#endregion machine

//#region async-action
import { createMachine } from "@relayweave/statecharts"

export const unownedWork = createMachine({
  initial: "live",
  states: {
    live: {
      on: {
        // A promise-returning action has no owner: nothing can abort it, ignore
        // its late result or clean it up. The runtime reports this as an error.
        SAVE: { actions: async () => "unowned result" },
      },
    },
  },
})
//#endregion async-action

// A machine over an in-memory client, for the live demo: every other request fails.
let demoRequests = 0

export const demoProfile = createProfileMachine({
  async loadProfile(id) {
    demoRequests++

    if (demoRequests % 2 === 1) throw new Error("Service unavailable")

    return { id, name: "Ada Lovelace" }
  },
})
