# Diffract — UML-диаграммы архитектуры

Диаграммы Mermaid показывают компоненты Diffract, обмен сообщениями и связи таблиц. Команды запуска и настройки окружения приведены в [разделе 13 основной документации](ARCHITECTURE.md#13-быстрый-старт).

## 1. Общая архитектура и развёртывание

```mermaid
flowchart LR
    browser["Браузер"]
    vite["Vite :5173"]
    client["secure-client<br/>Rust + egui + OpenMLS"]
    api["Бэкенд :3000<br/>Rust + Tokio + Axum"]
    pg[("PostgreSQL 16")]
    redis[("Redis 7")]
    minio[("Silo (S3)<br/>два бакета")]

    browser -->|HTTP и WebSocket| vite
    vite -->|/api| api
    client -->|HTTP API и журнал MLS| api
    api -->|SQLx| pg
    api -->|Подключение при старте| redis
    api -->|S3 API| minio
    browser -->|Публичные медиа| minio
```

Локально [Docker Compose](../docker-compose.yml) запускает PostgreSQL (`5432`), Redis (`6379`), Silo (`9000`), бэкенд (`3000`) и Vite (`5173`). Vite читает исходники с хоста и пересылает запросы к API внутри сети Compose. Elasticsearch (`9200`) доступен в профиле `search`.

**Тестовый стенд**

```mermaid
flowchart LR
    web["Браузер"] -->|HTTPS и WSS| caddy["Caddy<br/>diffract.ru"]
    native["Нативный клиент"] -->|HTTPS| caddy
    caddy -->|Статика| dist["Сборка Vite"]
    caddy -->|/api/*| backend["backend:3000"]
    caddy -->|Чтение публичных медиа| store[("object-store:9000")]
    backend -->|S3| store
    backend --> db[("PostgreSQL")]
    backend --> cache[("Redis")]
```

[GitHub Actions](../.github/workflows/staging.yml) собирает приложения и проверяет образы в изолированном стеке. При push в `main` после успешных тестов задание деплоя использует окружение `staging`. [Caddy](../deploy/staging/Caddyfile) раздаёт фронтенд и проксирует запросы. Подробности — в [документации стенда](../deploy/staging/README.md).

## 2. Backend: компонентная UML-диаграмма

```mermaid
flowchart TB
    web["Браузер"] --> router
    desktop["secure-client"] --> router
    router["Axum Router<br/>CORS, трассировка и лимиты"]
    router --> social["Auth, Users, Posts,<br/>Notifications"]
    router --> chat["Messenger, Devices<br/>REST и WebSocket"]
    router --> media["Media<br/>загрузка файлов"]
    router --> mls["MLS<br/>каталог, группы, журнал, файлы"]
    social --> state
    chat --> state
    media --> state
    mls --> state
    state["AppState<br/>PgPool, Redis, Config, S3Client, ConnectionHub"]
    mls -.-> wire["mls-wire<br/>общие типы протокола"]
    desktop -.-> wire
```

[Бэкенд](../backend/src/main.rs) собирается в один бинарник. Обработчики получают `State<AppState>`. Защищённые HTTP-маршруты используют `AuthUser`, для персонализации публичных данных есть `OptionalAuthUser`. При подключении WebSocket токен проверяет `ws_handler`.

Библиотека `mls-wire` подключается при сборке бэкенда и нативного клиента. Пунктир показывает зависимость от библиотеки.

## 3. Backend: маршруты и модули

```mermaid
classDiagram
    direction LR
    class AppState {
      +PgPool db
      +RedisConnectionManager redis
      +Config config
      +S3Client s3_client
      +ConnectionHub hub
    }

    class Router {
      +GET_api_health
      +api_auth
      +api_devices
      +api_users
      +api_posts
      +api_messenger
      +api_e2e_v1
      +api_notifications
      +api_media
    }

    class AuthModule {
      +POST_register
      +POST_login
      +POST_refresh
      +POST_logout
      +POST_logout_session
      +GET_me
      +POST_verify_password
    }
    class UsersModule {
      +GET_user_profile
      +PATCH_profile
      +POST_DELETE_follow
      +GET_followers_following
    }
    class PostsModule {
      +POST_create
      +GET_feed
      +GET_DELETE_post
      +POST_DELETE_like
    }
    class MessengerModule {
      +GET_mode
      +GET_websocket
      +POST_GET_chats
      +GET_chat_messages
    }
    class DevicesModule {
      +POST_GET_devices
      +POST_approve_device
      +DELETE_device
      +POST_pre_keys
      +GET_user_bundles
      +POST_GET_DELETE_history_sync
    }
    class MlsModule {
      +POST_directory
      +GET_account_directory
      +GET_POST_packages
      +POST_reserve_package
      +GET_POST_groups
      +GET_POST_group_events
      +GET_PUT_group_files
      +GET_POST_PUT_pairings
      +POST_devices
      +GET_device_welcomes
    }
    class NotificationsModule {
      +GET_notifications
      +GET_unread_count
      +PATCH_read_all
      +PATCH_read_one
    }
    class MediaModule {
      +POST_upload
    }

    Router --> AppState
    Router --> AuthModule
    Router --> UsersModule
    Router --> PostsModule
    Router --> MessengerModule
    Router --> DevicesModule
    Router --> MlsModule
    Router --> NotificationsModule
    Router --> MediaModule
```

Названия в диаграмме сокращены. Полные пути, параметры и способы авторизации перечислены в [API Reference](ARCHITECTURE.md#11-api-reference). Веб-чат использует `/api/messenger` и `/api/devices`, нативный клиент — `/api/e2e/v1`.

## 4. Backend: зависимости от внешних хранилищ

```mermaid
flowchart LR
    auth["Auth, Users, Posts, Notifications"] --> pg[("PostgreSQL")]
    msg["Messenger"] --> pg
    devices["Devices"] --> pg
    msg --> hub["ConnectionHub<br/>в памяти процесса"]
    devices --> hub
    media["Media"] --> publicBucket[("Публичный бакет<br/>посты, аватары, файлы веб-чата")]
    mls["MLS"] -->|Группы, события и метаданные| pg
    mls --> privateBucket[("Приватный бакет<br/>зашифрованные файлы MLS")]
    startup["Запуск бэкенда"] --> redis[("Redis")]
```

`ConnectionHub` маршрутизирует события только внутри одного процесса. Redis подключается при старте, но модули пока не используют его для рассылки. Поисковые запросы и индексация в Elasticsearch не реализованы.

## 5. Frontend: компонентная UML-диаграмма

```mermaid
flowchart TB
    html["index.html"] --> main["main.jsx"]
    main --> css["style.css"]
    main --> app["App.jsx<br/>сессия и навигация"]
    app --> pages["Вход, лента, профиль и уведомления"]
    app --> chat["Чат и устройства"]
    pages --> api["api.js<br/>REST, JWT и WebSocket"]
    chat --> api
    chat --> crypto["crypto.js<br/>ключи веб-устройств"]
    chat --> composer["Общий Composer"]
    pages --> composer
    composer --> emoji["Эмодзи<br/>npm run copy-emoji"]
    composer --> editor["DocumentComposer<br/>библиотека и CodeMirror"]
    editor --> hints["Web Worker<br/>TypeScript и plugin.d.ts"]
    editor --> frame["DocumentFrame<br/>одна песочница на документ"]
    chat --> published["PublishedDocument<br/>свои посты и Избранное"]
    pages --> published
    published --> frame
    api --> tokens["localStorage<br/>access_token и refresh_token"]
    api --> rest["HTTP fetch /api"]
    api --> ws["WebSocket<br/>/api/messenger/ws"]
    crypto --> indexed["IndexedDB<br/>diffract-crypto / keys"]
    crypto --> webcrypto["Web Crypto API<br/>X25519, HKDF, AES-GCM"]
    rest --> backend["Rust backend"]
    ws --> backend
```

[App.jsx](../frontend/src/App.jsx) управляет сессией и навигацией между экранами React. [useConnection](../frontend/src/chat/useConnection.js) связывает жизненный цикл WebSocket с активной сессией. `api.js` централизует REST-вызовы и обновление JWT. `crypto.js` хранит приватные и сессионные ключи в IndexedDB браузера.

## 6. Сценарий аутентификации

```mermaid
sequenceDiagram
    actor U as Пользователь
    participant UI as App.jsx и api.js
    participant API as Axum / Auth
    participant S as AuthService
    participant DB as PostgreSQL

    U->>UI: Ввод login/password
    UI->>API: POST /api/auth/login
    API->>S: login(credentials)
    S->>DB: найти пользователя
    DB-->>S: user + password_hash
    S->>S: Argon2 verify + JWT pair
    S->>DB: сохранить hash refresh token
    S-->>API: access + refresh + user
    API-->>UI: AuthResponse
    UI->>UI: localStorage: access_token, refresh_token

    UI->>API: защищённый REST request
    API->>API: AuthUser проверяет Bearer JWT
    API-->>UI: данные или 401
    opt Ответ 401 с токеном
        UI->>API: POST /api/auth/refresh
        API->>S: refresh
        S->>DB: Заменить хеш refresh-токена в транзакции
        alt Успех
            S-->>API: Новая пара токенов
            API-->>UI: Обновить токены
            UI->>API: Повторить исходный запрос
        else Обновление не удалось
            API-->>UI: Ошибка
            UI->>UI: Очистить токены и завершить сеанс
        end
    end
```

При выходе веб-клиент вызывает `POST /api/auth/logout/session` для одной сессии. Отдельный маршрут `POST /api/auth/logout` отзывает все refresh-токены аккаунта.

## 7. Сценарий чата и E2EE

**Веб-чат.** При входе браузер определяет режим через `GET /api/messenger/mode`. Диаграмма показывает подключение отправителя и доставку уже подключённому получателю.

```mermaid
sequenceDiagram
    participant A as Браузер A
    participant API as REST API
    participant WS as WebSocket и ConnectionHub
    participant DB as PostgreSQL
    participant B as Браузер B

    A->>API: GET /api/messenger/mode
    alt false — шифрование для устройств
        opt Первое подключение устройства
            A->>A: Создать ключи и сохранить в IndexedDB
            A->>API: POST /api/devices
            API->>DB: Зарегистрировать устройство и открытые ключи
            API-->>A: device_id и is_verified
        end
        A->>WS: Подключиться с token и device_id
        WS->>DB: Проверить принадлежность устройства
        A->>API: GET /api/devices/user-bundles/{user_id}
        API-->>A: Ключи подтверждённых устройств
        A->>A: encryptForDevices
        A->>WS: send_message с device_ciphertexts
        WS->>DB: messages и message_device_ciphertexts
        WS-->>B: new_message с копией для устройства B
        B->>B: decryptMessage
    else true — тестовый режим
        A->>WS: Подключиться с token
        A->>WS: send_message с открытым текстом
        WS->>DB: messages
        WS-->>B: new_message с открытым текстом
    end
```

По умолчанию `PLAIN_WEB_CHAT=false`. В этом режиме `messages` содержит маркер `e2ee`, а шифротекст и `nonce` для каждого устройства хранятся в `message_device_ciphertexts`. Для чтения своей копии истории браузер передаёт `device_id`. JWT передаётся в параметрах URL при открытии WebSocket.

**Нативный MLS-чат.** Клиенты используют те же учётные записи, но ведут отдельный журнал. На диаграмме показан обмен после проверки контактов и создания группы. Пути указаны относительно `/api/e2e/v1`.

```mermaid
sequenceDiagram
    participant A as secure-client A
    participant API as MLS API
    participant DB as PostgreSQL
    participant B as secure-client B

    A->>A: Зашифровать сообщение в текущей эпохе
    A->>API: POST /groups/{group}/events
    API->>DB: Проверить участие, frame_id и эпоху
    API->>DB: Записать событие и обновить позицию журнала
    API-->>A: Событие с номером sequence
    B->>API: GET /groups/{group}/events?after=…
    API->>DB: Прочитать события после сохранённой позиции
    API-->>B: Страница событий
    B->>B: Проверить и расшифровать сообщения
```

После успешной привязки второе устройство получает новые сообщения с момента вступления в группу. Подробности и ограничения — в [разделе о нативном клиенте](ARCHITECTURE.md#нативный-mls-клиент).

## 8. Сценарий загрузки медиа

```mermaid
sequenceDiagram
    participant B as Браузер
    participant API as Media API
    participant S3 as Публичный бакет
    participant Users as Users API

    B->>API: POST /api/media/upload с файлами и Bearer JWT
    API->>API: Проверить авторизацию и размер запроса
    API->>S3: PutObject
    S3-->>API: Объект сохранён
    API-->>B: Массив пар url и key
    B->>Users: PATCH /api/users/profile с avatar_url
    Users-->>B: Обновлённый профиль
    B->>S3: Получить файл по URL
```

Лимит тела multipart-запроса — 200 МиБ. Схема показывает загрузку [аватара](../frontend/src/social/Profile.jsx). Локально браузер читает файлы напрямую из объектного хранилища, на стенде — через Caddy.

**Веб-чат и посты** сохраняют просмотр старых медиа. Общий редактор отправляет текст или снимок документа с [файлами плагинов](PLUGINS.md#медиа-и-файлы). В личных чатах клиент шифрует выбранные файлы до загрузки. Сервис хранит объекты в закрытом бакете и проверяет доступ при чтении.

**Нативный клиент** шифрует файл до 8 МиБ перед отправкой. `PUT /api/e2e/v1/groups/{group}/files/{object}` передаёт шифротекст через бэкенд в приватный бакет. Получатель запрашивает его через `GET` по тому же пути. Ключ и имя файла входят в зашифрованное MLS-сообщение.

## 9. Данные PostgreSQL

**Социальные функции и веб-чат** (включая [миграцию 0013](../backend/migrations/0013_post_documents.sql) для снимков постов)

```mermaid
erDiagram
    direction LR
    USERS ||--o{ FOLLOWS : follower
    USERS ||--o{ FOLLOWS : following
    USERS ||--o{ POSTS : authors
    USERS ||--o{ POST_LIKES : likes
    POSTS ||--o{ POST_LIKES : receives
    CHATS ||--o{ CHAT_MEMBERS : contains
    USERS |o--o| CHATS : saved_messages
    USERS ||--o{ CHAT_MEMBERS : joins
    CHATS ||--o{ MESSAGES : contains
    USERS ||--o{ MESSAGES : sends
    USERS ||--o{ USER_DEVICES : owns
    USER_DEVICES ||--o{ ONE_TIME_PRE_KEYS : provides
    USER_DEVICES |o--o{ MESSAGES : sends
    MESSAGES |o--o{ CHAT_MEMBERS : last_read
    MESSAGES ||--o{ MESSAGE_DEVICE_CIPHERTEXTS : encrypted_for
    USER_DEVICES ||--o{ MESSAGE_DEVICE_CIPHERTEXTS : receives
    USERS ||--o{ NOTIFICATIONS : receives
    USERS ||--o{ REFRESH_TOKENS : authenticates
    USERS ||--o{ HISTORY_SYNC_PACKAGES : owns
    USER_DEVICES ||--o{ HISTORY_SYNC_PACKAGES : sender
    USER_DEVICES ||--o| HISTORY_SYNC_PACKAGES : recipient

    USERS {
      uuid id PK
      string username UK
      string email UK
      string password_hash
    }
    FOLLOWS {
      uuid follower_id PK
      uuid following_id PK
    }
    POSTS {
      uuid id PK
      uuid author_id FK
      text content
      jsonb document
      text_array media_urls
    }
    POST_LIKES {
      uuid user_id PK
      uuid post_id PK
    }
    CHATS {
      uuid id PK
      uuid saved_owner_id FK, UK
      boolean is_group
      string name
    }
    CHAT_MEMBERS {
      uuid chat_id PK
      uuid user_id PK
      uuid last_read_message_id FK
      datetime last_read_at
    }
    MESSAGES {
      uuid id PK
      uuid chat_id FK
      uuid sender_id FK
      uuid sender_device_id FK
      text encrypted_content
      text nonce
    }
    USER_DEVICES {
      uuid id PK
      uuid user_id FK
      text identity_key
      boolean is_verified
    }
    ONE_TIME_PRE_KEYS {
      uuid id PK
      uuid device_id FK
      text key_data
      boolean used
    }
    MESSAGE_DEVICE_CIPHERTEXTS {
      uuid message_id PK
      uuid device_id PK
      text encrypted_content
      text nonce
    }
    NOTIFICATIONS {
      uuid id PK
      uuid user_id FK
      string notification_type
      json data
      boolean is_read
    }
    REFRESH_TOKENS {
      uuid id PK
      uuid user_id FK
      text token_hash
      datetime expires_at
    }
    HISTORY_SYNC_PACKAGES {
      uuid user_id FK
      uuid id PK
      uuid sender_device_id FK
      uuid recipient_device_id FK
      text ciphertext
      datetime expires_at
    }
```

**Нативный MLS-чат** (миграции `0003`–`0006`). Показаны основные связи по внешним ключам. Каталог и дополнительное устройство относятся к одному аккаунту. В `mls_objects` хранятся метаданные вложений.

```mermaid
erDiagram
    direction LR
    USERS ||--o| MLS_DIRECTORIES : owns
    USERS ||--o{ MLS_GROUPS : creates
    USERS ||--o{ MLS_GROUP_MEMBERS : joins
    MLS_GROUPS ||--o{ MLS_GROUP_MEMBERS : contains
    MLS_DIRECTORIES ||--o{ MLS_KEY_PACKAGES : publishes
    MLS_GROUPS |o--o{ MLS_KEY_PACKAGES : uses
    MLS_GROUPS ||--o{ MLS_EVENTS : orders
    USERS ||--o{ MLS_EVENTS : sends
    MLS_GROUPS ||--o{ MLS_OBJECTS : contains
    USERS ||--o{ MLS_OBJECTS : uploads
    MLS_DIRECTORIES ||--o{ MLS_DEVICE_PAIRINGS : initiates
    MLS_DIRECTORIES ||--o| MLS_ADDITIONAL_DEVICES : authorizes
    MLS_ADDITIONAL_DEVICES ||--o{ MLS_DEVICE_PACKAGES : publishes
    MLS_GROUPS |o--o{ MLS_DEVICE_PACKAGES : uses

    MLS_DIRECTORIES {
      uuid account_id PK, FK
      uuid device_id UK
      bytea roster
    }
    MLS_GROUPS {
      uuid id PK
      uuid creator_id FK
      bigint head
      bigint epoch
    }
    MLS_GROUP_MEMBERS {
      uuid group_id PK, FK
      uuid account_id PK, FK
    }
    MLS_KEY_PACKAGES {
      uuid account_id PK, FK
      bytea reference PK
      uuid group_id FK
    }
    MLS_EVENTS {
      uuid group_id PK, FK
      bigint sequence PK
      uuid sender_id FK
      uuid frame_id
      bigint epoch
      bytea ciphertext
    }
    MLS_OBJECTS {
      uuid group_id PK, FK
      uuid object_id PK
      uuid owner_id FK
      bytea digest
      int byte_count
    }
    MLS_DEVICE_PAIRINGS {
      uuid account_id PK, FK
      uuid session_id PK
      datetime expires_at
    }
    MLS_ADDITIONAL_DEVICES {
      uuid account_id PK, FK
      uuid device_id UK
    }
    MLS_DEVICE_PACKAGES {
      uuid device_id PK, FK
      bytea reference PK
      uuid group_id FK
    }
```

Полная схема с ограничениями и индексами находится в [SQL-миграциях](../backend/migrations).

## 10. Что важно помнить при чтении проекта

- Веб-приложение и нативный клиент работают с одним бэкендом и общими аккаунтами. История, ключи и устройства двух чатов разделены.
- PostgreSQL и Redis нужны при запуске. Для загрузки файлов нужен S3. Elasticsearch пока не участвует в обработке запросов.
- `ConnectionHub` хранит подключения в памяти одного процесса. MLS-клиенты получают события опросом журнала в PostgreSQL через HTTP API.
- Локально запросы браузера к API проксирует Vite, на стенде — Caddy.
- Реализованные маршруты перечислены в [API Reference](ARCHITECTURE.md#11-api-reference). Предложения по развитию MLS приведены в [разделе 15](ARCHITECTURE.md#15-план-реализации-e2e-шифрования).
