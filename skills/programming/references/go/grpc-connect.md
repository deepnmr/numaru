# RPC: Connect-Go first, grpc-go as fallback, protovalidate

Default to `connectrpc/connect-go`. It is gRPC wire-compatible, also serves the Connect protocol
and gRPC-Web to browsers, and runs on plain `net/http`, so logging, auth and tracing middleware
compose as for REST. Use raw `grpc-go` only for a gRPC-specific feature Connect lacks.

## Choosing

| Requirement | Pick |
|---|---|
| Unary, server-streaming and client-streaming calls | **Connect** |
| Browser clients with no `grpc-web` proxy in between | **Connect** (gRPC-Web built in) |
| Falling back to HTTP/1.1 on hostile networks | **Connect** (gRPC needs HTTP/2 end to end) |
| Server reflection for `grpcurl` | grpc-go (Connect has reflection as well, but a smaller ecosystem) |
| Bidirectional streaming with control over frames | grpc-go |
| Strict gRPC environments (Envoy gRPC filters, Istio strict mode) | grpc-go |

**Default: Connect.** It has been the right call since 2024.

## Tooling: Buf replaces protoc

Buf covers linting, breaking-change detection, codegen and formatting. `protoc` is effectively
obsolete; current proto projects all use Buf. These are global installs: do not run them
yourself; if a binary is missing, tell the user the command.

```bash
go install github.com/bufbuild/buf/cmd/buf@latest
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
go install connectrpc.com/connect/cmd/protoc-gen-connect-go@latest
go install github.com/bufbuild/protovalidate/cmd/protoc-gen-go-vtproto@latest
```

## Layout

```
proto/buf.yaml, buf.gen.yaml, buf.lock
proto/billing/v1/{invoice,auth}.proto
gen/billing/v1/{invoice,auth}.pb.go                          protoc-gen-go
gen/billing/v1/billingv1connect/{invoice,auth}.connect.go    protoc-gen-connect-go
```

**Commit `gen/`.** Generated code is part of the API contract, and CI checks that it is current.

## Buf config

`buf.yaml`:

```yaml
version: v2
breaking:
  use: [FILE]
lint:
  use: [STANDARD]
modules:
  - path: proto
```

`buf.gen.yaml`:

```yaml
version: v2
plugins:
  # message types
  - remote: buf.build/protocolbuffers/go
    out: gen
    opt: [paths=source_relative]
  # Connect handlers and clients
  - remote: buf.build/connectrpc/go
    out: gen
    opt: [paths=source_relative]
  # protovalidate support
  - remote: buf.build/bufbuild/validate-go
    out: gen
    opt: [paths=source_relative]
managed:
  enabled: true
  override:
    - file_option: go_package_prefix
      value: github.com/acme/billing/gen
```

`buf.build/...` plugins run on Buf's hosted remote registry; nothing to install locally.

Taskfile target:

```yaml
gen:proto:
  sources: [proto/**/*.proto, buf.yaml, buf.gen.yaml]
  cmds:
    - buf lint
    - buf format -w
    - buf generate
```

Run `task gen:proto` after any `.proto` edit. CI runs `buf generate` then `git diff --exit-code`
to fail on stale generated code.

## Proto with validation rules

```proto
syntax = "proto3";

package billing.v1;

import "buf/validate/validate.proto";
import "google/protobuf/timestamp.proto";

option go_package = "github.com/acme/billing/gen/billing/v1;billingv1";

service InvoiceService {
  rpc CreateInvoice(CreateInvoiceRequest) returns (CreateInvoiceResponse);
  rpc GetInvoice(GetInvoiceRequest) returns (GetInvoiceResponse);
  rpc WatchInvoices(WatchInvoicesRequest) returns (stream InvoiceEvent);
}

message CreateInvoiceRequest {
  string payer_email = 1 [(buf.validate.field).string.email = true];
  string reference = 2 [
    (buf.validate.field).string.pattern = "^[a-zA-Z0-9_]+$",
    (buf.validate.field).string.min_len = 3,
    (buf.validate.field).string.max_len = 32
  ];
  int32 net_days = 3 [
    (buf.validate.field).int32.gte = 13,
    (buf.validate.field).int32.lte = 130
  ];
}

message CreateInvoiceResponse {
  Invoice invoice = 1;
}

message Invoice {
  string id = 1;
  string payer_email = 2;
  string reference = 3;
  google.protobuf.Timestamp issued_at = 4;
}
```

`protoc-gen-validate` is abandoned. Since 2024 its official, Buf-backed successor is
`protovalidate`, which Connect's interceptor chain supports.

## Connect server

Imports: `buf.build/go/protovalidate`, `connectrpc.com/connect`, `connectrpc.com/validate`
(as `validateinterceptor`), `golang.org/x/net/http2` and `.../http2/h2c`, plus the generated
`billingv1` and `billingv1connect` packages.

```go
type InvoiceServer struct {
    invoices *InvoiceService
}

func (s *InvoiceServer) CreateInvoice(
    ctx context.Context,
    req *connect.Request[billingv1.CreateInvoiceRequest],
) (*connect.Response[billingv1.CreateInvoiceResponse], error) {
    // The validate interceptor has already checked req.Msg against the proto rules.
    m := req.Msg
    inv, err := s.invoices.Create(ctx, m.PayerEmail, m.Reference, m.NetDays)
    if err != nil {
        return nil, toConnectError(err)
    }
    return connect.NewResponse(&billingv1.CreateInvoiceResponse{Invoice: invoiceToProto(inv)}), nil
}

func main() {
    v, _ := protovalidate.New()
    opts := connect.WithInterceptors(
        logRPC(),
        validateinterceptor.NewInterceptor(v),
    )

    mux := http.NewServeMux()
    mux.Handle(billingv1connect.NewInvoiceServiceHandler(&InvoiceServer{invoices: newInvoiceService()}, opts))

    // h2c: HTTP/2 without TLS, needed by plain gRPC clients.
    srv := &http.Server{Addr: ":8080", Handler: h2c.NewHandler(mux, &http2.Server{})}
    slog.Info("rpc server listening", slog.String("addr", srv.Addr))
    if err := srv.ListenAndServe(); err != nil {
        slog.Error("rpc", slog.Any("err", err))
    }
}
```

The handler is **a plain `http.Handler`**: mount it on the same `http.ServeMux` as REST routes to
serve both from one binary.

## Mapping errors to Connect codes

```go
func toConnectError(err error) error {
    switch {
    case err == nil:
        return nil
    case errors.Is(err, domain.ErrInvalidEmail), errors.Is(err, domain.ErrInvalidReference):
        return connect.NewError(connect.CodeInvalidArgument, err)
    case errors.Is(err, ErrUnauthorized):
        return connect.NewError(connect.CodeUnauthenticated, err)
    case errors.Is(err, ErrNotFound):
        return connect.NewError(connect.CodeNotFound, err)
    case errors.Is(err, ErrConflict):
        return connect.NewError(connect.CodeAlreadyExists, err)
    }
    slog.Error("unmapped rpc error", slog.Any("err", err))
    return connect.NewError(connect.CodeInternal, errors.New("internal"))
}
```

Each Connect code equals a gRPC code, so clients get the standard error meanings.

## Logging interceptor

```go
func logRPC() connect.UnaryInterceptorFunc {
    return func(next connect.UnaryFunc) connect.UnaryFunc {
        return func(ctx context.Context, req connect.AnyRequest) (connect.AnyResponse, error) {
            began := time.Now()
            res, err := next(ctx, req)

            level, msg := slog.LevelInfo, "rpc ok"
            attrs := []slog.Attr{
                slog.Duration("elapsed", time.Since(began)),
                slog.String("proc", req.Spec().Procedure),
            }
            if err != nil {
                level, msg = slog.LevelWarn, "rpc failed"
                attrs = append(attrs, slog.Any("err", err))
            }
            slog.LogAttrs(ctx, level, msg, attrs...)
            return res, err
        }
    }
}
```

Streaming calls need the full `connect.Interceptor` interface (`WrapStreamingClient`,
`WrapStreamingHandler`). The pattern is the same.

## Server streaming

```go
func (s *InvoiceServer) WatchInvoices(
    ctx context.Context,
    req *connect.Request[billingv1.WatchInvoicesRequest],
    out *connect.ServerStream[billingv1.InvoiceEvent],
) error {
    feed, failures := s.invoices.Watch(ctx, req.Msg.AccountId)
    for {
        select {
        case <-ctx.Done():
            return ctx.Err()
        case err := <-failures:
            return connect.NewError(connect.CodeInternal, err)
        case ev, open := <-feed:
            if !open {
                return nil
            }
            if err := out.Send(eventToProto(ev)); err != nil {
                return err
            }
        }
    }
}
```

This mirrors the SSE loop in `references/go/backend-stack.md`; Connect takes care of the HTTP/2
framing.

## Client

```go
client := billingv1connect.NewInvoiceServiceClient(
    http.DefaultClient,
    "https://billing.acme.io",
    // The Connect protocol is the default and talks to Connect and gRPC servers alike.
    // Pass connect.WithGRPC() to force strict gRPC framing against a grpc-go server.
)

res, err := client.CreateInvoice(ctx, connect.NewRequest(&billingv1.CreateInvoiceRequest{
    PayerEmail: "ap@globex.example",
    Reference:  "PO_4471",
    NetDays:    30,
}))
if err != nil {
    var cerr *connect.Error
    if errors.As(err, &cerr) {
        slog.Error("rpc failed",
            slog.String("code", cerr.Code().String()),
            slog.String("msg", cerr.Message()))
    }
    return err
}
slog.Info("created", slog.String("id", res.Msg.Invoice.Id))
```

## If you really need raw grpc-go

```go
import "google.golang.org/grpc"

srv := grpc.NewServer(grpc.UnaryInterceptor(logUnary))
billingv1.RegisterInvoiceServiceServer(srv, &invoiceServer{})

lis, _ := net.Listen("tcp", ":8080")
_ = srv.Serve(lis)
```

Stubs come from `protoc-gen-go-grpc`, not `protoc-gen-connect-go`. One `buf.gen.yaml` can emit
**both**; the import picks which. Most teams choose one.

## When to skip RPC entirely

Callers that are browsers, mobile apps, third-party developers or the long tail of humans with
`curl`: **stay with REST + OpenAPI**. RPC earns its overhead for service-to-service calls inside
one organisation; past that boundary JSON over HTTP is easier to debug.

`oapi-codegen/oapi-codegen/v2` generates Go server stubs and clients from OpenAPI 3, the REST
analogue of Connect's proto codegen. Same parse-don't-validate boundary, different wire format.

## Sources

[Connect for Go](https://connectrpc.com/docs/go/getting-started), [Buf](https://buf.build/docs),
[protovalidate](https://github.com/bufbuild/protovalidate),
[Buf blog on replacing protoc](https://buf.build/blog),
[Connect vs gRPC](https://connectrpc.com/docs/introduction).
