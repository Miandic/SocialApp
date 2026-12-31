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
| Фронтенд | React 19, JavaScript (JSX), Vite |
| БД | PostgreSQL 16 |
| Кеш / PubSub | Redis 7, подключение при старте. Модули пока не используют Redis |
| Хранилище медиа | Локально Silo, на стенде S3-совместимый сервис `object-store` |
| Поиск | Elasticsearch 8 в локальном Compose, индексация пока не реализована |
| Веб-чат | WebSocket, по умолчанию шифрование для зарегистрированных устройств |
| Нативный чат | Rust, egui, OpenMLS. Отдельный журнал событий и зашифрованные вложения |

Бэкенд — модульный монолит. Веб-приложение и нативный клиент используют одни учётные записи, но ведут раздельные переписки. Бэкенд и нативный клиент подключают библиотеку [mls-wire](../mls-wire/src/lib.rs) с типами протокола MLS.

Для первого запуска перейдите к [разделу 13](#13-быстрый-старт). Связи компонентов и потоки данных показаны в [UML-диаграммах](ARCHITECTURE_UML.md).

В [PLUGINS.md](PLUGINS.md) описаны общий редактор «Избранного» и постов, API плагинов и ограничения запуска чужого кода.

---

## 2. Что реализовано сейчас

### Бэкенд
- ✅ **Auth** — регистрация, логин, JWT access + refresh токены с ротацией, logout, `/me`
- ✅ **Users** — профили, follow/unfollow, списки подписчиков/подписок, счётчики
- ✅ **Posts** — текстовые и интерактивные публикации, чтение старых постов с медиа, удаление своих постов, лайки, хронологическая лента своих постов и подписок
- ✅ **Messenger** — WebSocket real-time чат, DM и групповые чаты, история сообщений, typing indicators, read receipts
- ✅ **Ключи устройств** — регистрация устройств и восстановление истории зашифрованного веб-чата.
- ✅ **Notifications** — хранение, чтение, mark read, unread count
- ✅ **Media** — загрузка файлов в публичный бакет. Лимит тела multipart-запроса — 200 МиБ.
- ✅ **MLS** — каталог устройств, привязка второго устройства, пакеты ключей, группы, журнал событий и приватный бакет для зашифрованных файлов.
- ✅ **Middleware** — JWT-экстракторы `AuthUser` и `OptionalAuthUser`, единый тип ошибок

### Фронтенд (тестовый)
- ✅ Регистрация и логин
- ✅ Лента, просмотр отдельного поста, лайки и повтор публикации с сохранением черновика
- ✅ Редактирование профиля и аватара, подписки и списки пользователей
- ✅ Личные и групповые чаты, история, индикаторы набора и прочтения, удаление своих сообщений
- ✅ Эмодзи, форматирование, галереи, видео и скачивание файлов
- ✅ Регистрация устройств, код восстановления и обновление JWT

Для нативного клиента доступны личные и групповые MLS-чаты, проверка контактов по кодам и привязка второго устройства. Ограничения описаны в [разделе 15](#нативный-mls-клиент).

---

## 3. Что ещё не реализовано (план)

### Функциональность
- ❌ **Поиск** — Elasticsearch подключён к инфре, но поисковые эндпоинты и индексация не написаны
- ❌ **Алгоритмическая лента** — сейчас чистая хронология; нужен скоринг по лайкам, репостам, весу подписок
- ❌ **Репосты** — поле `repost_count` в БД есть, логика не написана
- ❌ **Уведомления** — есть API чтения, но лайки и подписки пока не создают уведомлений. Push не подключён.
- ❌ **Верификация email** — поле `is_verified` есть, логика не написана
- ❌ **Блокировки пользователей** и **комментарии к постам**
- ❌ **Rate limiting** — есть ограничения размера запросов, частота запросов не ограничена
- ❌ **MLS** — отзыв устройств, изменение состава аккаунтов в группе, перенос старой истории и резервный архив

### Инфраструктура
- ✅ [Тестовый стенд и автодеплой](../deploy/staging/README.md) — [GitHub Actions](../.github/workflows/staging.yml) проверяет сборки, оба режима веб-чата и MLS. Для `secure-client` тесты запускаются без графического интерфейса.
- ❌ Мониторинг / метрики

---

## 4. Временные костыли

### 🔴 Крупные — нужно заменить перед релизом

#### 1. Сообщения в обычном чате в тестовой конфигурации

[Веб-клиент](../frontend/src/devices/device.js) запрашивает `GET /api/messenger/mode`. По умолчанию `PLAIN_WEB_CHAT=false`. При [отправке](../frontend/src/chat/messages.js) клиент шифрует текст отдельно для устройств, сервер сохраняет эти копии в `message_device_ciphertexts`.

При `PLAIN_WEB_CHAT=true` клиент передаёт открытый текст в поле `encrypted_content`. Этот режим нужен для части браузерных тестов. Смена режима не преобразует старую историю.

**Вложения веб-чата.** Браузер загружает файлы через `/api/media/upload` в бакет с публичным чтением. В сообщение попадает ссылка. Даже при шифровании сообщения сам файл доступен по ссылке. [Нативный клиент](#нативный-mls-клиент) шифрует байты до загрузки и использует отдельный API.

---

#### 2. WebSocket-аутентификация через query param

**Где:** `backend/src/modules/messenger/ws.rs`, `frontend/src/api.js`

```
ws://host/api/messenger/ws?token=eyJhbGc...
```

JWT в URL может попасть в журналы сервера или прокси. В зашифрованном режиме клиент дополнительно передаёт `device_id`. До перехода на одноразовый билет или аутентификацию первым сообщением исключайте параметры WS-запроса из логов.

---

### 🟡 Средние — желательно исправить в ближайших итерациях

#### 3. Уведомления не создаются автоматически

**Где:** `backend/src/modules/notifications/repo.rs` — метод `create()` объявлен, но нигде не вызывается.

Создание уведомлений стоит связать с фактическим добавлением лайка в `PostsRepo::set_liked()` или подписки в `UsersRepo::follow()`. Повторный запрос не должен создавать дубликаты.

#### 4. N+1 запросы в некоторых хендлерах

При чтении ленты `build_post_response()` отдельно запрашивает автора и лайк текущего пользователя для каждого поста. Для 20 постов получается 41 запрос. В `messenger/handlers.rs` аналогичные запросы выполняются для участников чатов и отправителей сообщений.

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
| [docker-compose.yml](../docker-compose.yml) | Локальные Vite, бэкенд, PostgreSQL, Redis и Silo. Elasticsearch доступен в профиле `search` |
| `.env` в корне | Необязательные переопределения значений Compose. Для запуска с настройками по умолчанию не нужен |
| [backend/.env.example](../backend/.env.example) | Шаблон настроек локального бэкенда |
| `backend/.env` | Compose передаёт переменные контейнеру при запуске. При запуске из каталога `backend` их читает `dotenvy` |
| [.gitignore](../.gitignore) | Исключает `target/`, `node_modules/` и локальные `.env` |
| [deploy/staging/compose.yml](../deploy/staging/compose.yml) | Стек CI и стенда с готовыми образами бэкенда и Caddy |
| [deploy/staging/Caddyfile](../deploy/staging/Caddyfile) | Раздача фронтенда, проксирование `/api/*` с WebSocket и чтение публичных медиа |

### Docker-сервисы

| Сервис | Образ | Порты | Данные |
|---|---|---|---|
| `frontend` | [Vite на Node.js 24](../frontend/Dockerfile) | 5173 | Исходники с хоста, зависимости в образе |
| `backend` | [Rust и Debian](../backend/Dockerfile) | 3000 | Миграции встроены в бинарный файл |
| `postgres` | postgres:16-alpine | 5432 | volume `postgres_data` |
| `redis` | redis:7-alpine | 6379 | volume `redis_data` |
| `minio` | pgsty/silo | 9000 (S3 API) | volume `minio_data` |
| `elasticsearch` | elasticsearch:8.13.0 | 9200 | volume `elastic_data` |

При `docker compose up` бэкенд ждёт готовности PostgreSQL, Redis и Silo, применяет миграции и подготавливает бакет. Vite стартует после успешной проверки API. Для запуска с Elasticsearch используйте `docker compose --profile search up -d --build --wait`.

Локальный Compose публикует порты только на `127.0.0.1`. Используйте стандартные пароли только в изолированном окружении разработки. Порядок остановки и удаления данных приведён в [разделе 13](#сброс-базы-данных).

### Переменные окружения (backend/.env)

[Config::from_env()](../backend/src/config.rs) требует 10 переменных. В контейнере Compose переопределяет адреса сервисов, учётные данные PostgreSQL, Redis и S3, адрес прослушивания API и публичный адрес медиа. Остальные настройки, включая `JWT_SECRET`, берутся из `backend/.env`.

| Обязательные переменные | Назначение |
|---|---|
| `DATABASE_URL` | Строка PostgreSQL с `POSTGRES_USER`, `POSTGRES_PASSWORD`, портом 5432 и `POSTGRES_DB` |
| `REDIS_URL` | Строка Redis с `REDIS_PASSWORD` и портом 6379 |
| `S3_ENDPOINT`, `S3_BUCKET` | Адрес S3 API и имя публичного бакета. Для MLS сервер вычисляет имя отдельного бакета |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | В локальном Compose соответствуют `MINIO_ROOT_USER` и `MINIO_ROOT_PASSWORD` |
| `ELASTICSEARCH_URL` | Адрес для конфигурации. Подключение к поиску при старте не выполняется |
| `JWT_SECRET` | Локальный ключ подписи токенов. Замените значение из шаблона |
| `JWT_ACCESS_TTL_SECS`, `JWT_REFRESH_TTL_SECS` | Срок жизни токенов в секундах. В шаблоне — 900 и 2592000 |

| Дополнительные настройки | Поведение без переменной |
|---|---|
| `MEDIA_PUBLIC_BASE_URL` | По умолчанию совпадает с `S3_ENDPOINT`. Пустая строка даёт относительные URL для Caddy на стенде |
| `PLAIN_WEB_CHAT` | `false` — шифрование для устройств. `true` — открытый текст в веб-чате |
| `SERVER_HOST`, `SERVER_PORT` | `0.0.0.0` и `3000`. Шаблон ограничивает доступ к бэкенду адресом `127.0.0.1` |
| `RUST_LOG` | Фильтр логов `tracing_subscriber`. Шаблон включает сообщения приложения уровня `info` |

На стенде Caddy принимает запросы к [публичным адресам](../deploy/staging/public.Caddyfile). Для локальной разработки достаточно прокси Vite. Настройки стенда и ключи деплоя для этого не нужны.

---

## 6. Backend — структура

```
backend/
├── Cargo.toml                    # зависимости, включая ../mls-wire
├── Cargo.lock                    # версии зависимостей бэкенда
├── .env.example                  # шаблон локальной конфигурации
├── .env                          # локальная копия, исключена из Git
├── migrations/
│   ├── 0001_init.sql
│   ├── 0002_e2ee_devices.sql
│   ├── 0003_mls_v1.sql
│   ├── 0004_mls_objects.sql
│   ├── 0005_mls_device_pairings.sql
│   └── 0006_mls_device_admission.sql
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
        │   └── handlers.rs       # регистрация, сеансы, профиль и проверка пароля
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
        ├── devices/              # устройства веб-чата и синхронизация истории
        │   ├── mod.rs
        │   ├── models.rs
        │   ├── repo.rs
        │   └── handlers.rs
        ├── messenger/
        │   ├── mod.rs
        │   ├── models.rs         # WsClientMessage, WsServerMessage, REST models, DB rows
        │   ├── repo.rs           # чаты, участники, сообщения и копии для устройств
        │   ├── handlers.rs       # режим веб-чата, создание и чтение чатов, история
        │   ├── hub.rs            # ConnectionHub — in-memory WebSocket роутинг
        │   └── ws.rs             # WebSocket upgrade handler + обработка WS-команд
        ├── mls.rs                # каталог, пакеты ключей, группы и события
        ├── mls/
        │   ├── devices.rs        # дополнительное устройство и приглашения
        │   ├── files.rs          # зашифрованные файлы в приватном бакете
        │   └── pairings.rs       # сеансы привязки устройств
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
    pub redis: redis::aio::ConnectionManager, // подключение к Redis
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
| `models.rs` | `RegisterRequest`, `LoginRequest`, `RefreshRequest`, `VerifyPasswordRequest`, `AuthResponse`, `UserInfo`, `UserRow` |
| `repo.rs` | Создание и поиск пользователя, хранение и отзыв хешей refresh-токенов |
| `service.rs` | Проверка пароля (Argon2), выпуск JWT, ротация refresh-токенов и выход |
| `handlers.rs` | `register`, `login`, `refresh`, `logout`, `logout_session`, `me`, `verify_password` |

В PostgreSQL хранится SHA-256 хеш refresh-токена. При обновлении `consume_refresh_token()` удаляет старую запись, новый хеш сохраняется в той же транзакции. `logout_session` отзывает один refresh-токен, `logout` — все refresh-токены аккаунта.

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
| `repo.rs` | `PostsRepo` — `create`, `find_by_id`, `delete`, `set_liked`, `is_liked`, `feed`, `user_posts` |
| `handlers.rs` | `create_post`, `get_post`, `delete_post`, `like_post`, `unlike_post`, `feed`. Хелпер `build_post_response` собирает полный ответ с автором и флагом `is_liked` |

**Лента (`feed`):** возвращает посты авторов на которых подписан пользователь + свои посты, отсортированные по `created_at DESC`. Пагинация cursor-based: передаётся `before` (datetime), возвращается следующая порция до этой метки.

#### `modules/devices/`

Модуль хранит ключи веб-устройств, обрабатывает подтверждение и удаление устройств, выдаёт наборы открытых ключей и передаёт пакеты истории. События `new_device_pending`, `device_approved` и `history_sync_ready` идут через `ConnectionHub`.

#### `modules/messenger/`

Веб-чат использует REST для создания чатов и чтения истории, WebSocket — для обмена событиями.

| Файл | Содержимое |
|---|---|
| `models.rs` | `WsClientMessage` (enum с тегом `type`), `WsServerMessage` (enum с тегом `type`), REST-модели, DB-строки |
| `repo.rs` | `MessengerRepo` — участники, сообщения, копии для устройств и отметки о прочтении |
| `handlers.rs` | `chat_mode`, `create_chat` (проверяет наличие DM), `list_chats`, `get_messages` |
| `hub.rs` | `ConnectionHub` хранит в памяти по одному каналу на пару пользователя и устройства. В открытом режиме без `device_id` соединение получает случайный UUID |
| `ws.rs` | Проверка JWT и устройства, чтение клиентских команд и отправка событий через хаб |

**WebSocket-команды клиент → сервер**

| `type` | Параметры | Действие |
|---|---|---|
| `send_message` | `chat_id`, `message_type?`, содержимое по режиму чата | Сохраняет сообщение и рассылает `new_message` |
| `typing` | `chat_id` | Передаёт индикатор набора другим участникам |
| `mark_read` | `chat_id`, `message_id` | Обновляет отметку о прочтении и рассылает `messages_read` |
| `request_key_bundles` | `user_id` | Возвращает `key_bundles` с открытыми данными устройств |
| `delete_message` | `chat_id`, `message_id` | Удаляет собственное сообщение и рассылает `message_deleted` |

В режиме шифрования `send_message` содержит массив `device_ciphertexts` с полями `device_id`, `encrypted_content` и `nonce` для каждого устройства. В открытом режиме `encrypted_content` и `nonce` передаются на верхнем уровне. Сервер отклоняет несовместимый с режимом формат.

#### `modules/mls.rs` и `modules/mls/`

[Роутер MLS](../backend/src/modules/mls.rs) обслуживает нативный клиент. [mls-wire](../mls-wire/src/lib.rs) определяет типы запросов, ответов и ограничения размеров. Клиент читает журнал каждой группы по HTTP с курсором `after`. При потере связи он продолжает чтение с сохранённой позиции. События MLS не проходят через `ConnectionHub`.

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
| `service.rs` | `create_s3_client()` включает `force_path_style`. `ensure_bucket()` пытается создать бакет и установить публичное чтение. `upload()` записывает объект под ключом `uploads/{uuid}.ext` |
| `handlers.rs` | `upload` принимает multipart, проверяет размер файла и возвращает массив `UploadResponse`. Лимит тела запроса — 200 МиБ. MIME-тип определяет расширение, для неизвестного типа используется `.bin` |

---

## 7. Backend — шаблоны и паттерны

### Структура модуля (типовой вариант)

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
  ├── AppState
  │   ├── db: PgPool          ← PostgreSQL
  │   ├── redis: ConnMgr      ← подключение при старте
  │   ├── config: Config      ← JWT, S3, TTL, режим веб-чата
  │   ├── s3_client           ← публичные медиа и приватные файлы MLS
  │   └── hub: ConnectionHub  ← события веб-чата и устройств
  │
  └── Router
      ├── /api/health        → 204 No Content
      ├── /api/auth          → modules::auth::router()
      ├── /api/devices       → modules::devices::router()
      ├── /api/users         → modules::users::router()
      ├── /api/posts         → modules::posts::router()
      ├── /api/plugins       → modules::plugins::router()
      ├── /api/messenger     → modules::messenger::router()
      │     ├── REST: handlers.rs
      │     └── WS:   ws.rs → hub.rs → WsServerMessage
      ├── /api/e2e/v1        → modules::mls::router()
      ├── /api/notifications → modules::notifications::router()
      └── /api/media         → modules::media::router()

middleware/auth.rs → AuthUser, OptionalAuthUser
errors.rs          → AppError, AppResult<T>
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
Browser WS → ws_handler (JWT, device_id) → handle_socket
  → handle_client_message → проверка участия в чате
      ├── шифрование → store_message_e2ee → send_to_device
      └── открытый текст → store_message → send_to_users
  → hub_rx.recv() → событие new_message в браузере
```

**Поток сообщения MLS**

```
secure-client → POST /api/e2e/v1/groups/{group}/events
  → проверка участника и эпохи → запись в PostgreSQL
  → другой клиент запрашивает GET …/events?after=…
  → проверка события и расшифровка на устройстве
```

---

## 9. Frontend — структура

```
frontend/
├── package.json              # React, Vite, Playwright и emoji-datasource-apple
├── package-lock.json         # версии для npm ci
├── vite.config.js            # прокси HTTP и WebSocket
├── playwright.config.js      # настройки браузерных тестов
├── scripts/copy-emoji.mjs    # копирование PNG в public/emoji/apple/64
├── tests/e2e/                # сценарии Playwright и тестовые видео
├── index.html                # точка входа приложения
└── src/
    ├── main.jsx              # точка входа React
    ├── App.jsx               # навигация, сессия, шапка и опрос уведомлений
    ├── auth/                 # вход и регистрация
    ├── social/               # лента, посты, профили, подписки и уведомления
    ├── devices/              # регистрация, подтверждение и восстановление ключей
    ├── plugins/              # библиотека, страницы плагинов, CodeMirror и песочница
    ├── composer/             # общий ввод текста, выделение, форматирование и эмодзи
    ├── chat/                 # диалоги, история, обмен сообщениями и WebSocket
    │   ├── composer/         # адаптер чата, индикатор набора и отправка
    │   └── content/          # разбор сообщений, текстовые эффекты и вложения
    ├── shared/               # общие компоненты и хуки
    ├── api.js                # HTTP-клиент, JWT и подключение к WebSocket
    ├── crypto.js             # ключи устройств, шифрование и IndexedDB
    └── style.css             # стили
```

### `vite.config.js`
Vite слушает порт `5173` и пересылает `/api/*`, включая WebSocket, на `DIFFRACT_API_ORIGIN`. В Compose это `http://backend:3000`, при запуске с хоста по умолчанию используется `http://127.0.0.1:3000`.

### `api.js`
Центральный модуль для всех HTTP-запросов. Экспортирует именованные объекты по доменам:

```
auth      — register, login, logout, me, verifyPassword, setTokens, clearTokens, getToken, isLoggedIn
users     — profile, updateProfile, follow, unfollow, followers, following
posts     — create, get, delete, like, unlike, feed
devices   — register, list, approve, revoke, uploadPreKeys, getUserBundles, обмен пакетами истории
messenger — getPlainWebChat, createChat, listChats, getMessages, connectWs
media     — upload
notifications — list, markRead, markAllRead, unreadCount
```

**Автоматический refresh:** если запрос вернул 401, `request()` автоматически пробует `tryRefresh()`. Если refresh успешен — повторяет оригинальный запрос. Если нет — очищает токены и диспатчит событие `auth:logout`.

**Хранение токенов:** `localStorage` (`access_token`, `refresh_token`).

### `crypto.js`

Для каждого аккаунта в профиле браузера создаётся отдельная база IndexedDB `diffract-crypto:<userId>`. В ней лежат ключи, идентификаторы устройства, сессии и перенесённая история. Кэш в памяти принадлежит текущему аккаунту. Выход сохраняет данные на диске для следующего входа. Приложение не импортирует автоматически старую общую базу `diffract-crypto`. Для шифрования сообщений используются X25519, HKDF и AES-GCM. Нативный клиент хранит ключи и историю отдельно.

### `main.jsx` и `App.jsx`

[main.jsx](../frontend/src/main.jsx) монтирует React в `#app`. [App.jsx](../frontend/src/App.jsx) восстанавливает сессию через `auth.me()` и выбирает страницу из `pages`. Навигация хранится в памяти. При смене страницы React создаёт новый экземпляр экрана. Компонент `Workspace` остаётся смонтированным до конца сессии, поэтому навигация сохраняет подключение чата.

| Модуль | Ответственность |
|---|---|
| [AuthForm](../frontend/src/auth/AuthForm.jsx) | Вход и регистрация |
| [Posts](../frontend/src/social/Posts.jsx) | Публикация через общий редактор, карточка поста для ленты, профиля и отдельной страницы |
| [Profile](../frontend/src/social/Profile.jsx), [Notifications](../frontend/src/social/Notifications.jsx) | Профиль, аватар, подписки и уведомления |
| [DeviceBanners](../frontend/src/devices/DeviceBanners.jsx), [Recovery](../frontend/src/devices/Recovery.jsx) | Подтверждение устройств, перенос истории и управление ключами |
| [Chats](../frontend/src/chat/Chats.jsx), [Conversation](../frontend/src/chat/Conversation.jsx) | Список диалогов, открытая переписка, индикаторы прочтения и набора |
| [useConnection](../frontend/src/chat/useConnection.js), [connection](../frontend/src/chat/connection.js) | Инициализация устройства, WebSocket, повторное подключение через 3 секунды, подписки на события |
| [useHistory](../frontend/src/chat/useHistory.js), [messages](../frontend/src/chat/messages.js) | Загрузка и расшифровка истории, объединение с новыми сообщениями и удалениями во время загрузки |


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

### Страницы и состояние

Для нового экрана добавьте React-компонент в каталог соответствующего раздела и зарегистрируйте его в `pages` в [App.jsx](../frontend/src/App.jsx). Данные пользователя, навигация, уведомления и подключение чата доступны через `useSession()`. Состояние формы или открытого меню храните в самом компоненте.

### Запросы к API

В [shared/hooks.js](../frontend/src/shared/hooks.js) хук `useResource` загружает данные по ключу и игнорирует запоздалый ответ после смены экрана. Передавайте ему стабильную функцию, например `useResource(users.profile, username)`. Для действий по кнопке `useTask` отслеживает занятость и ошибку, блокируя повторный запуск.

### Общий редактор сообщений и постов

[useDraft](../frontend/src/composer/useDraft.js) хранит черновики в памяти текущего экземпляра `Workspace`. Лента и каждый чат получают отдельную запись. При смене раздела восстанавливаются поле ввода, выделение, исходники и активная вкладка. Выход из аккаунта или обновление страницы очищает черновики. При отмене очистки кода открытый редактор восстанавливает все три буфера вместе с их историей правок.

[Модуль локализации](../frontend/src/shared/i18n.js) выбирает русский или английский язык по настройкам браузера. Выбор из профиля сохраняется в `localStorage` под ключом `diffract:language`. Функция `t` принимает английскую строку интерфейса и именованные параметры. Переводы сгруппированы в `chat.ru.js`, `editor.ru.js` и `social.ru.js`. Имена и содержимое пользовательских плагинов сохраняются как есть.

1. [Composer](../frontend/src/composer/Composer.jsx) управляет полем ввода. Лента и чат независимо хранят свои черновики и получают от редактора `{ content }` или `{ document }`. [editor.js](../frontend/src/composer/editor.js) работает с выделением и эмодзи в `contenteditable`. При переходе к коду исходное поле остаётся смонтированным, поэтому отмена возвращает пользователя к исходному тексту.
2. В «Избранном», личных чатах и ленте [DocumentComposer](../frontend/src/plugins/editor/DocumentComposer.jsx) объединяет библиотеку, вкладки CodeMirror, проверку и предпросмотр. [SourceEditor](../frontend/src/plugins/editor/SourceEditor.jsx) хранит отдельные буферы и историю правок. При открытии JS [Web Worker](../frontend/src/plugins/editor/javascript.worker.js) анализирует текущий код через TypeScript Language Service с декларациями DOM и [plugin.d.ts](../frontend/src/plugins/editor/plugin.d.ts). Предупреждения о типах не блокируют отправку.
3. [Адаптер чата](../frontend/src/chat/composer/Composer.jsx) вызывает `client.publish`. Для интерактивного сообщения сериализованный документ вместе с превью защищён тем же режимом шифрования, что и текст. В личных и групповых чатах сохранился ввод обычных сообщений и чтение старых форматов через [MessageContent](../frontend/src/chat/content/MessageContent.jsx).
4. [Адаптер постов](../frontend/src/social/Posts.jsx) отправляет текст или объект документа в `POST /api/posts`. После успешной публикации он обновляет ленту. Пост, включая его исходники, доступен читателям через API. Ограничение запуска кода в браузере не скрывает содержимое поста.
5. [PublishedDocument](../frontend/src/plugins/runtime/PublishedDocument.jsx) использует [правила автозапуска](../frontend/src/shared/useTrust.js) для чужих сообщений и постов. [Статическое превью](../frontend/src/plugins/runtime/DocumentPreview.jsx) показывает разметку без пользовательского JavaScript. Исполняемый фрейм выгружается при выходе из видимой области и по явной команде пользователя. Неизвестные версии отображаются как текст.
6. [API доверия](../backend/src/modules/trust.rs) возвращает режимы для сообщений и публикаций, а также список доверенных авторов. После изменения сервер рассылает событие trust_changed только устройствам текущего пользователя. [Сетевые разрешения](CONTAINER_SECURITY.md) остаются локальными.

### Работа с DOM

Обычные сообщения и посты передаются React как текст. Содержимым поля ввода управляет браузер. Не вставляйте полученные строки как HTML в основной документ. Устройство песочницы описано в [PLUGINS.md](PLUGINS.md).


---

## 11. API Reference

Базовый префикс API — `/api`. Для защищённых HTTP-запросов нужен `Authorization: Bearer <access_token>`. У WebSocket отдельная проверка параметров подключения. Для таблицы MLS используется полный префикс `/api/e2e/v1`.

`GET /api/health` доступен без авторизации. Если бэкенд принимает запросы, ответ — `204 No Content`. Этот маршрут не проверяет доступность хранилищ.

### Auth

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| POST | `/auth/register` | — | `{username, email, password, display_name?}` | `AuthResponse` |
| POST | `/auth/login` | — | `{login, password}` | `AuthResponse` |
| POST | `/auth/refresh` | — | `{refresh_token}` | `AuthResponse` |
| POST | `/auth/logout` | ✓ | — | `{message}`, отзыв всех refresh-токенов аккаунта |
| POST | `/auth/logout/session` | refresh-токен | `{refresh_token}` | `{message}`, отзыв текущего refresh-токена |
| GET | `/auth/me` | ✓ | — | `UserInfo` |
| POST | `/auth/verify-password` | ✓ | `{password}` | `{"ok": true}` |

`AuthResponse` содержит `access_token`, `refresh_token` и `user` типа `UserInfo`.

### Devices

Маршруты веб-чата требуют access-токен. Форматы запросов и ответов определены в [devices/models.rs](../backend/src/modules/devices/models.rs).

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/devices` | Регистрация устройства, ответ `201` с `device_id` и `is_verified` |
| GET | `/devices` | Устройства текущего пользователя |
| POST | `/devices/{id}/approve` | Подтверждение устройства |
| DELETE | `/devices/{id}` | Удаление устройства |
| POST | `/devices/{id}/pre-keys` | Добавление одноразовых ключей |
| GET | `/devices/user-bundles/{user_id}` | Открытые ключи подтверждённых устройств пользователя |
| POST | `/devices/history-sync` | Передача зашифрованного пакета истории |
| GET, DELETE | `/devices/{id}/history-sync` | Получение или удаление пакета истории |

### Users

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| GET | `/users/{username}` | optional | — | `ProfileResponse` |
| GET | `/users/{username}/posts` | ✓ | `?before&limit` | `PostResponse[]` |
| GET | `/users/{username}/plugins` | ✓ | — | `PluginCard[]` с последней выпущенной версией каждого плагина |
| PATCH | `/users/profile` | ✓ | `{display_name?, bio?, avatar_url?}` | `ProfileResponse` |
| POST | `/users/{username}/follow` | ✓ | — | `{message}` |
| DELETE | `/users/{username}/follow` | ✓ | — | `{message}` |
| GET | `/users/{username}/followers` | — | `?offset&limit` | `UserListItem[]` |
| GET | `/users/{username}/following` | — | `?offset&limit` | `UserListItem[]` |

### Плагины в профиле

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| GET | `/plugins/{id}/overview` | ✓ | — | Карточка плагина, история версий и ID закреплённой версии пользователя |
| GET | `/plugins/{id}/versions/{version_id}` | ✓ | — | Исходники, описание параметров и ресурсы |
| POST, DELETE | `/plugins/{id}/like` | ✓ | — | `{like_count, is_liked}` для всего плагина |

### Posts

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| POST | `/posts` | ✓ | `{content}` или `{document}` | `PostResponse` |
| GET | `/posts/feed` | ✓ | `?before&limit` | `PostResponse[]` |
| GET | `/posts/{id}` | optional | — | `PostResponse` с учётом лайка текущего пользователя |
| DELETE | `/posts/{id}` | ✓ | — | `{message}` |
| POST | `/posts/{id}/like` | ✓ | — | `{message, like_count}` |
| DELETE | `/posts/{id}/like` | ✓ | — | `{message, like_count}` |

Обычный пост содержит от 1 до 5000 символов в `content`. В интерактивном посте поле `document` хранит снимок версии 1, например

```json
{"document":{"version":1,"html":"<b>Привет</b>","css":"","js":"","preview":"Привет"}}
```

[Сервер](../backend/src/modules/posts/models.rs) проверяет все пять полей, версию и размер компактного JSON документа в UTF-8 (до 65 536 байт). Нужны непустые HTML или JS и текстовое превью до 180 символов. Сервер берёт `content` из `preview`, даже если клиент передал отдельный текст. Неизвестные поля документа, неподдерживаемая версия и превышение лимита возвращают 422. Сервер не исполняет код.

Создание, лента, профиль и просмотр отдельного поста возвращают одинаковый `PostResponse`. У обычных постов поле `document` отсутствует. Старое поле `media_urls` сохранено для совместимости. Общий редактор его не отправляет.

### Messenger

| Метод | Путь | Auth | Тело | Ответ |
|---|---|---|---|---|
| GET | `/messenger/mode` | — | — | `false` для шифрования, `true` для открытого текста |
| GET | `/messenger/ws` | query `token` | `device_id` обязателен при шифровании | WebSocket |
| POST | `/messenger/chats` | ✓ | `{member_ids[], name?, is_group?}` | `ChatResponse` |
| GET | `/messenger/chats` | ✓ | `?device_id` | `ChatResponse[]` |
| GET | `/messenger/chats/{chat_id}/messages` | ✓ | `?device_id&before&limit` | `MessageResponse[]` |

Для зашифрованной истории передавайте `device_id`. Без него сервер возвращает маркер `e2ee` вместо копии сообщения для устройства.

В начале списка чатов сервер возвращает «Избранное» с `is_saved: true`. Чат создаётся при первом запросе списка или открытии диалога с собственным ID. Единственный участник — владелец, счётчик непрочитанных равен нулю. В этом чате веб-клиент поддерживает [интерактивные сообщения](PLUGINS.md#7-первый-прототип).

### MLS

В этой таблице пути указаны относительно `/api/e2e/v1`. Для всех запросов нужен access-токен. Примеры вызовов есть в [клиенте](../secure-client/src/relay.rs), форматы данных — в [mls-wire](../mls-wire/src/lib.rs).

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/directory` | Опубликовать каталог основного устройства |
| GET | `/accounts/{account}/directory` | Получить каталог аккаунта |
| GET, POST | `/packages` | Проверить запас или опубликовать пакеты ключей |
| POST | `/accounts/{account}/packages/reserve` | Зарезервировать пакет для вступления |
| GET, POST | `/groups` | Получить группы с курсором `after` (UUID) или создать группу |
| GET, POST | `/groups/{group}/events` | Прочитать события после номера `after` или добавить событие |
| PUT, GET | `/groups/{group}/files/{object}` | Загрузить или получить зашифрованный файл |
| POST, GET | `/pairings/{session}` | Начать привязку или проверить состояние сеанса |
| PUT | `/pairings/{session}/{step}` | Передать пакет шага `request` или `approval` |
| POST | `/devices` | Опубликовать дополнительное устройство |
| GET | `/accounts/{account}/additional-device` | Получить данные дополнительного устройства |
| GET, POST | `/devices/{device}/packages` | Проверить запас или опубликовать пакеты дополнительного устройства |
| POST | `/devices/{device}/packages/reserve` | Зарезервировать пакет дополнительного устройства |
| GET | `/devices/{device}/welcomes` | Получить приглашения с курсором `after` |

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
| POST | `/media/upload` | ✓ | multipart/form-data, опционально `?download=true` | `UploadResponse[]` |
| POST | `/media/resources` | ✓ | Бинарное тело. Для зашифрованных файлов добавить `?chat_id=UUID` | `{id}` |
| POST | `/media/resources/{id}/reuse?chat_id=UUID` | ✓ | Без тела. Проверяет наличие файла и право повторной привязки | `{id}` |
| GET | `/media/resources/{id}` | ✓ | Для чата указать `?chat_id=UUID`, для собственного черновика — `?preview=true` | Бинарное тело с `Content-Length` и `Cache-Control: private, no-store` |

`UploadResponse` содержит `{url, key}`. Веб-клиент использует этот маршрут для аватаров. Параметр `download=true` позволяет передать исходное имя файла при скачивании.

[Ресурсы плагинов](../backend/src/modules/media/resources.rs) хранятся в отдельном закрытом бакете `${S3_BUCKET}-resources`. Сервису нужны права на создание либо открытие бакета, запись, чтение и удаление объектов. При развёртывании сохраните запрет публичного чтения. Максимум на один файл составляет 200 МиБ плюс тег AES-GCM для чата. Одинаковые байты в одной области хранения получают один идентификатор.

Поле `media` в снимке документа v1 содержит массив записей `{ref,id,name,type,size}`. Для зашифрованных файлов внутри личного сообщения добавляются `key` и `iv`. Идентификатор `ref` локален для документа. В массиве `resources` версии плагина дескриптор публичного файла записывается строкой с префиксом `media:` и JSON. Устаревшие строки ресурсов не предоставляют доступа к хранилищу.

Клиент добавляет к `send_message` уникальные `media_ids` и `request_id`. Сервер связывает их с сообщением в одной транзакции. Только отправившее соединение получает `message_result` с полями `request_id` и `ok`. При ошибке черновик остаётся в редакторе. Если подтверждение потеряно, проверьте чат перед повторной отправкой.

[Миграция 0015](../backend/migrations/0015_media_resources.sql) связывает объект с версиями, черновиками, постами и сообщениями. Каждая связь увеличивает счётчик один раз. Временная загрузка резервирует файл на час до привязки. При удалении последней ссылки без активной резервации запись освобождается, а удаление из S3 попадает в очередь. Фоновая задача проверяет очередь каждые 30 секунд и повторяет неудачные удаления. [Миграция 0016](../backend/migrations/0016_media_plugins.sql) добавляет пять стартовых плагинов существующим и новым пользователям без смены плагина быстрого ввода.

### Формат ошибок

Ошибки [AppError](../backend/src/errors.rs) возвращаются в едином формате.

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

Итоговая схема после применения [миграций](../backend/migrations). Диаграммы связей приведены в [разделе 9 UML](ARCHITECTURE_UML.md#9-данные-postgresql).

| Миграция | Изменения |
|---|---|
| `0001_init.sql` | Пользователи, лента, веб-чат, уведомления, сессии и исходные ключи |
| `0002_e2ee_devices.sql` | Устройства веб-чата, ключи, копии сообщений и пакеты истории. Удаляет `user_key_bundles` и пересоздаёт `one_time_pre_keys` |
| `0003_mls_v1.sql` | Каталоги MLS, группы, участники, пакеты ключей и журнал событий |
| `0004_mls_objects.sql` | Метаданные зашифрованных вложений |
| `0005_mls_device_pairings.sql` | Сеансы привязки устройства |
| `0006_mls_device_admission.sql` | Дополнительные устройства, их пакеты ключей, эпохи и приглашения |
| `0007_saved_messages.sql` | Уникальный владелец чата «Избранное» |
| `0008_plugin_library.sql` | Плагины, версии и личная библиотека |
| `0009_public_plugin_versions.sql` | Публичные версии плагинов |
| `0010_quick_input.sql` | Выбор совместимого плагина для быстрого ввода |
| `0011_starter_plugins.sql` | Стартовый набор от Diffract |
| `0012_plugin_likes.sql` | Лайки плагинов |
| [`0013_post_documents.sql`](../backend/migrations/0013_post_documents.sql) | Необязательный снимок документа в `posts.document`. У существующих постов значение `NULL` |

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
  document JSONB NULL          — снимок интерактивного поста, миграция 0013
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
  saved_owner_id UUID UNIQUE FK→users  -- NULL для обычных чатов
  created_at TIMESTAMPTZ

chat_members
  chat_id UUID FK→chats
  user_id UUID FK→users
  role VARCHAR(20)        -- 'admin' | 'member'
  joined_at TIMESTAMPTZ
  last_read_message_id UUID FK→messages
  last_read_at TIMESTAMPTZ
  PK(chat_id, user_id)

messages
  id UUID PK
  chat_id UUID FK→chats
  sender_id UUID FK→users
  sender_device_id UUID FK→user_devices
  encrypted_content TEXT  -- маркер 'e2ee' или открытый текст в тестовом режиме
  nonce TEXT              -- пустая строка для маркера 'e2ee'
  message_type VARCHAR(20)
  created_at TIMESTAMPTZ

user_devices
  id UUID PK
  user_id UUID FK→users
  device_name TEXT
  identity_key, signed_pre_key, signed_pre_key_signature TEXT
  is_verified BOOLEAN
  created_at, last_seen_at TIMESTAMPTZ

one_time_pre_keys
  id UUID PK
  device_id UUID FK→user_devices
  key_data TEXT
  used BOOLEAN
  INDEX(device_id, used) WHERE used = FALSE

message_device_ciphertexts
  message_id UUID FK→messages
  device_id UUID FK→user_devices
  encrypted_content, nonce TEXT
  PK(message_id, device_id)

history_sync_packages
  id UUID PK
  user_id UUID FK→users
  sender_device_id UUID FK→user_devices
  recipient_device_id UUID UNIQUE FK→user_devices
  ciphertext, nonce TEXT
  created_at, expires_at TIMESTAMPTZ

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
```

Таблицы нативного чата связаны с `users` через идентификатор аккаунта. У MLS собственные устройства и журнал. В таблице ниже перечислены основные поля, полный набор ограничений задан в миграциях.

| Таблица | Первичный ключ | Содержимое |
|---|---|---|
| `mls_directories` | `account_id` | Основное устройство и подписанный реестр `roster` |
| `mls_groups` | `id` | Создатель, пара аккаунтов для DM, данные создания, позиция `head` и эпоха |
| `mls_group_members` | `group_id, account_id` | Участники группы |
| `mls_key_packages` | `account_id, reference` | Пакеты ключей основного устройства, срок действия и резервирование |
| `mls_events` | `group_id, sequence` | Отправитель, `frame_id`, шифротекст, эпоха и данные добавления устройства |
| `mls_objects` | `group_id, object_id` | Владелец, хеш и размер объекта. Сами байты хранятся в S3 |
| `mls_device_pairings` | `account_id, session_id` | Срок действия, запрос и подтверждение привязки |
| `mls_additional_devices` | `account_id` | Одно дополнительное устройство и его публикация |
| `mls_device_packages` | `device_id, reference` | Пакеты ключей дополнительного устройства |

---

## 13. Быстрый старт

### Требования

Для веб-приложения нужен [Docker Desktop](https://www.docker.com/products/docker-desktop/) с Linux-контейнерами или Docker Engine с Compose. Rust, Node.js и зависимости для веб-приложения устанавливаются в образах.

- Для запуска бэкенда с хоста или сборки [нативного клиента](../secure-client/Cargo.toml) нужны [Rust](https://rustup.rs/) stable и Cargo. Для нативного клиента указан минимум Rust 1.92. На Windows используйте MSVC с инструментами сборки C++ и Windows SDK.
- Для локального запуска Vite или Playwright нужны [Node.js](https://nodejs.org/) и npm. В CI используется Node.js 24.
- [sqlx-cli](https://github.com/launchbadge/sqlx/tree/main/sqlx-cli) нужен только для ручных операций с миграциями.

### Первый запуск

Выполняйте команды из корня проекта.

**1. Подготовьте конфигурацию.** Если `backend/.env` уже есть, сравните его с [шаблоном](../backend/.env.example) и сохраните свои значения. Для новой копии выберите команду под свою оболочку и выполните её из корня проекта.

**Git Bash, Linux и macOS**

```bash
cp -n backend/.env.example backend/.env
```

**PowerShell**

```powershell
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
```

Создайте случайный ключ и вставьте результат в `JWT_SECRET` в `backend/.env`. Храните его только в локальном файле.

```bash
docker run --rm node:24-alpine node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

**2. Соберите и запустите приложение.** Compose дождётся готовности всех пяти сервисов.

```bash
docker compose up -d --build --wait
docker compose ps
```

Откройте [Diffract](http://127.0.0.1:5173/). После закрытия терминала контейнеры продолжат работу. При следующем запуске Docker они поднимутся автоматически, если вы не остановили их вручную (`restart: unless-stopped`).

**3. Проверьте API.** Первый запрос должен вернуть `204 No Content`, второй — `false` при настройках из шаблона. В Windows PowerShell используйте `curl.exe`.

```bash
curl -i http://127.0.0.1:3000/api/health
curl http://127.0.0.1:5173/api/messenger/mode
```

### Разработка

- Сохраняйте изменения в `frontend/src` на хосте. Vite обновляет React и CSS в открытом браузере. В контейнер также подключены `frontend/index.html` и `frontend/vite.config.js`.
- После изменения зависимостей фронтенда выполните `docker compose up -d --build --wait frontend`.
- После правок Rust, `mls-wire` или миграций выполните `docker compose up -d --build --wait backend`. Изменения `backend/.env` применяются через `docker compose up -d --wait backend`.

Для [нативного MLS-клиента](#нативный-mls-клиент) нужен работающий бэкенд и зарегистрированный аккаунт. Vite для работы нативного клиента не требуется.

### Сброс базы данных

Для обычной остановки выполните `docker compose stop`. Для повторного запуска используйте `docker compose up -d --wait`. Команда `docker compose down` удаляет контейнеры и сеть, сохраняя именованные тома.

> **Внимание.** Команда `docker compose down -v` удаляет тома этого проекта, включая данные PostgreSQL, Redis, Silo и Elasticsearch. Используйте её только для полного сброса локального окружения. После сброса повторите запуск с шага 2.

### Тестирование чата с двумя аккаунтами

1. Откройте [веб-приложение](http://127.0.0.1:5173) в обычном окне браузера и зарегистрируйте `user1`.
2. Откройте тот же адрес в режиме инкогнито и зарегистрируйте `user2`.
3. В первом окне выберите **Chats → + New → Direct**, введите `user2` и нажмите **Start**.
4. Отправьте сообщение. Во втором окне откройте чат, ответьте и проверьте историю после обновления страницы.

### Автоматические сценарии Playwright

Используйте отдельную тестовую БД, Redis и S3-бакет. Тесты создают аккаунты, чаты и объекты. Команды ниже выполняются в `frontend` после `npm ci`. Если используете комплектный Chromium, один раз выполните `npx playwright install chromium`.

[В CI](../.github/workflows/staging.yml) два прогона. Настройка `PLAIN_WEB_CHAT` читается бэкендом при старте. После её изменения перезапустите бэкенд и проверьте `/api/messenger/mode`.

| Прогон | Бэкенд | Команда в Git Bash |
|---|---|---|
| Основные сценарии | `PLAIN_WEB_CHAT=true` | `npm run test:e2e` |
| Шифрование веб-чата | `PLAIN_WEB_CHAT=false` | `E2E_ENCRYPTED_WEB_CHAT=true npm run test:e2e -- encrypted-chat.spec.js` |

Для второго прогона в PowerShell задайте `$env:E2E_ENCRYPTED_WEB_CHAT = "true"` и выполните `npm run test:e2e -- encrypted-chat.spec.js`. Без этого флага тесты шифрования пропускаются.

Playwright сам запускает Vite на `127.0.0.1:4175` и копирует ресурсы эмодзи. По умолчанию Vite использует API на `127.0.0.1:3000`. Для другого адреса задать `DIFFRACT_API_ORIGIN`. При использовании уже запущенного фронтенда задать `E2E_BASE_URL` и заранее подготовить на нём ресурсы эмодзи. Установленный Chrome или Edge можно выбрать через `E2E_BROWSER_CHANNEL=chrome` или `E2E_BROWSER_CHANNEL=msedge`.

| Сценарий | Что проверяется |
|---|---|
| Шифрование веб-чата | Получатель читает сообщение после перезагрузки. Запрос истории без `device_id` возвращает маркер `e2ee`. |
| Устройства и ключи | Подтверждение второго устройства, перенос зашифрованной истории и проверка пароля при экспорте ключа восстановления. |
| Личный чат и история | Создание одного чата на пару, доставка многострочного текста, история по страницам, непрочитанные и прочитанные сообщения, индикатор набора, копирование и удаление. |
| Групповой чат | Валидация имени и состава, чипы участников, доставка группе, история после перезагрузки и отсутствие чата у постороннего аккаунта. |
| Аккаунт и устройства | Регистрация, вход, выход, продление сессии, смена аккаунта, доставка в независимые браузерные профили и синхронизация после повторного входа. |
| Отображение и управление | Форматирование, волна, радуга, печатная машинка и эмодзи. Превью и удаление до отправки, одиночное фото, галерея, видео со звуком и без звука, управление просмотрщиком и скачивание исходных байтов. |
| Гонки интерфейса и узкий экран | История при задержке ответа, новые события во время загрузки, переключение чатов и доступность элементов управления в узком окне. |
| Социальные функции | Редактирование профиля, подписка, лента, открытие, лайк и удаление поста. [Проверки API постов](../frontend/tests/e2e/posts-api.spec.js) охватывают валидацию и совместимость. |
| Общий редактор | [Посты от лица автора и читателя](../frontend/tests/e2e/interactive-posts.spec.js), [мобильная компоновка](../frontend/tests/e2e/mobile-composer.spec.js), [подсказки JavaScript](../frontend/tests/e2e/intellisense.spec.js). |

Проверки используют реальный API и WebSocket. Тестовые WebM содержат короткие синтетические ролики VP8, один из них с тестовым тоном Opus. Трассы и снимки экрана падающих тестов пишутся в `frontend/test-results`. Для запуска сценария можно передать фильтр `npm run test:e2e -- -g "group"`.

### Полезные команды

Из корня проекта можно проверить Rust-пакеты без запуска серверов и посмотреть состояние локальных сервисов.

```bash
cargo check --locked --manifest-path backend/Cargo.toml
cargo check --locked --manifest-path secure-client/Cargo.toml
docker compose logs -f frontend backend postgres redis minio
docker compose exec postgres psql -U diffract -d diffract
```

Для ручной работы с миграциями и сборки бэкенда перейдите в каталог `backend`.

```bash
# Установка sqlx-cli нужна только один раз
cargo install sqlx-cli --no-default-features --features rustls,postgres
sqlx migrate info
sqlx migrate run
cargo build --locked --release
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

Пример роутера предполагает, что вы также добавили в `handlers.rs` обработчик `list_comments` для чтения через `CommentsRepo::get_for_post()`.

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

Миграция применится при следующем запуске пересобранного бэкенда (`docker compose up -d --build --wait backend`).

---

## 15. План реализации E2E шифрования

### Нативный MLS-клиент

Нативный клиент `secure-client` использует OpenMLS 0.9 и Rust-интерфейс egui. Он подключается к тому же аккаунту Diffract и ведёт отдельный журнал `/api/e2e/v1`. Доступны личные и групповые текстовые чаты с фиксированным составом, ручная проверка контактов по кодам, локальная история, доставка после офлайна и шифрование файлов до 8 МиБ. Если оба участника одновременно начнут личный чат, они попадут в одну проверенную MLS-группу. Сохранение файла проверяет каждый блок и конечный тег. Сервер получает только MLS-шифротекст, зашифрованные файлы и метаданные доставки. Названия файлов и их ключи передаются внутри MLS-сообщений. Закрытые ключи устройств хранятся локально. Отдельный приватный S3-бакет создаётся при первой загрузке.

Запустите бэкенд по [инструкции](#13-быстрый-старт) и зарегистрируйте аккаунты в веб-приложении. В [secure-client](../secure-client/src/main.rs) по умолчанию выбран сервер `http://127.0.0.1:3000`. Его можно изменить в окне входа или через `DIFFRACT_API_URL`. Указывайте адрес без `/api`. HTTP разрешён только для `localhost` и петлевых IP-адресов, для остальных серверов нужен HTTPS.

Запустите клиент из корня проекта.

```bash
cargo run --locked --manifest-path secure-client/Cargo.toml
```

Войдите на двух установках под разными аккаунтами. Каждый клиент создаст локальные ключи и опубликует открытые данные. Обменяйтесь кодами через независимый канал, подтвердите другого участника в каждом клиенте и примите приглашение в защищённый чат. Для группы каждый участник подтверждает остальные идентичности. В группе может быть до [8 аккаунтов](../mls-wire/src/lib.rs), включая создателя.

Миграции `0003`–`0006` добавляют таблицы MLS. Миграция `0002_e2ee_devices.sql` по-прежнему описывает таблицы прежнего механизма шифрования веб-чата и его историю.

На стенде веб-чат использует прежнее шифрование для зарегистрированных устройств. В отдельном стеке GitHub Actions проверяются оба режима, включая обычный чат с `PLAIN_WEB_CHAT=true`. Настройка веб-чата не влияет на нативный MLS-клиент.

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

> Подразделы 15.1–15.7 описывают целевую архитектуру и критерии проверки. Реализованные сценарии и ограничения перечислены [выше](#нативный-mls-клиент), текущие маршруты — в [API Reference](#mls).

**Цель.** Текст личных и групповых чатов, вложения, превью и резервные копии читаются только на устройствах, которым пользователи предоставили доступ. Перехват трафика и полный доступ к Axum, PostgreSQL, Redis, MinIO, журналам, почте восстановления и веб-деплою не должны давать ключей или возможность незаметно добавить серверное устройство к проверенной переписке.

| В области защиты | Что остаётся доступно сервису |
|---|---|
| Текст, ответы, правки, реакции, подтверждения прочтения и названия приватных групп | Идентификаторы аккаунтов, устройств, маршрутов и получателей, время, IP-адреса, размеры объектов и факт активности |
| Байты и имена файлов, MIME, миниатюры, архивы | Зашифрованные объекты, их размеры, факт загрузки и скачивания |
| Ключи устройств и состояние чатов | Публичные ключи, подписанные списки устройств и пакеты MLS для вступления |

Лента, публичные профили и посты работают по прежней серверной модели. Закрытые поля вне переписки потребуют собственной схемы защиты. E2E не защищает от уже заражённого устройства, скриншотов получателя и раскрытия ключа резервной копии. Захваченный сервис может задерживать сообщения, отключать доставку, скрывать отзыв устройства или разным участникам показывать разные ветки истории. Защита от доступа через украденное устройство после отзыва начинается у конкретного отправителя, когда его клиент увидел отзыв и применил исключение из группы.

**Поставка клиента.** Текущий десктопный клиент использует egui. Для релиза требуется независимый канал распространения и проверка подписи. Интерфейс, обработчики сообщений и ресурсы входят в пакет. Сборка, подпись и цепочка обновлений отделены от инфраструктуры Diffract. Для первой установки пользователь получает пакет из доверенного магазина с проверенным издателем или из отдельного канала с независимо подтверждённым ключом издателя. Клиент проверяет подпись до установки и отклоняет откат на более старую версию. Обновляющий ключ хранится за пределами API, веб-хостинга и их CI-учёток. Окно чата не загружает удалённый HTML или код. Текст и форматирование выводятся через ограниченный набор безопасных элементов, файлы не открываются автоматически, сторонние ссылки и картинки не загружаются фоном. При захвате веб-хостинга злоумышленник может заменить JavaScript и прочитать текст в браузере. [Модель подписанных обновлений TUF](https://theupdateframework.io/docs/metadata/)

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

**Вложения.** [Нативный клиент](../secure-client/src/attachment.rs) создаёт случайный ключ для каждого файла. Он шифрует блоки через `dryoc` (XChaCha20-Poly1305), связывает их с версией протокола, группой, файлом и порядковым номером. Перед сохранением клиент проверяет размер, порядок блоков и завершающий тег. Манифест с идентификатором, именем, размером и ключом файла передаётся внутри MLS-сообщения. Через [обработчики файлов](../backend/src/modules/mls/files.rs) сервер проверяет участие аккаунта в группе и передаёт шифротекст в приватный бакет.

В плане остаются шифрование миниатюр с отдельными ключами, краткосрочные разрешения на операции с конкретным объектом, прекращение выдачи разрешений после отзыва устройства, докачка зашифрованных блоков и очистка неподтверждённых объектов.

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

Префикс `/api/e2e/v1` уже используется. В таблице ниже приведены предложения по развитию протокола. В частности, единый `sync`, `ws-ticket` и разрешения `objects` пока не реализованы. Фактические [маршруты MLS](#mls) используют журналы групп и передачу файлов через бэкенд.

| Вызов | Контракт |
|---|---|
| `GET accounts/{id}/devices`, публикация следующей подписанной ревизии | Возвращает цепочку от запрошенного хеша до головы и подписанный реестр. Серверный CAS защищает от штатных гонок, клиент проверяет подписи и непрерывность сам. |
| Публикация и выдача `KeyPackage` | Выдача для конкретного устройства отмечает пакет использованным в одной транзакции. Повтор с тем же идентификатором запроса возвращает этот пакет, новый запрос получает новый пакет. |
| `POST groups`, `POST groups/{id}/events` | Создание группы или запись события с ожидаемой эпохой, идентификатором попытки и байтами MLS. На устаревшую эпоху возвращается конфликт и позиция для догоняющего чтения. |
| `GET sync?after=…`, `GET groups/{id}/events?after=…` | Устройство получает адресованные ему `Welcome`, уведомления об изменениях групп и непрерывные страницы групповых журналов. Уведомления заменяемы, последовательность проверяется по журналу. |
| `POST ws-ticket`, `POST objects` | Выдаёт одноразовый билет на подключение или разрешение на операцию с одним объектом. Доступ к данным не зависит от того, успело ли устройство получить push или WS-сигнал. |

1. Сохранить разделение истории веб-чата и MLS. При переходе между клиентами показывать, к какому чату относится история. При ошибке шифрования сохранять черновик и исключить автоматический переход к открытому тексту.
2. Организовать подписанную поставку десктопного клиента. Расширить поддержку устройств, добавить передачу управления, отзыв и изменение состава групп. Для переноса истории и резервного архива проверить сценарии разрыва доставки.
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
- [ ] **N+1 в ленте** — получать автора и состояние лайка вместе с постами в `PostsRepo::feed()`
- [ ] **N+1 в чатах** — заменить отдельные SELECT участников на батчевый `WHERE id = ANY($1)`
- [ ] **CORS** — ограничить `allow_origin` до `diffract.ru` через конфиг вместо `Any`

### Итерация 2 — Фичи мессенджера

- [ ] **Безопасная WS-аутентификация** — токен первым сообщением, не в URL
- [x] **MLS** — нативный клиент, отдельный журнал, зашифрованные файлы и привязка второго устройства
- [ ] **Развитие MLS** — подпись поставки клиента, отзыв устройств, перенос истории и резервный архив ([раздел 15](#15-план-реализации-e2e-шифрования))
- [x] **Групповые чаты через UI** — форма создания с множественным выбором участников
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

- [ ] **Rate limiting** — ограничить частоту запросов по IP и идентификатору пользователя
- [ ] **Верификация email** — отправка кода, подтверждение, поле `is_verified`
- [ ] **Блокировки пользователей** — таблица `blocks`, фильтрация в ленте и мессенджере
- [ ] **Алгоритмическая лента** — скоринг постов через Redis Sorted Sets (лайки × вес + свежесть)
- [ ] **Redis Pub/Sub для WS** — при масштабировании добавить рассылку между экземплярами бэкенда. Сейчас `ConnectionHub` работает в памяти одного процесса

### Итерация 6 — Деплой

- [x] **Dockerfile** — упаковка собранного в CI бэкенда и фронтенда в два образа
- [x] **Caddy** — раздача фронтенда, обратный прокси и HTTPS на [стенде](../deploy/staging/README.md)
- [x] **GitHub Actions** — сборка и тестирование при pull request и push в `main`, деплой после успешных проверок при push в `main` с настроенным окружением `staging`
- [ ] **Мониторинг** — Prometheus + Grafana или аналог
