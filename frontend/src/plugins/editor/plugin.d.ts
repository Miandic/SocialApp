interface PluginHost {
  /** Запрашивает разрешение на соединение через оболочку. Укажите адрес заранее в комментарии // @connect https://example.org
   * @example plugin.fetch("https://example.org/data").then(response => response.json())
   */
  fetch(url: string | URL, options?: Pick<RequestInit, "method" | "headers" | "body" | "signal">): Promise<Response>;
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
