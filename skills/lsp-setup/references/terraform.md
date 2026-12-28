# Terraform

| | |
|---|---|
| Entry in `codetools.servers` | `terraform` (not a numaru default; the user adds it) |
| Program | `terraform-ls serve` |
| Endings | `.tf .tfvars` |

## Install

`terraform-ls` does not work alone: the `terraform` program must be installed and on PATH as well. Every install below is outside the project and changes the user's machine, so run it only when the user agrees.

| OS | Command |
|---|---|
| macOS | `brew install hashicorp/tap/terraform-ls` |
| Linux | release from https://github.com/hashicorp/terraform-ls/releases into a PATH folder, or `apt` / `dnf` from the HashiCorp package repository |
| Windows | `choco install terraform-ls`, or the release zip |

Both programs must be found:

```bash
command -v terraform-ls
command -v terraform
```

If the download went to a folder that was not on PATH when numaru started, restart numaru with that folder on PATH or give an absolute path as `command`.

## Settings

The user puts this into `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "terraform": { "command": "terraform-ls", "args": ["serve"], "extensions": [".tf", ".tfvars"] }
} } }
```

Experimental features go into the entry: `"initialization": { "experimentalFeatures": { "validateOnSave": true } }`. Usually they are not needed: completion for providers and modules comes from the schema cache that `terraform init` writes into `.terraform/`. Run it in each module root first:

```bash
terraform init
```

## Other servers

There is no other LSP server for Terraform. Two tools help next to it, but they are not servers:

| Tool | Use |
|---|---|
| `tflint` | stricter lint rules |
| `terraform fmt` | formatting |

## Problems

- Not found: `terraform-ls` or `terraform` is missing from the PATH numaru had at start. Both are needed.
- Providers and modules get no completion: `terraform init` has not run, so `.terraform/` has no schemas.
- A `.tfvars` file gets no checks: the server needs the module around it. Check a `.tf` file of the same module root.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.tf
```

Then `code_diagnostics` on the same file in the session.
