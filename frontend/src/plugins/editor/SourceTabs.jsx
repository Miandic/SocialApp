export const tabs = { html: "HTML", css: "CSS", js: "JavaScript" };

export function SourceTabs({ label, tab, onChange, children, disabled }) {
  return (
    <div className="source-tabs" role="tablist" aria-label={label}>
      {Object.entries(tabs).map(([key, title]) => (
        <button
          type="button"
          role="tab"
          key={key}
          disabled={disabled}
          aria-selected={key === tab}
          onMouseDown={(event) => {
            if (tab !== "uniforms") event.preventDefault();
          }}
          onClick={() => onChange(key)}
        >
          {title}
        </button>
      ))}
      {children}
    </div>
  );
}
