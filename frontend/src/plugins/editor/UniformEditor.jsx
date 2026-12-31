import { t } from "../../shared/i18n.js";
import { useRef, useState } from "react";
import { createUniform, fileFilter, isMedia, isNumeric, maxUniforms, nameError, uniformTypes } from "../uniforms.js";
import { MAX_FILES } from "../media/resources.js";

function NumberSetting({ label, integer, value, change }) {
  return (
    <label>
      {label}
      <input
        type="number"
        step={integer ? 1 : "any"}
        value={value}
        onChange={({ target }) => change(target.value === "" ? "" : target.valueAsNumber)}
      />
    </label>
  );
}

function NumericSettings({ field, update }) {
  const { control, type } = field;
  const integer = type === "Integer";
  return (
    <>
      <label>
        {t("Input method")}
        <select
          value={control}
          onChange={(event) => {
            if (event.target.value === "range") {
              update({ control: "range", min: 0, max: 100, step: integer ? 1 : 0.1 });
            } else {
              update({ control: "number", min: undefined, max: undefined, step: undefined });
            }
          }}
        >
          <option value="number">{t("Number input")}</option>
          <option value="range">{t("Slider")}</option>
        </select>
      </label>
      {control === "range" && (
        <div className="uniform-limits">
          {Object.entries({ min: t("Minimum"), max: t("Maximum"), step: t("Step") }).map(([key, label]) => (
            <NumberSetting
              key={key}
              label={label}
              integer={integer}
              value={field[key]}
              change={(value) => update({ [key]: value })}
            />
          ))}
        </div>
      )}
      <NumberSetting
        label={t("Default")}
        integer={integer}
        value={field.initial}
        change={(initial) => update({ initial })}
      />
    </>
  );
}

function EnumSettings({ field, update }) {
  const { options, initial } = field;
  function edit(index, change) {
    const next = options.map((option, i) => (i === index ? { ...option, ...change } : option));
    update({ options: next, initial: options[index].value === initial ? next[index].value : initial });
  }
  function remove(index) {
    const next = options.filter((_, i) => i !== index);
    update({ options: next, initial: options[index].value === initial ? next[0].value : initial });
  }
  return (
    <div className="uniform-options">
      {options.map((option, i) => (
        <div key={i} className="uniform-option">
          <label>
            {t("Option name")}
            <input value={option.label} onChange={(event) => edit(i, { label: event.target.value })} />
          </label>
          <label>
            {t("Value")}
            <input value={option.value} onChange={(event) => edit(i, { value: event.target.value })} />
          </label>
          <button
            type="button"
            className="plugin-icon"
            disabled={options.length === 1}
            aria-label={t("Delete option {number}", { number: i + 1 })}
            onClick={() => remove(i)}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="library-link"
        onClick={() => update({ options: [...options, { label: "", value: "" }] })}
      >
        {t("+ Add option")}
      </button>
      <label>
        {t("Default")}
        <select value={initial} onChange={(event) => update({ initial: event.target.value })}>
          {options.map((option, i) => (
            <option key={i} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function MediaSettings({ field, update }) {
  return (
    <>
      <label className="uniform-boolean">
        <input type="checkbox" checked={field.required} onChange={(e) => update({ required: e.target.checked })} />
        {t("Required")}
      </label>
      <label className="uniform-boolean">
        <input type="checkbox" checked={field.multiple}
          onChange={({ target }) => update({ multiple: target.checked, maxCount: target.checked ? MAX_FILES : 1 })} />
        {t("Multiple files")}
      </label>
      <label className="uniform-label">
        {t("File types")}
        <input type="text" value={field.accept} maxLength={1024} placeholder={fileFilter(field.type) || ".pdf, .txt"}
          onChange={(event) => update({ accept: event.target.value })} />
      </label>
      <NumberSetting label={t("Bytes per file")} integer value={field.maxSize} change={(maxSize) => update({ maxSize })} />
      {field.multiple && (
        <NumberSetting label={t("Maximum files")} integer value={field.maxCount} change={(maxCount) => update({ maxCount })} />
      )}
    </>
  );
}

function UniformForm({ fields, index, change, rename }) {
  const field = fields[index];
  const { type, name, label, initial } = field;
  const original = useRef(name);
  const update = (patch) => change({ ...field, ...patch });
  function commitName() {
    if (nameError(name, fields, index) || name === original.current) return;
    if (!nameError(original.current, fields, index)) rename(original.current, name);
    original.current = name;
  }
  return (
    <div className="uniform-form">
      <label>
        {t("Name")}
        <input
          value={name}
          onChange={(event) => update({ name: event.target.value })}
          onBlur={commitName}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <label>
        {t("Type")}
        <select
          value={type}
          onChange={(event) => change({ ...createUniform(event.target.value), name, label })}
        >
          {uniformTypes.map((option) => (
            <option key={option} value={option}>{t(option)}</option>
          ))}
        </select>
      </label>
      <label className="uniform-label">
        {t("Label")}
        <input value={label} onChange={(event) => update({ label: event.target.value })} />
      </label>
      {isMedia(type) ? (
        <MediaSettings field={field} update={update} />
      ) : isNumeric(type) ? (
        <NumericSettings field={field} update={update} />
      ) : type === "Enum" ? (
        <EnumSettings field={field} update={update} />
      ) : type === "Boolean" ? (
        <label className="uniform-boolean">
          <input
            type="checkbox"
            checked={initial}
            onChange={(event) => update({ initial: event.target.checked })}
          />
          {t("Default")}
        </label>
      ) : (
        <label>
          {t("Default")}
          <input
            type={type === "Color" ? "color" : "text"}
            value={initial}
            maxLength={2000}
            onChange={(event) => update({ initial: event.target.value })}
          />
        </label>
      )}
    </div>
  );
}

export default function UniformEditor({ fields, change, rename }) {
  const [active, setActive] = useState(null);

  function add() {
    change([...fields, createUniform()]);
    setActive(fields.length);
  }

  function remove(index) {
    change(fields.filter((_, i) => i !== index));
    setActive(null);
  }

  return (
    <div className="uniform-editor" role="tabpanel" aria-label={t("Uniforms")}>
      {fields.map((field, i) => (
        <div className="uniform-row" key={i}>
          <div className="uniform-summary">
            <button
              type="button"
              aria-expanded={active === i}
              onClick={() => setActive(active === i ? null : i)}
            >
              <span>{field.name || t("New parameter")}</span>
              <small>{t(field.type)}</small>
            </button>
            <button
              type="button"
              className="plugin-icon"
              aria-label={t("Delete parameter {name}", { name: field.name || i + 1 })}
              onClick={() => remove(i)}
            >
              ×
            </button>
          </div>
          {active === i && (
            <UniformForm
              fields={fields}
              index={i}
              rename={rename}
              change={(next) => change(fields.map((item, index) => (index === i ? next : item)))}
            />
          )}
        </div>
      ))}
      <button className="library-link" type="button" disabled={fields.length >= maxUniforms} onClick={add}>
        {t("+ Add parameter")}
      </button>
    </div>
  );
}
