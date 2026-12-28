//#region screen
import { useMachine } from "@relayweave/statecharts-react"
import type { QueryClient } from "@tanstack/query-core"
import { useState } from "react"
import { createOrderScreen } from "./tanstack-query"
import type { OrderApi } from "./tanstack-query"

type OrderScreenProps = { client: QueryClient; api: OrderApi; orderId: string }

function OrderDetails({ client, api, orderId }: OrderScreenProps) {
  // The machine needs the client, so it cannot live at module scope. Build it
  // once for this component; useMachine keeps the first machine it receives.
  const [machine] = useState(() => createOrderScreen(client, api, orderId))
  const [snapshot, send] = useMachine(machine)
  const { order, error } = snapshot.context

  if (snapshot.matches("failed")) {
    return (
      <button onClick={() => send({ type: "RELOAD" })}>{error}. Retry</button>
    )
  }

  return order ? <h1>{order.title}</h1> : <p>Loading…</p>
}

export function OrderScreen(props: OrderScreenProps) {
  // A new key makes a new component, and with it a new machine and actor.
  return <OrderDetails key={props.orderId} {...props} />
}
//#endregion screen
