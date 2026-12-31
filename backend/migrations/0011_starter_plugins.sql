-- The publisher is a normal account. A deployment can provision its password
-- hash separately. An empty hash is excluded from password login.
-- Never adopt an existing user's account if the display handle is taken.
INSERT INTO users (id, username, email, display_name, password_hash)
SELECT 'cb80a85e-a63b-491a-b945-410c607cf10d',
       CASE WHEN EXISTS (SELECT 1 FROM users WHERE lower(username) = 'diffract')
            THEN 'diffract_' || left(gen_random_uuid()::text, 8)
            ELSE 'diffract' END,
       gen_random_uuid()::text || '@diffract.invalid', 'Diffract', '';

-- A release migration may update these pins for future registrations.
-- Existing library entries remain independent and can be removed or repinned.
CREATE TABLE plugin_starters (
    plugin_id UUID PRIMARY KEY,
    version_id UUID NOT NULL,
    position SMALLINT NOT NULL UNIQUE,
    is_default BOOLEAN NOT NULL DEFAULT false,
    FOREIGN KEY (plugin_id, version_id) REFERENCES plugin_versions(plugin_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX plugin_starters_one_default ON plugin_starters (is_default) WHERE is_default;

-- A stable slot gives each plugin and its v1 the same IDs on every installation.
CREATE TEMP TABLE starter_v1 (
    slot SMALLINT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    html TEXT NOT NULL,
    css TEXT NOT NULL DEFAULT '',
    js TEXT NOT NULL DEFAULT '',
    uniforms JSONB NOT NULL DEFAULT '[]',
    plugin_id UUID GENERATED ALWAYS AS
        (('9bb66bd1-846d-40c1-bc60-' || lpad(slot::text, 12, '0'))::uuid) STORED,
    version_id UUID GENERATED ALWAYS AS
        (('1a33f742-3aca-478c-92be-' || lpad(slot::text, 12, '0'))::uuid) STORED
) ON COMMIT DROP;

INSERT INTO starter_v1 (slot, name, kind, html, uniforms) VALUES
(1, 'Стандартный текст', 'Inline', '{{text}}',
 '[{"name":"text","type":"String","label":"Текст","initial":""}]');

-- The modifier and quick-input variants share the same ordinary Plugin API script.
-- Walk text nodes to keep markup, event handlers and nested effects intact.
WITH letters(js) AS (VALUES ($js$const root = plugin.getElementById("text");
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
const nodes = [];
while (walker.nextNode()) {
  const node = walker.currentNode;
  if (!node.parentElement.closest("script, style, textarea, select, svg, math")) nodes.push(node);
}
const letters = [];
let index = 0;
for (const node of nodes) {
  const fragment = document.createDocumentFragment();
  for (const { segment } of segmenter.segment(node.data)) {
    if (/\s/u.test(segment)) {
      fragment.append(segment);
    } else {
      const letter = plugin.createElement("span");
      letter.textContent = segment;
      letter.style.display = "inline-block";
      fragment.append(letter);
      letters.push({ letter, index });
    }
    index++;
  }
  node.replaceWith(fragment);
}$js$)),
animations(slot, name, js) AS (VALUES
(2, 'Радуга', $js$const colors = ["#ff4444", "#ff9900", "#44cc44", "#22aaff", "#8844ff", "#ff44bb", "#ff4444"];
for (const { letter, index } of letters) {
  letter.animate({ color: colors }, { duration: 3000, delay: -130 * index, iterations: Infinity });
}$js$),
(3, 'Волна по буквам', $js$for (const { letter, index } of letters) {
  letter.animate({ transform: ["translateY(0)", "translateY(-0.45em)", "translateY(0)"] }, {
    duration: 1100, delay: 75 * index, easing: "ease-in-out", iterations: Infinity
  });
}$js$),
(4, 'Печатная машинка', $js$const interval = Math.min(60, 1800 / Math.max(1, index));
for (const { letter, index } of letters) {
  letter.animate({ opacity: [0, 1] }, { duration: 10, delay: interval * index, fill: "both" });
}$js$)
),
variants(offset_by, suffix, kind, html, uniforms) AS (VALUES
(0, '', 'Modifier', '<span id="text">{{selection}}</span>', '[]'::jsonb),
(3, ' (текст)', 'Inline', '<span id="text">{{text}}</span>',
 '[{"name":"text","type":"String","label":"Текст","initial":""}]'::jsonb)
)
INSERT INTO starter_v1 (slot, name, kind, html, css, js, uniforms)
SELECT slot + offset_by, name || suffix, kind, html, '#text { white-space: pre-wrap; }',
       letters.js || E'\n' || animations.js, uniforms
FROM animations CROSS JOIN letters CROSS JOIN variants;

INSERT INTO starter_v1 (slot, name, kind, html, css) VALUES
(8, 'Жирный', 'Modifier', '<strong>{{selection}}</strong>', ''),
(9, 'Подчёркнутый', 'Modifier', '<u>{{selection}}</u>', ''),
(10, 'Зачёркнутый', 'Modifier', '<s>{{selection}}</s>', ''),
(11, 'Моноширинный', 'Modifier', '<code>{{selection}}</code>',
 $css$code {
  font: 0.88em "Courier New", Courier, monospace;
  background: rgba(99, 102, 241, 0.14);
  padding: 1px 5px;
  border-radius: 4px;
}$css$);

INSERT INTO starter_v1 (slot, name, kind, html, css, uniforms) VALUES
(12, 'Цвет текста', 'Modifier', '<span id="text">{{selection}}</span>',
 '#text { color: {{color}}; }',
 '[{"name":"color","type":"Color","label":"Цвет","initial":"#a5b4fc"}]'),
(13, 'Шрифт', 'Modifier', '<span id="text">{{selection}}</span>',
 '#text { font-family: {{font}}; }',
 '[{"name":"font","type":"Enum","label":"Шрифт","initial":"serif","options":[
    {"label":"С засечками","value":"serif"},
    {"label":"Без засечек","value":"sans-serif"},
    {"label":"Системный","value":"system-ui"},
    {"label":"Моноширинный","value":"monospace"},
    {"label":"Рукописный","value":"cursive"},
    {"label":"Декоративный","value":"fantasy"}
 ]}]'),
(14, 'Размер текста', 'Modifier', '<span id="text">{{selection}}</span>',
 '#text { font-size: {{size}}em; line-height: 1.2; }',
 '[{"name":"size","type":"Float","label":"Размер","control":"range","min":0.8,"max":2.5,"step":0.05,"initial":1.3}]');

INSERT INTO starter_v1 (slot, name, kind, html, css, js, uniforms) VALUES
(15, 'Волна', 'Modifier', '<span id="word">{{selection}}</span>',
 '#word { color: {{color}}; display: inline-block; }',
 $js$const word = plugin.getElementById("word");
word.animate([
  { transform: "translateY(0)" },
  { transform: "translateY(-{{height}}px)" }
], { duration: 600 / {{speed}}, direction: "alternate", easing: "ease-in-out", iterations: Infinity });$js$,
 '[
    {"name":"color","type":"Color","label":"Цвет","initial":"#a5b4fc"},
    {"name":"speed","type":"Float","label":"Скорость","control":"range","min":0.5,"max":3,"step":0.1,"initial":1},
    {"name":"height","type":"Integer","label":"Амплитуда","control":"range","min":1,"max":12,"step":1,"initial":4}
 ]'),
(16, 'Счётчик', 'Inline', '<button id="counter">{{text}} <b class="value">0</b></button>',
 $css$#counter {
  font: inherit; color: #141414; background: {{color}};
  padding: 4px 10px; border: 0; border-radius: 20px; cursor: pointer;
}$css$,
 $js$const button = plugin.getElementById("counter");
const value = plugin.querySelector("#counter .value");
button.onclick = () => { value.textContent = Number(value.textContent) + 1; };$js$,
 '[
    {"name":"text","type":"String","label":"Текст","initial":"Нравится"},
    {"name":"color","type":"Color","label":"Цвет","initial":"#a5b4fc"}
 ]'),
(17, 'Открытка', 'Block', '<section class="card" data-stars="{{stars}}">{{text}}</section>',
 $css$.card {
  background: linear-gradient(120deg, {{color}}, #15152c);
  color: white; text-align: {{align}}; margin: 8px 0;
  padding: 22px 14px; border-radius: 14px; font-size: 19px;
}
.card[data-stars=true]::before, .card[data-stars=true]::after { content: " ✦ "; }$css$, '',
 '[
    {"name":"text","type":"String","label":"Текст","initial":"С днём рождения!"},
    {"name":"color","type":"Color","label":"Цвет","initial":"#4338ca"},
    {"name":"align","type":"Enum","label":"Выравнивание","initial":"center","options":[
      {"label":"Слева","value":"left"},{"label":"По центру","value":"center"},{"label":"Справа","value":"right"}
    ]},
    {"name":"stars","type":"Boolean","label":"Звёзды","initial":true}
 ]');

INSERT INTO plugins (id, author_id, name)
SELECT plugin_id, 'cb80a85e-a63b-491a-b945-410c607cf10d', name FROM starter_v1;

INSERT INTO plugin_versions (id, plugin_id, version, stable, kind, html, css, js, uniforms, resources)
SELECT version_id, plugin_id, 1, true, kind, html, css, js, uniforms, '{}' FROM starter_v1;

INSERT INTO plugin_starters (plugin_id, version_id, position, is_default)
SELECT plugin_id, version_id, slot, slot = 1 FROM starter_v1;

-- Backfill once. Do not override anyone's existing quick-input selection.
INSERT INTO plugin_library (user_id, plugin_id, version_id, is_default)
SELECT u.id, s.plugin_id, s.version_id,
       s.is_default AND NOT EXISTS (
           SELECT 1 FROM plugin_library l WHERE l.user_id = u.id AND l.is_default
       )
FROM users u CROSS JOIN plugin_starters s;

CREATE FUNCTION add_starter_plugins() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO plugin_library (user_id, plugin_id, version_id, is_default)
    SELECT NEW.id, s.plugin_id, s.version_id, s.is_default
    FROM plugin_starters s JOIN plugins p ON p.id = s.plugin_id
    WHERE p.deleted_at IS NULL;
    RETURN NEW;
END;
$$;

CREATE TRIGGER users_add_starter_plugins AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION add_starter_plugins();

-- A reset, removal or incompatible repin falls back to the user's own pin of
-- the default starter. Never silently reinstall a removed plugin.
CREATE FUNCTION quick_input_version(account UUID) RETURNS UUID LANGUAGE sql STABLE AS $$
    SELECT l.version_id
    FROM plugin_library l
    JOIN plugin_versions v ON v.id = l.version_id
    LEFT JOIN plugin_starters s ON s.plugin_id = l.plugin_id
    WHERE l.user_id = account AND (l.is_default OR (s.is_default AND supports_quick_input(v)))
    ORDER BY l.is_default DESC
    LIMIT 1
$$;
