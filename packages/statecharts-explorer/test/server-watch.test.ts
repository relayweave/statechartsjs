import { dirname } from "node:path"
import { describe, expect, it } from "vitest"
import { createTreeWatchSource } from "../src/server/watch.js"
import type { DirectoryWatchHost } from "../src/server/watch.js"

type Listener = (event: string, filename: string | null) => void

/** An in-memory file tree whose watchers the test drives by hand. */
function fakeTree(initial: readonly string[]) {
  const directories = new Set(initial)
  const live = new Map<
    string,
    { listener: Listener; onError: (e: Error) => void }
  >()
  const opened: string[] = []
  let closedCount = 0
  const host: DirectoryWatchHost = {
    watch(directory, listener, onError) {
      if (!directories.has(directory))
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
      const entry = { listener, onError }

      opened.push(directory)
      live.set(directory, entry)

      return {
        close() {
          closedCount++

          if (live.get(directory) === entry) live.delete(directory)
        },
      }
    },
    subdirectories(directory) {
      if (!directories.has(directory))
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })

      return [...directories].filter(
        (candidate) => dirname(candidate) === directory,
      )
    },
  }

  return {
    host,
    opened,
    closedCount: () => closedCount,
    watched: () => [...live.keys()].toSorted(),
    add: (directory: string) => void directories.add(directory),
    remove: (directory: string) => {
      for (const existing of directories)
        if (existing === directory || existing.startsWith(`${directory}/`))
          directories.delete(existing)
    },
    emit(directory: string, event: string, filename: string | null) {
      live.get(directory)!.listener(event, filename)
    },
    fail: (directory: string, error: Error) =>
      live.get(directory)!.onError(error),
  }
}

function manualDebounce() {
  let pending: (() => void) | undefined

  return {
    debounce(run: () => void) {
      pending = run

      return () => {
        if (pending === run) pending = undefined
      }
    },
    flush() {
      const run = pending

      pending = undefined
      run?.()
    },
    isPending: () => pending !== undefined,
  }
}

function setup(initial: readonly string[], recursive = true) {
  const tree = fakeTree(initial)
  const timer = manualDebounce()
  const logs: string[] = []
  const changes: (readonly string[])[] = []
  const source = createTreeWatchSource({
    host: tree.host,
    debounce: timer.debounce,
    log: (line) => logs.push(line),
  })
  const handle = source({ directory: "/p/src", recursive }, async (paths) => {
    changes.push(paths)
  })

  return { tree, timer, logs, changes, handle }
}

describe("directory tree watcher", () => {
  it("watches every nested directory and batches changed paths into one report", () => {
    const { tree, timer, changes } = setup([
      "/p/src",
      "/p/src/a",
      "/p/src/a/deep",
      "/p/src/b",
    ])

    expect(tree.watched()).toEqual([
      "/p/src",
      "/p/src/a",
      "/p/src/a/deep",
      "/p/src/b",
    ])
    tree.emit("/p/src/a/deep", "rename", "x.machine.ts")
    tree.emit("/p/src/a/deep", "change", "x.machine.ts")
    tree.emit("/p/src/b", "change", "y.machine.ts")
    expect(changes).toEqual([])
    timer.flush()
    expect(changes).toEqual([
      ["/p/src/a/deep/x.machine.ts", "/p/src/b/y.machine.ts"],
    ])
  })

  it("keeps reporting a nested file after it is replaced atomically, again and again", () => {
    const { tree, timer, changes } = setup(["/p/src", "/p/src/auth"])

    for (let save = 0; save < 3; save++) {
      // An atomic save renames a temporary file over the target.
      tree.emit("/p/src/auth", "rename", "auth.machine.ts")
      timer.flush()
    }

    expect(changes).toHaveLength(3)
    expect(tree.opened).toEqual(["/p/src", "/p/src/auth"])
  })

  it("starts watching a directory that appears, including what was created inside it", () => {
    const { tree, timer, changes } = setup(["/p/src"])

    tree.add("/p/src/new")
    tree.add("/p/src/new/inner")
    tree.emit("/p/src", "rename", "new")
    timer.flush()

    expect(tree.watched()).toEqual(["/p/src", "/p/src/new", "/p/src/new/inner"])
    expect(changes).toEqual([["/p/src/new"]])
    tree.emit("/p/src/new/inner", "rename", "m.machine.ts")
    timer.flush()
    expect(changes.at(-1)).toEqual(["/p/src/new/inner/m.machine.ts"])
  })

  it("stops watching a directory that disappears, with everything below it", () => {
    const { tree } = setup([
      "/p/src",
      "/p/src/old",
      "/p/src/old/inner",
      "/p/src/keep",
    ])

    tree.remove("/p/src/old")
    tree.emit("/p/src", "rename", "old")

    expect(tree.watched()).toEqual(["/p/src", "/p/src/keep"])
  })

  it("re-arms a directory that was replaced by a new one of the same name", () => {
    const { tree, timer, changes } = setup(["/p/src", "/p/src/feature"])

    // The old watcher follows the deleted inode; the new directory needs its own.
    tree.emit("/p/src", "rename", "feature")
    timer.flush()

    expect(tree.opened).toEqual(["/p/src", "/p/src/feature", "/p/src/feature"])
    expect(tree.watched()).toEqual(["/p/src", "/p/src/feature"])
    tree.emit("/p/src/feature", "rename", "f.machine.ts")
    timer.flush()
    expect(changes.at(-1)).toEqual(["/p/src/feature/f.machine.ts"])
  })

  it("logs a watcher error, reports a change so the page rescans, and re-arms the directory", () => {
    const { tree, timer, logs, changes } = setup(["/p/src", "/p/src/a"])

    tree.fail("/p/src/a", new Error("EMFILE: too many open files"))

    expect(logs).toEqual([
      "Explorer watcher for /p/src/a failed: EMFILE: too many open files",
    ])
    expect(tree.opened).toEqual(["/p/src", "/p/src/a", "/p/src/a"])
    timer.flush()
    expect(changes).toEqual([["/p/src/a"]])
  })

  it("logs a directory it cannot watch and keeps watching the others", () => {
    const tree = fakeTree(["/p/src", "/p/src/a", "/p/src/b"])
    const logs: string[] = []
    const original = tree.host.watch.bind(tree.host)
    const source = createTreeWatchSource({
      host: {
        ...tree.host,
        watch: (directory, listener, onError) => {
          if (directory === "/p/src/a")
            throw new Error("ENOSPC: no watches left")

          return original(directory, listener, onError)
        },
      },
      debounce: manualDebounce().debounce,
      log: (line) => logs.push(line),
    })

    source({ directory: "/p/src", recursive: true }, async () => {})

    expect(logs).toEqual([
      "Explorer cannot watch /p/src/a: ENOSPC: no watches left",
    ])
    expect(tree.watched()).toEqual(["/p/src", "/p/src/b"])
  })

  it("watches only the named directory when the target is not recursive", () => {
    const { tree } = setup(["/p/src", "/p/src/a"], false)

    expect(tree.watched()).toEqual(["/p/src"])
  })

  it("closes every watcher and drops a pending report", () => {
    const { tree, timer, changes, handle } = setup(["/p/src", "/p/src/a"])

    tree.emit("/p/src/a", "change", "x.machine.ts")
    handle.close()
    timer.flush()

    expect(tree.watched()).toEqual([])
    expect(changes).toEqual([])
  })
})
