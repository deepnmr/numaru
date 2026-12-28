# PydanticAI (v1.x, 2026)

How to set up PydanticAI agents for production, as of late 2025 and 2026.
Based on [ai.pydantic.dev](https://ai.pydantic.dev) and [pydantic/pydantic-ai@`cad9569`](https://github.com/pydantic/pydantic-ai/blob/cad956910079737ea0886b50cef15777208f92e6).

## 1. Building an `Agent`

```python
from pydantic_ai import Agent

triage = Agent(
    'openai:gpt-5.5',                 # model: str, Model or None
    deps_type=SupportDeps,            # only used for type checking
    output_type=Ticket,               # structured result; str if omitted
    instructions='You sort support tickets.',  # fixed text or a callable
    system_prompt='Answer briefly.',  # one or more static system prompts
    tools=[lookup_account],           # Tool objects or bare functions
    retries=1,                        # shared retry budget for tools and output validation
    output_retries=None,              # separate budget for output validation only
    end_strategy='early',             # 'early', 'graceful' or 'exhaustive'
    defer_model_check=False,          # True skips the env-var check during construction
    name='triage',                    # optional; taken from the variable name otherwise
)
```

Breaking change in v1.88.0: the parameter `result_type` is now `output_type`. Always write `output_type`.

## 2. Naming a model

Write `provider:model-name`; the prefix selects the provider.

| Prefix | Examples |
|---|---|
| `anthropic:` | `'anthropic:claude-opus-4-1'` or `'anthropic:claude-sonnet-4-6'` |
| `bedrock:` | `'bedrock:anthropic.claude-sonnet-4-6'` |
| `cohere:` | `'cohere:command-r-08-2024'` |
| `deepseek:` | `'deepseek:deepseek-chat'` |
| `gateway/...` | `'gateway/openai:gpt-5.5'`, through the PydanticAI Gateway |
| `google-gla:` | `'google-gla:gemini-3-flash-preview'` |
| `google-vertex:` | `'google-vertex:gemini-3-pro-preview'` |
| `openai:` | `'openai:gpt-4o'` or `'openai:gpt-5.5'` |
| `xai:` or `grok:` | `'xai:grok-3'`, `'grok:grok-3-fast'` |

You can leave the model out of the constructor and give it per call: `agent.run(prompt, model='openai:gpt-5.5')`.

## 3. Tools

### Registering

```python
import secrets

from pydantic_ai import Agent, RunContext

desk = Agent('openai:gpt-5.5', deps_type=str)


@desk.tool_plain               # no context parameter
async def ticket_number(digits: int) -> str:
    return ''.join(secrets.choice('0123456789') for _ in range(digits))


@desk.tool                     # first parameter is RunContext
async def sign_off(ctx: RunContext[str], customer: str) -> str:
    return f'{customer}, this was {ctx.deps} from support.'
```

### What `RunContext[Deps]` carries

It is the first argument of every `@agent.tool` function and exposes:

- `ctx.agent`: the agent that is running
- `ctx.deps`: the dependency object
- `ctx.messages`: the conversation so far
- `ctx.model`: the model in use
- `ctx.retry` and `ctx.max_retries`: how many retries have happened and the cap
- `ctx.usage`: tokens used so far

If a tool needs none of these, register it with `@agent.tool_plain`.

## 4. Typed results

Give `output_type` a Pydantic `BaseModel`, or a plain type such as `bool`, `int` or `list[str]`. Read the result from `.output`.

```python
from pydantic import BaseModel
from pydantic_ai import Agent


class Ticket(BaseModel):
    category: str
    urgent: bool
    summary: str


triage = Agent('openai:gpt-5.5', output_type=Ticket)
run = triage.run_sync('My invoice was charged twice and I need it fixed today.')
print(run.output.category)   # e.g. 'billing'
print(run.output)            # Ticket(category='billing', urgent=True, ...)
```

`result.data` is gone; `result.output` is the accessor to use.

## 5. Ways to run

| Call | Kind | Gives back |
|---|---|---|
| `await agent.run(prompt, ...)` | async | `AgentRunResult[OutputDataT]` |
| `agent.run_sync(prompt, ...)` | blocking | `AgentRunResult[OutputDataT]` |
| `async with agent.run_stream(prompt, ...) as response:` | async, streamed | `StreamedRunResult` |

```python
# async
run = await triage.run('Classify: the export button does nothing.')
print(run.output)

# blocking
run = triage.run_sync('Classify: I forgot my password.')
print(run.output)

# streamed
async with writer.run_stream('Draft a reply about a late parcel.') as reply:
    async for chunk in reply.stream_text():
        print(chunk, end='')
    print(reply.output)  # available once the stream has ended
```

`run_sync()` is only a wrapper around `loop.run_until_complete(self.run(...))`. Never call it from code that already runs inside an event loop.

## 6. Dependencies

Define the dependencies as a `@dataclass`. Hand the class to `deps_type` and an instance to `deps` when running.

```python
from dataclasses import dataclass

import httpx2
from pydantic_ai import Agent, RunContext


@dataclass
class SupportDeps:
    crm: httpx2.AsyncClient
    token: str


desk = Agent('openai:gpt-5.5', deps_type=SupportDeps)


@desk.tool
async def account_status(ctx: RunContext[SupportDeps], account_id: str) -> str:
    reply = await ctx.deps.crm.get(
        f'/accounts/{account_id}',
        headers={'Authorization': f'Bearer {ctx.deps.token}'},
    )
    reply.raise_for_status()
    return reply.text


async def main() -> None:
    async with create_async_client(base_url='https://crm.example.com') as crm:
        run = await desk.run('Is account A-17 active?', deps=SupportDeps(crm=crm, token='sk-...'))
        print(run.output)
```

The HTTP client comes from the factory in `references/python/httpx2-optimization.md`.

## 7. Errors and asking the model to try again

```python
from pydantic_ai import Agent, ModelRetry, capture_run_messages, UnexpectedModelBehavior

parcels = Agent('openai:gpt-5.5', retries=3)


@parcels.tool_plain
def parcel_weight(box_count: int) -> int:
    if box_count != 4:
        raise ModelRetry('Ask again with box_count set to 4.')
    return box_count * 12


with capture_run_messages() as transcript:
    try:
        parcels.run_sync('How heavy are 9 boxes?')
    except UnexpectedModelBehavior as err:
        print('failed:', err)              # "Tool 'parcel_weight' exceeded max retries count of 3"
        print('because:', err.__cause__)   # the ModelRetry raised above
        print('messages:', transcript)
```

- `ModelRetry`: raise it in a tool, an output validator or a capability hook to make the model try again.
- `UnexpectedModelBehavior`: raised once the retry limit is used up, or when the model API fails in a way that cannot be recovered.
- `capture_run_messages()`: context manager that keeps every message of a run, for debugging.

## 8. Logfire

The `logfire` extra ships with the default `pydantic-ai` package. Setup is two calls:

```python
import logfire

logfire.configure()               # token comes from the .logfire directory
logfire.instrument_pydantic_ai()  # traces every agent run
```

Or turn it on per agent with `instrument=True`:

```python
traced = Agent('openai:gpt-5.5', instrument=True)
```

## 9. Small complete programs

### Typed result

```python
from pydantic import BaseModel
from pydantic_ai import Agent


class Refund(BaseModel):
    approved: bool
    reason: str


refunds = Agent('openai:gpt-5.5', output_type=Refund)
print(refunds.run_sync('Order arrived broken, photo attached.').output)
```

### Tool plus dependencies

```python
from dataclasses import dataclass

from pydantic_ai import Agent, RunContext


@dataclass
class Vault:
    tenant: str


keeper = Agent('openai:gpt-5.5', deps_type=Vault)


@keeper.tool
async def unlock(ctx: RunContext[Vault], pin: str) -> str:
    return f'key-of-{ctx.deps.tenant}' if pin == '0420' else 'pin rejected'


print(keeper.run_sync('Unlock with pin 0420', deps=Vault(tenant='acme')).output)
```

### Async streaming

```python
import anyio
from pydantic_ai import Agent

poet = Agent('openai:gpt-5.5')


async def main() -> None:
    async with poet.run_stream('Four lines about a warehouse at night') as reply:
        async for chunk in reply.stream_text():
            print(chunk, end='')
        print('\n--')
        print('done:', reply.output)


anyio.run(main)
```

## Versions

- V1 became API-stable in September 2025. Breaking changes wait for V2, which comes April 2026 at the earliest.
- v1.88.0 renamed `result_type` to `output_type` and removed `result_tool_name` and `result_tool_description`. Use `output_type`.
- Read run results through `result.output`, never `result.data`.
