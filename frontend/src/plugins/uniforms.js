import { t } from "../shared/i18n.js";
import { isId, MAX_FILE_SIZE, MAX_FILES } from "./media/resources.js";
export const starterFields = [
  { type: "String", name: "text", label: "Текст", initial: "" },
  { type: "Color", name: "color", label: "Цвет", initial: "#a5b4fc" },
  {
    type: "Float",
    name: "speed",
    label: "Скорость",
    control: "range",
    min: 0.5,
    max: 3,
    step: 0.1,
    initial: 1,
  },
  {
    type: "Integer",
    name: "height",
    label: "Амплитуда",
    control: "range",
    min: 1,
    max: 12,
    step: 1,
    initial: 4,
  },
  {
    type: "Enum",
    name: "align",
    label: "Выравнивание",
    options: ["left", "center", "right"].map((value) => ({ label: value, value })),
    initial: "center",
  },
  { type: "Boolean", name: "stars", label: "Звёзды", initial: true },
];

export const serviceTokens = [
  { name: "id", label: "Insertion ID" },
  { name: "selection", label: "Selected fragment", htmlOnly: true },
];

const mediaTypes = ["Image", "Video", "Audio", "File"];
export const isMedia = (type) => mediaTypes.includes(type);
export const uniformTypes = ["String", "Color", "Float", "Integer", "Boolean", "Enum", ...mediaTypes];
export const tokenPattern = /\{\{(\w+)\}\}/g;
export const isNumeric = (type) => type === "Integer" || type === "Float";
export const maxUniforms = 64;

export function createUniform(type = "String") {
  const base = { type, name: "", label: "" };
  if (isMedia(type))
    return { ...base, initial: null, required: true, multiple: false, accept: "", maxCount: 1, maxSize: MAX_FILE_SIZE };
  if (isNumeric(type)) return { ...base, control: "number", initial: 0 };
  if (type === "Enum") return { ...base, options: [{ label: "", value: "" }], initial: "" };
  if (type === "Boolean") return { ...base, initial: false };
  return { ...base, initial: type === "Color" ? "#a5b4fc" : "" };
}

// Old versions used an array of strings for Enum and implicit range controls.
export function readFields({ html, css, js, uniforms, defaults = {} }) {
  if (!uniforms?.length) {
    const source = [html, css, js].join("\n");
    return starterFields
      .filter(({ name }) => source.includes("{{" + name + "}}"))
      .map((field) => ({ ...field, initial: defaults[field.name] ?? field.initial }));
  }
  return uniforms.map((field) => {
    const { type, name, label, initial } = field;
    const base = { type, name, label, initial };
    if (isMedia(type)) {
      const { required, multiple, accept, maxCount, maxSize } = field;
      return { ...base, required, multiple, accept, maxCount, maxSize };
    }
    if (isNumeric(type)) {
      const { control = field.min == null ? "number" : "range", min, max, step } = field;
      return control === "range" ? { ...base, control, min, max, step } : { ...base, control };
    }
    if (type === "Enum") {
      const options = Array.isArray(field.options)
        ? field.options.map((option) =>
            typeof option === "string" ? { label: option, value: option } : option,
          )
        : [];
      return { ...base, options };
    }
    return base;
  });
}

export function nameError(name, fields, index) {
  if (typeof name !== "string" || !/^[a-zA-Z_]\w*$/.test(name))
    return t("Names must start with a Latin letter or _ and may contain digits.");
  if (serviceTokens.some((token) => token.name === name)) return t("The name “{name}” is reserved.", { name });
  if (fields.some((field, i) => i !== index && field.name === name))
    return t("The name “{name}” is already in use.", { name });
  return null;
}

function validNumber(type, value) {
  return type === "Integer" ? Number.isSafeInteger(value) : Number.isFinite(value);
}

export const fileFilter = (type) => type === "File" ? "" : type.toLowerCase() + "/*";

function filters(accept) {
  return accept ? accept.toLowerCase().split(",").map((part) => part.trim()) : [];
}

export function fileError(field, files) {
  if (!files.length && field.required) return t("Select a file for “{label}”.", { label: field.label });
  const count = field.multiple ? field.maxCount : 1;
  if (files.length > count) return t("Select up to {count} files.", { count });
  const allowed = filters(field.accept);
  for (const file of files) {
    if (!Number.isInteger(file?.size) || file.size < 0 || file.size > field.maxSize)
      return t("Maximum file size is {size} bytes.", { size: field.maxSize });
    const mime = file.type?.toLowerCase() ?? "";
    const matches = (rule) => rule.startsWith(".") ? file.name.toLowerCase().endsWith(rule)
      : rule.endsWith("/*") ? mime.startsWith(rule.slice(0, -1)) : mime === rule;
    if (typeof file.name !== "string" || (field.type !== "File" && !matches(fileFilter(field.type))) ||
        (allowed.length && !allowed.some(matches)))
      return t("Unsupported file type");
  }
  return null;
}

export function compatibleFields(fields, files) {
  if (!Array.isArray(fields) || !files.length) return [];
  return fields.filter((field, index) => isMedia(field?.type) &&
    !fieldError(field, index, fields) && !fileError(field, files));
}

export function validValue(field, value) {
  if (isMedia(field.type)) {
    const files = value ?? [];
    return Array.isArray(files) &&
      files.every((item) => isId(item?.ref)) &&
      !fileError(field, files);
  }
  switch (field.type) {
    case "String":
      return typeof value === "string" && value.length <= 2000;
    case "Color":
      return typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);
    case "Boolean":
      return typeof value === "boolean";
    case "Enum":
      return field.options.some((option) => option.value === value);
    case "Integer":
    case "Float": {
      if (!validNumber(field.type, value)) return false;
      if (field.control === "number") return true;
      if (value < field.min || value > field.max) return false;
      const steps = (value - field.min) / field.step;
      return Math.abs(steps - Math.round(steps)) < 1e-8;
    }
    default:
      return false;
  }
}

const filled = (value) => typeof value === "string" && !!value.trim();

export function fieldError(field, index, fields) {
  const { type, name, label, initial, control, min, max, step, options } = field;
  const error = nameError(name, fields, index);
  if (error) return error;
  if (!filled(label)) return t("Enter a field label.");
  if (!uniformTypes.includes(type)) return t("Unknown parameter type.");
  if (isMedia(type)) {
    const { required, multiple, accept, maxCount, maxSize } = field;
    if (initial !== null || typeof required !== "boolean" || typeof multiple !== "boolean" ||
        !Number.isInteger(maxCount) || maxCount < 1 || maxCount > MAX_FILES ||
        !Number.isInteger(maxSize) || maxSize < 1 || maxSize > MAX_FILE_SIZE)
      return t("Check the file settings.");
    if (typeof accept !== "string" || new TextEncoder().encode(accept).length > 1024 || /\p{Cc}/u.test(accept) ||
        filters(accept).some((part) => !/^(?:\.[\w.-]+|[\w.+-]+\/(?:\*|[\w.+-]+))$/.test(part)))
      return t("Use comma-separated MIME types or extensions.");
    return null;
  }
  if (isNumeric(type) && control !== "number") {
    if (
      control !== "range" ||
      ![min, max, step].every((n) => validNumber(type, n)) ||
      min >= max ||
      step <= 0
    )
      return t("Set a minimum below the maximum and a positive step.");
  }
  if (type === "Enum") {
    if (!options.length || options.some((o) => !filled(o?.label) || !filled(o?.value)))
      return t("Enter option names and values.");
    if (new Set(options.map((o) => o.value)).size !== options.length)
      return t("Option values must be unique.");
  }
  return validValue(field, initial) ? null : t("Check the default value.");
}

export function schemaError(fields) {
  if (fields.length > maxUniforms) return t("At most {max} parameters are allowed.", { max: maxUniforms });
  for (const [index, field] of fields.entries()) {
    const error = fieldError(field, index, fields);
    if (error) return t("Parameter {number}. {error}", { number: index + 1, error });
  }
  return null;
}

export function referenceIssue(source, fields) {
  const names = new Set([...serviceTokens, ...fields].map((field) => field.name));
  for (const tab of ["html", "css", "js"]) {
    const input = source[tab] ?? "";
    for (const match of input.matchAll(tokenPattern)) {
      const name = match[1];
      if (names.has(name) && (tab === "html" || name !== "selection")) continue;
      const before = input.slice(0, match.index);
      return {
        tab,
        line: before.split("\n").length,
        column: match.index - before.lastIndexOf("\n"),
        length: match[0].length,
        message:
          name === "selection" ? t("{token} is only available in HTML.", { token: match[0] }) : t("Undeclared parameter {token}", { token: match[0] }),
      };
    }
  }
  return null;
}
