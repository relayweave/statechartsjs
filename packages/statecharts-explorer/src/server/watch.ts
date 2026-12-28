import { readdirSync, watch as watchDirectory } from "node:fs"
import { dirname, join, sep } from "node:path"

export interface ExplorerWatchTarget {
  readonly directory: string
  readonly recursive: boolean
}

export interface ExplorerWatchHandle {
  close(): void
}

/**
 * Reports changed absolute paths below `target` by calling `onChange`; the
 * returned promise settles once the resulting rescan has finished.
 */
export type ExplorerWatchSource = (
  target: ExplorerWatchTarget,
  onChange: (paths: readonly string[]) => Promise<void>,
) => ExplorerWatchHandle

/** The file-system operations a directory-tree watcher needs. */
export interface DirectoryWatchHost {
  /** Starts watching the entries of one directory, without descending into it. */
  watch(
    directory: string,
    listener: (event: string, filename: string | null) => void,
    onError: (error: Error) => void,
  ): ExplorerWatchHandle
  /** Absolute paths of the directories to watch below `directory`; throws when it is gone. */
  subdirectories(directory: string): readonly string[]
}

export interface TreeWatchOptions {
  readonly host: DirectoryWatchHost
  /** Runs `run` once after changes stop arriving; returns a function that cancels it. */
  readonly debounce: (run: () => void) => () => void
  readonly log?: (line: string) => void
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * A watch source made of one non-recursive watcher per directory.
 *
 * The platform's recursive watcher stops reporting nested files after an
 * atomic replace (an editor's save-by-rename, `sed -i`, a checkout) on some
 * Node versions, so recursive targets are followed directory by directory:
 * watchers are added as directories appear, closed as they vanish, and
 * re-created when a directory is replaced by a new one of the same name.
 */
export function createTreeWatchSource(
  options: TreeWatchOptions,
): ExplorerWatchSource {
  const { host, debounce, log } = options

  return (target, onChange) => {
    const watched = new Map<string, ExplorerWatchHandle>()
    let pending = new Set<string>()
    let cancelFlush: (() => void) | undefined
    let closed = false

    const queue = (path: string): void => {
      pending.add(path)
      cancelFlush?.()
      cancelFlush = debounce(() => {
        cancelFlush = undefined
        const paths = [...pending]

        pending = new Set()
        void onChange(paths)
      })
    }

    const disarm = (directory: string): void => {
      for (const [watchedDirectory, handle] of watched) {
        if (
          watchedDirectory === directory ||
          watchedDirectory.startsWith(`${directory}${sep}`)
        ) {
          handle.close()
          watched.delete(watchedDirectory)
        }
      }
    }

    const armTree = (directory: string): void => {
      if (watched.has(directory)) return

      watched.set(
        directory,
        host.watch(
          directory,
          (event, filename) => onEvent(directory, event, filename),
          (error) => onError(directory, error),
        ),
      )

      if (!target.recursive) return

      // Watch first, list second: a directory created in between is seen by one or the other.
      let children: readonly string[]

      try {
        children = host.subdirectories(directory)
      } catch {
        return
      }

      for (const child of children) {
        try {
          armTree(child)
        } catch (error) {
          log?.(`Explorer cannot watch ${child}: ${message(error)}`)
        }
      }
    }

    /** Brings the watchers below `directory` in line with the directories that exist now. */
    const reconcile = (directory: string): void => {
      let children: readonly string[]

      try {
        children = host.subdirectories(directory)
      } catch {
        disarm(directory)

        return
      }

      const present = new Set(children)

      for (const known of watched.keys())
        if (dirname(known) === directory && !present.has(known)) disarm(known)

      for (const child of children) {
        try {
          armTree(child)
        } catch (error) {
          log?.(`Explorer cannot watch ${child}: ${message(error)}`)
        }
      }
    }

    function onEvent(
      directory: string,
      event: string,
      filename: string | null,
    ): void {
      if (closed) return
      queue(filename === null ? directory : join(directory, filename))

      if (!target.recursive || event !== "rename") return

      // A child directory of this name may have been replaced by a new one; the
      // old watcher would keep following the removed directory.
      if (filename !== null) disarm(join(directory, filename))
      reconcile(directory)
    }

    function onError(directory: string, error: Error): void {
      if (closed) return
      log?.(`Explorer watcher for ${directory} failed: ${error.message}`)
      disarm(directory)
      queue(directory)

      if (directory === target.directory) {
        try {
          armTree(directory)
        } catch (rearm) {
          log?.(`Explorer cannot watch ${directory}: ${message(rearm)}`)
        }
      } else reconcile(dirname(directory))
    }

    armTree(target.directory)

    return {
      close() {
        closed = true
        cancelFlush?.()
        cancelFlush = undefined

        for (const handle of watched.values()) handle.close()
        watched.clear()
      },
    }
  }
}

/** Watches real directories, skipping symbolic links and directories named in `excluded`. */
export function nodeDirectoryHost(
  excluded: ReadonlySet<string>,
): DirectoryWatchHost {
  return {
    watch(directory, listener, onError) {
      const watcher = watchDirectory(directory, (event, filename) =>
        listener(event, filename === null ? null : String(filename)),
      )

      watcher.on("error", onError)

      return watcher
    },
    subdirectories(directory) {
      return readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !excluded.has(entry.name))
        .map((entry) => join(directory, entry.name))
    },
  }
}
