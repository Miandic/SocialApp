import { t } from "../shared/i18n.js";

function locationText({ line, column }, compact) {
  if (!line) return "";
  if (compact) return column ? ` ${line}:${column}` : ` ${line}`;
  return t(" — line {line}", { line }) + (column ? t(", column {column}", { column }) : "");
}

export default function IssueText({ issue, language, compact = false }) {
  return (
    <>
      {language && (
        <strong>
          {language}{locationText(issue, compact)}{compact ? " · " : ". "}
        </strong>
      )}
      {issue.message}
    </>
  );
}
