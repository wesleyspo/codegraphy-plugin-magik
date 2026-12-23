# codegraphy-plugin-magik

Static analysis plugin that teaches [CodeGraphy](https://codegraphy.dev) how to read **GE Smallworld Magik** workspaces. It parses `.magik` sources plus Smallworld `module.def` / `product.def` files and contributes exemplars, mixins, methods, shared state, globals, inheritance, calls, and module dependencies to the CodeGraphy relationship graph.

The analysis engine is a dependency-free TypeScript tokenizer and structural parser. Only `src/index.ts` talks to [`@codegraphy-dev/plugin-api`](https://www.npmjs.com/package/@codegraphy-dev/plugin-api).

## Why this plugin exists

Smallworld repositories are large, method-heavy, and full of legacy syntax (`_package`, `_pragma`, `<<`, `?` / `!` method names, `_super`, mixins). Feeding those files to an agent as raw text burns tokens and hides the call graph. This plugin extracts the symbols and edges CodeGraphy can query, so agents can jump to the right method or module without scanning entire source trees.

## Requirements

- Node.js `^22.14.0 || >=23.6.0` (required by CodeGraphy Core and Plugin API 8)
- CodeGraphy Core with Plugin API `^4.0.0`
- `@codegraphy-dev/plugin-api@8.0.0` (type-only package used at build time)

`@codegraphy-dev/plugin-api` exists on npm under that exact name. The published versions start at `3.0.0`; there is no `0.1.0` release. This plugin is aligned to **8.0.0**, whose runtime contract is **Core Plugin API v4** (`IPlugin` / `IPluginFactory`, `analyzeFile` → `IFileAnalysisResult`).

## Installation

```bash
npm install -g @codegraphy-dev/core
npm install -g codegraphy-plugin-magik
codegraphy plugins register codegraphy-plugin-magik
codegraphy plugins enable codegraphy.magik
```

For local development from this repository:

```bash
npm install
npm run build
codegraphy plugins link /path/to/codegraphy-plugin-magik
codegraphy -C /path/to/smallworld-workspace plugins enable codegraphy.magik
codegraphy -C /path/to/smallworld-workspace index
```

## CodeGraphy configuration

Current CodeGraphy does **not** load a `codegraphy.config.ts` file. Plugin identity lives in `package.json#codegraphy.plugins`. Workspace activation and options live in `.codegraphy/settings.json`.

Equivalent setup for a Smallworld workspace:

```json
{
  "plugins": [
    {
      "id": "codegraphy.magik",
      "activation": "enabled",
      "options": {
        "defaultPackage": "user",
        "includeModuleDef": true,
        "extensions": [".magik", ".def"]
      }
    }
  ]
}
```

If you keep a TypeScript helper next to the workspace, the same options look like this:

```ts
// codegraphy.config.ts — documentation helper; CodeGraphy reads .codegraphy/settings.json
export default {
  plugins: [
    {
      id: "codegraphy.magik",
      activation: "enabled",
      options: {
        defaultPackage: "user",
        includeModuleDef: true,
        extensions: [".magik", ".def"],
      },
    },
  ],
};
```

| Option | Default | Meaning |
| --- | --- | --- |
| `defaultPackage` | `"user"` | Package used until a `_package` statement is seen |
| `includeModuleDef` | `true` | Parse `module.def` and `product.def` |
| `extensions` | `[".magik", ".def"]` | Files claimed by the plugin. `.def` is processed only when the basename is `module.def` or `product.def` |

## What gets indexed

### Symbols

| Magik / Smallworld form | Symbol kind | Example id |
| --- | --- | --- |
| `module.def` / `product.def` first line | `module` | `module:rede_eletrica` |
| `def_slotted_exemplar` / `def_indexed_exemplar` | `exemplar` | `user:poste_eletrico` |
| `def_mixin` | `mixin` | `user:meu_mixin` |
| `_method exemplar.name` including `?`, `!`, `<<`, `[]` | `method` | `user:poste_eletrico.ativo?` |
| `define_shared_constant` | `shared_constant` | `user:poste_eletrico.tensao_padrao` |
| `define_shared_variable` | `shared_variable` | `user:poste_eletrico.cache` |
| `define_property` | `property` | `user:poste_eletrico.tensao` |
| `_global name` | `global` | `user:electric_network` |

CodeGraphy symbol ids are prefixed with `magik:` (`magik:user:poste_eletrico`). `_pragma(classify_level=..., topic={...}, usage={...})` is stored on the next exemplar, mixin, or method. `_private`, `_iter`, and `_abstract` are recorded on methods.

### Edges

| Parser edge | CodeGraphy kind | Meaning |
| --- | --- | --- |
| `inherits` | `inherit` | Exemplar or mixin parent / mixin list |
| `defines_method` | `magik:defines_method` | Exemplar or mixin owns a method |
| `calls` | `call` | `_self`, `_clone`, `_super`, `_super(parent)`, or `exemplar.method()` / `pkg:exemplar.method()` |
| `requires_module` | `magik:requires_module` | `requires` / `modules` entries in `module.def` or `product.def` |

Comments (`#`, `##`), strings, and character literals are stripped before parsing, so commented-out calls do not become edges. Duplicate `source|kind|target` edges in the same file are removed.

## Usage examples

Parse Magik without CodeGraphy:

```ts
import { parseMagikFile, parseModuleDef } from "codegraphy-plugin-magik";

const magik = parseMagikFile("poste_eletrico.magik", source, {
  defaultPackage: "user",
});

const moduleDef = parseModuleDef("module.def", moduleSource);
```

Create the CodeGraphy plugin object:

```ts
import createMagikPlugin, { createMagikPlugin as create } from "codegraphy-plugin-magik";

const plugin = create({ defaultPackage: "sw" });
const result = await plugin.analyzeFile!(
  "/repo/source/poste_eletrico.magik",
  source,
  "/repo",
);
```

Typical Magik that this plugin understands:

```magik
_package user
$
_pragma(classify_level=basic, topic={rede})
def_slotted_exemplar(:poste_eletrico,
    {
        {:id, _unset}
    },
    {:rwo_record, :meu_mixin})
$
_private _method poste_eletrico.ativo?
    _return _self.id _isnt _unset
_endmethod
$
_iter _method poste_eletrico.conexoes()
    _super.init()
    _self.atualizar!()
_endmethod
$
poste_eletrico.define_shared_constant(:tensao_padrao, 13800, :public)
$
```

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

`npm run build` emits `dist/index.js` and `dist/index.d.ts`.

`@codegraphy-dev/plugin-api@8.0.0` publishes TypeScript sources with extensionless relative imports. Those files do not typecheck under `moduleResolution: NodeNext`, so this repository keeps a declaration shim in `plugin-api.d.ts` that restates the installed 8.0.0 public contracts. Runtime code still imports the official package name.

## License

MIT © 2026 Wesley Silva de Oliveira
