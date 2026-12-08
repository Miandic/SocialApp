# Diffract — Architecture & Developer Documentation

## Содержание

1. [Общее описание проекта](#1-общее-описание-проекта)
2. [Что реализовано сейчас](#2-что-реализовано-сейчас)
3. [Что ещё не реализовано (план)](#3-что-ещё-не-реализовано-план)
4. [Временные костыли](#4-временные-костыли)
5. [Инфраструктура](#5-инфраструктура)
6. [Backend — структура](#6-backend--структура)
7. [Backend — шаблоны и паттерны](#7-backend--шаблоны-и-паттерны)
8. [Backend — глобальные взаимосвязи](#8-backend--глобальные-взаимосвязи)
9. [Frontend — структура](#9-frontend--структура)
10. [Frontend — паттерны](#10-frontend--паттерны)
11. [API Reference](#11-api-reference)
12. [База данных — схема](#12-база-данных--схема)
13. [Быстрый старт](#13-быстрый-старт)
14. [Как добавить новый модуль](#14-как-добавить-новый-модуль)
15. [План реализации E2E шифрования](#15-план-реализации-e2e-шифрования)
16. [Следующие итерации (приоритизированный список)](#16-следующие-итерации-приоритизированный-список)

---

## 1. Общее описание проекта

**Diffract** — социальная сеть с интегрированным мессенджером, ориентированная на СНГ-рынок.

| Параметр | Значение |
|---|---|
| Домен | diffract.ru |
| Стадия | MVP в разработке |
| Бэкенд | Rust, Axum 0.8, модульный монолит |
| Фронтенд | Vanilla JS + Vite (временный, под замену) |
| БД | PostgreSQL 16 |
| Кеш / PubSub | Redis 7 |
| Хранилище медиа | MinIO (S3-совместимый) |
| Поиск | Elasticsearch 8 |
| Шифрование сообщений | Шифрование для зарегистрированных устройств в веб-чате и нативный MLS-клиент. Обычный чат на тестовом стенде. |

**Архитектурное решение:** модульный монолит — все модули живут в одном процессе и бинарнике, но изолированы по директориям и слоям. При необходимости каждый модуль можно вынести в отдельный микросервис, не переписывая логику.

---

## 2. Что реализовано сейчас

### Бэкенд
- ✅ **Auth** — регистрация, логин, JWT access + refresh токены с ротацией, logout, `/me`
- ✅ **Users** — профили, follow/unfollow, списки подписчиков/подписок, счётчики
- ✅ **Posts** — создание/удаление постов, лайки, хронологическая лента (свои посты + подписки)
- ✅ **Messenger** — WebSocket real-time чат, DM и групповые чаты, история сообщений, typing indicators, read receipts
- ✅ **Ключи устройств** — регистрация устройств и восстановление истории зашифрованного веб-чата.
- ✅ **Notifications** — хранение, чтение, mark read, unread count
- ✅ **Media** — multipart upload в MinIO с валидацией типов и размера (10MB)
- ✅ **Middleware** — JWT-экстракторы `AuthUser` и `OptionalAuthUser`, единый тип ошибок

### Фронтенд (тестовый)
- ✅ Регистрация и логин
- ✅ Лента постов с лайками
- ✅ Профиль пользователя
- ✅ Чат-интерфейс: список чатов, окно переписки, создание DM
- ✅ Real-time через WebSocket (typing, новые сообщения)
- ✅ Auto-refresh JWT токенов

---

## 3. Что ещё не реализовано (план)

### Функциональность
- ❌ **Поиск** — Elasticsearch подключён к инфре, но поисковые эндпоинты и индексация не написаны
- ❌ **Алгоритмическая лента** — сейчас чистая хронология; нужен скоринг по лайкам, репостам, весу подписок
- ❌ **Репосты** — поле `repost_count` в БД есть, логика не написана
- ❌ **Медиа в постах** — поле `media_urls` есть, upload-эндпоинт есть, но интеграция между ними (прикрепить к посту) не сделана
- ❌ **Групповые чаты через UI** — API поддерживает, фронт умеет только DM
- ❌ **Push-уведомления** — нотификации создаются в БД, но не вызываются из других модулей (например, при лайке поста)
- ❌ **Верификация email** — поле `is_verified` есть, логика не написана
- ❌ **Аватары** — upload через `/api/media/upload` есть, но привязка к профилю (обновление `avatar_url`) через UI не сделана
- ❌ **Блокировки** — таблицы нет, логика нет
- ❌ **Rate limiting** — зависимость `tower-http` с feature `limit` добавлена, но middleware не подключено
- ❌ **Commentsна посты**

### Инфраструктура
- ✅ [Тестовый стенд и автодеплой](deploy/staging/README.md)
- ❌ Мониторинг / метрики

---

## 4. Временные костыли

### 🔴 Крупные — нужно заменить перед релизом

#### 1. Сообщения в обычном чате на тестовом стенде

**Где:** `frontend/src/main.js`, функция `openChat()`

```js
// КОСТЫЛЬ: текст уходит как plaintext в поле encrypted_content
sendWs({
  type: "send_message",
  chat_id: chatId,
  encrypted_content: text,   // <-- должен быть реальный шифротекст
  nonce: "test-nonce",       // <-- должен быть реальный nonce
});
```

**Проблема:** бэкенд хранит то, что пришло, не проверяя шифрование. Сервер видит содержимое сообщений.

Проект новой версии, которая добавит защиту к переписке и вложениям, описан в [разделе 15](#15-план-реализации-e2e-шифрования).

---

#### 2. WebSocket-аутентификация через query param

**Где:** `backend/src/modules/messenger/ws.rs`, `frontend/src/api.js`

```
ws://host/api/messenger/ws?token=eyJhbGc...
```

**Проблема:** токен попадает в server logs, proxy logs, browser history. Это нормально для тестирования, неприемлемо в продакшене.

**Как заменить:** после установки WS-соединения клиент первым сообщением отправляет токен (`{"type":"auth","token":"..."`}), сервер валидирует и только потом начинает обрабатывать остальные команды. Само соединение при неудаче закрывается с кодом 4001.

---

### 🟡 Средние — желательно исправить в ближайших итерациях

#### 3. Уведомления не создаются автоматически

**Где:** `backend/src/modules/notifications/repo.rs` — метод `create()` объявлен, но нигде не вызывается.

**Что должно быть:** при лайке поста → уведомить автора; при follow → уведомить пользователя; при упоминании — уведомить упомянутого.

**Как исправить:** в `PostsRepo::like()` и `UsersRepo::follow()` добавить вызов `NotificationsRepo::create()`. Либо ввести event bus внутри монолита (например, `tokio::sync::broadcast`).

#### 4. N+1 запросы в некоторых хендлерах

**Где:** `messenger/handlers.rs` — `build_chat_response()` делает отдельный SQL-запрос на каждого участника чата; `posts/handlers.rs` — `build_post_response()` делает отдельный запрос для автора каждого поста в ленте.

**Как исправить:** использовать JOIN в SQL или батчевые запросы через `WHERE id = ANY($1)`.

---

### 🟢 Мелкие — технический долг

#### 5. CORS открыт для всех

**Где:** `backend/src/main.rs`

```rust
CorsLayer::new().allow_origin(Any)  // разрешено всем
```

**Как исправить:** ограничить до `diffract.ru` и `localhost` для локальной разработки через конфиг.

#### 6. JWT подписан HS256 (симметричный)

Сейчас JWT подписывается одним секретным ключом. При масштабировании на несколько инстансов ключ нужно везде разделять. Достаточно для монолита, но при переходе на микросервисы стоит рассмотреть RS256 (асимметричный).

---

## 5. Инфраструктура

### Файлы конфигурации

| Файл | Назначение |
|---|---|
| `docker-compose.yml` | Поднимает все сервисы для локальной разработки |
| `.env` | Переменные окружения для Docker Compose (корень) |
| `backend/.env` | Переменные окружения для бэкенда (грузится через `dotenvy`) |
| `.gitignore` | Исключает `target/`, `node_modules/`, `.env`, `.claude` |

### Docker-сервисы

| Контейнер | Образ | Порты | Данные |
|---|---|---|---|
| `diffract-postgres` | postgres:16-alpine | 5432 | volume `postgres_data` |
| `diffract-redis` | redis:7-alpine | 6379 | volume `redis_data` |
| `diffract-minio` | minio/minio | 9000 (API), 9001 (UI) | volume `minio_data` |
| `diffract-elasticsearch` | elasticsearch:8.13.0 | 9200 | volume `elastic_data` |

> **Сброс данных:** `docker-compose down -v` — удаляет все volumes и пересоздаёт БД с нуля.

### Переменные окружения (backend/.env)

```
DATABASE_URL      — строка подключения к PostgreSQL
REDIS_URL         — строка подключения к Redis
S3_ENDPOINT       — URL MinIO (http://localhost:9000)
S3_BUCKET         — имя бакета (diffract-media)
S3_ACCESS_KEY     — ключ доступа MinIO
S3_SECRET_KEY     — секрет MinIO
ELASTICSEARCH_URL — URL Elasticsearch
JWT_SECRET        — секрет для подписи JWT
JWT_ACCESS_TTL_SECS  — TTL access токена (900 = 15 минут)
JWT_REFRESH_TTL_SECS — TTL refresh токена (2592000 = 30 дней)
SERVER_HOST       — хост сервера (0.0.0.0)
SERVER_PORT       — порт сервера (3000)
RUST_LOG          — уровень логов (diffract=debug,tower_http=debug)
```

---

## 6. Backend — структура

```
backend/
├── Cargo.toml                    # зависимости проекта
├── .env                          # переменные окружения
├── migrations/
│   └── 0001_init.sql             # вся схема БД (единственная миграция)
└── src/
    ├── main.rs                   # точка входа, сборка роутера, запуск сервера
    ├── config.rs                 # Config struct — парсит все env переменные
    ├── db.rs                     # создание PgPool и Redis ConnectionManager
    ├── errors.rs                 # AppError enum + IntoResponse + AppResult<T>
    ├── state.rs                  # AppState — разделяемое состояние между хендлерами
    ├── middleware/
    │   ├── mod.rs                # pub mod auth
    │   └── auth.rs               # AuthUser и OptionalAuthUser — Axum экстракторы
    └── modules/
        ├── mod.rs                # pub mod для всех модулей
        ├── auth/
        │   ├── mod.rs            # router() — регистрация маршрутов
        │   ├── models.rs         # Request/Response structs + DB row structs
        │   ├── repo.rs           # SQL-запросы к БД
        │   ├── service.rs        # бизнес-логика (хэширование, JWT генерация)
        │   └── handlers.rs       # Axum хендлеры (register, login, refresh, logout, me)
        ├── users/
        │   ├── mod.rs
        │   ├── models.rs
        │   ├── repo.rs
        │   └── handlers.rs
        ├── posts/
        │   ├── mod.rs
        │   ├── models.rs
        │   ├── repo.rs
        │   └── handlers.rs
        ├── messenger/
        │   ├── mod.rs
        │   ├── models.rs         # WsClientMessage, WsServerMessage, REST models, DB rows
        │   ├── repo.rs           # SQL-запросы (чаты, сообщения, ключи)
        │   ├── handlers.rs       # REST хендлеры (create_chat, list_chats, get_messages)
        │   ├── hub.rs            # ConnectionHub — in-memory WebSocket роутинг
        │   └── ws.rs             # WebSocket upgrade handler + обработка WS-команд
        ├── notifications/
        │   ├── mod.rs
        │   ├── models.rs
        │   ├── repo.rs
        │   └── handlers.rs
        └── media/
            ├── mod.rs
            ├── models.rs         # UploadResponse
            ├── service.rs        # S3Client создание + upload + ensure_bucket
            └── handlers.rs       # multipart upload хендлер
```

### Описание файлов корневого уровня

#### `main.rs`
Точка входа. Порядок инициализации:
1. `dotenvy::dotenv()` — загрузка `.env`
2. `tracing_subscriber` — настройка логов
3. `Config::from_env()` — парсинг конфига
4. `create_pg_pool()` + `create_redis()` — подключения к БД
5. `sqlx::migrate!()` — автоматический прогон миграций при старте
6. `MediaService::create_s3_client()` + `ensure_bucket()` — инициализация S3
7. `ConnectionHub::new()` — создание WS-хаба
8. Сборка `AppState` и `Router` через `.nest()`
9. `axum::serve()` — запуск сервера

#### `config.rs`
`Config` — простой struct с полями под каждую переменную. Загружается один раз при старте и кладётся в `AppState`. Паника при отсутствии обязательных переменных (fail-fast на старте, а не в рантайме).

#### `db.rs`
Две функции: `create_pg_pool()` (PgPoolOptions, max 20 соединений) и `create_redis()` (ConnectionManager для async Redis). Паника если не удалось подключиться — при старте лучше упасть явно.

#### `errors.rs`
`AppError` — единый enum ошибок для всего приложения. Реализует `IntoResponse`, поэтому хендлеры могут возвращать `AppResult<T>` = `Result<T, AppError>` напрямую — Axum сам сконвертирует ошибку в JSON-ответ с нужным HTTP статусом. Внутренние ошибки (Database, Internal) логируются и не раскрывают детали клиенту.

#### `state.rs`
`AppState` — клонируемая структура, которая передаётся во все хендлеры через Axum State:

```rust
pub struct AppState {
    pub db: PgPool,                          // пул PostgreSQL соединений
    pub redis: redis::aio::ConnectionManager, // пул Redis соединений
    pub config: Config,                       // конфиг приложения
    pub s3_client: S3Client,                  // клиент MinIO/S3
    pub hub: ConnectionHub,                   // WebSocket connection hub
}
```

Реализованы `FromRef<AppState>` для `PgPool` и `Config`, что позволяет Axum-экстракторам получать их напрямую из state.

#### `middleware/auth.rs`
Два Axum-экстрактора:

- **`AuthUser`** — обязательная аутентификация. Читает `Authorization: Bearer <token>`, валидирует JWT, возвращает `AppError::Unauthorized` если токен отсутствует или невалиден. Используется в любом защищённом хендлере.

- **`OptionalAuthUser(Option<AuthUser>)`** — опциональная аутентификация. Если заголовка нет — возвращает `None`. Используется там, где поведение зависит от того, залогинен ли пользователь (например, поле `is_following` в профиле).

### Описание модулей

#### `modules/auth/`

| Файл | Содержимое |
|---|---|
| `models.rs` | `RegisterRequest` (с валидацией через `#[derive(Validate)]`), `LoginRequest`, `RefreshRequest`, `AuthResponse`, `UserInfo`, `UserRow` (DB), `RefreshTokenRow` (DB) |
| `repo.rs` | `AuthRepo` — `create_user`, `find_by_login`, `find_by_id`, `store_refresh_token`, `find_refresh_token`, `delete_refresh_token`, `delete_user_refresh_tokens` |
| `service.rs` | `AuthService` — `register`, `login`, `refresh`, `logout`. Приватные хелперы: `hash_password` (Argon2), `verify_password`, `generate_token_pair`, `hash_token` (SHA-256 для хранения refresh токена) |
| `handlers.rs` | 5 хендлеров: `register`, `login`, `refresh`, `logout`, `me` |

**Логика refresh токенов:** токен не хранится в БД напрямую — хранится его SHA-256 хэш. При refresh старый токен удаляется, создаётся новый (rotation). Это защищает от компрометации БД.

#### `modules/users/`

| Файл | Содержимое |
|---|---|
| `models.rs` | `UpdateProfileRequest`, `ProfileResponse`, `UserListItem`, `PaginationParams` |
| `repo.rs` | `UsersRepo` — `find_by_username`, `update_profile`, `follow`, `unfollow`, `is_following`, `followers_count`, `following_count`, `get_followers`, `get_following` |
| `handlers.rs` | `get_profile` (с `OptionalAuthUser` для поля `is_following`), `update_profile`, `follow`, `unfollow`, `get_followers`, `get_following` |

#### `modules/posts/`

| Файл | Содержимое |
|---|---|
| `models.rs` | `CreatePostRequest`, `PostResponse`, `PostAuthor`, `PostRow` (DB), `FeedParams` |
| `repo.rs` | `PostsRepo` — `create`, `find_by_id`, `delete`, `like`, `unlike`, `is_liked`, `feed` (cursor-based по `created_at`), `user_posts` |
| `handlers.rs` | `create_post`, `get_post`, `delete_post`, `like_post`, `unlike_post`, `feed`. Хелпер `build_post_response` собирает полный ответ с автором и флагом `is_liked` |

**Лента (`feed`):** возвращает посты авторов на которых подписан пользователь + свои посты, отсортированные по `created_at DESC`. Пагинация cursor-based: передаётся `before` (datetime), возвращается следующая порция до этой метки.

#### `modules/messenger/`

Самый сложный модуль. Имеет два транспорта: REST (история, создание чатов) и WebSocket (real-time).

| Файл | Содержимое |
|---|---|
| `models.rs` | `WsClientMessage` (enum с тегом `type`), `WsServerMessage` (enum с тегом `type`), REST-модели, DB-строки |
| `repo.rs` | `MessengerRepo` — методы для чатов, участников, сообщений, E2E ключей |
| `handlers.rs` | `create_chat` (находит существующий DM перед созданием), `list_chats`, `get_messages` |
| `hub.rs` | `ConnectionHub` — хранит `HashMap<Uuid, Vec<Sender>>` (user_id → список WS-соединений). Методы: `register`, `unregister`, `send_to_user`, `send_to_users`, `is_online` |
| `ws.rs` | `ws_handler` — upgrade с JWT из query param `?token=`. После апгрейда запускает два параллельных tokio-таска: один читает из hub и шлёт в WS, другой читает из WS и диспетчеризует команды |

**WebSocket-команды клиент → сервер:**

| `type` | Параметры | Действие |
|---|---|---|
| `send_message` | `chat_id`, `encrypted_content`, `nonce`, `message_type?` | Сохраняет в БД, рассылает всем участникам чата |
| `typing` | `chat_id` | Рассылает другим участникам |
| `mark_read` | `chat_id`, `message_id` | Рассылает другим участникам |
| `upload_pre_keys` | `identity_key`, `signed_pre_key`, `signed_pre_key_signature`, `one_time_pre_keys[]` | Сохраняет key bundle в БД |
| `request_key_bundle` | `user_id` | Возвращает key bundle + один OTP-ключ (помечает использованным) |

#### `modules/notifications/`

| Файл | Содержимое |
|---|---|
| `models.rs` | `NotificationType` enum, `NotificationResponse`, `NotificationRow` (DB), `NotificationsQuery` |
| `repo.rs` | `NotificationsRepo` — `create`, `get_for_user`, `mark_read`, `mark_all_read`, `unread_count` |
| `handlers.rs` | `list`, `mark_read`, `mark_all_read`, `unread_count` |

#### `modules/media/`

| Файл | Содержимое |
|---|---|
| `models.rs` | `UploadResponse { url, key }` |
| `service.rs` | `MediaService::create_s3_client()` — создаёт S3Client с `force_path_style(true)` (обязательно для MinIO). `upload()` — генерирует уникальный ключ `uploads/{uuid}/{uuid}.ext`, загружает через `put_object`. `ensure_bucket()` — создаёт бакет если не существует |
| `handlers.rs` | `upload` — multipart хендлер. Проверяет MIME-тип (jpeg/png/gif/webp/mp4/webm) и размер (max 10MB). Возвращает массив `UploadResponse` |

---

## 7. Backend — шаблоны и паттерны

### Структура модуля (повторяется в каждом модуле)

```
modules/<name>/
├── mod.rs       — router() + pub mod декларации
├── models.rs    — все типы данных модуля
├── repo.rs      — SQL-запросы (unit struct + impl)
├── service.rs   — бизнес-логика (опционально, если логика сложная)
└── handlers.rs  — Axum хендлеры
```

### Шаблон хендлера с аутентификацией

```rust
pub async fn my_handler(
    State(state): State<AppState>,  // доступ к БД, конфигу, S3, хабу
    user: AuthUser,                 // обязательный JWT (401 если нет)
    Json(req): Json<MyRequest>,     // тело запроса
) -> AppResult<Json<MyResponse>> {
    req.validate()
        .map_err(|e| AppError::Validation(e.to_string()))?;

    let result = MyRepo::do_something(&state.db, user.user_id, &req).await?;
    Ok(Json(result))
}
```

### Шаблон хендлера с опциональной аутентификацией

```rust
pub async fn my_handler(
    State(state): State<AppState>,
    OptionalAuthUser(auth): OptionalAuthUser,  // None если не залогинен
    Path(id): Path<Uuid>,
) -> AppResult<Json<MyResponse>> {
    let viewer_id = auth.map(|u| u.user_id);
    // ...
}
```

### Шаблон repo-метода

```rust
pub struct MyRepo;  // unit struct — все методы статические

impl MyRepo {
    pub async fn find(pool: &PgPool, id: Uuid) -> AppResult<Option<MyRow>> {
        let row = sqlx::query_as::<_, MyRow>("SELECT * FROM my_table WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?;  // ? конвертирует sqlx::Error -> AppError::Database
        Ok(row)
    }
}
```

### Шаблон cursor-based пагинации (посты, сообщения)

```rust
// Запрос принимает `before: Option<DateTime<Utc>>` и `limit`
// Первая страница: before = None → берём NOW()
// Следующая страница: before = last_item.created_at
SELECT * FROM posts
WHERE created_at < $1   -- $1 = before (или NOW())
ORDER BY created_at DESC
LIMIT $2
```

### Обработка конфликтов в repo

```rust
.map_err(|e| match &e {
    sqlx::Error::Database(db_err)
        if db_err.constraint() == Some("users_username_key") =>
        AppError::Conflict("Username already taken".into()),
    _ => AppError::Database(e),
})
```

### Транзакция (пример — лайк поста)

```rust
let mut tx = pool.begin().await?;
// ... несколько операций через &mut *tx
tx.commit().await?;
```

### Шаблон router в mod.rs

```rust
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/path", get(handlers::my_get))
        .route("/path", post(handlers::my_post))
        .route("/path/{id}", delete(handlers::my_delete))
}
```

---

## 8. Backend — глобальные взаимосвязи

```
main.rs
  │
  ├── Config (из .env)
  │
  ├── AppState ──────────────────────────────────────────────────────┐
  │   ├── db: PgPool          ← все Repo-методы принимают &PgPool   │
  │   ├── redis: ConnMgr      ← пока не используется в логике        │
  │   ├── config: Config      ← JWT секрет, бакет, TTL              │
  │   ├── s3_client           ← MediaService::upload()               │
  │   └── hub: ConnectionHub  ← ws.rs: send_to_users()              │
  │                                                                   │
  └── Router                                                         │
      ├── /api/auth      → modules::auth::router()                   │
      ├── /api/users     → modules::users::router()                  │
      ├── /api/posts     → modules::posts::router()                  │
      ├── /api/messenger → modules::messenger::router()              │
      │     ├── REST: handlers.rs                                     │
      │     └── WS:   ws.rs ──→ hub.rs ──→ WsServerMessage          │
      ├── /api/notifications → modules::notifications::router()      │
      └── /api/media     → modules::media::router()                  │
                                                                      │
middleware/auth.rs ← AuthUser, OptionalAuthUser (используются в handlers ─┘
errors.rs          ← AppError, AppResult<T> (используются везде)
```

**Поток запроса:**
```
HTTP Request
  → Tower middleware (CORS, трейсинг)
  → Axum роутер → нужный хендлер
  → Экстракторы (State, AuthUser, Json, Path, Query)
  → Handler → вызов Service или Repo
  → Repo → sqlx → PostgreSQL
  → AppResult<Json<T>> или AppError
  → IntoResponse → HTTP Response
```

**Поток WebSocket-сообщения:**
```
Browser WS → ws_handler (upgrade + JWT валидация)
  → handle_socket (два tokio::spawn)
  → Recv task: handle_client_message()
      → MessengerRepo::store_message() → PostgreSQL
      → MessengerRepo::get_chat_members() → PostgreSQL
      → hub.send_to_users([member_ids], WsServerMessage)
  → Send task: hub_rx.recv() → ws sender
      → Browser WS (все вкладки пользователя)
```

---

## 9. Frontend — структура

```
frontend/
├── package.json      # зависимости: только vite
├── vite.config.js    # proxy /api/* → localhost:3000
├── index.html        # единственная HTML-страница, подключает main.js и style.css
└── src/
    ├── main.js       # весь JS-код: роутер, рендеринг страниц, WS-логика
    ├── api.js        # API-клиент: все fetch-вызовы к бэкенду
    └── style.css     # все стили
```

### `vite.config.js`
Настроен proxy: все запросы `/api/*` перенаправляются на `http://localhost:3000`, WS `/api/messenger/ws` — на `ws://localhost:3000`. Это позволяет фронту работать на порту 5173 без CORS-проблем в разработке.

### `api.js`
Центральный модуль для всех HTTP-запросов. Экспортирует именованные объекты по доменам:

```
auth      — register, login, logout, me, setTokens, clearTokens, getToken, isLoggedIn
users     — profile, updateProfile, follow, unfollow, followers, following
posts     — create, get, delete, like, unlike, feed
messenger — createChat, listChats, getMessages, connectWs
notifications — list, markRead, markAllRead, unreadCount
```

**Автоматический refresh:** если запрос вернул 401, `request()` автоматически пробует `tryRefresh()`. Если refresh успешен — повторяет оригинальный запрос. Если нет — очищает токены и диспатчит событие `auth:logout`.

**Хранение токенов:** `localStorage` (`access_token`, `refresh_token`).

### `main.js`

Организован как минимальный SPA без фреймворка:

**Глобальное состояние:**
```js
let currentUser = null;   // кешированный результат /auth/me
let ws = null;            // текущее WS-соединение
let currentChatId = null; // открытый чат
```

**Роутер:**
```js
const routes = { login, register, feed, profile, chats };
function navigate(page, params = {}) { ... }
```

**WS-менеджмент:** `connectWs()` / `disconnectWs()` / `sendWs()`. После дисконнекта — автоматический реконнект через 3 секунды (пока пользователь залогинен).

**Страницы:**
| Функция | Что рендерит |
|---|---|
| `renderLogin()` | Форма входа |
| `renderRegister()` | Форма регистрации |
| `renderFeed()` | Форма поста + лента + лайки |
| `renderProfile()` | Профиль текущего пользователя |
| `renderChats()` | Двухколоночный layout: список чатов + окно переписки |

**Чат-функции:**
| Функция | Назначение |
|---|---|
| `loadChatList()` | Загружает и рендерит список чатов в сайдбаре |
| `openChat(chatId)` | Открывает чат: загружает историю, вешает обработчики отправки и typing |
| `renderMessage(msg)` | HTML одного сообщения (своё/чужое по `sender_id === currentUser.id`) |
| `appendMessage(msg)` | Добавляет сообщение в конец при получении через WS |
| `showNewChatDialog()` | Модальное окно для создания DM по username |
| `handleWsMessage(msg)` | Диспетчер входящих WS-сообщений по полю `type` |

### `style.css`

CSS-переменные в `:root`:
```css
--bg, --surface, --border   — фон и поверхности
--text, --text-muted         — цвета текста
--accent, --accent-hover     — основной цвет (#6366f1 — indigo)
--danger, --success          — семантические цвета
--radius                     — радиус скругления (8px)
```

**Ключевые классы:**
| Класс | Назначение |
|---|---|
| `.card` | Карточка с `var(--surface)` фоном и бордером |
| `.btn`, `.btn-sm`, `.btn-outline`, `.btn-danger` | Кнопки |
| `.form-group` | Обёртка поля формы (label + input) |
| `.error-msg` | Красный текст ошибки |
| `.chat-layout` | CSS Grid: 280px сайдбар + 1fr область сообщений |
| `.chat-item`, `.chat-item-active` | Элемент списка чатов |
| `.message`, `.message-mine`, `.message-theirs` | Обёртка сообщения |
| `.bubble-mine`, `.bubble-theirs` | Бабл сообщения (фиолетовый / тёмный) |
| `.new-chat-dialog`, `.new-chat-overlay` | Модальное окно |

---

## 10. Frontend — паттерны

### Шаблон страницы

```js
function renderMyPage(container) {
  container.innerHTML = `...HTML...`;

  // Навешиваем обработчики после рендера
  document.getElementById("my-btn").onclick = async () => {
    try {
      const data = await someApiCall();
      // обновить UI
    } catch (err) {
      document.getElementById("error").textContent = err.message || "Error";
    }
  };
}
```

### Шаблон API-вызова

```js
try {
  const result = await api.someMethod(payload);
  // успех
} catch (err) {
  // err — это объект { error: string, message: string } от бэкенда
  showError(err.message || "Something went wrong");
}
```

### Шаблон отправки WS-сообщения

```js
sendWs({
  type: "send_message",    // совпадает с WsClientMessage variant в snake_case
  chat_id: "uuid",
  encrypted_content: "...",
  nonce: "...",
});
```

### Экранирование HTML

Всегда используй `escapeHtml()` перед вставкой пользовательских данных в innerHTML:

```js
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
```

---

## 11. API Reference

Все эндпоинты с префиксом `/api`. Авторизованные требуют заголовок `Authorization: Bearer <access_token>`.

### Auth

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| POST | `/auth/register` | — | `{username, email, password, display_name?}` | `AuthResponse` |
| POST | `/auth/login` | — | `{login, password}` | `AuthResponse` |
| POST | `/auth/refresh` | — | `{refresh_token}` | `AuthResponse` |
| POST | `/auth/logout` | ✓ | — | `{message}`, отзыв всех refresh-токенов аккаунта |
| POST | `/auth/logout/session` | refresh-токен | `{refresh_token}` | `{message}`, отзыв текущего refresh-токена |
| GET | `/auth/me` | ✓ | — | `UserInfo` |

`AuthResponse`: `{access_token, refresh_token, user: UserInfo}`

### Users

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| GET | `/users/{username}` | optional | — | `ProfileResponse` |
| PATCH | `/users/profile` | ✓ | `{display_name?, bio?, avatar_url?}` | `ProfileResponse` |
| POST | `/users/{username}/follow` | ✓ | — | `{message}` |
| DELETE | `/users/{username}/follow` | ✓ | — | `{message}` |
| GET | `/users/{username}/followers` | — | `?offset&limit` | `UserListItem[]` |
| GET | `/users/{username}/following` | — | `?offset&limit` | `UserListItem[]` |

### Posts

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| POST | `/posts` | ✓ | `{content, media_urls?}` | `PostResponse` |
| GET | `/posts/feed` | ✓ | `?before&limit` | `PostResponse[]` |
| GET | `/posts/{id}` | — | — | `PostResponse` |
| DELETE | `/posts/{id}` | ✓ | — | `{message}` |
| POST | `/posts/{id}/like` | ✓ | — | `{message}` |
| DELETE | `/posts/{id}/like` | ✓ | — | `{message}` |

### Messenger

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| GET | `/messenger/ws` | query `?token=` | WS upgrade | WebSocket |
| POST | `/messenger/chats` | ✓ | `{member_ids[], name?, is_group?}` | `ChatResponse` |
| GET | `/messenger/chats` | ✓ | — | `ChatResponse[]` |
| GET | `/messenger/chats/{id}/messages` | ✓ | `?before&limit` | `MessageResponse[]` |

### Notifications

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| GET | `/notifications` | ✓ | `?offset&limit&unread_only` | `NotificationResponse[]` |
| GET | `/notifications/unread-count` | ✓ | — | `{count}` |
| PATCH | `/notifications/read-all` | ✓ | — | `{message}` |
| PATCH | `/notifications/{id}/read` | ✓ | — | `{message}` |

### Media

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| POST | `/media/upload` | ✓ | multipart/form-data | `UploadResponse[]` |

`UploadResponse`: `{url, key}` — `url` для отображения, `key` для хранения в БД.

### Формат ошибок

Все ошибки возвращаются в едином формате:

```json
{
  "error": "not_found",
  "message": "User not found"
}
```

| `error` | HTTP статус |
|---|---|
| `bad_request` | 400 |
| `unauthorized` | 401 |
| `forbidden` | 403 |
| `not_found` | 404 |
| `conflict` | 409 |
| `validation_error` | 422 |
| `internal_error` / `database_error` | 500 |

---

## 12. База данных — схема

```
users
  id UUID PK
  username VARCHAR(30) UNIQUE
  email VARCHAR(255) UNIQUE
  password_hash TEXT
  display_name VARCHAR(100)
  bio TEXT
  avatar_url TEXT
  is_verified BOOLEAN
  created_at, updated_at TIMESTAMPTZ

follows
  follower_id UUID FK→users
  following_id UUID FK→users
  created_at TIMESTAMPTZ
  PK(follower_id, following_id)

posts
  id UUID PK
  author_id UUID FK→users
  content TEXT
  media_urls TEXT[]
  like_count INT
  repost_count INT
  created_at, updated_at TIMESTAMPTZ

post_likes
  user_id UUID FK→users
  post_id UUID FK→posts
  created_at TIMESTAMPTZ
  PK(user_id, post_id)

chats
  id UUID PK
  name VARCHAR(100)       -- NULL для DM
  is_group BOOLEAN
  created_at TIMESTAMPTZ

chat_members
  chat_id UUID FK→chats
  user_id UUID FK→users
  role VARCHAR(20)        -- 'admin' | 'member'
  joined_at TIMESTAMPTZ
  PK(chat_id, user_id)

messages
  id UUID PK
  chat_id UUID FK→chats
  sender_id UUID FK→users
  encrypted_content TEXT  -- ciphertext (пока plaintext, см. костыли)
  nonce TEXT              -- nonce для шифра
  message_type VARCHAR(20)  -- 'text' | 'media' | 'system'
  created_at TIMESTAMPTZ

user_key_bundles          -- Заготовка для постоянных открытых ключей
  user_id UUID PK FK→users
  identity_key TEXT
  signed_pre_key TEXT
  signed_pre_key_signature TEXT
  updated_at TIMESTAMPTZ

one_time_pre_keys         -- Заготовка для одноразовых открытых ключей
  id UUID PK
  user_id UUID FK→users
  key_data TEXT
  used BOOLEAN
  INDEX(user_id, used) WHERE used = FALSE

notifications
  id UUID PK
  user_id UUID FK→users
  notification_type VARCHAR(30)
  data JSONB
  is_read BOOLEAN
  created_at TIMESTAMPTZ

refresh_tokens
  id UUID PK
  user_id UUID FK→users
  token_hash TEXT         -- SHA-256 от токена
  expires_at TIMESTAMPTZ
  created_at TIMESTAMPTZ

---

## 13. Быстрый старт

### Требования

- [Rust](https://rustup.rs/) (stable, 1.75+)
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- [Node.js](https://nodejs.org/) 18+
- [sqlx-cli](https://github.com/launchbadge/sqlx/tree/main/sqlx-cli) (опционально, для ручных миграций)

```bash
cargo install sqlx-cli --no-default-features --features rustls,postgres
```

### Первый запуск

```bash
# 1. Клонировать репозиторий
git clone <repo-url>
cd SocialApp

# 2. Поднять инфраструктуру (PostgreSQL, Redis, MinIO, Elasticsearch)
docker-compose up -d

# Убедиться что всё запустилось:
docker-compose ps

# 3. Запустить бэкенд (миграции применяются автоматически при старте)
cd backend
cargo run

# В соседнем терминале — фронтенд
cd frontend
npm install
npm run dev
```

Приложение доступно по адресам:
- Фронтенд: http://localhost:5173
- Бэкенд API: http://localhost:3000/api
- MinIO UI: http://localhost:9001 (логин: diffract_admin / diffract_secret)
- Elasticsearch: http://localhost:9200

### Сброс базы данных

Если нужно полностью пересоздать БД (например, после смены credentials или при конфликте миграций):

```bash
docker-compose down -v   # -v удаляет все Docker volumes
docker-compose up -d
```

### Тестирование чата с двумя аккаунтами

1. Открыть http://localhost:5173 в обычном окне браузера → зарегистрировать `user1`
2. Открыть http://localhost:5173 в режиме инкогнито → зарегистрировать `user2`
3. В любом окне: **Chats → + New** → ввести username второго пользователя
4. Писать сообщения — они появляются в реальном времени в обоих окнах

### Автоматические сценарии Playwright

Для прогона нужен Node.js 20 или новее и запущенный бэкенд с отдельной тестовой PostgreSQL, Redis и S3-совместимым бакетом. Тесты создают случайные аккаунты, чаты и объекты в этих хранилищах. Команды запускаются из каталога `frontend`.

```bash
npm ci
npx playwright install chromium
npm run test:e2e
```

Playwright сам запускает Vite на `127.0.0.1:4175` и копирует ресурсы эмодзи. По умолчанию Vite использует API на `127.0.0.1:3000`. Для другого адреса задать `DIFFRACT_API_ORIGIN`. При использовании уже запущенного фронтенда задать `E2E_BASE_URL` и заранее подготовить на нём ресурсы эмодзи. Установленный Chrome или Edge можно выбрать через `E2E_BROWSER_CHANNEL=chrome` или `E2E_BROWSER_CHANNEL=msedge`.

| Сценарий | Что проверяется |
|---|---|
| Личный чат и история | Создание одного чата на пару, доставка многострочного текста, история по страницам, непрочитанные и прочитанные сообщения, индикатор набора, копирование и удаление. |
| Групповой чат | Валидация имени и состава, чипы участников, доставка группе, история после перезагрузки и отсутствие чата у постороннего аккаунта. |
| Аккаунт и устройства | Регистрация, вход, выход, продление сессии, смена аккаунта, доставка в независимые браузерные профили и синхронизация после повторного входа. |
| Отображение и управление | Форматирование, волна, радуга, печатная машинка и эмодзи. Превью и удаление до отправки, одиночное фото, галерея, видео со звуком и без звука, управление просмотрщиком и скачивание исходных байтов. |
| Гонки интерфейса и узкий экран | История при задержке ответа, новые события во время загрузки, переключение чатов и доступность элементов управления в узком окне. |
| Социальные функции | Редактирование профиля, подписка, лента, открытие, лайк и удаление поста. |

Проверки используют реальный API и WebSocket. Тестовые WebM содержат короткие синтетические ролики VP8, один из них с тестовым тоном Opus. Трассы и снимки экрана падающих тестов пишутся в `frontend/test-results`. Для запуска сценария можно передать фильтр `npm run test:e2e -- -g "group"`.

### Полезные команды

```bash
# Посмотреть логи конкретного контейнера
docker-compose logs -f postgres
docker-compose logs -f elasticsearch

# Подключиться к PostgreSQL напрямую
docker exec -it diffract-postgres psql -U diffract -d diffract

# Применить миграции вручную (если нужно без перезапуска)
cd backend
sqlx migrate run

# Создать новую миграцию
sqlx migrate add <name>

# Сборка в релизном режиме
cargo build --release
```

---

## 14. Как добавить новый модуль

Пример: добавляем модуль `comments` (комментарии к постам).

### Шаг 1 — Создать файлы модуля

```bash
mkdir backend/src/modules/comments
touch backend/src/modules/comments/{mod.rs,models.rs,repo.rs,handlers.rs}
```

### Шаг 2 — `models.rs`

Определить все типы: Request, Response, DB Row.

```rust
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

// Запрос от клиента
#[derive(Debug, Deserialize, Validate)]
pub struct CreateCommentRequest {
    #[validate(length(min = 1, max = 1000))]
    pub content: String,
}

// Ответ клиенту
#[derive(Debug, Serialize)]
pub struct CommentResponse {
    pub id: Uuid,
    pub post_id: Uuid,
    pub author_username: String,
    pub content: String,
    pub created_at: DateTime<Utc>,
}

// Строка из БД (sqlx::FromRow)
#[derive(Debug, sqlx::FromRow)]
pub struct CommentRow {
    pub id: Uuid,
    pub post_id: Uuid,
    pub author_id: Uuid,
    pub content: String,
    pub created_at: DateTime<Utc>,
}
```

### Шаг 3 — `repo.rs`

Только SQL, никакой бизнес-логики.

```rust
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::AppResult;
use super::models::CommentRow;

pub struct CommentsRepo;

impl CommentsRepo {
    pub async fn create(
        pool: &PgPool,
        post_id: Uuid,
        author_id: Uuid,
        content: &str,
    ) -> AppResult<CommentRow> {
        let row = sqlx::query_as::<_, CommentRow>(
            r#"
            INSERT INTO comments (post_id, author_id, content)
            VALUES ($1, $2, $3)
            RETURNING *
            "#,
        )
        .bind(post_id)
        .bind(author_id)
        .bind(content)
        .fetch_one(pool)
        .await?;
        Ok(row)
    }

    pub async fn get_for_post(
        pool: &PgPool,
        post_id: Uuid,
        limit: i64,
        offset: i64,
    ) -> AppResult<Vec<CommentRow>> {
        let rows = sqlx::query_as::<_, CommentRow>(
            "SELECT * FROM comments WHERE post_id = $1 ORDER BY created_at ASC LIMIT $2 OFFSET $3",
        )
        .bind(post_id)
        .bind(limit)
        .bind(offset)
        .fetch_all(pool)
        .await?;
        Ok(rows)
    }
}
```

### Шаг 4 — `handlers.rs`

```rust
use axum::{extract::{Path, State}, Json};
use uuid::Uuid;
use validator::Validate;

use crate::errors::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::state::AppState;

use super::models::{CommentResponse, CreateCommentRequest};
use super::repo::CommentsRepo;

pub async fn create_comment(
    State(state): State<AppState>,
    user: AuthUser,
    Path(post_id): Path<Uuid>,
    Json(req): Json<CreateCommentRequest>,
) -> AppResult<Json<CommentResponse>> {
    req.validate()
        .map_err(|e| AppError::Validation(e.to_string()))?;

    let row = CommentsRepo::create(&state.db, post_id, user.user_id, &req.content).await?;

    // Подтянуть username для ответа
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1")
        .bind(user.user_id)
        .fetch_one(&state.db)
        .await?;

    Ok(Json(CommentResponse {
        id: row.id,
        post_id: row.post_id,
        author_username: username,
        content: row.content,
        created_at: row.created_at,
    }))
}
```

### Шаг 5 — `mod.rs`

```rust
pub mod handlers;
pub mod models;
pub mod repo;

use axum::{routing::{get, post}, Router};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/posts/{post_id}/comments", post(handlers::create_comment))
        .route("/posts/{post_id}/comments", get(handlers::list_comments))
}
```

### Шаг 6 — Подключить в `modules/mod.rs`

```rust
pub mod auth;
pub mod comments;  // добавить
pub mod media;
// ...
```

### Шаг 7 — Подключить роутер в `main.rs`

```rust
let app = Router::new()
    // ... существующие маршруты ...
    .nest("/api", modules::comments::router())  // добавить
    .with_state(state);
```

### Шаг 8 — Добавить миграцию

```bash
cd backend
sqlx migrate add add_comments_table
```

В созданном файле `migrations/YYYYMMDDHHMMSS_add_comments_table.sql`:

```sql
CREATE TABLE comments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_comments_post ON comments (post_id, created_at ASC);
```

Миграция применится автоматически при следующем `cargo run`.

---

## 15. План реализации E2E шифрования

### Нативный MLS-клиент

Нативный клиент `secure-client` использует OpenMLS 0.9 и Rust-интерфейс egui. Он подключается к тому же аккаунту Diffract и ведёт отдельный журнал `/api/e2e/v1`. Доступны личные и групповые текстовые чаты с фиксированным составом, ручная проверка контактов по кодам, локальная история, доставка после офлайна и шифрование файлов до 8 МиБ. Если оба участника одновременно начнут личный чат, они попадут в одну проверенную MLS-группу. Сохранение файла проверяет каждый блок и конечный тег. Сервер получает только MLS-шифротекст, зашифрованные файлы и метаданные доставки. Названия файлов и их ключи передаются внутри MLS-сообщений. Закрытые ключи устройств хранятся локально. Отдельный приватный S3-бакет создаётся при первой загрузке.

Бэкенд запускается как в разделе 13. Для локального клиента запустите команду из корня проекта.

```bash
cargo run --locked --manifest-path secure-client/Cargo.toml
```

Войдите на двух установках под разными аккаунтами. Каждый клиент создаст локальные ключи и опубликует открытые данные. Обменяйтесь кодами через независимый канал, подтвердите другого участника в каждом клиенте и примите приглашение в защищённый чат. Для группы каждый участник подтверждает остальные идентичности.

Миграции `0003`–`0006` добавляют таблицы MLS. Миграция `0002_e2ee_devices.sql` по-прежнему описывает таблицы прежнего механизма шифрования веб-чата и его историю.

Веб-чат по умолчанию использует прежнее шифрование для зарегистрированных устройств. На тестовом стенде и в браузерных тестах `PLAIN_WEB_CHAT=true` включает обычный чат. Настройка веб-чата не влияет на нативный MLS-клиент.

#### Привязка второго устройства

1. На управляющем устройстве откройте **Devices** и нажмите **Link a device**. Клиент покажет QR и код для копирования. Срок действия кода — 10 минут. Передайте его напрямую на своё новое устройство.
2. На новом устройстве отметьте **Sign in as an additional device**, войдите в тот же аккаунт, введите имя устройства и вставьте код. Нажмите **Request approval**. QR содержит тот же текст для ввода через доверенный локальный считыватель.
3. Сравните отпечаток ключа на обоих экранах и нажмите **Approve device** на управляющем устройстве. После проверки подписи второе устройство покажет **Linked**. При повторном входе выберите режим дополнительного устройства, чтобы открыть его локальный профиль.

Оба клиента сохраняют одобрение локально. Управляющее устройство публикует отдельную подписанную ревизию с открытым ключом второго устройства. Имя устройства передаётся только внутри зашифрованного обмена привязки. После того как новый клиент опубликовал одноразовые `KeyPackage`, управляющий клиент автоматически добавляет его в свои открытые защищённые чаты, когда оба клиента синхронизируются.

Сервер в одной транзакции фиксирует подписанный Commit, расходует `KeyPackage`, обновляет эпоху журнала и сохраняет Welcome. Клиенты проверяют автора, одно включение устройства его аккаунта, обновление ключевого пути и состав дерева MLS. Новое устройство начинает историю с момента вступления и может читать и отправлять последующие сообщения и файлы. Сообщения, ожидавшие отправки при смене эпохи, шифруются заново. Получение истории предыдущих эпох потребует отдельного переноса.

На аккаунт поддерживается одно дополнительное устройство. Создание чатов и принятие исходных приглашений выполняются на управляющем устройстве. Для чатов с дополнительными устройствами требуется обновлённый нативный клиент у всех участников. Добавление и исключение аккаунтов, отзыв устройств, периодическое обновление ключей, перенос истории и резервный архив остаются следующими этапами.

Клиент отображает обычный текст, а вложения предлагает сохранять вручную. Форматирование, анимации и просмотр медиа доступны в обычном веб-чате. Доставка использует опрос журнала. Релиз для недоверенного веб-хостинга требует независимой поставки и подписи устанавливаемого клиента. Сборка для разработки сама по себе такой подписи не имеет.

Команда проверки использует отдельный локальный стенд и тестовые аккаунты.

```powershell
$env:DIFFRACT_MLS_TEST_URL = "http://127.0.0.1:3000"
cargo test --locked --manifest-path secure-client/Cargo.toml -- --include-ignored
```

### 15.1. Граница защиты

**Цель.** Текст личных и групповых чатов, вложения, превью и резервные копии читаются только на устройствах, которым пользователи предоставили доступ. Перехват трафика и полный доступ к Axum, PostgreSQL, Redis, MinIO, журналам, почте восстановления и веб-деплою не должны давать ключей или возможность незаметно добавить серверное устройство к проверенной переписке.

| В области защиты | Что остаётся доступно сервису |
|---|---|
| Текст, ответы, правки, реакции, подтверждения прочтения и названия приватных групп | Идентификаторы аккаунтов, устройств, маршрутов и получателей, время, IP-адреса, размеры объектов и факт активности |
| Байты и имена файлов, MIME, миниатюры, архивы | Зашифрованные объекты, их размеры, факт загрузки и скачивания |
| Ключи устройств и состояние чатов | Публичные ключи, подписанные списки устройств и пакеты MLS для вступления |

Лента, публичные профили и посты работают по прежней серверной модели. Закрытые поля вне переписки потребуют собственной схемы защиты. E2E не защищает от уже заражённого устройства, скриншотов получателя и раскрытия ключа резервной копии. Захваченный сервис может задерживать сообщения, отключать доставку, скрывать отзыв устройства или разным участникам показывать разные ветки истории. Защита от доступа через украденное устройство после отзыва начинается у конкретного отправителя, когда его клиент увидел отзыв и применил исключение из группы.

**Клиент для защищённых чатов — устанавливаемый, с проверяемой подписью.** Для первого десктопного клиента можно переиспользовать интерфейс в Tauri и держать криптографию в локальном Rust-процессе. Интерфейс, обработчики сообщений и ресурсы входят в пакет. Сборка, подпись и цепочка обновлений отделены от инфраструктуры Diffract. Для первой установки пользователь получает пакет из доверенного магазина с проверенным издателем или из отдельного канала с независимо подтверждённым ключом издателя. Клиент проверяет подпись до установки и отклоняет откат на более старую версию. Обновляющий ключ хранится за пределами API, веб-хостинга и их CI-учёток. Окно чата не загружает удалённый HTML или код. Текст и форматирование выводятся через ограниченный набор безопасных элементов, файлы не открываются автоматически, сторонние ссылки и картинки не загружаются фоном. Обычная страница Vite годится для прототипа. При захвате её хостинга злоумышленник может заменить JavaScript и прочитать текст в браузере. [Подпись обновлений Tauri](https://v2.tauri.app/plugin/updater/#signing-updates) · [Модель подписанных обновлений TUF](https://theupdateframework.io/docs/metadata/)

### 15.2. Протокол и ключи

Личный чат и группа используют **MLS 1.0, RFC 9420**, по одному листу дерева MLS на устройство. Личный чат ограничен двумя проверенными криптографическими идентичностями аккаунтов, у каждого может быть несколько устройств. В Rust-клиенте используется OpenMLS с поддерживаемым криптопровайдером и набором `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`. Библиотека выполняет HPKE, подписи MLS, смену эпох и вывод ключей сообщений. Точное состояние предыдущих эпох хранится только в пределах окна доставки, после чего удаляется. После компрометации устройства защита будущих сообщений восстанавливается после чистого обновления ключей или исключения захваченного листа. Для этого атакующий должен утратить доступ к устройству. Если раскрыт ключ подписи, его также надо отозвать и заменить. Уже скопированные ключи и текст это обновление не возвращает под защиту. [MLS, RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html) · [Архитектура MLS, RFC 9750](https://www.rfc-editor.org/rfc/rfc9750.html) · [OpenMLS](https://book.openmls.tech/introduction.html)

| Материал | Где создаётся и хранится |
|---|---|
| Публичный якорь идентичности аккаунта | Первый ключ управления создаётся клиентом. Его публичная часть привязана к идентификатору аккаунта и закрепляется у контактов. Пользовательское имя служит для поиска. |
| Закрытый ключ управления устройствами | На одном назначенном управляющем устройстве. Подписывает список устройств и передачу полномочий. Отделён от ключа подписи сообщений. |
| Ключ подписи устройства, ключи для `KeyPackage` и состояние MLS | Отдельный набор на устройстве. Закрытая часть в локальном зашифрованном хранилище, ключ хранилища защищается средствами ОС. Состояние MLS исключено из системного облачного бэкапа, синхронизации и миграции профиля. При утрате или откате локального состояния создаётся свежий лист, старая копия не возобновляет отправку. |
| Ключ файла или архива | Случайные 256 бит на каждый объект. Ключ вложения находится внутри сообщения MLS, ключ резервного архива дополнительно зашифрован отдельным ключом восстановления. |
| JWT и WS-билет | Авторизуют действия в API и получение очереди. Серверный сеанс сам по себе не подтверждает криптографическую идентичность или новое устройство. |

Реестр устройств подписывается текущим ключом управления. Запись включает версию формата, идентификатор аккаунта, якорь идентичности, монотонный номер ревизии, хеш предыдущей записи, открытый ключ управления и полный список активных устройств с их открытыми ключами подписи MLS. Передача полномочий подписывается старым ключом, принятие и доказательство владения — новым. Хеши считаются по каноническому представлению данных с SHA-256. Для подписей вне MLS использовать `COSE_Sign1` с Ed25519 в защищённом заголовке и детерминированным CBOR. Каждый тип подписанных данных имеет собственное имя контекста и версию. Дубликаты полей, неизвестные обязательные поля, несовпадение аккаунта и неверная цепочка переходов отклоняются. Клиент хранит последнюю проверенную ревизию и её хеш. Более ранняя ревизия не может заменить текущую, два разных состояния под одним номером блокируют операции со списком устройств. [Детерминированный CBOR](https://www.rfc-editor.org/rfc/rfc8949.html#section-4.2) · [COSE](https://www.rfc-editor.org/rfc/rfc9052.html#section-4.2) · [Ed25519 для COSE](https://www.rfc-editor.org/rfc/rfc9864.html#section-2.2)

`BasicCredential` MLS связывает аккаунт, якорь и `device_id`. Клиент сам сверяет подписывающий ключ листа с авторизованным устройством в подписанном реестре. Проверка выполняется для пакета вступления, содержимого `Welcome`, новых листьев, смены идентичности листа и полномочий автора операции. Версия реестра, использованная при принятии операции, сохраняется для дальнейшей проверки истории. Подпись пакета MLS подтверждает владение ключом, а привязку ключа к конкретному пользователю обеспечивает эта отдельная проверка. [Проверка учётных данных OpenMLS](https://book.openmls.tech/user_manual/credential_validation.html)

### 15.3. Регистрация, контакт и дополнительное устройство

1. **Первый запуск.** После входа совместимый клиент создаёт якорь, ключ подписи устройства и реестр первой ревизии. Клиент публикует только открытые материалы. Далее он создаёт запас одноразовых `KeyPackage`, пополняет его при синхронизации, очищает просроченные пакеты после окна получения `Welcome`. Сервер выдаёт один пакет атомарно и никогда не выдаёт тот же пакет второй раз, даже если создание чата оборвалось. При исчерпании запаса клиент ждёт новый пакет и сохраняет черновик. Устройство уже существующего чата продолжает получать сообщения при пустом запасе пакетов. [Пакеты вступления MLS](https://www.rfc-editor.org/rfc/rfc9420.html#section-10)
2. **Первый личный контакт.** До отправки или открытия переписки человек сравнивает код безопасности по независимому каналу или сканирует QR, показанный собеседником. Код связывает два аккаунта и их якоря. Сведения из каталога сначала являются кандидатами. Подтверждение сохраняется на устройстве, дальше переписка идёт без повторных вопросов. Подписанная смена управляющего ключа сохраняет тот же якорь. Неожиданная замена якоря включает блокировку отправки, черновики сохраняются. Код проверяется заново. Для будущего автоматического подтверждения потребуется каталог прозрачности с независимой проверкой, защитой от подмены начальной привязки и согласованной историей. Каталог на тех же скомпрометированных серверах сам по себе эту границу не переносит. [Ручная проверка и прозрачность ключей в Signal](https://support.signal.org/hc/en-us/articles/10223569377562-Automatic-Key-Verification)
3. **Привязка второго устройства.** Управляющее устройство показывает одноразовый QR с независимым случайным секретом 256 бит, идентификатором сеанса, аккаунтом и отпечатком якоря. По API передаётся только идентификатор сеанса и зашифрованные пакеты. Для двух направлений HKDF-SHA-256 выводит разные ключи XChaCha20-Poly1305 из QR-секрета с привязкой к аккаунту и сеансу. Каждое новое сообщение использует случайный 192-битный nonce. Направление, версия, аккаунт и идентификатор сеанса аутентифицируются, повтор запроса передаёт те же байты. Новый клиент отправляет зашифрованные открытые ключи, подпись вызова новым ключом и предлагаемое имя устройства. Пользователь подтверждает запрос на управляющем устройстве. Оно публикует следующую подписанную ревизию и возвращает её по защищённому каналу. Новый клиент убеждается, что якорь совпадает с QR, а реестр включает именно его ключ. Сеанс имеет короткий срок жизни, допускает одно подтверждение, оба клиента удаляют секрет после завершения. Повтор ответа после сбоя возвращает тот же результат. Сканирование QR без подтверждения, пароль, сброс пароля и JWT не добавляют устройство. [HKDF, RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html) · [XChaCha20-Poly1305](https://doc.libsodium.org/secret-key_cryptography/aead/chacha20-poly1305/xchacha20-poly1305_construction)
4. **Перенос управления.** Пока старое управляющее устройство доступно, новое сначала добавляется обычным способом и локально сохраняет новый ключ управления. Старое формирует подписанный переход на следующей ревизии и локально фиксирует запрет дальнейшего подписания старым ключом **до** отправки перехода. После перезапуска оно может только повторить передачу тех же байтов. Новое устройство начинает подписывать после проверки перехода и активации новой ревизии. При подтверждении старое удаляет прежний приватный ключ. При пропаже сетевого ответа переход можно повторить или передать с устройства на устройство, не создавая конкурирующие переходы.

**Выход из аккаунта.** Обычный выход блокирует локальное хранилище и прекращает серверный сеанс. Повторный вход в тот же аккаунт на том же устройстве открывает его после локальной разблокировки. У каждого аккаунта отдельное хранилище. Отзыв и очистка устройства — разные явные действия. Подписанный отзыв убирает устройство из будущих эпох, локальная очистка удаляет ключи и данную копию истории.

### 15.4. Создание чата и изменение состава

**Кто может менять состав.** В личном чате закреплены две исходные идентичности, добавить третью невозможно. В группе приглашать новый аккаунт, удалять аккаунт и менять роли могут администраторы из последнего проверенного состояния. Участник может добавить авторизованное устройство своего аккаунта или покинуть чат. Любой действующий участник может исключить лист, для которого есть подписанный отзыв устройства, и инициировать обновление собственного ключевого материала. Смена устройства не даёт ему новых ролей. При добровольном уходе последнего администратора сначала назначается преемник. Подписанный отзыв последнего администратора всё равно применяется. Если администраторов больше нет, оставшиеся участники могут продолжать переписку и применять отзывы устройств. Для назначения ролей и приглашения новых аккаунтов понадобится новая группа.

1. **Подготовка.** Клиент выбирает случайный `group_id`, режим чата, исходный состав и роли. Он проверяет якоря, получает подписанные реестры и забирает по одному проверенному `KeyPackage` на добавляемое устройство. В группе вступающий проверяет администратора и явно принимает подписанный им состав. Администратор отвечает за проверку приглашённых идентичностей. Клиент отличает прямую проверку от доверия через приглашение. Участники с несколькими устройствами представлены несколькими листьями. При временной недоступности одного из собственных устройств это видно в статусе синхронизации, его можно добавить следующим Commit.
2. **Commit.** Устройство создаёт MLS Commit для текущей эпохи. При изменении состава оно использует Commit с обновлением ключевого пути. Каноническое описание операции содержит `group_id`, предыдущую эпоху, вид операции, заявленного автора, затронутые устройства и роли, ссылки на подтверждённые версии реестров. Проверяющий клиент сопоставляет описание с фактическим автором MLS, всеми предложениями Commit и результатом их применения. Его хеш привязывается к `authenticated_data` Commit. Для входа пакет приглашения, подписанный устройством автора Commit, связывает получателя, его `KeyPackageRef`, хеш описания операции, новый список устройств и ролей, новую эпоху и подтверждённый хеш транскрипта MLS. Приглашаемое устройство сверяет список устройств с деревом из `Welcome` и принимает роли только из этого подписанного состояния. Само приглашение может передаваться как видимая серверу служебная запись. MLS Commit передаётся как `PrivateMessage`. Служебное описание могут видеть серверы, поэтому оно не содержит названий, черновиков или текста.
3. **Фиксация.** Сервер в одной транзакции сравнивает ожидаемую эпоху, записывает Commit, изменяет маршрутизацию и публикует `Welcome` только устройствам из принятого Commit. Повтор с тем же идентификатором и теми же байтами возвращает тот же ответ. Автор применяет своё ожидающее MLS-состояние только после получения из журнала именно своего Commit. При проигранной гонке он получает победивший Commit, проверяет и применяет его, затем переоценивает своё действие. Новый Commit строится на новой эпохе, если операция ещё актуальна. Неподтверждённый `Welcome` никогда не публикуется.
4. **Вступление.** Новое устройство проверяет подписанный пакет приглашения, автора `GroupInfo`, состав и собственный `KeyPackageRef` на этапе `StagedWelcome`. Учётные данные всех листьев сверяются с подписанными реестрами и ожиданиями от приглашения. Запись нового состояния, признака использованного пакета и позиции синхронизации атомарна. После вступления устройство читает сообщения с полученной эпохи и получает следующие события из журнала. Приглашение можно отклонить, тогда получатель удаляет локальное предварительное состояние и отправляет подписанный отказ с привязкой к приглашению. Участники применяют удаление листа. Если финального ответа нет, можно повторить доставку приглашения либо исключить старый лист и оформить новое приглашение. Политика допуска, роли и все изменения состава проверяются каждым уже вступившим клиентом перед `merge_staged_commit`. [Обработка Commit в OpenMLS](https://book.openmls.tech/user_manual/processing.html) · [Вступление из Welcome](https://book.openmls.tech/user_manual/join_from_welcome.html)

Одновременное создание личного чата штатный сервер разрешает уникальной записью для пары аккаунтов. Клиент принимает существующий чат после проверки заверенного состава и соответствия двум ожидаемым якорям. Если видит два действующих `group_id` для одной пары, предлагает выбрать проверенный чат, без автоматического слияния состояний. Удаление человека из группы одним Commit удаляет все его листья. После получения подписанного отзыва отправитель приостанавливает отправку в затронутый чат, пока не обработает Commit удаления. Устройство, вернувшееся онлайн после длительного перерыва, открывает журнал и проверяет известные ему обновления состава перед отправкой из очереди.

### 15.5. Отправка, журнал и подтверждения

| Шаг | Что происходит |
|---|---|
| **Отправитель** | Кладёт зашифрованный локальной БД черновик в очередь. При актуальном состоянии вызывает OpenMLS. В одной локальной транзакции сохраняет обновлённое состояние MLS и готовый шифротекст для повтора. Для каждой группы операции идут последовательно. |
| **API** | Проверяет сеанс и маршрутизацию, сравнивает эпоху и атомарно записывает непрозрачный пакет в журнал PostgreSQL. Отправки и Commit одной группы сериализуются на одной записи головы журнала. Логический `message_id` остаётся прежним при повторе или смене эпохи. Идентификатор попытки и байты неизменны при повторе одного запроса. Для уже принятого `message_id` сервер возвращает исходный результат. |
| **WebSocket** | Уведомляет доступные устройства о новых событиях. После переподключения они дочитывают страницы журнала по сохранённому курсору. Запрос страниц работает и без WebSocket. API выдаёт короткоживущий одноразовый билет на устройство, который передаётся первым кадром WSS. |
| **Получатель** | По порядку проверяет необходимые Commit, разбирает MLS-сообщение, проверяет автора, группу и привязку метаданных. Состояние MLS, результат и курсор записываются вместе через один транзакционный локальный storage provider. До фиксации транзакции клиент не подтверждает обработку события. Дубликаты отсекаются по аккаунту автора, группе и логическому идентификатору после проверки содержимого. Эхо своего сообщения устройство сопоставляет с локальной записью по идентификатору попытки и хешу отправленных байтов. Ключ уже отправленного сообщения для его отображения не нужен. Остальные устройства автора получают и расшифровывают обычное MLS-сообщение. |
| **Интерфейс** | Различает «в очереди», «принято сервером», «доставлено устройству получателя» и «прочитано». Последние два статуса подтверждаются зашифрованными событиями от устройств. Для каждого статуса проверяется, что устройство автора подтверждения входило в состав получателей сообщения. Групповой статус агрегируется по аккаунтам. Чтение на одном из устройств считается чтением для его аккаунта. |

Транспортный конверт содержит версию, `group_id`, эпоху, идентификатор операции и MLS-байты. Данные, на которые опирается клиент, привязаны к MLS через зашифрованную нагрузку или `authenticated_data`. Тип контента, идентификатор исходного сообщения, тело, ответы, правки, реакции и сведения о файле находятся внутри MLS. Курсор продвигается только по непрерывному диапазону проверенных или явно пропущенных непригодных записей. Сбой обработки Commit всегда блокирует переход к следующей эпохе. Правки и удаление в чате принимаются только от проверенного автора сообщения. Удаление управляет отображением и очисткой подконтрольных копий по политике хранения. Участник мог уже сохранить свою копию. Подтверждения доставки и чтения объединяются в небольшие пакеты, не вызывают ответных подтверждений и используют тот же надёжный журнал. Индикатор набора можно вернуть отдельно после проверки поведения при пропусках, чтобы эфемерные события не исчерпывали окно сообщений вне порядка.

После сетевого тайм-аута клиент сначала узнаёт судьбу попытки или повторяет те же байты. После подтверждённого отказа из-за новой эпохи он догоняет журнал и шифрует заново под актуальную эпоху с тем же логическим ID. При развилке или конфликтующих подтверждениях автоматический повтор останавливается. Получение неизвестной будущей эпохи запускает дочитывание Commit, а недостающие записи отображаются как разрыв синхронизации. Переподключение не создаёт новую идентичность или новую группу. Шифротекст с просроченным ключом или повреждённой подписью получает отдельный статус, исходный текст не подменяется строкой-заглушкой в базе.

В PostgreSQL хранится зашифрованный журнал и окно доставки для офлайн-устройств. Клиенту задаются согласованные пределы размера пакета, скачка поколения, числа сохраняемых прошлых эпох и буфера пропусков. Подтверждённые авторизованные записи прошлых эпох сверяются с состоянием на момент их принятия. Это позволяет показать историю после последующего отзыва устройства без разрешения ему писать в текущую эпоху. Когда окно догоняющей синхронизации истекло, клиент запрашивает повторное добавление со свежим `KeyPackage`. Уже полученная локальная история сохраняется. Обновления ключей выполняются периодически при активной работе и при изменениях состава. Архив ключей эпох на сервере не ведётся.

**Расхождение состояния.** Серверный номер эпохи и курсор помогают доставке. Доверенное состояние — локально проверенные Commit и хеши транскрипта. Два разных проверенных потомка одного состояния, неподтверждённый переход или повреждённый Commit останавливают отправку в группе. Клиент сначала повторно запрашивает лог, затем предлагает сверить контрольную точку с доверенным участником по независимому каналу. Если согласовать старое состояние нельзя, проверенный администратор открывает новый чат с новым `group_id`, показывая это участникам. Скрытый разрыв между изолированными клиентами невозможно выявлять мгновенно через единственный захваченный сервер. Если нужен гарантированный контроль свежести отзывов при одновременно украденном устройстве, понадобится независимо доверенная контрольная точка с коротким сроком свежести и приостановка отправки при её отсутствии. [Порядок доставки, разделение группы и недействительные Commit](https://www.rfc-editor.org/rfc/rfc9750.html#section-5.2)

### 15.6. Файлы, история и восстановление

**Вложения.** До обращения в MinIO клиент создаёт новый ключ файла и шифрует поток через libsodium `crypto_secretstream_xchacha20poly1305`. Аутентифицированные данные каждого блока связывают версию, `group_id`, `file_id` и индекс блока. Клиент проверяет лимиты, порядок и обязательный завершающий тег. До полной проверки файла он не передаёт его внешнему приложению. Миниатюра, если есть, создаётся локально и получает собственный ключ. В зашифрованном сообщении лежит манифест с ключом, идентификатором объекта, заголовком потока, именем, MIME и ожидаемыми размерами. MinIO хранит только шифротекст в приватном бакете с короткими разрешениями на чтение и запись одного объекта. Штатный сервис выдаёт разрешение на чтение допущенным получателям файла по составу при публикации. Выход из группы прекращает доступ к новым объектам, отзыв устройства прекращает выдачу ему новых разрешений. Докачка использует те же уже зашифрованные блоки. Публикация сообщения происходит после подтверждения загрузки, неподтверждённые объекты очищаются по сроку хранения, учитывающему повтор отправки. [Потоковое шифрование libsodium](https://doc.libsodium.org/secret-key_cryptography/secretstream)

| Событие | Поведение |
|---|---|
| Новое устройство | После подтверждения реестра уже участвующее устройство этого аккаунта добавляет его в свои группы. Если таких устройств в группе нет, это делает администратор или второй участник личного чата после проверки действующей идентичности. Новое устройство получает будущий трафик. |
| Перенос старой истории | По явному запросу имеющее её устройство пересылает локально расшифрованные ранее записи как новый зашифрованный архив в отдельном MLS-чате только между устройствами этого аккаунта. Вложения для такого переноса шифруются заново. Если старый объект или его ключ недоступен, архив помечает файл как отсутствующий. Перенос не включает ключей эпох, приватных ключей или состояния отправителя. Участник, впервые вступивший в группу с другого аккаунта, старую историю автоматически не получает. |
| Потеря устройства | Управляющее устройство подписывает отзыв. Сервер прекращает штатную выдачу очереди, остальные устройства применяют Commit удаления. Уже прочитанная история, файлы и ключи в руках потерянного устройства остаются риском. |
| Потеря управляющего устройства | Если передача управления не сделана, восстановление доступа к сайту позволяет создать новую криптографическую идентичность. Контакты подтверждают её заново. Старые чаты доступны как локальная история на сохранившихся устройствах. Продолжение общения под новой идентичностью начинается после повторной проверки и нового приглашения. |
| Потеря всех устройств | Без заранее созданной резервной копии старые данные недоступны. Опциональный резервный архив даёт доступ к сохранённой истории и вложениям, но никогда не включает ключи управления, ключи устройств, пакеты вступления и активное состояние MLS. |

Для резервного архива клиент генерирует случайный ключ восстановления 256 бит и показывает код один раз с возможностью сохранить его отдельно. Резервная копия включает сами выбранные зашифрованные файлы или их выделенные резервные объекты, чтобы очистка обычного бакета по сроку хранения не делала восстановление неполным. Каждый снимок шифруется как поток отдельным случайным ключом. Этот ключ защищается XChaCha20-Poly1305 под ключом восстановления с новым nonce и привязкой к идентификатору аккаунта, архива и версии формата. Метаданные снимка и ссылки на файлы аутентифицируются. Импорт открывает только локальный архив для чтения. История доверия контактам, действующие сеансы и счётчики MLS из архивов не восстанавливаются. Сервис может не отдать последний снимок, поэтому клиент показывает подтверждённую дату полученной копии. Доступ к серверной учётной записи или сброс пароля сами по себе архив не открывают.

### 15.7. Привязка к текущему проекту и порядок реализации

| Компонент | Изменение |
|---|---|
| Axum, `messenger` | Новая версия API для устройств, открытых реестров и одноразовых `KeyPackage`, журналов групп, транзакций Commit и загрузки объектов. Роутинг и лимиты проверяются на сервере. Клиент проверяет криптографическую авторизацию независимо. |
| PostgreSQL | Версионированный реестр устройств, каталог пакетов, журнал событий с идемпотентными ключами, состояние доставки и метаданные зашифрованных объектов. Строки `messages.encrypted_content` из обычного чата остаются историческими данными. |
| Redis и WebSocket | Сигнал о новых событиях. Потеря сигнала восстанавливается чтением журнала из PostgreSQL. Push несёт только общий сигнал о новом событии. |
| Приватный бакет MinIO | Зашифрованные файлы чата и архивы. Отдельная политика доступа от медиа ленты. Сервер и аналитика не получают содержимое, ключи, file preview или тексты через логи, ошибки и телеметрию. |
| Локальное приложение | Подписанный пакет, OpenMLS, безопасное хранилище, очередь отправки, проверки членства, локальный поиск и локальный предпросмотр. |

Предлагаемый транспорт `/api/e2e/v1`. Методы доставки публичных ключей не решают за клиента, каким ключам доверять.

| Вызов | Контракт |
|---|---|
| `GET accounts/{id}/devices`, публикация следующей подписанной ревизии | Возвращает цепочку от запрошенного хеша до головы и подписанный реестр. Серверный CAS защищает от штатных гонок, клиент проверяет подписи и непрерывность сам. |
| Публикация и выдача `KeyPackage` | Выдача для конкретного устройства отмечает пакет использованным в одной транзакции. Повтор с тем же идентификатором запроса возвращает этот пакет, новый запрос получает новый пакет. |
| `POST groups`, `POST groups/{id}/events` | Создание группы или запись события с ожидаемой эпохой, идентификатором попытки и байтами MLS. На устаревшую эпоху возвращается конфликт и позиция для догоняющего чтения. |
| `GET sync?after=…`, `GET groups/{id}/events?after=…` | Устройство получает адресованные ему `Welcome`, уведомления об изменениях групп и непрерывные страницы групповых журналов. Уведомления заменяемы, последовательность проверяется по журналу. |
| `POST ws-ticket`, `POST objects` | Выдаёт одноразовый билет на подключение или разрешение на операцию с одним объектом. Доступ к данным не зависит от того, успело ли устройство получить push или WS-сигнал. |

1. Стабилизировать обычный чат. Для E2E ввести новый тип чата `mls_v1` с отдельным журналом и клиентом. Устаревший чат остаётся обычным. Переход создаёт новый защищённый чат с видимой границей истории. Старые сообщения не объявляются защищёнными задним числом. Ошибка шифрования, отсутствие ключей и старый клиент оставляют сообщение в черновике, автоматического перехода к открытому тексту нет.
2. Сделать подписанный десктопный клиент и личные чаты с двумя проверенными устройствами, доставкой офлайн и журналом. Затем добавить несколько устройств, передачу управления, отзыв и группы. Файлы и перенос истории включать после прохождения сценариев разрыва доставки. Резервный архив и автоматическая проверка ключей — следующие задачи, их отсутствие видно пользователю.
3. Перед заявлением о защите при полном доступе к серверам проверить интеграцию реальным клиентом. Обязательные сценарии перечислены ниже. Отдельная проверка нужна для связывания ключа с аккаунтом, полномочий Commit, доверенного источника клиента и сохранения состояния.

| Проверка | Ожидаемый результат |
|---|---|
| Подмена фронтенда, каталогов и TLS-сервера в тестовом стенде | Установленный клиент отвергает неподписанное обновление. Подменённые якоря и устройства заблокированы до отправки, содержимое и ключи в журналах отсутствуют. |
| Подмена пакета, несовпадение получателя `Welcome`, чужой лист или роль | На клиенте всё отклонено до применения нового состояния. Дальнейший валидный пакет сохраняет возможность вступления. |
| Потеря ACK, дубликат, авария до и после записи очереди | После восстановления есть ровно одно видимое сообщение. Повтор одного запроса использует сохранённый шифротекст. |
| Два Commit одновременно, повтор старого, задержка и две ветки | При штатной гонке сходятся к одной эпохе. Старый пакет не откатывает состояние. При обнаруженном расхождении клиент приостанавливает отправку. |
| Отзыв и замена устройства при офлайне | После обработки Remove доступ к новым сообщениям закрыт. Новое устройство получает старую историю только после разрешённого переноса или импорта архива. |
| Неполный файл, неверный ключ, удаление последнего блока или перестановка | Файл остаётся закрытым, интерфейс показывает ошибку целостности и допускает повтор загрузки. |
| Сброс пароля, повтор QR и восстановление из старого снимка | Сброс пароля не даёт прежних ключей. Повтор QR не повышает доверие. Архив открывается только своим кодом и не откатывает текущие ключи. |

---

## 16. Следующие итерации (приоритизированный список)

Упорядочено по соотношению ценность / сложность реализации.

### Итерация 1 — Стабилизация (сделать сейчас)

- [ ] **Уведомления из других модулей** — вызывать `NotificationsRepo::create()` при лайке, follow, новом сообщении
- [ ] **N+1 в ленте** — заменить отдельный SELECT автора на JOIN в `PostsRepo::feed()`
- [ ] **N+1 в чатах** — заменить отдельные SELECT участников на батчевый `WHERE id = ANY($1)`
- [ ] **CORS** — ограничить `allow_origin` до `diffract.ru` через конфиг вместо `Any`

### Итерация 2 — Фичи мессенджера

- [ ] **Безопасная WS-аутентификация** — токен первым сообщением, не в URL
- [ ] **E2E шифрование** — подписанный клиент, MLS и отдельный журнал защищённых чатов ([раздел 15](#15-план-реализации-e2e-шифрования)).
- [ ] **Групповые чаты через UI** — форма создания с множественным выбором участников
- [ ] **Индикатор онлайн** — `ConnectionHub::is_online()` уже есть, нужен эндпоинт и UI

### Итерация 3 — Социальные функции

- [ ] **Репосты** — бэкенд: поле `repost_of UUID FK→posts`, хендлер; фронт: кнопка
- [ ] **Комментарии** — новый модуль (шаблон в разделе 14)
- [ ] **Упоминания** — парсинг `@username` в тексте поста, уведомления
- [ ] **Хэштеги** — парсинг `#tag`, таблица `hashtags`, страница тега

### Итерация 4 — Поиск

- [ ] **Индексация в Elasticsearch** — при создании поста/регистрации пользователя пушить в ES
- [ ] **Эндпоинт `/api/search`** — поиск по пользователям и постам одновременно
- [ ] **UI поиска** — строка в хедере, результаты с разбивкой по типам

### Итерация 5 — Качество и масштабирование

- [ ] **Rate limiting** — подключить `tower_http::limit` middleware, лимиты по IP и по user_id
- [ ] **Верификация email** — отправка кода, подтверждение, поле `is_verified`
- [ ] **Блокировки пользователей** — таблица `blocks`, фильтрация в ленте и мессенджере
- [ ] **Алгоритмическая лента** — скоринг постов через Redis Sorted Sets (лайки × вес + свежесть)
- [ ] **Замена Redis pub/sub для WS** — текущий `ConnectionHub` работает в памяти одного процесса; при горизонтальном масштабировании нужен Redis pub/sub для рассылки между инстансами

### Итерация 6 — Деплой

- [ ] **Dockerfile** для бэкенда (multi-stage: builder → slim runtime)
- [ ] **Nginx** как reverse proxy + SSL termination
- [ ] **GitHub Actions** CI/CD — сборка, тесты, деплой
- [ ] **Мониторинг** — Prometheus + Grafana или аналог
```
