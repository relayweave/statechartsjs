import { expectTypeOf } from "vitest"
import {
  assign,
  createActor,
  emit,
  event,
  fromCallback,
  fromPromise,
  payload,
  raise,
  setup,
} from "../src/index.js"
import type { ActorError, ActorLogic, ErrorActorEvent } from "../src/index.js"

type Session = { token: string }
type Credentials = { email: string; password: string }

const login = setup<{
  context: { session: Session | null }
  emitted: { type: "signedIn" }
}>()({
  events: { SUBMIT: event(), CANCEL: event() },
  actors: {
    authenticate: fromPromise<Session, Credentials>(async ({ input }) => ({
      token: input.email,
    })),
    poll: fromCallback<{ type: "SUBMIT" }, { every: number }>(() => {}),
  },
})
  .extend({
    actions: { remember: () => {}, forget: () => {} },
    guards: { hasSession: ({ context }) => context.session !== null },
    delays: { retry: 100 },
  })
  .createMachine({
    context: { session: null },
    initial: "idle",
    states: {
      idle: { on: { SUBMIT: "busy" } },
      busy: {
        invoke: {
          src: "authenticate",
          input: { email: "a@b.c", password: "x" },
          onDone: {
            target: "idle",
            actions: assign(({ event: message }) => ({
              session: message.output,
            })),
          },
        },
      },
    },
  })

const session: Session = { token: "t" }

export function fakesNeedNoAnnotations(): void {
  login.provide({
    actors: { authenticate: fromPromise(async () => session) },
  })
  login.provide({
    actors: {
      authenticate: fromPromise(async ({ input }) => ({ token: input.email })),
    },
  })
  login.provide({
    actors: {
      poll: fromCallback(({ input, sendBack }) => {
        expectTypeOf(input).toEqualTypeOf<{ every: number }>()
        sendBack({ type: "SUBMIT" })
      }),
    },
  })
  login.provide({
    actors: {
      // @ts-expect-error a fake keeps the replaced service's output type
      authenticate: fromPromise(async () => 1),
    },
  })
  login.provide({
    actors: {
      authenticate: fromPromise(async ({ input }) => {
        // @ts-expect-error the input type comes from the replaced service
        void input.username

        return session
      }),
    },
  })
}

export function provideNamesTheUnknownName(): void {
  login.provide({
    // @ts-expect-error guard `hasSessions` is not registered; the error lists the registered names
    guards: { hasSessions: () => true },
  })
  login.provide({
    // @ts-expect-error action `remembr` is not registered
    actions: { remembr: () => {} },
  })
  login.provide({
    // @ts-expect-error delay `retri` is not registered
    delays: { retri: 10 },
  })
  login.provide({
    // @ts-expect-error service `authenticat` is not registered
    actors: { authenticat: fromPromise(async () => session) },
  })
}

export function misspelledNamesInTheDefinition(): void {
  const author = setup<{ context: { count: number } }>()({
    events: { GO: event(), SET: payload<{ value: number }>() },
    actors: { load: fromPromise(async () => 1) },
  }).extend({
    actions: { log: () => {}, clear: () => {} },
    guards: { ok: () => true },
    delays: { soon: 10 },
  })

  author.createMachine({
    context: { count: 0 },
    initial: "a",
    states: {
      // @ts-expect-error nested entry action name
      a: { entry: "lgo" },
    },
  })
  author.createMachine({
    context: { count: 0 },
    initial: "a",
    states: {
      a: {
        on: {
          // @ts-expect-error guard `okk` is not registered; `ok` is
          GO: { target: "b", guard: "okk" },
        },
      },
      b: {},
    },
  })
  author.createMachine({
    context: { count: 0 },
    initial: "a",
    // @ts-expect-error unknown service name
    states: { a: { invoke: { src: "lod" } }, b: {} },
  })
  author.createMachine({
    context: { count: 0 },
    initial: "a",
    // @ts-expect-error unknown delay name
    states: { a: { after: { sooon: "b" } }, b: {} },
  })
  author.createMachine({
    context: { count: 0 },
    initial: "a",
    // @ts-expect-error raised events must be declared
    states: { a: { entry: raise({ type: "UNDECLARED" }) } },
  })
  author.createMachine({
    context: { count: 0 },
    initial: "a",
    // @ts-expect-error a payload-carrying event must be raised with its payload
    states: { a: { entry: raise({ type: "SET" }) } },
  })
  setup<{ context: { count: number }; emitted: { type: "saved" } }>()({
    events: { GO: event() },
  }).createMachine({
    context: { count: 0 },
    initial: "a",
    // @ts-expect-error emitted events must be declared in the contract
    states: { a: { entry: emit({ type: "oops" }) } },
  })
}

export function misusedSetup(): void {
  // @ts-expect-error `event` is not a contract key; the error names it
  setup<{ context: { count: number }; event: { type: "GO" } }>()

  // @ts-expect-error explicit type arguments cannot infer an event map: the error says what to do
  setup<{ context: { count: number } }>({ events: { GO: event() } })

  setup<{ context: { count: number } }>()({
    // @ts-expect-error `event` is not an option; did you mean `events`
    event: { GO: event() },
  })

  // @ts-expect-error `type` is the event name and cannot be a payload field
  payload<{ type: string }>()
  // @ts-expect-error a payload needs its type argument
  payload()
  // @ts-expect-error payloads are plain objects, not arrays
  payload<string[]>()
}

export function undeclaredSendBack(): void {
  const stream = fromCallback<{ type: "TICK" }, void>(() => {})
  const author = setup<{ context: { count: number } }>()({
    events: { GO: event() },
    actors: { stream },
  })

  author.createMachine({
    context: { count: 0 },
    initial: "a",
    // @ts-expect-error the machine does not declare the event the service sends back
    states: { a: { invoke: { src: "stream" } } },
  })
}

export function serviceErrorTypes(): void {
  type ApiError = { status: number }
  const failing = {
    logicType: "promise",
    run: async () => 1,
  } as ActorLogic<number, void, never, ApiError> & {
    readonly logicType: "promise"
  }
  const untyped = fromPromise(async () => 1)

  expectTypeOf<ActorError<typeof failing>>().toEqualTypeOf<ApiError>()
  expectTypeOf<ActorError<typeof untyped>>().toBeUnknown()

  setup<{ context: { error: ApiError | null } }>()({
    events: { GO: event() },
    actors: { failing },
  }).createMachine({
    context: { error: null },
    initial: "a",
    states: {
      a: {
        invoke: {
          src: "failing",
          onError: {
            target: "b",
            actions: ({ event: message }) => {
              expectTypeOf(message).toEqualTypeOf<ErrorActorEvent<ApiError>>()
              expectTypeOf(message.error.status).toBeNumber()
            },
          },
        },
      },
      b: {},
    },
  })
}

export function actorOptionsAndOutputStayTyped(): void {
  const actor = createActor(login)

  actor.send({ type: "SUBMIT" })
  // @ts-expect-error CANCEL is declared but PAY is not
  actor.send({ type: "PAY" })
}
