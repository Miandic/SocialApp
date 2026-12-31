-- Keep the existing counter's identity, favourites and immutable v1 snapshots.
UPDATE plugins
SET name = 'Локальный счётчик',
    description = 'Сохраняет нажатия только для вашего аккаунта в этом браузере.',
    updated_at = now()
WHERE id = '9bb66bd1-846d-40c1-bc60-000000000016';

INSERT INTO plugins (id, author_id, name, description)
VALUES ('9bb66bd1-846d-40c1-bc60-000000000023', 'cb80a85e-a63b-491a-b945-410c607cf10d',
        'Общий счётчик', 'Показывает сумму нажатий всех участников этого сообщения или поста.');

-- Each published version is self-contained. Share the original markup and
-- one click queue, but include only the storage adapter the counter uses.
WITH counters(plugin_id, version_id, version, caption, adapter) AS (VALUES
    ('9bb66bd1-846d-40c1-bc60-000000000016'::uuid, '2a33f742-3aca-478c-92be-000000000016'::uuid, 2, 'Нравится',
$local$let count = 0;

async function start() {
  count = (await plugin.local.get("count")) ?? 0;
  value.textContent = count;
}

async function increment(by) {
  await plugin.local.set("count", count + by);
  count += by;
  value.textContent = count;
}$local$),
    ('9bb66bd1-846d-40c1-bc60-000000000023'::uuid, '1a33f742-3aca-478c-92be-000000000023'::uuid, 1, 'Вместе',
$shared$let version = 0;
let joined = false;

function render(state) {
  if (state.version < version) return;
  version = state.version;
  value.textContent = state.value ?? 0;
}

async function start() {
  const info = await plugin.session.get();
  joined = info.userId === info.hostId;
  if (joined && !info.rules.write) await plugin.session.configure({ write: true });
  plugin.shared.subscribe("count", render, showError);
}

async function increment(by) {
  if (!joined) {
    const info = await plugin.session.get();
    if (!info.rules.write) throw new Error("Сначала автору нужно открыть счётчик");
    await plugin.session.join();
    joined = true;
  }
  const state = await plugin.shared.get("count");
  const count = (state.value ?? 0) + by;
  const saved = await plugin.shared.set("count", count, state.version);
  render({ value: count, version: saved.version });
}$shared$)
)
INSERT INTO plugin_versions (id, plugin_id, version, stable, kind, html, css, js, uniforms, resources)
SELECT c.version_id, c.plugin_id, c.version, true, original.kind, original.html, original.css,
$js$const button = plugin.getElementById("counter");
const value = plugin.querySelector("#counter .value");

$js$ || c.adapter || $js$

function showError(error) {
  button.title = error.code || error.message;
  value.textContent = "!";
}

let pending = 0;
button.disabled = true;
start().then(() => { button.disabled = false; }).catch(showError);

button.onclick = async () => {
  if (++pending > 1) return;
  button.title = "";
  while (pending) {
    const by = pending;
    try {
      await increment(by);
      pending -= by;
    } catch (error) {
      if (error.code === "CONFLICT") continue;
      if (error.code === "RATE_LIMIT") {
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      pending = 0;
      showError(error);
    }
  }
};$js$,
    jsonb_set(original.uniforms, '{0,initial}', to_jsonb(c.caption)), original.resources
FROM counters c
JOIN plugin_versions original ON original.id = '1a33f742-3aca-478c-92be-000000000016';

UPDATE plugin_starters SET version_id = '2a33f742-3aca-478c-92be-000000000016'
WHERE position = 16;
UPDATE plugin_library SET version_id = '2a33f742-3aca-478c-92be-000000000016'
WHERE version_id = '1a33f742-3aca-478c-92be-000000000016';

INSERT INTO plugin_starters (plugin_id, version_id, position)
VALUES ('9bb66bd1-846d-40c1-bc60-000000000023', '1a33f742-3aca-478c-92be-000000000023', 23);
INSERT INTO plugin_library (user_id, plugin_id, version_id)
SELECT u.id, s.plugin_id, s.version_id FROM users u CROSS JOIN plugin_starters s WHERE s.position = 23;
