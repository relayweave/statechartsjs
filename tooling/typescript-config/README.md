# @relayweave/typescript-config

Shared, strict TypeScript configuration for the monorepo. Private — never published.

- **`base.json`** — strict defaults for type checking (`noEmit`). Used by each package's and example's `tsconfig.json`.
- **`library.json`** — extends `base.json` and enables emit (`declaration`, `declarationMap`, `sourceMap`). Used by each package's `tsconfig.build.json`, which sets its own `rootDir`/`outDir`.
- **`app.json`** — extends `base.json` for Node applications: NodeNext resolution, JavaScript emit without declarations, and `types: ["node"]`. Browser applications configure their own DOM libraries and bundler settings.

## Usage

`packages/<name>/tsconfig.json`:

```json
{
  "extends": "@relayweave/typescript-config/base.json",
  "include": ["src", "test"]
}
```

`packages/<name>/tsconfig.build.json`:

```json
{
  "extends": "@relayweave/typescript-config/library.json",
  "compilerOptions": { "rootDir": "src", "outDir": "dist" },
  "include": ["src"],
  "exclude": ["test", "src/**/*.test.ts"]
}
```

`apps/<name>/tsconfig.build.json`:

```json
{
  "extends": "@relayweave/typescript-config/app.json",
  "compilerOptions": { "rootDir": "src", "outDir": "dist" },
  "include": ["src"],
  "exclude": ["test", "src/**/*.test.ts"]
}
```

The base configuration uses `moduleResolution: "Bundler"`. Libraries consumed
directly by Node must use explicit `.js` extensions on relative imports or bundle
their output. `package:check` validates packed exports and declarations;
`pnpm run verify:artifacts` exercises packed consumers at runtime.
