interface PluginMediaInfo {
  readonly ref: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

type PluginResource = string | PluginMediaInfo;

interface PluginMedia {
  /** Файлы текущего документа.
   * @example const [photo] = plugin.media.list()
   */
  list(): PluginMediaInfo[];
  /** Принимает описание файла, UUID или строку media:UUID.
   * @example const file = plugin.media.info(ref)
   */
  info(resource: PluginResource): PluginMediaInfo | null;
  /** Возвращает содержимое файла.
   * @example const text = await (await plugin.media.blob(file)).text()
   */
  blob(resource: PluginResource): Promise<Blob>;
  /** Временный адрес для этого документа.
   * @example image.src = await plugin.media.url(file)
   */
  url(resource: PluginResource): Promise<string>;
  /** По нажатию предлагает выбрать файл для текущего запуска. При отмене возвращает null.
   * @example const file = await plugin.media.pick({ accept: "image/*" })
   */
  pick(options?: { accept?: string }): Promise<File | null>;
  /** По нажатию запрашивает подтверждение скачивания.
   * @example await plugin.media.download(new Blob(["Привет"]), "hello.txt")
   */
  download(resource: PluginResource | Blob | File, name?: string): Promise<boolean>;
}

type ContainerMode = "inline" | "popup" | "expanded";
interface ContainerSize {
  width: number;
  height: number;
}
interface PluginContainer {
  /** Запросить размер в CSS-пикселях. Вызов без параметров возвращает автоматический размер. */
  resize(size?: Partial<ContainerSize>): Promise<boolean>;
  /** Открыть по нажатию пользователя рядом с элементом документа.
   * @example await plugin.container.popup({ anchor: button, placement: "top", width: 240, height: 300 })
   */
  popup(options?: Partial<ContainerSize> & { anchor?: Element; placement?: "top" | "bottom" | "left" | "right" }): Promise<boolean>;
  /** Развернуть поверх чата по нажатию пользователя. */
  expand(size?: Partial<ContainerSize>): Promise<boolean>;
  /** Вернуть документ на место, сохранив его состояние. */
  restore(): Promise<boolean>;
  getBounds(): Readonly<ContainerSize>;
  getMode(): ContainerMode;
  /** Возвращает функцию отписки. */
  onResize(listener: (bounds: Readonly<ContainerSize>) => void): () => void;
  /** Возвращает функцию отписки. */
  onModeChange(listener: (mode: ContainerMode) => void): () => void;
}

interface PluginSocketEvents {
  open: Event;
  message: MessageEvent<string | ArrayBuffer>;
  error: Event;
  close: CloseEvent;
}

interface PluginSocket extends EventTarget {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: 0 | 1 | 2 | 3;
  onopen: ((this: PluginSocket, event: Event) => void) | null;
  onmessage: ((this: PluginSocket, event: PluginSocketEvents["message"]) => void) | null;
  onerror: ((this: PluginSocket, event: Event) => void) | null;
  onclose: ((this: PluginSocket, event: CloseEvent) => void) | null;
  addEventListener<K extends keyof PluginSocketEvents>(type: K, listener: (this: PluginSocket, event: PluginSocketEvents[K]) => void, options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof PluginSocketEvents>(type: K, listener: (this: PluginSocket, event: PluginSocketEvents[K]) => void, options?: boolean | EventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
  /** Отправляет до 256 КиБ текста или байтов после события open. */
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  /** Отменяет подключение или закрывает соединение. Допустимые коды — 1000 и 3000–4999. */
  close(code?: number, reason?: string): void;
}

type PluginJSON = null | boolean | number | string | PluginJSON[] | { [key: string]: PluginJSON };
interface PluginStateError extends Error {
  readonly code: string;
}
type PluginStateErrorHandler = (error: PluginStateError) => void;
interface PluginVersion {
  version: number;
}
interface PluginSharedValue extends PluginVersion {
  value: PluginJSON;
}
interface PluginStorage {
  /** Возвращает значение или null, если ключ отсутствует.
   * @example const volume = (await plugin.local.get("volume")) ?? 1
   */
  get(key: string): Promise<PluginJSON>;
  /** Сохраняет JSON и возвращает новую версию. */
  set(key: string, value: PluginJSON, version?: number): Promise<PluginVersion>;
  /** Удаляет значение. */
  delete(key: string, version?: number): Promise<PluginVersion>;
}
interface PluginPersonal extends PluginStorage {
  /** Передаёт текущее значение и изменения. Возвращает функцию отписки.
   * @example const stop = plugin.personal.subscribe("progress", render)
   */
  subscribe(key: string, handler: (value: PluginJSON) => void, onError?: PluginStateErrorHandler): () => void;
}
interface PluginShared {
  /** Чтение доступно и зрителям. Для отсутствующего ключа value равно null.
   * @example const { value, version } = await plugin.shared.get("board")
   */
  get(key: string): Promise<PluginSharedValue>;
  /** Если указана версия, запись пройдёт только при её совпадении.
   * @example await plugin.shared.set("board", nextBoard, version)
   */
  set(key: string, value: PluginJSON, version?: number): Promise<PluginVersion>;
  /** При несовпадении указанной версии значение сохранится. */
  delete(key: string, version?: number): Promise<PluginVersion>;
  /** Передаёт текущее состояние и изменения. Возвращает функцию отписки.
   * @example const stop = plugin.shared.subscribe("board", ({ value }) => render(value))
   */
  subscribe(key: string, handler: (state: PluginSharedValue) => void, onError?: PluginStateErrorHandler): () => void;
}
interface PluginRights {
  write: boolean;
  emit: boolean;
}
interface PluginRules extends PluginRights {
  maxPlayers: number;
  open: boolean;
  onDisconnect: "wait" | "transfer" | "end";
  overflow: "reject" | "dropOldest";
}
interface PluginSessionInfo {
  authorId: string;
  userId: string;
  hostId: string;
  participants: (PluginRights & { userId: string })[];
  rules: PluginRules;
  ended: boolean;
}
interface PluginSession {
  /** Возвращает сведения о сессии без вступления.
   * @example const { userId, hostId } = await plugin.session.get()
   */
  get(): Promise<PluginSessionInfo>;
  /** Занимает место в сессии. */
  join(): Promise<PluginSessionInfo>;
  /** Освобождает место в сессии. */
  leave(): Promise<PluginSessionInfo>;
  /** Хост задаёт правила и права новых участников.
   * @example await plugin.session.configure({ open: true, maxPlayers: 4, write: false, emit: true })
   */
  configure(rules: Partial<PluginRules>): Promise<PluginSessionInfo>;
  /** Хост меняет права участника на запись и отправку событий. */
  setPermissions(userId: string, rights: PluginRights): Promise<PluginSessionInfo>;
  /** Передаёт роль хоста участнику. */
  transferHost(userId: string): Promise<PluginSessionInfo>;
  /** Завершает сессию. */
  end(): Promise<PluginSessionInfo>;
  /** Передаёт сведения о сессии и изменения. Возвращает функцию отписки. */
  subscribe(handler: (session: PluginSessionInfo) => void, onError?: PluginStateErrorHandler): () => void;
}
interface PluginEventPage {
  events: { seq: number; userId: string; type: string; data: PluginJSON }[];
  snapshot: { through: number; value: PluginJSON } | null;
  /** Номер последнего события, удалённого при переполнении, или 0. */
  droppedThrough: number;
  hasMore: boolean;
}
interface PluginEvents {
  /** Добавляет событие. Для повтора одной операции передайте тот же UUID.
   * @example const { seq } = await plugin.events.append("vote", { choice: 2 })
   */
  append(type: string, data: PluginJSON, actionId?: string): Promise<{ seq: number }>;
  /** Возвращает страницу событий после указанного номера. По умолчанию отсчёт с нуля. */
  read(after?: number): Promise<PluginEventPage>;
  /** Передаёт страницы событий после указанного номера. Возвращает функцию отписки.
   * @example const stop = plugin.events.subscribe(0, page => render(page.events))
   */
  subscribe(after: number, handler: (page: PluginEventPage) => void, onError?: PluginStateErrorHandler): () => void;
  /** Заменяет события до номера through включительно снимком. */
  compact(through: number, value: PluginJSON): Promise<{ through: number }>;
}

interface PluginHost {
  /** Данные текущего пользователя на этом устройстве. */
  readonly local: PluginStorage;
  /** Личные данные с синхронизацией между устройствами. */
  readonly personal: PluginPersonal;
  /** Общее состояние вставки и версии значений. */
  readonly shared: PluginShared;
  readonly events: PluginEvents;
  readonly session: PluginSession;
  readonly media: PluginMedia;
  readonly container: PluginContainer;
  /** По нажатию запрашивает подтверждение перехода по HTTP(S) или внутренней ссылке.
   * @example await plugin.openLink("https://example.org/")
   */
  openLink(url: string | URL): Promise<boolean>;
  /** Запрашивает разрешение на соединение через оболочку. Укажите адрес заранее в комментарии // @connect https://example.org
   * @example plugin.fetch("https://example.org/data").then(response => response.json())
   */
  fetch(url: string | URL, options?: Pick<RequestInit, "method" | "headers" | "body" | "signal">): Promise<Response>;
  /** Открывает WebSocket с разрешения пользователя. Укажите адрес в комментарии // @connect wss://example.org
   * @example const socket = plugin.websocket("wss://example.org/live")
   * socket.onopen = () => socket.send("Привет")
   */
  websocket(url: string | URL): PluginSocket;
  /** Выполняет код для отдельной вставки и возвращает результат обработчика.
   * @example plugin.run("card", plugin => plugin.id("play"))
   */
  run<T>(key: string, execute: (plugin: PluginInstance) => T): T;
}

interface PluginInstance extends PluginHost {
  /** Возвращает полный идентификатор элемента этой вставки.
   * @example button.id = plugin.id("play")
   */
  id(name: string): string;
  /** Добавляет префикс вставки к каждому классу.
   * @example button.className = plugin.className("control active")
   */
  className(tokens: string): string;
  /** Ищет элемент по локальному ID без решётки.
   * @example const button = plugin.getElementById("play")
   */
  getElementById(name: string): HTMLElement | null;
  /** Находит первый элемент по локальному CSS-селектору.
   * @example const item = plugin.querySelector(".item")
   */
  querySelector<K extends keyof HTMLElementTagNameMap>(selector: K): HTMLElementTagNameMap[K] | null;
  querySelector(selector: string): Element | null;
  /** Находит все элементы по локальному CSS-селектору.
   * @example plugin.querySelectorAll(".item").forEach(item => item.remove())
   */
  querySelectorAll<K extends keyof HTMLElementTagNameMap>(selector: K): NodeListOf<HTMLElementTagNameMap[K]>;
  querySelectorAll(selector: string): NodeListOf<Element>;
  /** Создаёт элемент и применяет атрибуты в области вставки.
   * @example const button = plugin.createElement("button", { id: "play" })
   */
  createElement<K extends keyof HTMLElementTagNameMap>(tag: K, attributes?: Record<string, unknown>): HTMLElementTagNameMap[K];
  createElement(tag: string, attributes?: Record<string, unknown>): HTMLElement;
  /** Заменяет содержимое элемента и возвращает сам элемент.
   * @example plugin.setHTML("#title", "<b>Привет</b>")
   */
  setHTML(target: string | Element, markup: string): Element;
  /** Добавляет стили этой вставки в документ.
   * @example plugin.addCSS(".control { color: red }")
   */
  addCSS(css: string): HTMLStyleElement;
}
