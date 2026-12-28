import { t } from "../shared/i18n.js";
import { plugins } from "../api.js";
import { useTask } from "../shared/hooks.js";
import { useLibraryResource } from "../plugins/editor/library.js";

export default function QuickInputSetting({ onSaved, compact = false }) {
  const { data, loading, error, reload } = useLibraryResource(plugins.list);
  const save = useTask();
  const choices = data?.filter((item) => item.supports_quick_input) ?? [];
  const selected = choices.find((item) => item.is_default);

  function change(event) {
    const select = event.target;
    const version = select.value;
    save.run(async () => {
      await plugins.setDefault(version);
      if (select.isConnected) onSaved?.();
      reload();
    });
  }

  return (
    <div className="form-group">
      <label htmlFor="quick-plugin" className={compact ? "visually-hidden" : undefined}>
        {t("Default plugin")}
      </label>
      <select
        id="quick-plugin"
        value={selected?.version_id ?? ""}
        onChange={change}
        disabled={loading || save.busy || !choices.length}
      >
        {data && !selected && (
          <option value="" disabled>
            {t("No plugin")}
          </option>
        )}
        {choices.map((item) => (
          <option key={item.id} value={item.version_id}>
            {item.name} v{item.version} (@{item.username})
          </option>
        ))}
      </select>
      {error && (
        <div className="error-msg" role="alert">
          {error.message}{" "}
          <button className="view-control" onClick={reload}>
            {t("Retry")}
          </button>
        </div>
      )}
      {save.error && (
        <div className="error-msg" role="alert">
          {save.error}
        </div>
      )}
    </div>
  );
}


