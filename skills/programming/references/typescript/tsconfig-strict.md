# Strict tsconfig, and Biome where a project uses it

The reference ultra-strict setup. Copy it, then add the project's own paths. A new project lints with oxlint and oxfmt
(`oxc-lint.md`); the Biome config below is for a repository that already runs Biome.

## tsconfig.json

```jsonc
{
  "compilerOptions": {
    // Strictness. "strict" turns on strictNullChecks, strictFunctionTypes,
    // strictBindCallApply, strictPropertyInitialization, noImplicitAny,
    // noImplicitThis, alwaysStrict and useUnknownInCatchVariables.
    "strict": true,
    // Not part of "strict"; switch each on by hand.
    "exactOptionalPropertyTypes": true,         // optional means absent, not undefined
    "forceConsistentCasingInFileNames": true,   // avoids case bugs on macOS and Windows
    "noFallthroughCasesInSwitch": true,         // a case that runs into the next is an error
    "noPropertyAccessFromIndexSignature": true, // index signatures need obj["key"]
    "noUncheckedIndexedAccess": true,           // obj[key] yields T | undefined

    // Language level
    "lib": ["ESNext"],
    "target": "ESNext",

    // Modules
    "esModuleInterop": true,
    "isolatedModules": true,                    // each file transpiles alone (esbuild, swc, Bun)
    "module": "ESNext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "verbatimModuleSyntax": true,               // type-only imports must say import type

    // Output
    "declaration": true,
    "declarationMap": true,
    "outDir": "dist",
    "rootDir": "src",
    "sourceMap": true,

    // Speed
    "incremental": true,
    "skipLibCheck": true                        // do not re-check .d.ts files
  },
  "exclude": ["node_modules", "dist"],
  "include": ["src"]
}
```

### What the extra flags buy you

| Flag | Prevents |
|---|---|
| `noUncheckedIndexedAccess` | Treating `arr[0]` as `T`. It is `T \| undefined` and must be checked before use. |
| `exactOptionalPropertyTypes` | Confusing "absent" with "undefined". `{ x?: string }` means missing or a string; writing `undefined` into it explicitly is a type error. |
| `noFallthroughCasesInSwitch` | A switch case that lacks its `break` / `return`. |
| `noPropertyAccessFromIndexSignature` | `obj.foo` on a `Record<string, X>`. Write `obj["foo"]`. |
| `verbatimModuleSyntax` | Types imported as values at run time. Type-only imports must be `import type { X }`. |

### Extra keys for Bun

In a Bun project, add these to `compilerOptions`:

```jsonc
{
  "moduleDetection": "force",
  "types": ["bun-types"]
}
```

## biome.jsonc (a project that uses Biome)

```jsonc
{
  "$schema": "./node_modules/@biomejs/biome/configuration_schema.json",
  "files": {
    // generated folders; node_modules is always left out
    "includes": ["**", "!**/.next", "!**/.nuxt", "!**/build", "!**/coverage", "!**/dist"]
  },
  "formatter": {
    "enabled": true,
    "indentStyle": "space",
    "indentWidth": 2,
    "lineWidth": 100
  },
  "javascript": {
    "formatter": {
      "quoteStyle": "double",
      "semicolons": "asNeeded"
    }
  },
  "assist": {
    "actions": { "source": { "organizeImports": "on" } }
  },
  "linter": {
    "enabled": true,
    "rules": {
      "preset": "recommended",
      "complexity": {
        "noBannedTypes": "error"
      },
      "correctness": {
        "noUnusedImports": "error",
        "noUnusedVariables": "error"
      },
      "style": {
        "noDefaultExport": "error",
        "noNonNullAssertion": "error",
        "noParameterAssign": "error",
        "useEnumInitializers": "off",
        "useImportType": "error"
      },
      "suspicious": {
        "noConfusingVoidType": "error",
        "noExplicitAny": "error",
        "noFallthroughSwitchClause": "error"
      }
    }
  }
}
```

### The Biome rules that matter most

| Rule | Effect |
|---|---|
| `noExplicitAny` | `any` in an annotation fails lint |
| `noNonNullAssertion` | `x!` fails lint |
| `noDefaultExport` | only named exports pass |
| `useImportType` | type-only imports must be `import type` |
| `noParameterAssign` | function parameters may not be reassigned |

## CI gate

```bash
bunx oxlint --type-aware --deny-warnings   # or, in a Biome project: bunx biome check .
bunx oxfmt --check
bunx tsc --noEmit
bun test
```

## Further reading

- TypeScript [tsconfig reference](https://www.typescriptlang.org/tsconfig)
- Biome [configuration](https://biomejs.dev/reference/configuration/)
- Total TypeScript [tsconfig cheat sheet](https://www.totaltypescript.com/tsconfig-cheat-sheet)
