// @vitest-environment jsdom
import { QueryClient } from "@tanstack/query-core"
import { act, cleanup, render } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, test } from "vitest"
import { OrderScreen } from "./tanstack-query-react"
import type { Order, OrderApi } from "./tanstack-query"

afterEach(cleanup)

/** An API whose responses the test settles by hand. */
function controlledApi() {
  const loads: { id: string; resolve(order: Order): void }[] = []
  const api: OrderApi = {
    loadOrder(id) {
      const request = Promise.withResolvers<Order>()

      loads.push({ id, resolve: request.resolve })

      return request.promise
    },
    rename: () => Promise.reject(new Error("unused")),
  }

  return { api, loads }
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve()
  })
}

test("one machine per component: StrictMode fetches once, and the machine reads the shared cache", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const { api, loads } = controlledApi()
  const view = render(
    <StrictMode>
      <OrderScreen client={client} api={api} orderId="a" />
    </StrictMode>,
  )

  expect(view.getByText("Loading…")).toBeTruthy()
  expect(loads.map((load) => load.id)).toEqual(["a"])
  await act(async () => loads[0]?.resolve({ id: "a", title: "Order A" }))
  await settle()
  expect(view.getByRole("heading").textContent).toBe("Order A")
  expect(client.getQueryData(["order", "a"])).toEqual({
    id: "a",
    title: "Order A",
  })
  client.clear()
})

test("a new order id replaces the actor and loads the new order", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const { api, loads } = controlledApi()
  const view = render(<OrderScreen client={client} api={api} orderId="a" />)

  await act(async () => loads[0]?.resolve({ id: "a", title: "Order A" }))
  await settle()
  expect(view.getByRole("heading").textContent).toBe("Order A")

  view.rerender(<OrderScreen client={client} api={api} orderId="b" />)
  expect(view.getByText("Loading…")).toBeTruthy()
  expect(loads.map((load) => load.id)).toEqual(["a", "b"])
  await act(async () => loads[1]?.resolve({ id: "b", title: "Order B" }))
  await settle()
  expect(view.getByRole("heading").textContent).toBe("Order B")
  client.clear()
})
