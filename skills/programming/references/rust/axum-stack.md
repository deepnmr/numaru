# HTTP API stack: axum, sqlx, tracing, tower

The canonical production Rust HTTP service (2026).

## Dependencies

```toml
[dependencies]
# HTTP and middleware
axum = { version = "0.8", features = ["macros", "tracing", "ws", "multipart"] }
tokio = { version = "1", features = ["full"] }
tower = "0.5"
tower-http = { version = "0.6", features = [
    "compression-br", "compression-gzip", "cors", "limit", "request-id",
    "sensitive-headers", "set-header", "timeout", "trace",
] }
# persistence
sqlx = { version = "0.8", features = [
    "json", "macros", "migrate", "postgres", "runtime-tokio-rustls", "uuid",
] }
# configuration, secrets
config = { version = "0.14", features = ["toml", "yaml"] }
secrecy = { version = "0.10", features = ["serde"] }
# wire format, input checks, value types
jiff = { version = "0.1", features = ["serde"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
uuid = { version = "1", features = ["serde", "v4", "v7"] }
validator = { version = "0.18", features = ["derive"] }
# errors, logs
anyhow = "1"
color-eyre = "0.6"
thiserror = "2"
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter", "json"] }
# OpenAPI: optional, recommended
utoipa = { version = "5", features = ["axum_extras", "chrono", "uuid"] }
utoipa-axum = "0.1"
utoipa-swagger-ui = { version = "8", features = ["axum"] }
```

## Layout

```
migrations/   sqlx migrations
src/          main.rs (entry), lib.rs (re-exports, app builder), config.rs (Settings, loader),
              state.rs (AppState via Arc), error.rs (AppError + IntoResponse)
src/routes/   mod.rs (Router composition), health.rs, customers.rs
src/middleware/ mod.rs, auth.rs, request_id.rs
src/models/   mod.rs, customer.rs
src/db/       mod.rs, migrations/
```

## Error type

```rust
// src/error.rs
use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("validation: {0}")] Validation(String),
    #[error("conflict: {0}")] Conflict(String),
    #[error("not found")] NotFound,
    #[error("unauthorized")] Unauthorized,
    #[error("database")] Database(#[from] sqlx::Error),
    #[error("internal")] Internal(#[from] anyhow::Error),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        use StatusCode as S;
        let (status, code, detail) = match &self {
            Self::Validation(why) => (S::UNPROCESSABLE_ENTITY, "validation", why.clone()),
            Self::Conflict(why) => (S::CONFLICT, "conflict", why.clone()),
            Self::NotFound => (S::NOT_FOUND, "not_found", self.to_string()),
            Self::Unauthorized => (S::UNAUTHORIZED, "unauthorized", "unauthorized".into()),
            Self::Database(cause) => {
                tracing::error!(error = ?cause, "database failure");
                (S::INTERNAL_SERVER_ERROR, "database", "internal".into())
            }
            Self::Internal(cause) => {
                tracing::error!(error = ?cause, "unexpected failure");
                (S::INTERNAL_SERVER_ERROR, "internal", "internal".into())
            }
        };
        let body = serde_json::json!({ "error": { "code": code, "message": detail } });
        (status, Json(body)).into_response()
    }
}

pub type AppResult<T> = std::result::Result<T, AppError>;
```

Handlers return `AppResult<T>`; `IntoResponse` maps it to HTTP. `sqlx::Error` / `anyhow::Error`
convert via `From`. Internal errors are logged; their `Debug` text never reaches clients.

## State

```rust
// src/state.rs
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<crate::config::Settings>,
    pub db: sqlx::PgPool,
    pub http: reqwest::Client,
}

impl AppState {
    pub async fn new(config: crate::config::Settings) -> anyhow::Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(15))
            .build()?;
        let db = sqlx::postgres::PgPoolOptions::new()
            .acquire_timeout(Duration::from_secs(3))
            .max_connections(config.db.max_connections)
            .connect(config.db.url.expose_secret())
            .await?;
        sqlx::migrate!("./migrations").run(&db).await?;
        Ok(Self { config: Arc::new(config), db, http })
    }
}
```

## Handlers

```rust
// src/routes/customers.rs
#[derive(Debug, serde::Deserialize, validator::Validate)]
pub struct NewCustomer {
    #[validate(length(min = 1, max = 100))]
    pub display_name: String,
    #[validate(email)]
    pub billing_email: String,
}

#[derive(Debug, serde::Serialize, sqlx::FromRow)]
pub struct Customer {
    pub id: Uuid,
    pub display_name: String,
    pub billing_email: String,
    pub created_at: jiff::Timestamp,
}

#[tracing::instrument(skip(state, input))]
pub async fn create_customer(
    State(state): State<AppState>,
    Json(input): Json<NewCustomer>,
) -> AppResult<(StatusCode, Json<Customer>)> {
    input.validate().map_err(|err| AppError::Validation(err.to_string()))?;
    let row = sqlx::query_as!(
        Customer,
        r#"INSERT INTO customers (id, display_name, billing_email, created_at)
           VALUES ($1, $2, $3, NOW())
           RETURNING id, display_name, billing_email, created_at AS "created_at: jiff::Timestamp""#,
        Uuid::now_v7(), input.display_name, input.billing_email
    )
    .fetch_one(&state.db)
    .await
    .map_err(|err| match &err {
        // 23505 = Postgres unique_violation
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23505") =>
            AppError::Conflict("billing email already registered".into()),
        _ => AppError::Database(err),
    })?;
    Ok((StatusCode::CREATED, Json(row)))
}

#[tracing::instrument(skip(state))]
pub async fn get_customer(State(state): State<AppState>, Path(id): Path<Uuid>) -> AppResult<Json<Customer>> {
    let found = sqlx::query_as!(
        Customer,
        r#"SELECT id, display_name, billing_email, created_at AS "created_at: jiff::Timestamp"
           FROM customers WHERE id = $1"#,
        id
    )
    .fetch_optional(&state.db)
    .await?;
    found.map(Json).ok_or(AppError::NotFound)
}
```

## Router

```rust
// src/routes/mod.rs
use tower_http::{
    compression::CompressionLayer, cors::CorsLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    sensitive_headers::SetSensitiveHeadersLayer, timeout::TimeoutLayer,
    trace::{DefaultMakeSpan, DefaultOnResponse, TraceLayer}, LatencyUnit,
};

pub fn router(state: AppState) -> Router {
    let v1 = Router::new()
        .route("/health", get(health::handler))
        .route("/customers", post(customers::create_customer))
        .route("/customers/:id", get(customers::get_customer))
        .with_state(state);

    let trace = TraceLayer::new_for_http()
        .make_span_with(DefaultMakeSpan::new().include_headers(false))
        .on_response(DefaultOnResponse::new().latency_unit(LatencyUnit::Millis));

    let stack = tower::ServiceBuilder::new() // outermost first
        .layer(SetSensitiveHeadersLayer::new([header::AUTHORIZATION, header::COOKIE]))
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
        .layer(trace)
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(TimeoutLayer::new(Duration::from_secs(30)))
        .layer(CompressionLayer::new())
        .layer(CorsLayer::permissive()); // tighten before production

    Router::new().nest("/api/v1", v1).layer(stack)
}
```

Order matters; the outermost layer runs first. Trace wraps timeout (timeouts get logged) and
compression (trace sees the original body size).

## main

```rust
// src/main.rs
#[tokio::main]
async fn main() -> color_eyre::Result<()> {
    color_eyre::install()?;
    init_tracing();
    let settings = Settings::load()?;
    let listener = tokio::net::TcpListener::bind(&settings.bind).await?;
    tracing::info!(addr = %settings.bind, "listening");
    let app = routes::router(AppState::new(settings.clone()).await?);
    axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await?;
    Ok(())
}

fn init_tracing() {
    use tracing_subscriber::{fmt, EnvFilter};
    let fallback = "info,sqlx=warn,hyper=warn,tower_http=info";
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(fallback));
    fmt().json().with_target(false).with_env_filter(filter).init();
}
```

`shutdown_signal()` is the Ctrl-C / SIGTERM future from `references/rust/async-tokio.md` (Graceful
shutdown).

## Bearer-auth middleware

```rust
// src/middleware/auth.rs
#[derive(Clone, Debug)]
pub struct Caller { pub id: uuid::Uuid }

pub async fn require_auth(
    State(state): State<AppState>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, AppError> {
    let bearer = req.headers()
        .get(header::AUTHORIZATION)
        .and_then(|raw| raw.to_str().ok())
        .and_then(|text| text.strip_prefix("Bearer "))
        .ok_or(AppError::Unauthorized)?;
    let claims = verify_jwt(bearer, &state.config.jwt_secret)?;
    req.extensions_mut().insert(Caller { id: claims.sub });
    Ok(next.run(req).await)
}
```

Attach it only to subroutes that need it:
`.route_layer(middleware::from_fn_with_state(state.clone(), require_auth))`.

## Handler tests

```rust
// tests/customers.rs
use tower::ServiceExt as _;

#[tokio::test]
async fn create_customer_returns_201() {
    let pool = test_db().await; // helper: transactional test DB
    let app = billing_api::routes::router(AppState::new_test(pool).await.unwrap());
    let payload = serde_json::json!({ "display_name": "Acme", "billing_email": "ap@acme.test" });
    let req = axum::http::Request::builder()
        .method("POST").uri("/api/v1/customers").header("content-type", "application/json")
        .body(axum::body::Body::from(serde_json::to_vec(&payload).unwrap())).unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), 201);
    let raw = axum::body::to_bytes(resp.into_body(), 1 << 20).await.unwrap();
    let created: serde_json::Value = serde_json::from_slice(&raw).unwrap();
    assert_eq!(created["billing_email"], "ap@acme.test");
}
```

`tower::ServiceExt::oneshot` drives the router with no socket: parallel tests, no port clashes.

## Settings

```rust
// src/config.rs
use secrecy::{ExposeSecret, Secret};

#[derive(Debug, Clone, serde::Deserialize)]
pub struct Database { pub max_connections: u32, pub url: Secret<String> }

#[derive(Debug, Clone, serde::Deserialize)]
pub struct Settings { pub bind: String, pub db: Database, pub jwt_secret: Secret<String> }

impl Settings {
    pub fn load() -> anyhow::Result<Self> {
        let env_name = std::env::var("APP_ENV").unwrap_or_else(|_| "dev".into());
        let merged = config::Config::builder()
            .add_source(config::File::with_name("config/default").required(false))
            .add_source(config::File::with_name(&format!("config/{env_name}")).required(false))
            .add_source(config::Environment::with_prefix("APP").separator("__"))
            .build()?;
        Ok(merged.try_deserialize()?)
    }
}
```

`secrecy::Secret<T>` hides the value from `Debug`/`Display`, blocking accidental log leaks; call
`.expose_secret()` only at the point of use.

## OpenAPI (optional)

Derive `utoipa` on DTOs and handlers; serve Swagger UI at `/swagger-ui`:

```rust
#[derive(utoipa::OpenApi)]
#[openapi(
    components(schemas(customers::Customer, customers::NewCustomer)),
    paths(customers::create_customer, customers::get_customer)
)]
struct ApiDoc;

let (router, spec) = utoipa_axum::router::OpenApiRouter::with_openapi(ApiDoc::openapi())
    .routes(utoipa_axum::routes!(customers::create_customer, customers::get_customer))
    .split_for_parts();
let app = router.merge(
    utoipa_swagger_ui::SwaggerUi::new("/swagger-ui").url("/api-docs/openapi.json", spec),
);
```

## Production checklist

- Bind `0.0.0.0` in containers, `127.0.0.1` when local-only.
- `RUST_LOG=info,sqlx=warn` or the `EnvFilter` default above; JSON logs on stdout into Vector /
  Fluent Bit / Loki.
- Migrations at startup (`sqlx::migrate!`); fail fast on schema mismatch.
- The health endpoint **must hit the DB**, so load balancers see a dead pool.
- Public endpoints: `tower::limit::RateLimitLayer` or a token bucket. Bound bodies with
  `tower_http::limit::RequestBodyLimitLayer`. Brotli + gzip via `CompressionLayer`.
- Tighten CORS; never ship `CorsLayer::permissive()` to production.
- Strip sensitive headers from traces with `SetSensitiveHeadersLayer`.
- SIGTERM-driven `with_graceful_shutdown`, so deploys roll without dropped requests.
- `cargo chef` for incremental Docker builds.

## Common mistakes

1. **Outbound `reqwest` without `error_for_status()?`**: a 4xx passes as success.
2. **Handlers returning `Result<T, sqlx::Error>`**: DB details leak to clients. Always use `AppError`.
3. **Bare `Json<T>` extractor, no validation**: invalid JSON gets axum's default 422 with no defined body
   shape. Use a `ValidatedJson<T>` extractor that runs `validator` and returns `AppError`.
4. **DB connection held across a slow external `.await`**: pool exhaustion. Acquire late, release
   early.
5. **Handlers without `tracing::instrument`**: per-request span correlation is lost.
6. **No `RequestBodyLimitLayer`**: a DoS surface; axum sets no limit by default.
