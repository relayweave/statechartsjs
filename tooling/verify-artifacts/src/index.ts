import { strict as assert } from "node:assert"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"

/**
 * `current` proves the whole packed surface against the newest supported
 * toolchain. `minimum` installs the lowest supported React, Query core and
 * TypeScript into the isolated consumer and proves the packages that support
 * them (core, React and Query adapters). The floors live in
 * `support-matrix.json`, the single source the docs and CI check against.
 */
type Profile = "current" | "minimum"

interface SupportMatrix {
  node: { runtime: number; cli: number }
  react: { minimum: string }
  queryCore: { minimum: string }
  typescript: { minimum: string }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const { values: options } = parseArgs({
  options: { profile: { type: "string", default: "current" } },
})
const requested = options.profile

assert(
  requested === "current" || requested === "minimum",
  `unknown profile ${requested}; use current or minimum`,
)
const profile: Profile = requested
const matrix: SupportMatrix = JSON.parse(
  await readFile(
    join(root, "tooling/verify-artifacts/support-matrix.json"),
    "utf8",
  ),
)
const reactMajor = matrix.react.minimum.split(".")[0]
const scratch = join(
  root,
  ".tools",
  profile === "current" ? "packed-consumer" : "packed-consumer-minimum",
)
const artifacts = join(scratch, "tarballs")
const packages =
  profile === "current"
    ? [
        "statecharts",
        "statecharts-react",
        "statecharts-query",
        "statecharts-explorer",
        "statecharts-cli",
      ]
    : ["statecharts", "statecharts-react", "statecharts-query"]

await rm(scratch, { recursive: true, force: true })
await mkdir(artifacts, { recursive: true })

const dependencies: Record<string, string> =
  profile === "current"
    ? {
        react: "^19.1.0",
        "react-dom": "^19.1.0",
        "@types/react": "^19.1.0",
        "@types/react-dom": "^19.1.0",
        "@tanstack/query-core": "5.107.1",
      }
    : {
        react: matrix.react.minimum,
        "react-dom": matrix.react.minimum,
        "@types/react": `^${reactMajor}`,
        "@types/react-dom": `^${reactMajor}`,
        "@types/node": `^${matrix.node.runtime}`,
        "@tanstack/query-core": matrix.queryCore.minimum,
        typescript: matrix.typescript.minimum,
      }

for (const name of packages) {
  const cwd = join(root, "packages", name)
  const metadata: unknown = JSON.parse(
    await readFile(join(cwd, "package.json"), "utf8"),
  )

  assert(metadata !== null && typeof metadata === "object")

  if (name === "statecharts") {
    assert(
      !("dependencies" in metadata) ||
        Object.keys(metadata.dependencies as object).length === 0,
      "core has production dependencies",
    )
  }

  execFileSync("pnpm", ["pack", "--pack-destination", artifacts], {
    cwd,
    stdio: "inherit",
  })
  const tarball = (await readdir(artifacts)).find((file) =>
    file.startsWith(`relayweave-${name}-`),
  )

  assert(tarball, `missing packed ${name}`)
  dependencies[`@relayweave/${name}`] = `file:./tarballs/${tarball}`
}

await writeFile(
  join(scratch, "package.json"),
  JSON.stringify(
    { name: "packed-sdk-proof", private: true, type: "module", dependencies },
    null,
    2,
  ),
)
execFileSync(
  "npm",
  [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org",
  ],
  { cwd: scratch, stdio: "inherit" },
)

if (profile === "minimum") {
  for (const name of ["react", "react-dom", "@tanstack/query-core"]) {
    const manifest: { version: string } = JSON.parse(
      await readFile(
        join(scratch, "node_modules", name, "package.json"),
        "utf8",
      ),
    )
    const floor = dependencies[name]

    assert.equal(
      manifest.version,
      floor,
      `${name} is not at its floor ${floor}`,
    )
  }
}

await writeFile(
  join(scratch, "consumer.ts"),
  `
import { createActor, restoreActor, createMachine, setup, assign, emit, event, payload, fromPromise, fromCallback, initialTransition, parseGraph, waitFor } from '@relayweave/statecharts'
import type { ActionRef, ActorLogic, DoneActorEvent, EventFrom } from '@relayweave/statecharts'
import { checkMachine, defineCheck, serviceCases, replayCheck, parseVerificationReport } from '@relayweave/statecharts/verification'
import { useActorRef, useSelector } from '@relayweave/statecharts-react'
import { fromQuery, fromQueryObserver, fromMutation } from '@relayweave/statecharts-query'
import { QueryClient } from '@tanstack/query-core'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
let entries = 0
const machine = setup({ types: {} as { context: { text: string }; events: { type: 'EDIT'; text: string } | { type: 'SUBMIT' } } }).createMachine({
  id: 'packed-review', version: '1', context: { text: '' }, entry: () => { entries++ }, initial: 'editing', states: {
    editing: { on: { EDIT: { actions: assign(({event}) => ({text: event.type === 'EDIT' ? event.text : ''})) }, SUBMIT: 'review' } },
    review: {}
  }
})
const actor = createActor(machine).start()
actor.send({type:'EDIT',text:'packed'})
actor.send({type:'SUBMIT'})
if (!actor.getSnapshot().matches('review') || actor.getSnapshot().context.text !== 'packed') throw new Error('packed runtime failed')
const checkpoint = JSON.parse(JSON.stringify(actor.getPersistedSnapshot())) as unknown
actor.stop()
const resumed = restoreActor(machine, {snapshot:checkpoint,restore:{context(value){
  if(typeof value !== 'object' || value === null || !('text' in value) || typeof value.text !== 'string') throw new TypeError('invalid packed context')
  return {text:value.text}
}}}).start()
if (!resumed.getSnapshot().matches('review') || resumed.getSnapshot().context.text !== 'packed' || entries !== 1) throw new Error('packed checkpoint restoration replayed work or lost state')
const graph = parseGraph(machine.getGraph())
if (graph.version !== 2 || graph.edges.find(edge => edge.event === 'SUBMIT')?.kind !== 'event') throw new Error('packed graph protocol mismatch')
resumed.stop()
function View() {
  const reference = useActorRef(machine)
  const text = useSelector(reference, snapshot => snapshot.context.text)
  return createElement('span', null, text || 'empty')
}
const html = renderToString(createElement(View))
if (html !== '<span>empty</span>' || entries !== 1) throw new Error('packed React SSR started effects or rendered the wrong snapshot')
const client = new QueryClient()
client.setQueryData(['packed'], 'cached')
const resource = fromQuery<string>(client, {queryKey:['packed'],staleTime:Infinity,queryFn:async()=>{throw new Error('cache was bypassed')}})
const cached = await resource.run(undefined, new AbortController().signal, () => {})
if (cached !== 'cached') throw new Error('packed Query adapter did not use the injected cache')
client.clear()
const observedClient = new QueryClient()
const observedStatuses: string[] = []
const observing = new AbortController()
await new Promise<void>((resolve, reject) => {
  fromQueryObserver(observedClient, {queryKey:['packed-observer'],queryFn:async()=>'observed'}, (result) => {
    observedStatuses.push(result.status + ':' + String(result.data))
    if (result.status === 'success') resolve()
    return undefined
  }).run(undefined, observing.signal, () => {}, reject)
})
observing.abort()
observedClient.clear()
if (observedStatuses.at(-1) !== 'success:observed') throw new Error('packed Query observer did not deliver the fetched result')
const effectFailure = new Error('packed action failed')
const errorModel = setup({types:{} as {context:{count:number};events:{type:'GO'}}}).createMachine({
  context:{count:0},initial:'a',states:{
    a:{on:{GO:{target:'b',actions:[()=>{throw effectFailure},assign({count:1})]}}},
    b:{},
  },
})
const errored = createActor(errorModel)
let routed:unknown
errored.subscribe({error(error){routed=error}})
errored.start().send({type:'GO'})
if(errored.getSnapshot().status!=='error'||!errored.getSnapshot().matches('a')||errored.getSnapshot().context.count!==0||routed!==effectFailure) throw new Error('packed error snapshot committed unexecuted work')
let saves = 0
const nullableAuthor = setup<{
  context:{operationId:string;result:{receipt:string}|null;error:string|null};
  events:{type:'RESET'}|{type:'LOAD'};
}>()({
  actors:{
    save:fromPromise<{receipt:string},{operationId:string}>(async ({input})=>{saves++;return {receipt:input.operationId}}),
    load:fromPromise<number,void>(async ()=>42),
  },
}).extend({
  actions:{reset:assign(({context})=>({result:null,error:context.error===null?null:context.error.trim()}))},
})
const nullableMachine = nullableAuthor.createMachine({
  id:'packed-nullable',version:'1',context:{operationId:'op-packed',result:null,error:null},initial:'saving',
  states:{
    saving:{invoke:{src:'save',input:({context})=>({operationId:context.operationId}),onDone:{target:'ready',actions:assign(({event})=>({result:event.output,error:null}))}}},
    ready:{on:{RESET:{actions:'reset'},LOAD:'loading'}},
    loading:{invoke:{src:'load',onDone:{target:'ready',actions:assign(({event})=>({result:{receipt:event.output.toFixed(0)}}))}}},
  },
})
const pending = createActor(nullableMachine).start()
const pendingSnapshot = pending.getPersistedSnapshot()
pending.stop()
let approvals = 0
const recovered = restoreActor(nullableMachine,{
  snapshot:pendingSnapshot,
  restore:{
    context(value){
      if(typeof value!=='object'||value===null||!('operationId' in value)||typeof value.operationId!=='string'||!('result' in value)||value.result!==null||!('error' in value)||value.error!==null) throw new TypeError('invalid nullable context')
      return {operationId:value.operationId,result:null,error:null}
    },
    restartInvocations(invocation,context){
      approvals++
      return invocation.src==='save'&&typeof invocation.input==='object'&&invocation.input!==null&&'operationId' in invocation.input&&invocation.input.operationId===context.operationId
    },
  },
})
if(saves!==1||approvals!==1) throw new Error('packed recovery started work during construction or skipped consent')
recovered.start()
await new Promise<void>((resolve,reject)=>{recovered.subscribe({next(snapshot){if(snapshot.matches('ready'))resolve()},error:reject})})
if(recovered.getSnapshot().context.result?.receipt!=='op-packed') throw new Error('packed inferred completion lost typed output')
recovered.send({type:'RESET'})
if(recovered.getSnapshot().context.result!==null||recovered.getSnapshot().context.error!==null) throw new Error('packed nullable assignment failed')
recovered.send({type:'LOAD'})
await new Promise<void>((resolve,reject)=>{recovered.subscribe({next(snapshot){if(snapshot.matches('ready'))resolve()},error:reject})})
if(recovered.getSnapshot().context.result?.receipt!=='42') throw new Error('packed heterogeneous completion inference/runtime failed')
recovered.stop()
console.log('packed nullable authoring and decoded-context recovery: passed')
console.log('packed runtime/resume/error commit: passed; graph: v2; React SSR: no effects; Query: injected cache hit')
let inlineReceipt = ''
const inlineSource = fromPromise<{receipt:string},{id:string}>(async ({input}) => ({receipt:input.id}))
const inlineMachine = setup({
  types:{} as {context:{id:string}},
}).extend({guards:{allowed:()=>true}}).createMachine({
  context:{id:'packed-inline'},initial:'saving',states:{
    saving:{invoke:{
      src:inlineSource,input:({context})=>({id:context.id}),
      onDone:{
        target:'done',
        guard:({event:message})=>message.output.receipt.length>0,
        actions:({event:message})=>{inlineReceipt=message.output.receipt},
      },
    }},
    done:{type:'final'},
  },
})
const inlineActor = createActor(inlineMachine).start()
await new Promise<void>((resolve,reject)=>{inlineActor.subscribe({complete:resolve,error:reject})})
if(inlineReceipt!=='packed-inline'||inlineActor.getSnapshot().status!=='done') throw new Error('packed inline completion callbacks lost the source output')
let inlineChildOutput = ''
const inlineChild = setup({types:{} as {output:string}}).createMachine({type:'final',output:'packed-child'})
const parent = createActor(createMachine({
  initial:'running',states:{
    running:{invoke:{src:inlineChild,onDone:{target:'done',actions:({event:message})=>{inlineChildOutput=message.output.toUpperCase()}}}},
    done:{type:'final'},
  },
})).start()
if(parent.getSnapshot().status!=='done'||inlineChildOutput!=='PACKED-CHILD') throw new Error('packed inline child completion lost its output')
console.log('packed inline promise and child completion callbacks: passed')
if (false) {
  // @ts-expect-error required event payload cannot disappear at package boundary
  actor.send({type:'EDIT'})
  // @ts-expect-error string event shorthand is unsupported
  actor.send('SUBMIT')
  const logic = fromPromise<string, {id:string}>(async ({input}) => input.id)
  const grouped = setup({types:{} as {context:{name:string};events:{type:'A'|'B';name:string};emitted:{type:'ok'|'bad';value:number}}})
  const typed = grouped.createMachine({
    context:{name:''}, on:{A:{actions:assign(({event})=>({name:event.name}))}},
    invoke:{src:logic,input:({context})=>({id:context.name})},
  })
  createActor(typed).on('ok', event => { const value:number=event.value; void value })
  // @ts-expect-error inline logic retains required input
  grouped.createMachine({context:{name:''},invoke:{src:logic}})
  // @ts-expect-error inline logic rejects the wrong payload type
  grouped.createMachine({context:{name:''},invoke:{src:logic,input:{id:42}}})
  grouped.createMachine({
    context:{name:''},invoke:{src:logic,input:{id:'typed'},onDone:{actions:({event:message})=>{
      const output:string=message.output
      // @ts-expect-error inline completion output is string, not any
      message.output.toFixed(0)
      void output
    }}},
  })
  // @ts-expect-error raw creation retains required inline invocation input
  createMachine({invoke:{src:logic}})
  const resets:ActionRef<{error:string|null;count:number},{type:'RESET'}>[]=[]
  // @ts-expect-error nullable inference must not allow null in nonnullable context fields
  resets.push(assign(()=>({count:null})))
  // @ts-expect-error object patches retain property types
  resets.push(assign({count:'wrong'}))
  // @ts-expect-error completion output has no missing property
  const invalidOutput:ActionRef<{receipt:string},DoneActorEvent<{receipt:string}>>=assign(({event})=>({receipt:event.output.missing}))
  void invalidOutput
  nullableAuthor.createMachine({
    context:{operationId:'typed',result:null,error:null},
    invoke:{src:'load',onDone:{actions:assign(({event})=>({
      // @ts-expect-error completion is number, not another actor output or any
      result:{receipt:event.output.toUpperCase()},
    }))}},
  })
  nullableAuthor.extend({
    // @ts-expect-error extension keeps actor input registrations immutable
    actors:{save:logic},
  })
  nullableAuthor.createMachine({
    context:{operationId:'typed',result:null,error:null},
    invoke:{src:'load',onDone:{
      // @ts-expect-error a service output cannot borrow another service's context assignment contract
      actions:assign(({event})=>({result:event.output})),
    }},
  })
}
const verified = await checkMachine(machine, {
  name:'Packed verification', events:[{type:'EDIT',text:'checked'},{type:'SUBMIT'}],
  invariants:{'Text stays a string':snapshot=>typeof snapshot.context.text==='string'},
  bounds:{depth:2,executions:20},
})
if(verified.status!=='bounded'||entries!==1) throw new Error('packed verifier executed actions or failed its declared scope')
if(parseVerificationReport(JSON.stringify(verified)).name!=='Packed verification') throw new Error('packed verification artifact could not be imported')
function checkedVerificationTypes(){
  defineCheck(machine,{
    name:'Payload safety',
    // @ts-expect-error verifier preserves required event payloads
    events:[{type:'EDIT'}],invariants:{valid:()=>true},bounds:{depth:1,executions:10},
  })
  serviceCases(fromPromise(async()=>'receipt'),{
    // @ts-expect-error verifier preserves source completion payloads
    resolve:[42],
  })
}
interface PackedDraft { title: string }
export function createMappedMachine(){
  return setup<{context:{title:string;operationId:string}}>()({
    events:{EDIT:payload<PackedDraft>(),SAVE:payload<{operationId:string}>(),RESET:event()},
  }).extend({actions:{
    reset:assign(()=>({title:'',operationId:''})),
  }}).createMachine({
    context:{title:'',operationId:''},
    on:{
      EDIT:{actions:assign(({event:message})=>({title:message.title}))},
      SAVE:{actions:assign(({event:message})=>({operationId:message.operationId}))},
      RESET:{actions:'reset'},
    },
  })
}
const mappedMachine=createMappedMachine()
const mappedActor=createActor(mappedMachine).start()
const mappedSave:EventFrom<typeof mappedMachine>={type:'SAVE',operationId:'mapped-save'}
mappedActor.send({type:'EDIT',title:'Mapped'})
mappedActor.send(mappedSave)
if(mappedActor.getSnapshot().context.title!=='Mapped'||mappedActor.getSnapshot().context.operationId!=='mapped-save') throw new Error('packed event-map payload inference/runtime failed')
const typedFactory = setup<{
  context:{count:number};
  input:{initial:number};
  output:number;
  emitted:{type:'counted';count:number};
}>()
const typedModel = typedFactory({
  events:{ADD:payload<{amount:number}>(),FINISH:event()},
}).createMachine({
  context:({input})=>({count:input.initial}),
  output:({context})=>context.count,
  initial:'counting',states:{
    counting:{on:{
      ADD:{actions:[assign(({context,event:message})=>({count:context.count+message.amount})),emit(({context})=>({type:'counted',count:context.count}))]},
      FINISH:'done',
    }},
    done:{type:'final'},
  },
})
const typedActor=createActor(typedModel,{input:{initial:2}})
const counts:number[]=[]
typedActor.on('counted',message=>{counts.push(message.count)})
const typedCompletion=waitFor(typedActor,snapshot=>snapshot.status==='done',{timeout:5000})
typedActor.start().send({type:'ADD',amount:3})
typedActor.send({type:'FINISH'})
if(typedActor.getSnapshot().status!=='done'||typedActor.getSnapshot().output!==5||counts.join(',')!=='5') throw new Error('packed type-first input/context/output/emission contract failed')
const completionSnapshot=await typedCompletion
const completionOutput:number|undefined=completionSnapshot.output
if(completionSnapshot!==typedActor.getSnapshot()||completionOutput!==5) throw new Error('packed waitFor lost typed completion output or snapshot identity')
let abortedReason:unknown
try {
  await waitFor(typedActor,()=>{throw new Error('pre-aborted predicate ran')},{signal:AbortSignal.abort('packed cancellation')})
} catch(error) { abortedReason=error }
if(abortedReason!=='packed cancellation') throw new Error('packed waitFor lost abort priority or reason')
console.log('packed waitFor: pre-start registration, completion output, snapshot identity and abort: passed')
console.log('packed type-first setup, event maps, input/output and emissions: passed')
const targetAuthor=setup({events:{NEXT:event(),RETRY:event()}})
const targetModel=targetAuthor.createMachine({
  initial:'editing',states:{
    editing:{initial:'draft',states:{
      draft:{on:{NEXT:'review'}},
      review:{on:{RETRY:'draft',NEXT:'#target-saved'}},
    }},
    saved:{id:'target-saved',type:'final'},
  },
})
const targetActor=createActor(targetModel).start()
targetActor.send({type:'NEXT'})
if(!targetActor.getSnapshot().matches('editing.review')) throw new Error('packed nested sibling target failed')
targetActor.send({type:'RETRY'})
if(!targetActor.getSnapshot().matches('editing.draft')) throw new Error('packed retry target failed')
targetActor.send({type:'NEXT'})
targetActor.send({type:'NEXT'})
if(targetActor.getSnapshot().status!=='done') throw new Error('packed absolute target failed')
let invalidTarget:unknown
try {
  Reflect.apply(targetAuthor.createMachine,undefined,[{initial:'failed',states:{failed:{on:{RETRY:{target:''}}}}}])
} catch(error) { invalidTarget=error }
if(!(invalidTarget instanceof Error)||!invalidTarget.message.includes('.on.RETRY.target')||!invalidTarget.message.includes('target must not be empty')) throw new Error('packed runtime target validation lost its definition path')
function checkedPackedTargets(){
  // @ts-expect-error empty literal targets fail at the packed authoring boundary
  targetAuthor.createMachine({initial:'failed',states:{failed:{on:{RETRY:{target:''}}},saving:{}}})
  // @ts-expect-error nonexistent sibling targets fail at the packed authoring boundary
  targetAuthor.createMachine({initial:'failed',states:{failed:{on:{RETRY:'savng'}},saving:{}}})
  // @ts-expect-error descendant syntax resolves from its source, not the root
  targetAuthor.createMachine({initial:'failed',states:{failed:{on:{RETRY:'.saving'}},saving:{}}})
}
console.log('packed scoped targets, retry, absolute resolution and runtime definition errors: passed')
function checkedMapPayloads(){
  // @ts-expect-error type-first setup retains required initial input
  createActor(typedModel)
  // @ts-expect-error type-first setup retains input field types
  createActor(typedModel,{input:{initial:'wrong'}})
  // @ts-expect-error type-first setup retains emitted-event names
  typedActor.on('missing',()=>{})
  // @ts-expect-error type declarations cannot be replaced in stage two
  setup<{context:{count:number}}>()({types:{}})
  // @ts-expect-error unknown type-contract fields cannot be silently ignored
  setup<{context:{count:number};typo:string}>()
  // @ts-expect-error event maps preserve required payloads in actor sends
  mappedActor.send({type:'SAVE'})
  // @ts-expect-error event maps reject unknown names
  mappedActor.send({type:'UNKNOWN'})
  defineCheck(mappedMachine,{
    name:'Map verifier safety',
    // @ts-expect-error verifier uses the same event-map payload contract
    events:[{type:'SAVE'}],invariants:{valid:()=>true},bounds:{depth:1,executions:10},
  })
}
function checkedPackedTypingAudit(){
  // @ts-expect-error waitFor predicates retain machine event payloads
  waitFor(typedActor,snapshot=>snapshot.can({type:'ADD'}))
  // @ts-expect-error waitFor predicates are synchronous
  waitFor(typedActor,async()=>true)
  // @ts-expect-error waitFor options do not accept string timeouts
  waitFor(typedActor,()=>false,{timeout:'5000'})
  // @ts-expect-error pure initialization also requires declared input
  initialTransition(typedModel)
  initialTransition(typedModel,{initial:1})
  // @ts-expect-error declared context fields require an initializer
  setup<{context:{count:number}}>()({}).createMachine({})
  // @ts-expect-error declared finite output requires a root output definition
  setup<{output:string}>()({}).createMachine({type:'final'})
  // @ts-expect-error output functions are mappers, not literal function output data
  setup<{output:()=>string}>()({}).createMachine({type:'final',output:()=>'wrong'})
  // @ts-expect-error every payload union member must omit the discriminator
  payload<{amount:number}|{type:'HIDDEN';amount:number}>()
  // @ts-expect-error every payload union member must be an object payload, not an array
  payload<{amount:number}|readonly number[]>()
  // @ts-expect-error event markers cannot be forged structurally
  setup({events:{FAKE:{kind:'relayweave.event'}}})
  // @ts-expect-error spreading a marker loses constructor-owned identity
  setup({events:{CLONED:{...event()}}})
  // @ts-expect-error reducers cannot return primitive context roots
  assign(()=>1)
  // @ts-expect-error reducers cannot return array context roots
  assign(()=>[1])
  // @ts-expect-error reducers cannot return asynchronous patches
  assign(async()=>({count:1}))
  // @ts-expect-error function-valued fields need a mapper returning the function
  assign<{callback:()=>string},{type:'GO'}>({callback:()=>'value'})
  setup<{context:{count:number}}>()({events:{ADD:payload<{amount:number}>()}}).extend({actions:{
    update:assign(({context,event:message})=>{
      // @ts-expect-error reusable callbacks can also receive initialization/internal events
      message.amount
      return {count:context.count+(message.type==='ADD'?message.amount:0)}
    }),
  }})
  const badStream=fromCallback<{type:'EDIT';title:number}>(()=>{})
  setup({events:{EDIT:payload<PackedDraft>()},actors:{badStream}}).createMachine({
    // @ts-expect-error service send-back payloads must fit the parent's event contract
    invoke:{src:'badStream'},
  })
  nullableMachine.provide({actors:{
    // @ts-expect-error finite promise implementations cannot be replaced by callback streams
    save:fromCallback<never,{operationId:string}>(()=>{}),
  }})
  serviceCases(fromPromise(async()=>1),{
    // @ts-expect-error promises do not emit callback startup events
    startup:[{type:'EDIT',title:'not-a-stream'}],
  })
  serviceCases(fromCallback(()=>{}),{
    // @ts-expect-error callback streams do not resolve finite promise outcomes
    resolve:[1],
  })
  const cases=serviceCases(fromPromise(async()=>1),{resolve:[1]})
  defineCheck(mappedMachine,{
    name:'No forged cases',events:[],invariants:{valid:()=>true},bounds:{depth:1,executions:10},
    // @ts-expect-error copying a case token cannot replace validated outcomes
    services:[{...cases,resolve:['wrong']}],
  })
  // @ts-expect-error one-shot queries preserve the promise source kind
  const wrongKind:'callback'=resource.logicType
  void wrongKind
  const observer=fromQueryObserver(client,{queryKey:['typing'],queryFn:async()=>1},result=>({type:'TOTAL',value:result.data??0}))
  const typedObserver:ActorLogic<void,void,{type:'TOTAL';value:number}>=observer
  // @ts-expect-error observer mapper payloads remain typed
  const wrongObserver:ActorLogic<void,void,{type:'TOTAL';value:string}>=observer
  const mutation=fromMutation(client,{
    mutation:{mutationFn:async(input:{id:string})=>input.id},
    mapResult:(id)=>({type:'SAVED',id}),
    invalidate:()=>{throw new Error('offline')},
    onInvalidationError:(error)=>({type:'INVALIDATION_FAILED',error}),
  })
  // @ts-expect-error mutation emissions include invalidation failures, not just mapped success
  const incompleteMutation:ActorLogic<string,{id:string},{type:'SAVED';id:string}>=mutation
  void typedObserver
  void wrongObserver
  const silent=fromMutation(client,{mutation:{mutationFn:async()=>1},mapResult:()=>undefined})
  const silentSource:ActorLogic<number,void,never>=silent
  void silentSource
  void incompleteMutation
}
const replayOptions={
  name:'Packed typed replay',events:[{type:'EDIT',title:'blocked'}] satisfies EventFrom<typeof mappedMachine>[],
  invariants:{'No blocked title':({context}:{context:{title:string}})=>context.title!=='blocked'},
  bounds:{depth:1,executions:10},
}
const violation=await checkMachine(mappedMachine,replayOptions)
if(!violation.counterexample) throw new Error('packed verifier did not find the declared counterexample')
const replay=await replayCheck(mappedMachine,replayOptions,violation.counterexample.frames.flatMap(frame=>frame.step?[frame.step]:[]))
const replayContext=replay.at(-1)?.snapshot.context
if(typeof replayContext!=='object'||replayContext===null||Array.isArray(replayContext)||!('title' in replayContext)||replayContext.title!=='blocked') throw new Error('packed typed report/replay lost its counterexample')
console.log('packed causal callbacks, source-kind/event safety and typed verification replay: passed')
const initializedModel=setup<{context:{count:number};output:()=>number}>()({}).createMachine({
  context:{count:7},type:'final',output:({context})=>()=>context.count,
})
const initializedActor=createActor(initializedModel).start()
if(initializedActor.getSnapshot().context.count!==7||initializedActor.getSnapshot().output?.()!==7) throw new Error('packed declared context/function output initialization failed')
console.log('packed required root initialization and function-valued completion output: passed')
mappedActor.stop()
actor.stop()
`,
)
const compiler = join(
  profile === "current" ? root : scratch,
  "node_modules",
  ".bin",
  "tsc",
)

assert.match(
  execFileSync(compiler, ["--version"], { encoding: "utf8" }),
  profile === "current"
    ? /Version 7\./
    : new RegExp(`Version ${matrix.typescript.minimum.replaceAll(".", "\\.")}`),
  "wrong TypeScript compiler",
)
execFileSync(
  compiler,
  [
    ...(profile === "current" ? ["--ignoreConfig", "--skipLibCheck"] : []),
    "--noEmit",
    "--strict",
    "--target",
    "ES2022",
    "--module",
    "NodeNext",
    "consumer.ts",
  ],
  { cwd: scratch, stdio: "inherit" },
)
execFileSync(process.execPath, ["--experimental-strip-types", "consumer.ts"], {
  cwd: scratch,
  stdio: "inherit",
})

if (profile === "minimum") {
  // Older compilers hit "Type instantiation is excessively deep" first, so the supported
  // floor must check a machine that is large in both states and declared events.
  const events = Array.from({ length: 40 }, (_, index) => `E${index}`)
  const states = Array.from(
    { length: 40 },
    (_, state) =>
      `s${state}:{on:{${events
        .map(
          (name) =>
            `${name}:{target:'s${(state + 1) % 40}',actions:assign(({context,event})=>({count:context.count+event.value}))}`,
        )
        .join(",")}}}`,
  )

  await writeFile(
    join(scratch, "large.ts"),
    `import {assign,createActor,payload,setup} from '@relayweave/statecharts'
const machine=setup<{context:{count:number}}>()({events:{${events.map((name) => `${name}:payload<{value:number}>()`).join(",")}}}).createMachine({context:{count:0},initial:'s0',states:{${states.join(",")}}})
const actor=createActor(machine)
actor.send({type:'E39',value:1})
if(actor.getSnapshot().matches('s39')){}
`,
  )
  execFileSync(
    compiler,
    [
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "large.ts",
    ],
    { cwd: scratch, stdio: "inherit" },
  )
  await rm(join(scratch, "large.ts"))
  console.log(
    "packed large machine (40 states x 40 events) type-checks on the minimum compiler: passed",
  )
}

if (profile === "current") {
  await writeFile(
    join(scratch, "packed.check.ts"),
    `import {setup} from '@relayweave/statecharts'
import {defineCheck} from '@relayweave/statecharts/verification'
const machine=setup({types:{} as {context:{ready:boolean};events:{type:'READY'}}}).createMachine({context:{ready:false},on:{READY:{}}})
export default defineCheck(machine,{name:'Packed CLI',events:[{type:'READY'}],invariants:{'Context retained':snapshot=>snapshot.context.ready===false},bounds:{depth:1,executions:10}})
`,
  )
  const cliOutput = execFileSync(
    join(scratch, "node_modules", ".bin", "statecharts"),
    ["check", "packed.check.ts", "--json"],
    { cwd: scratch, encoding: "utf8" },
  )
  const cliEnvelope = JSON.parse(cliOutput) as { reports: { status: string }[] }

  assert.equal(
    cliEnvelope.reports[0]?.status,
    "bounded",
    "packed CLI did not load and check a TypeScript consumer",
  )
  await mkdir(join(scratch, "src"), { recursive: true })
  await writeFile(
    join(scratch, "src", "packed.machine.ts"),
    `import {setup} from '@relayweave/statecharts'
export const packedMachine=setup({types:{} as {context:{};events:{type:'SAVE'}}}).createMachine({id:'packed',initial:'editing',states:{editing:{on:{SAVE:'saved'}},saved:{type:'final'}}})
`,
  )
  await writeFile(
    join(scratch, "src", "packed.scenarios.ts"),
    `import {defineScenario} from '@relayweave/statecharts/verification'
import {packedMachine} from './packed.machine.js'
export default defineScenario(packedMachine,{name:'Packed save',steps:[{type:'event',event:{type:'SAVE'}}]})
`,
  )

  const visualizer = spawn(
    join(scratch, "node_modules", ".bin", "statecharts"),
    ["visualize", "--no-open", "--no-watch", "--port", "0"],
    { cwd: scratch, stdio: ["ignore", "pipe", "inherit"] },
  )
  const visualizerExit = once(visualizer, "exit")

  try {
    const url = await new Promise<string>((resolveUrl, reject) => {
      let output = ""

      visualizer.stdout.setEncoding("utf8")
      visualizer.stdout.on("data", (chunk: string) => {
        output += chunk
        const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output)

        if (match) resolveUrl(match[0])
      })
      void visualizerExit.then(([code]) =>
        reject(new Error(`packed visualize exited early (${code}): ${output}`)),
      )
    })
    const catalog = (await (await fetch(`${url}/api/catalog`)).json()) as {
      machines: { key: string; scenarioCount: number }[]
    }

    assert.deepEqual(
      catalog.machines.map(({ key, scenarioCount }) => [key, scenarioCount]),
      [["packed", 1]],
      "packed visualize did not discover the machine and scenario modules",
    )

    const machine = (await (
      await fetch(`${url}/api/machines/packed`)
    ).json()) as {
      analysis: { paths: { scenarios: unknown[] }[] }
      scenarios: { status: string }[]
    }

    assert.equal(machine.scenarios[0]?.status, "recorded")
    assert.equal(
      machine.analysis.paths[0]?.scenarios.length,
      1,
      "packed visualize did not attach recorded scenario coverage",
    )

    const page = await fetch(url)

    assert(
      page.ok && (await page.text()).includes("<script"),
      "packed visualize did not serve the built explorer app",
    )
    console.log(
      "packed visualize: catalog, recorded scenario coverage and explorer app served",
    )
  } finally {
    if (visualizer.exitCode === null) visualizer.kill("SIGINT")
    await visualizerExit
  }
}

execFileSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `
  globalThis.setTimeout = () => { throw new Error('timer during import/construction') }
  globalThis.fetch = () => { throw new Error('network during import/construction') }
  Date.now = () => { throw new Error('wall-clock during import/construction') }
  // Module-loading boundary probe: traps must be installed before module evaluation.
  const {createMachine,createActor,fromPromise} = await import('@relayweave/statecharts')
  const machine = createMachine({initial:'a',entry:()=>{throw new Error('action during construction')},states:{
    a:{after:{1:'b'},invoke:{src:fromPromise(()=>{throw new Error('service during construction')})}},b:{}
  }})
  const actor=createActor(machine)
  if(!actor.getSnapshot().matches('a')) throw new Error('missing pure initial snapshot')
  console.log('packed core import/construction: no effects')
`,
  ],
  { cwd: scratch, stdio: "inherit" },
)

if (profile === "current") {
  const entries = {
    runtime: `import {createMachine,createActor} from '@relayweave/statecharts'; const actor=createActor(createMachine({initial:'a',states:{a:{on:{NEXT:'b'}},b:{}}})).start(); actor.send({type:'NEXT'}); console.log(actor.getSnapshot().value);`,
    pure: `import {createMachine,initialTransition,transition} from '@relayweave/statecharts'; const machine=createMachine({initial:'a',states:{a:{on:{NEXT:'b'}},b:{}}}); console.log(transition(machine,initialTransition(machine)[0],{type:'NEXT'})[0].value);`,
  }
  const measurements: Record<
    string,
    { minifiedBytes: number; gzipBytes: number; inputs: string[] }
  > = {}

  for (const [name, contents] of Object.entries(entries)) {
    const result = await build({
      absWorkingDir: scratch,
      stdin: {
        contents,
        resolveDir: scratch,
        sourcefile: `${name}.ts`,
        loader: "ts",
      },
      bundle: true,
      write: false,
      metafile: true,
      minify: true,
      treeShaking: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      define: { "process.env.NODE_ENV": '"production"' },
    })
    const code = result.outputFiles[0]?.contents

    assert(code)
    const inputs = Object.keys(result.metafile.inputs)

    assert(
      inputs.every(
        (input) =>
          !/node_modules\/(?:react|react-dom|@tanstack|@xyflow)|statecharts-(?:query|react)/.test(
            input,
          ),
      ),
      `unexpected ${name} runtime dependency`,
    )
    assert(
      inputs.every(
        (input) => !/\/statecharts\/dist\/verification(?:[.-])/.test(input),
      ),
      `${name} retained development-only verification tooling`,
    )

    for (const emitted of Object.values(result.metafile.outputs)) {
      for (const [input, contribution] of Object.entries(emitted.inputs)) {
        // Count the actual authoring module, not unrelated local variables named event.
        if (input.endsWith("/statecharts/dist/events.js")) {
          assert(
            contribution.bytesInOutput === 0,
            `${name} retained unused event authoring helpers`,
          )
        }

        if (name === "pure" && input.endsWith("/statecharts/dist/clock.js")) {
          assert(
            contribution.bytesInOutput === 0,
            "pure planner retained the default clock",
          )
        }
      }
    }

    measurements[name] = {
      minifiedBytes: code.length,
      gzipBytes: gzipSync(code, { level: 9 }).length,
      inputs,
    }
    const readable = await build({
      absWorkingDir: scratch,
      stdin: {
        contents,
        resolveDir: scratch,
        sourcefile: `${name}.ts`,
        loader: "ts",
      },
      bundle: true,
      write: false,
      treeShaking: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
    })
    const readableCode = readable.outputFiles[0]?.text

    assert(readableCode)

    for (const helper of [
      "assign",
      "raise",
      "emit",
      "waitFor",
      "fromPromise",
      "fromCallback",
      "parseGraph",
      "createControlledActor",
      "checkMachine",
      "serviceCases",
      "parseVerificationReport",
      "formatVerificationReport",
      "prepareResume",
      ...(name === "pure" ? ["createActor", "persistState", "jsonValue"] : []),
    ]) {
      const declaration = new RegExp(
        `(?:function\\s+${helper}\\s*\\(|(?:var|const|let)\\s+${helper}\\s*=)`,
      )

      assert(
        !declaration.test(readableCode),
        `${name} retained unused exported helper ${helper}`,
      )
    }
  }

  console.log(JSON.stringify(measurements, null, 2))
  await writeFile(
    join(scratch, "measurements.json"),
    JSON.stringify(measurements, null, 2),
  )
  const baselinePath = join(
    root,
    "tooling/verify-artifacts/bundle-baseline.json",
  )
  let baseline:
    | Record<string, { minifiedBytes: number; gzipBytes: number }>
    | undefined

  try {
    baseline = JSON.parse(
      await readFile(baselinePath, "utf8"),
    ) as typeof baseline
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error
  }

  for (const [name, result] of Object.entries(measurements)) {
    const previous = baseline?.[name]

    if (previous) {
      assert(
        result.minifiedBytes <= Math.ceil(previous.minifiedBytes * 1.1),
        `${name} minified regression exceeds measured baseline +10%`,
      )
      assert(
        result.gzipBytes <= Math.ceil(previous.gzipBytes * 1.1),
        `${name} gzip regression exceeds measured baseline +10%`,
      )
    }
  }
}

await rm(join(scratch, "consumer.ts"))
